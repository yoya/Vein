// ブラウザの中で動く試験。1 つのページの中で、必要な数のノードを動かす。

import { Mesh } from "/src/client/mesh.ts";
import { fromBase64Url } from "/src/protocol/bytes.ts";
import { createRoom, describeInvite, joinRoom } from "/src/client/index.ts";
import { createIdentity, readPeer } from "/src/protocol/identity.ts";
import { createRoomKey, openPrivateRoom } from "/src/protocol/room.ts";

const config = await (await fetch("/config")).json();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const control = (name) => fetch(`/control/${name}`, { method: "POST" });

function check(value, what) {
  if (!value) throw new Error(what);
}

async function until(what, condition, ms = 15000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`${ms / 1000} 秒以内に起きない: ${what}`);
    await sleep(20);
  }
}

const connections = [];
/** 中継の利用者名から、ノードの公開鍵を引く。どの接続がどのノードのものかを知るため。 */
const owners = new Map();
const Native = RTCPeerConnection;
globalThis.RTCPeerConnection = class extends Native {
  constructor(config) {
    super(config);
    this.owner = owners.get(config.iceServers[0].username);
    connections.push(this);
  }
};

const NativeSocket = WebSocket;
globalThis.WebSocket = class extends NativeSocket {
  constructor(url) {
    super(url);
    this.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      if (message.type === "welcome") owners.set(message.turn.username, this.publicKey);
    });
  }
  send(text) {
    const message = JSON.parse(text);
    if (message.type === "join") this.publicKey = message.publicKey;
    super.send(text);
  }
};

const all = [];
async function join(supernode, roomKey, options = {}) {
  const log = [];
  const data = [];
  const mesh = await Mesh.join({
    supernode, identity: await createIdentity(), room: await openPrivateRoom(roomKey), ...options,
    onMemberJoin: (peer) => log.push(`join ${peer.nodeId}`),
    onMemberLeave: (id) => log.push(`leave ${id}`),
    onLinkOpen: (id) => log.push(`open ${id}`),
    onLinkLost: (id) => log.push(`lost ${id}`),
    onReconnecting: () => log.push("reconnecting"),
    onReconnected: () => log.push("reconnected"),
    onSecurityError: (detail) => log.push(`security ${detail}`),
    onClosed: (reason) => log.push(`closed ${reason}`),
    onData: (from, channel, value) => data.push({ from, channel, value }),
  });
  all.push(mesh);
  const count = (prefix) => log.filter((l) => l.startsWith(prefix)).length;
  return { mesh, log, data, count, id: mesh.nodeId };
}

const joinMany = (n, supernode, options) => {
  const key = createRoomKey();
  return Promise.all(Array.from({ length: n }, () => join(supernode, key, options)));
};
const connected = (nodes) =>
  until(`${nodes.length} ノードが全員と繋がる`, () =>
    nodes.every((a) => nodes.every((b) => a === b || a.mesh.isOpen(b.id))));

/** 全員が全員に、4 つの通り道のすべてで送り、送り手どおりに届くことを確かめる。 */
async function exchange(nodes) {
  for (const node of nodes) node.data.length = 0;
  for (const a of nodes) {
    for (const b of nodes) {
      if (a === b) continue;
      check(a.mesh.send(b.id, "ctl", `c${a.id}`), "ctl を送れない");
      check(a.mesh.send(b.id, "msg", `m${a.id}`), "msg を送れない");
      check(a.mesh.send(b.id, "bulk", new Uint8Array(16384).fill(7)), "bulk を送れない");
      check(a.mesh.send(b.id, "rt", `r${a.id}`), "rt を送れない");
    }
  }
  const expected = (nodes.length - 1) * 4;
  await until("全員に届く", () => nodes.every((n) => n.data.length >= expected));
  for (const node of nodes) {
    check(node.data.length === expected, "余分に届いた");
    for (const { from, channel, value } of node.data) {
      if (channel === "bulk") check(value.byteLength === 16384 && new Uint8Array(value)[9] === 7, "bulk の中身が違う");
      else check(value === channel[0] + from, "送り手が違う");
    }
  }
}

