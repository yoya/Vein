// ブラウザの中で動く試験。1 つのページの中で、必要な数のノードを動かす。

import { Mesh } from "/src/client/mesh.ts";
import { fromBase64Url } from "/src/protocol/bytes.ts";
import { readPeer } from "/src/protocol/identity.ts";
import { createRoomKey } from "/src/protocol/room.ts";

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
    supernode, roomKey, ...options,
    onMemberJoin: (id) => log.push(`join ${id}`),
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

const tests = {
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
