import assert from "node:assert/strict";
import { BlockList } from "node:net";
import { test } from "node:test";
import { fromBase64Url, toBase64Url } from "../../src/protocol/bytes.ts";
import { createIdentity } from "../../src/protocol/identity.ts";
import type { Identity } from "../../src/protocol/identity.ts";
import { JOIN_LABEL, joinParts } from "../../src/protocol/messages.ts";
import type { ServerMessage } from "../../src/protocol/messages.ts";
import { createRoomKey, openPrivateRoom, publicRoomId } from "../../src/protocol/room.ts";
import type { PrivateRoom } from "../../src/protocol/room.ts";
import { Hub, PUBLIC_ROOM_LIMITS } from "../../src/supernode/hub.ts";
import type { HubLimits } from "../../src/supernode/hub.ts";

const SERVER = "ws://localhost:8787/";

function setup(limits: Partial<HubLimits> = {}) {
  const clock = { now: 1_000_000 };
  const revoked: string[] = [];
  const lines: string[] = [];
  const hub = new Hub({
    turn: { issue: (r, n) => ({ username: `${r}:${n}`, password: "p", rate: 500_000 }), revoke: (_r, n) => void revoked.push(n) },
    turnUrls: ["turn:127.0.0.1:3478"],
    servers: [SERVER],
    limits: { perIp: null, ...limits },
    now: () => clock.now,
    log: (line) => void lines.push(line),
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
  return { hub, clock, revoked, lines, connect };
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
  assert.ok(await room.verifyMember(b.me.publicKey, fromBase64Url(joined.member.proof!)!));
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

async function enterPublic(env: Env, name: string, { ip, list, me }: { ip?: string; list?: string; me?: Identity } = {}) {
  const identity = me ?? (await createIdentity());
  const roomId = await publicRoomId(name);
  const c = env.connect(ip);
  await c.send({
    type: "join", version: 1, roomId, publicKey: toBase64Url(identity.publicKey), server: SERVER,
    signature: toBase64Url(await identity.sign(JOIN_LABEL, ...joinParts(c.challenge(), roomId, SERVER))),
    public: list === undefined ? {} : { list },
  });
  return { ...c, me: identity, roomId };
}

async function list(env: Env) {
  const c = env.connect("10.9.9.9");
  await c.send({ type: "list" });
  const m = c.last();
  assert.ok(m.type === "list");
  c.close();
  return m;
}

test("いつもあるルームは、誰もいなくても一覧の先頭に出て、作成者がおらず、private room に番号を取られない", async () => {
  const standing = { id: await publicRoomId("みんなの広場"), name: "みんなの広場" };
  const env = setup({ publicRooms: { ...PUBLIC_ROOM_LIMITS, standing } });
  const rooms = async () => (await list(env)).rooms.map((r) => `${r.name} ${r.members}`);
  assert.deepEqual(await rooms(), ["みんなの広場 0"]);
  await enterPublic(env, "人気", { list: "人気" });
  assert.deepEqual(await rooms(), ["みんなの広場 0", "人気 1"]);

  const squat = env.connect();
  await squat.send(await joinMessage(squat.challenge(), { ...(await newRoom()), roomId: standing.id }, await createIdentity()));
  assert.equal(reason(squat.last()), "denied");

  const a = await enterPublic(env, standing.name, { list: standing.name });
  const b = await enterPublic(env, standing.name);
  for (const c of [a, b]) {
    const welcome = c.got.find((m) => m.type === "welcome") as { listed?: boolean; owner?: string };
    assert.deepEqual([welcome.listed, welcome.owner], [true, undefined]);
  }
  await a.send({ type: "kick", nodeId: b.me.nodeId });
  assert.equal(b.state.closed, false, "人を退出させた");
  assert.deepEqual(await rooms(), ["みんなの広場 2", "人気 1"]);
  await a.send({ type: "leave" });
  assert.ok(!b.types().includes("owner"), "残った人が作成者になった");
  await b.send({ type: "leave" });
  assert.deepEqual(await rooms(), ["みんなの広場 0", "人気 1"], "空になったら消えた");

  const rules = { closedRooms: new Set<string>(), hiddenRooms: new Set<string>(), deniedIps: new BlockList(), unlimitedIps: new BlockList() };
  for (const key of ["closedRooms", "hiddenRooms"] as const) {
    env.hub.moderate({ ...rules, [key]: new Set([standing.id]) });
    assert.deepEqual(await rooms(), ["人気 1"], `${key} が効かない`);
  }
});

test("public room は、許した場合だけ使え、作った人が載せたものだけが、人数の多い順に一覧に出る", async () => {
  const off = setup();
  assert.equal(reason((await enterPublic(off, "広場")).last()), "public-off");
  assert.deepEqual(await list(off), { type: "list", open: false, rooms: [] });

  const env = setup({ publicRooms: PUBLIC_ROOM_LIMITS });
  await enter(env, await newRoom());
  const first = await enterPublic(env, "広場", { list: "広場" });
  assert.equal((first.last() as { listed?: boolean }).listed, true);
  await enterPublic(env, "隠れ家");
  assert.equal(((await enterPublic(env, "隠れ家", { list: "隠れ家" })).last() as { listed?: boolean }).listed, false, "後から来た人が載せた");
  await enterPublic(env, "人気", { list: "人気" });
  const guest = await enterPublic(env, "人気");
  assert.equal(guest.last().type, "welcome");
  assert.deepEqual(await list(env), { type: "list", open: true, rooms: [{ name: "人気", members: 2 }, { name: "広場", members: 1 }] });
  await first.send({ type: "leave" });
  assert.deepEqual((await list(env)).rooms.map((r) => r.name), ["人気"], "空になっても残った");

  // 名前と中身の食い違い、使えない名前、private room との取り違え。
  assert.equal(reason((await enterPublic(env, "A", { list: "B" })).last()), "bad-request");
  assert.equal(reason((await enterPublic(env, "A", { list: "\u202eA" })).last()), "bad-request");
  const room = await newRoom();
  await enter(env, room);
  const me = await createIdentity();
  const c = env.connect();
  await c.send(await joinMessage(c.challenge(), room, me, { admission: undefined, proof: undefined, public: {} }));
  assert.equal(reason(c.last()), "denied", "鍵のない人が private room に入った");
  const both = env.connect();
  await both.send(await joinMessage(both.challenge(), room, me, { public: {} }));
  assert.equal(reason(both.last()), "bad-request");
});

test("public room には、人数・接続・参加の回数・一覧に載せる数の、厳しい上限がある", async () => {
  const perIp = { connections: 100, joinsPerMinute: 100 };
  const env = setup({ perIp, publicRooms: { ...PUBLIC_ROOM_LIMITS, roomMembers: 2, perIp: { connections: 4, joinsPerMinute: 6, listed: 1 } } });
  await enterPublic(env, "A", { ip: "1", list: "A" });
  assert.equal(((await enterPublic(env, "B", { ip: "1", list: "B" })).last() as { listed?: boolean }).listed, false);
  assert.equal((await enterPublic(env, "A", { ip: "1" })).last().type, "welcome");
  assert.equal(reason((await enterPublic(env, "A", { ip: "2" })).last()), "room-full");
  assert.equal((await enterPublic(env, "C", { ip: "1" })).last().type, "welcome");
  assert.equal(reason((await enterPublic(env, "D", { ip: "1" })).last()), "rate-limited", "接続の数");
  assert.equal((await enter(env, await newRoom(), undefined, "1")).last().type, "welcome", "private room まで断った");
  await enterPublic(env, "D", { ip: "1" });
  assert.equal(reason((await enterPublic(env, "D", { ip: "1" })).last()), "rate-limited", "参加の回数");
  assert.deepEqual((await list(env)).rooms.map((r) => r.name), ["A"]);
});

test("参加・離脱・断った理由を、ルームや人を特定できない形で記録する", async () => {
  const env = setup({ perIp: { connections: 100, joinsPerMinute: 100 }, publicRooms: { ...PUBLIC_ROOM_LIMITS, perIp: { connections: 1, joinsPerMinute: 9, listed: 1 } } });
  const a = await enterPublic(env, "秘密の名前", { ip: "203.0.113.45" });
  await enterPublic(env, "別の名前", { ip: "203.0.113.45" });
  env.clock.now += 5000;
  a.close();
  env.clock.now += 60_000;
  env.hub.sweep();
  const b = await enter(env, await newRoom(), undefined, "2001:db8:1:2::3");
  await b.send({ type: "leave" });
  await list(env);
  assert.deepEqual(env.lines, [
    "join c1 room=1 public members=1 ip=203.0.113.x",
    "refuse c2 rate-limited public-connections=1/1 public ip=203.0.113.x",
    "close c1 lost room=1 public members=1 after=5s ip=203.0.113.x",
    "expire room=1 public members=0 ip=203.0.113.x",
    "join c3 room=2 private members=1 ip=2001:db8:1::x",
    "close c3 leave room=2 private members=0 after=0s ip=2001:db8:1::x",
  ]);
  for (let i = 0; i < 1000; i++) await env.connect().send("壊れたもの");
  assert.ok(env.lines.length < 600, "大量の接続で、記録が増え続ける");
  env.clock.now += 600_000;
  env.hub.sweep();
  assert.match(env.lines.at(-2)!, /^skipped lines=\d+$/);
  assert.match(env.lines.at(-1)!, /^count connections=\d+ rooms=0 nodes=0$/);
});

test("運用者が指定した IP には、IP ごとの上限だけを当てはめない", async () => {
  const perIp = { connections: 2, joinsPerMinute: 2 };
  const env = setup({ perIp, publicRooms: { ...PUBLIC_ROOM_LIMITS, roomMembers: 5, perIp: { connections: 1, joinsPerMinute: 1, listed: 1 } } });
  const rules = { closedRooms: new Set<string>(), hiddenRooms: new Set<string>(), deniedIps: new BlockList(), unlimitedIps: new BlockList() };
  rules.unlimitedIps.addSubnet("10.1.0.0", 16, "ipv4");
  rules.unlimitedIps.addSubnet("2001:db8::", 32, "ipv6");
  env.hub.moderate(rules);
  for (const ip of ["10.1.2.3", "2001:db8:1:2::3"]) {
    for (const name of ["A", "B", "C"]) assert.equal(((await enterPublic(env, name + ip, { ip, list: name + ip })).last() as { listed?: boolean }).listed, true);
  }
  await enterPublic(env, "D", { ip: "10.2.0.1" });
  assert.equal(reason((await enterPublic(env, "D", { ip: "10.2.0.1" })).last()), "rate-limited", "範囲の外");
  for (let i = 0; i < 4; i++) await enterPublic(env, "D", { ip: "10.1.2.3" });
  assert.equal(reason((await enterPublic(env, "D", { ip: "10.1.2.3" })).last()), "room-full", "人数の上限まで外れた");
  env.hub.moderate({ ...rules, unlimitedIps: new BlockList() });
  assert.equal(reason(env.connect("10.1.2.3").last()), "rate-limited", "設定から消しても効いている");
  rules.deniedIps.addAddress("10.1.2.3");
  env.hub.moderate(rules);
  assert.equal(reason(env.connect("10.1.2.3").last()), "banned", "拒否より優先された");
});

const PER_IP = { connections: 100, joinsPerMinute: 100 };
const ownerOf = (c: { got: ServerMessage[] }) =>
  c.got.reduce<string | undefined>((o, m) => (m.type === "welcome" ? m.owner : m.type === "owner" ? m.nodeId : o), undefined);

test("public room の作成者だけが退出させられ、同じ IP からは 1 時間入れない", async () => {
  const env = setup({ perIp: PER_IP, publicRooms: PUBLIC_ROOM_LIMITS });
  const owner = await enterPublic(env, "A", { ip: "10.0.0.1" });
  const bad = await enterPublic(env, "A", { ip: "10.0.0.2" });
  const away = await enterPublic(env, "A", { ip: "10.0.0.3" });
  assert.equal(ownerOf(bad), owner.me.nodeId);

  await bad.send({ type: "kick", nodeId: owner.me.nodeId });
  await owner.send({ type: "kick", nodeId: owner.me.nodeId });
  assert.equal(owner.state.closed || bad.state.closed, false, "作成者でない人の要求か、自分への要求が効いた");

  away.close();
  await owner.send({ type: "kick", nodeId: bad.me.nodeId });
  assert.equal(reason(bad.last()), "banned");
  assert.ok(bad.state.closed);
  assert.deepEqual(owner.last(), { type: "member-leave", nodeId: bad.me.nodeId });
  assert.ok(env.revoked.includes(bad.me.nodeId), "中継を切っていない");
  const back = await enterPublic(env, "A", { ip: "10.0.0.3", me: away.me });
  assert.ok(back.got.some((m) => m.type === "member-leave" && m.nodeId === bad.me.nodeId), "切れていた人に伝わらない");

  assert.equal(reason((await enterPublic(env, "A", { ip: "10.0.0.2" })).last()), "banned", "別の鍵で入り直せた");
  assert.equal((await enterPublic(env, "B", { ip: "10.0.0.2" })).last().type, "welcome", "別のルームまで断った");
  await owner.send({ type: "leave" });
  await back.send({ type: "leave" });
  assert.equal(reason((await enterPublic(env, "A", { ip: "10.0.0.2" })).last()), "banned", "空になったら入れた");
  env.clock.now += 61 * 60_000;
  env.hub.sweep();
  assert.equal((await enterPublic(env, "A", { ip: "10.0.0.2" })).last().type, "welcome", "期限が過ぎても入れない");
});

test("作成者が抜けると、指名された人か、一番長くいる人が引き継ぐ。private room に作成者はいない", async () => {
  const env = setup({ publicRooms: PUBLIC_ROOM_LIMITS });
  const [a, b, c, d] = [await enterPublic(env, "A"), await enterPublic(env, "A"), await enterPublic(env, "A"), await enterPublic(env, "A")];
  await b.send({ type: "owner", nodeId: b.me.nodeId });
  await b.send({ type: "owner", nodeId: d.me.nodeId });
  await a.send({ type: "owner", nodeId: c.me.nodeId });
  await a.send({ type: "leave" });
  for (const x of [b, c, d]) assert.equal(ownerOf(x), c.me.nodeId, "指名された人にならない");

  // 切れただけでは替わらず、去ったとみなされたら替わる。
  c.close();
  assert.equal(ownerOf(b), c.me.nodeId);
  env.clock.now += 59_000;
  await b.send({ type: "alive" });
  await d.send({ type: "alive" });
  env.clock.now += 2000;
  env.hub.sweep();
  assert.equal(ownerOf(d), b.me.nodeId, "一番長くいる人にならない");
  await b.send({ type: "kick", nodeId: d.me.nodeId });
  assert.equal(reason(d.last()), "banned", "引き継いだ人が退出させられない");

  const room = await newRoom();
  const x = await enter(env, room);
  const y = await enter(env, room);
  assert.equal(ownerOf(x), undefined);
  await x.send({ type: "kick", nodeId: y.me.nodeId });
  assert.equal(y.state.closed, false, "private room で退出させられた");
});

test("運用者が、動かしたままルームを閉鎖し、一覧から外し、IP を拒否できる", async () => {
  const env = setup({ perIp: PER_IP, publicRooms: PUBLIC_ROOM_LIMITS });
  const a = await enterPublic(env, "A", { ip: "10.0.0.1", list: "A" });
  const b = await enterPublic(env, "B", { ip: "10.0.0.2", list: "B" });
  const c = await enterPublic(env, "C", { ip: "10.0.1.1", list: "C" });
  const secret = await enter(env, await newRoom(), undefined, "10.0.1.2");
  const v6 = env.connect("2001:db8::5");
  const deniedIps = new BlockList();
  deniedIps.addSubnet("10.0.1.0", 24, "ipv4");
  deniedIps.addSubnet("2001:db8::", 32, "ipv6");
  env.hub.moderate({ closedRooms: new Set([a.roomId]), hiddenRooms: new Set([b.roomId]), deniedIps, unlimitedIps: new BlockList() });
  assert.equal(reason(a.last()), "closed");
  assert.equal(b.state.closed, false);
  for (const x of [c, secret, v6]) assert.equal(reason(x.last()), "banned");
  assert.equal(reason(env.connect("10.0.1.9").last()), "banned");
  assert.equal(reason((await enterPublic(env, "A", { ip: "10.0.0.5" })).last()), "closed");
  assert.deepEqual((await list(env)).rooms, []);
  assert.equal(env.hub.roomCount, 1);

  env.hub.moderate({ closedRooms: new Set(), hiddenRooms: new Set(), deniedIps: new BlockList(), unlimitedIps: new BlockList() });
  assert.deepEqual((await list(env)).rooms.map((r) => r.name), ["B"]);
  assert.equal((await enterPublic(env, "A", { ip: "10.0.1.1" })).last().type, "welcome");
});

test("時刻を尋ねると、スーパーノードの時刻を返す。入る前には答えない", async () => {
  const env = setup();
  const room = await openPrivateRoom(createRoomKey());
  const a = await enter(env, room);
  const welcome = a.got.find((m) => m.type === "welcome")!;
  assert.equal(welcome.type === "welcome" && welcome.now, 1_000_000);
  env.clock.now += 1234;
  await a.send({ type: "clock" });
  assert.deepEqual(a.last(), { type: "clock", now: 1_001_234 });
  const b = env.connect();
  await b.send({ type: "clock" });
  assert.equal(reason(b.last()), "bad-request");
});