/** ブラウザをまたぐルーム。WebKit は 1 人、残りは Chrome。実際の使い方と同じく、WebKit は 1 ページに 1 ノード。 */
async function cross(total, key, options) {
  if (!config.both) return "ブラウザが 1 種類なので省略";
  const mine = config.engine === "webkit" ? 1 : total - 1;
  const nodes = await Promise.all(Array.from({ length: mine }, () => join(config.main, fromBase64Url(key), options)));
  const others = (n) => n.mesh.members.filter((id) => n.mesh.isOpen(id));
  await until(`${total} ノードが全員と繋がる`, () => nodes.every((n) => others(n).length === total - 1), 25000);
  for (const n of nodes) for (const id of others(n)) n.mesh.send(id, "msg", n.id);
  await until("全員から届く", () => nodes.every((n) => n.data.length === total - 1));
  check(nodes.every((n) => n.data.every((d) => d.value === d.from)), "送り手が違う");
  const path = await nodes[0].mesh.path(nodes[0].mesh.members.at(-1));
  check(!options.relayOnly || path === "relay - relay", `経路が違う: ${path}`);
  await sleep(1500); // 送ったものが相手に届く前に、閉じてしまわないように。
  check(nodes.every((n) => n.count("security") === 0), "誤ってすり替えと判断した");
  return path;
}

const TYPES = {
  "org.example.point": { version: 2, check: (d) => typeof d?.x === "number" },
  "org.example.bytes": { version: 1, check: (d) => d instanceof Uint8Array },
};

/** アプリ向けの API で、同じルームに入る。 */
async function openRooms(names, types = TYPES, more = {}) {
  const rooms = [];
  let invite;
  for (const name of names) {
    const options = { profile: { name, app: "org.example.test" }, types, ...more };
    if (invite) rooms.push(await joinRoom(`https://example.org/app/${invite}`, options));
    else {
      const created = await createRoom({ supernode: config.main, ...options });
      invite = created.invite;
      rooms.push(created.room);
    }
    const room = rooms.at(-1);
    room.log = [];
    for (const e of ["member-join", "member-leave", "message", "value", "unknown", "gap", "security-error"]) {
      room.on(e, (value) => room.log.push({ e, value }));
    }
    room.got = (e) => room.log.filter((l) => l.e === e).map((l) => l.value);
    all.push(room);
  }
  await until("全員の名前が分かる", () => rooms.every((r) => r.members.length === names.length - 1));
  return { rooms, invite };
}
const codeOf = (promise) => promise.then(() => "成功", (e) => e.code);

/** 圧縮や偶然の一致が起きないデータ。 */
function noise(size) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
  return bytes;
}
const digest = async (blob) => new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())).join();
const path = async (room) => (await room.stats()).map((s) => s.path).join();

