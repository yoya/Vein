import assert from "node:assert/strict";
import { test } from "node:test";
import { fromBase64Url, toBase64Url } from "../../src/protocol/bytes.ts";
import { createIdentity } from "../../src/protocol/identity.ts";
import type { Identity } from "../../src/protocol/identity.ts";
import { JOIN_LABEL, joinParts } from "../../src/protocol/messages.ts";
import type { ServerMessage } from "../../src/protocol/messages.ts";
import { createRoomKey, openPrivateRoom } from "../../src/protocol/room.ts";
import type { PrivateRoom } from "../../src/protocol/room.ts";
import { Hub } from "../../src/supernode/hub.ts";
import type { HubLimits } from "../../src/supernode/hub.ts";

const SERVER = "ws://localhost:8787/";

function setup(limits: Partial<HubLimits> = {}) {
  const clock = { now: 1_000_000 };
  const revoked: string[] = [];
  const hub = new Hub({
    turn: { issue: (r, n) => ({ username: `${r}:${n}`, password: "p", rate: 500_000 }), revoke: (_r, n) => void revoked.push(n) },
    turnUrls: ["turn:127.0.0.1:3478"],
    servers: [SERVER],
    limits: { perIp: null, ...limits },
    now: () => clock.now,
  });
  const connect = (ip = "10.0.0.1") => {
    const got: ServerMessage[] = [];
    const state = { closed: false };
    const session = hub.open({
      ip,
      send: (text) => void got.push(JSON.parse(text)),
      close: () => { state.closed = true; },
    });
    return {
      got,
      state,
      close: () => session.close(),
      send: (m: unknown) => session.receive(typeof m === "string" ? m : JSON.stringify(m)),
      last: () => got.at(-1)!,
      types: () => got.map((m) => m.type),
      challenge: () => (got[0] as { challenge: string }).challenge,
    };
  };
  return { hub, clock, revoked, connect };
}

async function joinMessage(challenge: string, room: PrivateRoom, me: Identity, change: Record<string, unknown> = {}) {
  return {
    type: "join",
    version: 1,
    roomId: room.roomId,
    admission: toBase64Url(room.admission),
    publicKey: toBase64Url(me.publicKey),
    proof: toBase64Url(await room.proveMember(me.publicKey)),
    server: SERVER,
    signature: toBase64Url(await me.sign(JOIN_LABEL, ...joinParts(challenge, room.roomId, SERVER))),
    ...change,
  };
}

type Env = ReturnType<typeof setup>;
async function enter(env: Env, room: PrivateRoom, me?: Identity, ip?: string) {
  const identity = me ?? (await createIdentity());
  const c = env.connect(ip);
  await c.send(await joinMessage(c.challenge(), room, identity));
  return { ...c, me: identity };
}
const reason = (m: ServerMessage) => (m.type === "error" ? m.reason : m.type);
const newRoom = () => openPrivateRoom(createRoomKey());

test("参加すると、先にいた参加者の一覧と中継の情報が届き、相手にも知らせる", async () => {
  const env = setup();
  const room = await newRoom();
  const a = await enter(env, room);
  const b = await enter(env, room);
  const welcome = b.last();
  assert.ok(welcome.type === "welcome");
  assert.deepEqual(welcome.members.map((m) => m.nodeId), [a.me.nodeId]);
  assert.equal(welcome.turn.username, `${room.roomId}:${b.me.nodeId}`);
  const joined = a.last();
  assert.ok(joined.type === "member-join");
  assert.equal(joined.member.nodeId, b.me.nodeId);
  assert.ok(await room.verifyMember(b.me.publicKey, fromBase64Url(joined.member.proof)!));
});

test("署名・資格・宛先のどれが違っても参加できない", async () => {
  const env = setup();
  const room = await newRoom();
  await enter(env, room);
  const me = await createIdentity();
  const other = await createIdentity();
  const zero = (n: number) => toBase64Url(new Uint8Array(n));
  const cases: [string, Record<string, unknown>][] = [
    ["denied", { signature: zero(64) }],
    ["denied", { publicKey: toBase64Url(other.publicKey) }],
    ["denied", { publicKey: zero(65) }],
    ["denied", { admission: zero(32) }],
    ["denied", { roomId: zero(16) }],
    ["bad-request", { server: "ws://evil.example/" }],
    ["bad-request", { proof: zero(31) }],
    ["version", { version: 2 }],
  ];
  for (const [expected, change] of cases) {
    const c = env.connect();
    await c.send(await joinMessage(c.challenge(), room, me, change));
    assert.equal(reason(c.last()), expected, JSON.stringify(change));
    assert.ok(c.state.closed);
  }
  // 別の接続の乱数への署名は、使い回せない。
  const first = env.connect();
  const second = env.connect();
  await second.send(await joinMessage(first.challenge(), room, me));
  assert.equal(reason(second.last()), "denied");
});