const tests = {
  async "ファイル：5 MB が全員に届き、進み具合が分かり、文字は待たされない"() {
    const { rooms: [a, b, c] } = await openRooms(["A", "B", "C"]);
    const files = [];
    for (const r of [b, c]) r.on("file", (f) => files.push(f));
    const original = new File([noise(5_000_000)], "写真.png", { type: "image/png" });
    const progress = new Map();
    const started = performance.now();
    await a.sendFile(original, { onProgress: ({ nodeId, ratio }) => progress.set(nodeId, ratio) });
    await until("知らせが届く", () => files.length === 2);
    const [f] = files;
    check(f.name === "写真.png" && f.size === 5_000_000 && f.isImage && !f.direct && f.from.name === "A", "知らせの中身が違う");
    const seen = [];
    const blobs = Promise.all(files.map((x) => x.blob({ onProgress: (r) => seen.push(r) })));
    const asked = performance.now();
    await a.send("vein.text", { text: "割り込み" });
    await until("文字が届く", () => b.got("message").length === 1 && c.got("message").length === 1);
    const text = performance.now() - asked;
    for (const blob of await blobs) {
      check(blob.type === "image/png" && (await digest(blob)) === (await digest(original)), "中身が違う");
    }
    check(text < 500, `文字に ${text.toFixed(0)}ms かかった`);
    check(seen.at(-1) === 1 && seen.length === 40, "受信の進み具合が違う");
    await until("送信の進み具合が分かる", () => progress.get(b.nodeId) === 1 && progress.get(c.nodeId) === 1);
    return `${((performance.now() - started) / 1000).toFixed(1)} 秒、文字は ${text.toFixed(0)}ms`;
  },

  async "ファイル：送った人が去っても、ほかの人が持っていれば届く。誰も持たなければ失敗が分かる"() {
    const { rooms: [a, b, c] } = await openRooms(["A", "B", "C"]);
    const [forB, forC] = [[], []];
    b.on("file", (f) => forB.push(f));
    c.on("file", (f) => forC.push(f));
    const page = new File(["<script>1</script>"], "a.html", { type: "text/html" });
    const kept = new File([noise(600_000)], "kept.bin");
    await a.sendFile(page);
    await a.sendFile(kept);
    await a.sendFile(new File([noise(600_000)], "lost.bin"));
    await a.sendFile(new File([noise(10)], "secret.bin"), { to: b.nodeId });
    await until("知らせが届く", () => forB.length === 4 && forC.length === 3);
    check(forB[3].direct && forC.every((f) => f.name !== "secret.bin"), "1 人宛てが、ほかの人に届いた");
    const html = await forB[0].blob();
    check(html.type === "application/octet-stream" && !forB[0].isImage && forB[0].mime === "text/html", "HTML として開ける");
    await forB[1].blob();
    a.leave();
    await until("退出が伝わる", () => c.members.length === 1);
    check((await digest(await forC[1].blob())) === (await digest(kept)), "中身が違う");
    check((await codeOf(forC[2].blob())) === "file-lost", "失敗が分からない");
    check((await codeOf(b.sendFile(new File([new Uint8Array(21 * 1024 * 1024)], "x")))) === "too-large", "大きすぎても送れた");
    check((await codeOf(b.sendFile(new File([], "x")))) === "invalid-data", "空でも送れた");
    check((await codeOf(b.sendFile(new Blob(["x"])))) === "invalid-data", "名前がなくても送れた");
  },

  async "ファイル：中継だけでも届き、その間も最新の値と文字が失われない"() {
    const { rooms: [a, b] } = await openRooms(["A", "B"], TYPES, { relayOnly: true });
    check((await path(a)) === "relay - relay", "中継を通っていない");
    const files = [];
    b.on("file", (f) => files.push(f));
    const original = new File([noise(1_500_000)], "x.bin");
    await a.sendFile(original);
    await until("知らせが届く", () => files.length === 1);
    const started = performance.now();
    let sent = 0;
    const timer = setInterval(() => a.publish("org.example.point", { x: ++sent }), 100);
    const blob = await files[0].blob();
    clearInterval(timer);
    const seconds = (performance.now() - started) / 1000;
    check((await digest(blob)) === (await digest(original)), "中身が違う");
    await sleep(300);
    // 上限（毎秒 500 KB）の 6 割で送る。最初の 300 KB は、すぐに送れる。
    check(seconds > (1_500_000 - 300_000) / 300_000 - 0.2, `中継の上限に近づきすぎた（${seconds.toFixed(1)} 秒）`);
    const received = b.got("value").length;
    check(received >= sent * 0.95, `最新の値が ${sent} 回中 ${received} 回しか届かない`);
    return `${seconds.toFixed(1)} 秒、最新の値は ${sent} 回中 ${received} 回`;
  },

  async "API：招待で入り、名前が分かり、文字・JSON・バイナリ・1 人宛て・最新の値が届く"() {
    const { rooms: [a, b, c], invite } = await openRooms(["Alice", "ボブ", "Carol"]);
    check(describeInvite(invite).kind === "private" && !describeInvite(invite).exposesIpToStrangers, "招待の説明が違う");
    check(b.members.map((m) => m.name).sort().join() === "Alice,Carol", "名前が違う");
    check(b.members[0].types.includes("org.example.point"), "扱える種類が分からない");
    await a.send("vein.text", { text: "こんにちは" });
    await a.send("org.example.point", { x: 1 });
    await a.send("org.example.bytes", new Uint8Array([1, 2, 3]));
    await a.send("vein.text", { text: "あなただけに" }, { to: b.nodeId });
    check(b.got("message").some((m) => m.direct), "受け取りを待つ前に終わった");
    a.publish("org.example.point", { x: 9 });
    await until("届く", () => c.got("message").length >= 3 && c.got("value").length === 1 && b.got("message").length === 4);
    await sleep(300);
    check(c.got("message").length === 3, "1 人宛てが、ほかの人に届いた");
    const [t, p, d] = c.got("message");
    check(t.from.name === "Alice" && t.data.text === "こんにちは" && !t.direct, "文字が違う");
    check(p.data.x === 1 && p.version === 2, "JSON が違う");
    check(d.data instanceof Uint8Array && d.data.join() === "1,2,3", "バイナリが違う");
    c.block(a.nodeId);
    await a.send("vein.text", { text: "見えない" });
    await until("ほかの人には届く", () => b.got("message").length === 5);
    check(c.got("message").length === 3, "ブロックした人から届いた");
    a.leave();
    await until("退出が伝わる", () => b.got("member-leave").length === 1);
    check(b.got("member-leave")[0].name === "Alice", "退出した人が違う");
  },

  async "API：知らない種類は知らせるだけ、誤りは理由の分かる例外になる"() {
    const { rooms: [a] , invite } = await openRooms(["A"]);
    const b = await joinRoom(invite, { profile: { name: "B", app: "org.example.other" } });
    all.push(b);
    const unknown = [];
    b.on("unknown", (u) => unknown.push(u));
    await until("相手が分かる", () => a.members.length === 1);
    await a.send("org.example.point", { x: 1 });
    await until("知らない種類が分かる", () => unknown.length === 1);
    check(unknown[0].type === "org.example.point" && unknown[0].version === 2, "種類が違う");
    const codes = [
      await codeOf(a.send("org.example.nope", 1)),
      await codeOf(a.send("org.example.point", { x: "1" })),
      await codeOf(a.send("vein.text", { text: "" })),
      await codeOf(a.send("vein.text", { text: "あ".repeat(3000) })),
      await codeOf(a.send("org.example.bytes", new Uint8Array(17000))),
      await codeOf(a.send("vein.text", { text: "x" }, { to: "AAAAAAAAAAAAAAAAAAAAAA" })),
      await codeOf(joinRoom("#vein=x", { profile: { name: "x", app: "x" } })),
      await codeOf(joinRoom(invite, { profile: { name: "a\nb", app: "x" } })),
      await codeOf(createRoom({ supernode: config.main, kind: "public", profile: { name: "x", app: "x" } })),
    ];
    a.leave();
    codes.push(await codeOf(a.send("vein.text", { text: "x" })));
    const expected = "invalid-data,invalid-data,invalid-data,invalid-data,too-large,not-member,invalid-invite,invalid-data,not-supported,left";
    check(codes.join() === expected, `理由が違う: ${codes}`);
  },

  async "API：大量に送っても、途中で接続が切れても、欠けず順番どおりに届く"() {
    const { rooms: [a, b] } = await openRooms(["A", "B"]);
    const body = new Uint8Array(10_000);
    const count = 400; // 約 4 MB。送信待ちの上限を超える。
    const sending = (async () => {
      for (let i = 0; i < count; i++) {
        new DataView(body.buffer).setUint32(0, i);
        await a.send("org.example.bytes", body);
      }
    })();
    await until("届き始める", () => b.got("message").length > 20);
    let closed = 0;
    for (const c of connections) {
      if (c.connectionState !== "connected" || (await readPeer(fromBase64Url(c.owner)))?.nodeId !== a.nodeId) continue;
      c.close();
      closed++;
    }
    check(closed === 1 && b.got("message").length < count, "送っている途中で切れていない");
    await sending;
    await until("全部届く", () => b.got("message").length >= count, 25000);
    const order = b.got("message").map((m) => new DataView(m.data.buffer, m.data.byteOffset).getUint32(0));
    check(order.length === count && order.every((n, i) => n === i), "欠けたか、順番が違う");
    check(b.got("gap").length === 0 && b.got("member-leave").length === 0, "失われたと通知された");
  },

  async "1 ページの全ノードが直接繋がり、すべての通り道で届く"() {
    // WebKit は、1 ページに 6 ノード（接続 30 本）を置くと、多くが繋がらないまま止まる。
    const nodes = await joinMany(config.engine === "webkit" ? 4 : 10, config.main);
    await connected(nodes);
    await exchange(nodes);
    for (const n of nodes) check(n.count("open") === nodes.length - 1 && n.count("security") === 0, "余分な接続がある");
    return await nodes[0].mesh.path(nodes[1].id);
  },

  async "中継だけでも全員が繋がる"() {
    const nodes = await joinMany(4, config.main, { relayOnly: true });
    await connected(nodes);
    await exchange(nodes);
    const path = await nodes[0].mesh.path(nodes[1].id);
    check(path === "relay - relay", `経路が違う: ${path}`);
  },

  async "退出がすぐ伝わり、残りの接続は続く"() {
    const nodes = await joinMany(3, config.main);
    await connected(nodes);
    const [gone, ...rest] = nodes;
    gone.mesh.leave();
    await until("退出が伝わる", () => rest.every((n) => n.log.includes(`leave ${gone.id}`)), 2000);
    await exchange(rest);
    check(rest.every((n) => n.mesh.members.length === 1), "名簿に残っている");
  },

  async "片側だけ接続が切れても、作り直す"() {
    const nodes = await joinMany(2, config.main);
    await connected(nodes);
    // close() した側には何も通知されない。両方の向きで試す。
    for (const node of nodes) {
      const opens = nodes.map((n) => n.count("open"));
      const own = [];
      for (const c of connections) {
        if (c.connectionState === "connected" && (await readPeer(fromBase64Url(c.owner)))?.nodeId === node.id) own.push(c);
      }
      check(own.length === 1, "試験の準備に失敗");
      own[0].close();
      await until("両側で開き直す", () => nodes.every((n, i) => n.count("open") > opens[i]));
      await connected(nodes);
      await exchange(nodes);
    }
    check(nodes.every((n) => n.count("leave") === 0 && n.count("security") === 0), "退出として扱われた");
  },

  async "スーパーノードとの接続が切れても、ノード間は続く"() {
    const nodes = await joinMany(3, config.flaky);
    await connected(nodes);
    await control("disconnect");
    await until("切断に気付く", () => nodes.every((n) => n.log.includes("reconnecting")));
    await exchange(nodes);
    await until("戻る", () => nodes.every((n) => n.log.includes("reconnected")));
    await exchange(nodes);
    // スーパーノードが再起動して、名簿を失った場合。
    await control("restart");
    await until("再起動の後に戻る", () => nodes.every((n) => n.count("reconnected") === 2));
    await exchange(nodes);
    await sleep(500);
    for (const n of nodes) {
      check(n.count("lost") + n.count("leave") === 0 && n.count("open") === 2 && n.count("join") === 2, `接続が保たれない: ${n.log}`);
    }
  },

  async "間に入るだけのスーパーノードなら繋がる（攻撃の試験の前提）"() {
    const nodes = await joinMany(2, config.evil.none);
    await connected(nodes);
    await exchange(nodes);
  },

  async "指紋を書き換えられたら、繋がらずに通知する"() {
    const nodes = await joinMany(2, config.evil.fingerprint);
    await until("気付く", () => nodes.some((n) => n.count("security") > 0));
    await sleep(3000);
    check(nodes.every((n) => n.count("open") === 0), "繋がってしまった");
  },

  async "ルーム鍵を知らない偽の参加者とは、繋がらずに通知する"() {
    for (const attack of ["impostor", "swap-key"]) {
      const nodes = await joinMany(2, config.evil[attack]);
      await until(`気付く（${attack}）`, () => nodes.every((n) => n.count("security") > 0));
      await sleep(1500);
      check(nodes.every((n) => n.count("open") + n.count("join") === 0), `参加者として扱った（${attack}）`);
    }
  },

  async "前の offer を使い回されても、接続は乱れない"() {
    const nodes = await joinMany(2, config.evil.replay);
    await connected(nodes);
    await sleep(2500);
    await exchange(nodes);
    check(nodes.every((n) => n.count("open") === 1 && n.count("lost") === 0), "接続が作り直された");
  },

  async "繋がらないスーパーノードは、理由の分かる例外になる"() {
    const error = await join(config.nobody, createRoomKey()).then(() => null, (e) => e);
    check(error?.code === "unreachable", `理由が違う: ${error?.code}`);
  },

  "10 人のルームで、Chrome の 9 人と WebKit の 1 人が繋がる": () => cross(10, config.crossKeys[0], {}),
  "Chrome の 2 人と WebKit の 1 人が、中継だけで繋がる": () => cross(3, config.crossKeys[1], { relayOnly: true }),
};

const results = await Promise.all(Object.entries(tests)
  .filter(([name], i) => name.includes(config.only) && i % config.shards === config.shard)
  .map(async ([name, run]) => {
  const at = performance.now();
  try {
    const note = await run();
    return { name, ok: true, note, seconds: (performance.now() - at) / 1000 };
  } catch (error) {
    return { name, ok: false, note: String(error), seconds: (performance.now() - at) / 1000 };
  }
}));
for (const mesh of all) mesh.leave();
await fetch("/result", { method: "POST", body: JSON.stringify(results) });