test("壊れたメッセージや、参加前の操作を拒否する", async () => {
  const bad = ["", "{", "null", "[]", "1", '{"type":"x"}', '{"type":"join"}', '{"type":"leave"}', '{"type":"turn-credentials"}'];
  const env = setup();
  for (const text of bad) {
    const c = env.connect();
    await c.send(text);
    assert.equal(reason(c.last()), "bad-request", text);
    assert.ok(c.state.closed);
  }
  assert.equal(env.hub.roomCount, 0);
});

test("signal は同じルームの宛先だけに届き、送り手は偽れない", async () => {
  const env = setup();
  const room = await newRoom();
  const [a, b, outsider] = [await enter(env, room), await enter(env, room), await enter(env, await newRoom())];
  const signature = toBase64Url(new Uint8Array(64));
  await a.send({ type: "signal", to: b.me.nodeId, from: outsider.me.nodeId, body: "x", signature });
  assert.deepEqual(b.last(), { type: "signal", from: a.me.nodeId, body: "x", signature });
  const before = [a.got.length, b.got.length, outsider.got.length];
  await a.send({ type: "signal", to: outsider.me.nodeId, body: "x", signature });
  assert.deepEqual([a.got.length, b.got.length, outsider.got.length], before);
  assert.ok(!a.state.closed);
});

test("退出はすぐ知らせ、中継の許可も取り消す。空のルームは残さない", async () => {
  const env = setup();
  const room = await newRoom();
  const [a, b] = [await enter(env, room), await enter(env, room)];
  await b.send({ type: "leave" });
  assert.deepEqual(a.last(), { type: "member-leave", nodeId: b.me.nodeId });
  assert.deepEqual(env.revoked, [b.me.nodeId]);
  await a.send({ type: "leave" });
  assert.equal(env.hub.roomCount, 0);
  // 空になったルームは、別の資格で作り直せる。
  const c = env.connect();
  const me = await createIdentity();
  await c.send(await joinMessage(c.challenge(), room, me, { admission: toBase64Url(new Uint8Array(32)) }));
  assert.equal(c.last().type, "welcome");
});

test("切れても 60 秒以内に戻れば、相手には何も知らせない", async () => {
  const env = setup();
  const room = await newRoom();
  const [a, b] = [await enter(env, room), await enter(env, room)];
  const count = a.got.length;
  b.close();
  env.clock.now += 19_000;
  env.hub.sweep();
  const again = await enter(env, room, b.me);
  assert.equal(again.last().type, "welcome");
  assert.equal(a.got.length, count);
  // 戻らなければ、退出として知らせる。
  again.close();
  for (let i = 0; i < 6; i++) {
    env.clock.now += 10_000;
    await a.send({ type: "alive" });
    env.hub.sweep();
  }
  assert.deepEqual(a.last(), { type: "member-leave", nodeId: b.me.nodeId });
});

test("同じノードの新しい接続は、古い接続に置き換わる", async () => {
  const env = setup();
  const room = await newRoom();
  const a = await enter(env, room);
  const b = await enter(env, room, a.me);
  assert.equal(reason(a.last()), "replaced");
  assert.ok(a.state.closed);
  env.clock.now += 50_000;
  await b.send({ type: "alive" });
  env.clock.now += 50_000;
  env.hub.sweep();
  assert.ok(!b.state.closed);
  assert.equal(env.hub.roomCount, 1);
});

test("参加しない接続と、応答のない接続を切る", async () => {
  const env = setup();
  const idle = env.connect();
  const a = await enter(env, await newRoom());
  env.clock.now += 10_000;
  env.hub.sweep();
  assert.ok(idle.state.closed && !a.state.closed);
  env.clock.now += 10_000;
  env.hub.sweep();
  assert.equal(a.last().type, "alive");
  env.clock.now += 40_000;
  env.hub.sweep();
  assert.ok(a.state.closed);
});

test("人数が増えると、少ない相手だけを割り当て、減れば全員に戻す", async () => {
  const env = setup({ directMembers: 4 });
  const room = await newRoom();
  const nodes: Awaited<ReturnType<typeof enter>>[] = [];
  for (let i = 0; i < 4; i++) nodes.push(await enter(env, room));
  assert.ok(nodes.every((n) => !n.types().includes("topology")));
  for (let i = 0; i < 12; i++) nodes.push(await enter(env, room));
  const assigned = (n: (typeof nodes)[number]) => {
    const m = n.got.findLast((g) => g.type === "topology" || g.type === "welcome")!;
    return m.type === "welcome" ? m.topology : (m as Extract<ServerMessage, { type: "topology" }>);
  };
  for (const n of nodes) {
    const { all, peers, forward } = assigned(n);
    assert.ok(!all && forward && peers.length >= 2 && peers.length <= 6);
    for (const id of peers) assert.ok(assigned(nodes.find((o) => o.me.nodeId === id)!).peers.includes(n.me.nodeId));
  }
  // 割り当ては、相手の参加の知らせより後に届く。
  for (const n of nodes) {
    const known = new Set<string>();
    for (const m of n.got) {
      if (m.type === "welcome") for (const x of m.members) known.add(x.nodeId);
      if (m.type === "member-join") known.add(m.member.nodeId);
      const peers = m.type === "welcome" ? m.topology.peers : m.type === "topology" ? m.peers : [];
      assert.ok(peers.every((id) => known.has(id)));
    }
  }
  // 戻った人には、今の割り当てを伝える。
  nodes[5]!.close();
  const again = await enter(env, room, nodes[5]!.me);
  assert.deepEqual(assigned(again).peers, assigned(nodes[5]!).peers);
  for (const n of nodes.slice(6)) await n.send({ type: "leave" });
  for (const n of nodes.slice(0, 4)) await n.send({ type: "leave" });
  assert.equal(assigned(again).all, true);
});

test("発言の枠：早い順に 4 人、空けば次の人、待つ人がいれば 5 分で交代する", async () => {
  const env = setup({ directMembers: 4 });
  const room = await newRoom();
  const nodes: Awaited<ReturnType<typeof enter>>[] = [];
  for (let i = 0; i < 4; i++) nodes.push(await enter(env, room));
  const ids = () => nodes.map((n) => n.me.nodeId);
  const list = (n = nodes[0]!) => {
    const m = n.got.findLast((g) => g.type === "speakers");
    return m?.type === "speakers" ? [m.speakers, m.waiting].map((l) => l.map((id) => ids().indexOf(id))) : undefined;
  };
  // 全員直接の間は知らせない。順番は、切り替わったときに使う。
  for (const i of [2, 0]) await nodes[i]!.send({ type: "mic-request" });
  assert.equal(list(), undefined);
  for (let i = 4; i < 8; i++) nodes.push(await enter(env, room));
  for (const n of nodes) assert.deepEqual(list(n), [[2, 0], []]);
  for (const i of [5, 6, 7, 1]) await nodes[i]!.send({ type: "mic-request" });
  assert.deepEqual(list(), [[2, 0, 5, 6], [7, 1]]);
  await nodes[0]!.send({ type: "mic-release" });
  assert.deepEqual(list(), [[2, 5, 6, 7], [1]]);
  nodes[5]!.close(); // 切れたら、すぐに空ける。
  assert.deepEqual(list(), [[2, 6, 7, 1], []]);
  const minutes = async (n: number) => {
    for (let i = 0; i < n * 3; i++) {
      env.clock.now += 20_000;
      for (const node of nodes) await node.send({ type: "alive" });
      env.hub.sweep();
    }
  };
  await minutes(7);
  assert.deepEqual(list(), [[2, 6, 7, 1], []], "待つ人がいなければ、話し続けられる");
  await nodes[3]!.send({ type: "mic-request" });
  env.hub.sweep();
  assert.deepEqual(list(), [[6, 7, 1, 3], []]);
  await nodes[6]!.send({ type: "leave" });
  assert.deepEqual(list(), [[7, 1, 3], []]);
});

test("次へ渡さない人ばかりのルームは、直接繋がれる人数までにする", async () => {
  const env = setup({ directMembers: 4 });
  const room = await newRoom();
  const phone = async () => {
    const me = await createIdentity();
    const c = env.connect();
    await c.send(await joinMessage(c.challenge(), room, me, { forward: false }));
    return c;
  };
  for (let i = 0; i < 4; i++) assert.equal(reason((await phone()).last()), "welcome");
  assert.equal(reason((await phone()).last()), "room-full");
});

test("人数・接続数・参加回数・メッセージ数の上限を守る", async () => {
  const room = await newRoom();
  const small = setup({ roomMembers: 2 });
  const a = await enter(small, room);
  await enter(small, room);
  assert.equal(reason((await enter(small, room)).last()), "room-full");
  a.close();
  assert.equal((await enter(small, room, a.me)).last().type, "welcome", "満員でも、戻る人は入れる");

  const nodes = setup({ nodes: 1 });
  await enter(nodes, room);
  assert.equal(reason((await enter(nodes, await newRoom())).last()), "room-full");

  const ip = setup({ perIp: { connections: 2, joinsPerMinute: 1 } });
  await enter(ip, room, undefined, "10.0.0.1");
  assert.equal(reason((await enter(ip, room, undefined, "10.0.0.1")).last()), "rate-limited");
  assert.equal((await enter(ip, room, undefined, "10.0.0.2")).last().type, "welcome");
  ip.connect("10.0.0.1");
  assert.equal(reason(ip.connect("10.0.0.1").last()), "rate-limited");

  const flood = await enter(setup(), room);
  for (let i = 0; i < 500; i++) await flood.send({ type: "alive" });
  assert.equal(reason(flood.last()), "rate-limited");
});
