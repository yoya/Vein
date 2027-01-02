import assert from "node:assert/strict";
import { test } from "node:test";
import { parseControl } from "../../src/client/control.ts";
import type { FileControl } from "../../src/client/control.ts";
import { Files } from "../../src/client/files.ts";
import { toBase64Url, utf8 } from "../../src/protocol/bytes.ts";
import type { Bytes } from "../../src/protocol/bytes.ts";
import { Format, MAX_ENVELOPE_SIZE, sealedSize } from "../../src/protocol/envelope.ts";
import { CHUNK_SIZE, MAX_CHUNKS, MAX_FILE_NAME, MAX_FILE_SIZE, MAX_PREVIEW, fileId, hashChunk, readManifest } from "../../src/protocol/file.ts";
import type { Manifest } from "../../src/protocol/file.ts";
import { Net } from "./net.ts";

const SEEDS = process.env.SEED ? [Number(process.env.SEED)] : [1, 2, 3];
const MB = 1024 * 1024;
/** 1 人が送れる速さ。毎秒 1.25 MB（10 Mbps）。 */
const UPLINK = 1.25 * MB;

interface Peer {
  id: string;
  files: Files;
  /** bulk で送った量。 */
  sent: number;
  freeAt: number;
  violations: string[];
  tamper: (data: string | Bytes) => string | Bytes | null;
}

/** 人ごとに送る速さの決まった、仮想の回線。 */
class Swarm {
  readonly net: Net;
  readonly peers: Peer[] = [];
  readonly #cables = new Map<string, { cut: boolean }>();

  constructor(seed: number) {
    this.net = new Net(seed);
  }

  add(keepBytes?: number): Peer {
    const { net, peers } = this;
    const peer: Peer = {
      id: `p${peers.length}`, sent: 0, freeAt: 0, violations: [], tamper: (data) => data,
      files: new Files({
        isMember: (id) => peers.some((p) => p.id === id),
        onViolation: (id) => void peer.violations.push(id),
        // 直接の接続を足すには、少し時間がかかる。
        onStuck: (sender) => net.after(500, () => {
          const to = peers.find((p) => p.id === sender);
          if (to && !this.#cables.has([peer.id, sender].sort().join())) this.link(peer, to);
        }),
        now: () => net.now, random: net.random, ...(keepBytes && { keepBytes }),
      }),
    };
    peers.push(peer);
    const tick = () => {
      if (!peers.includes(peer)) return;
      peer.files.tick();
      net.after(500, tick);
    };
    net.after(net.random() * 500, tick);
    return peer;
  }

  link(a: Peer, b: Peer): void {
    const cable = { cut: false };
    this.#cables.set([a.id, b.id].sort().join(), cable);
    for (const [from, to] of [[a, b], [b, a]] as const) {
      let queued = 0;
      from.files.linkOpened(to.id, {
        send: (channel, original) => {
          if (cable.cut || (channel === "bulk" && queued > 256 * 1024)) return false;
          const data = from.tamper(original);
          if (data === null) return true;
          let at = this.net.now + 30;
          if (typeof data !== "string") {
            from.sent += data.length;
            from.freeAt = Math.max(from.freeAt, this.net.now) + (data.length / UPLINK) * 1000;
            at = from.freeAt + 30;
            queued += data.length;
            this.net.after(from.freeAt - this.net.now, () => {
              queued -= data.length;
              if (!cable.cut && queued <= 128 * 1024) from.files.flush(to.id);
            });
          }
          this.net.after(at - this.net.now, () => {
            if (cable.cut) return;
            if (typeof data !== "string") return to.files.receivePiece(from.id, data);
            to.files.receive(from.id, parseControl(data) as FileControl);
          });
          return true;
        },
      });
    }
  }

  cut(a: Peer, b: Peer): void {
    const cable = this.#cables.get([a.id, b.id].sort().join());
    if (cable) cable.cut = true;
    a.files.linkLost(b.id);
    b.files.linkLost(a.id);
  }

  leave(peer: Peer): void {
    this.peers.splice(this.peers.indexOf(peer), 1);
    for (const other of this.peers) this.cut(peer, other);
  }
}

function full(seed: number, count: number): Swarm {
  const swarm = new Swarm(seed);
  for (let i = 0; i < count; i++) {
    const peer = swarm.add();
    for (const other of swarm.peers) if (other !== peer) swarm.link(peer, other);
  }
  return swarm;
}

interface Sample { id: string; manifest: Manifest; chunks: Bytes[] }

async function sample(size: number): Promise<Sample> {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i += 65536) crypto.getRandomValues(data.subarray(i, i + 65536));
  const chunks: Bytes[] = [];
  for (let i = 0; i < size; i += CHUNK_SIZE) chunks.push(data.slice(i, i + CHUNK_SIZE));
  const manifest = {
    name: "x.bin", mime: "application/octet-stream", size,
    chunks: await Promise.all(chunks.map(hashChunk)), salt: "A".repeat(22),
  };
  return { id: await fileId(utf8(JSON.stringify(manifest))), manifest, chunks };
}

/** 終わった時刻か、失敗の理由。 */
function fetch(swarm: Swarm, peer: Peer, { id, manifest, chunks }: Sample, sender: Peer) {
  const result: { at?: number; code?: string } = {};
  peer.files.fetch(id, manifest, sender.id).then(
    (got) => {
      assert.ok(got.every((c, i) => Buffer.compare(c, chunks[i]!) === 0), "中身が違う");
      result.at = swarm.net.now;
    },
    (e) => (result.code = e.code),
  );
  return result;
}

for (const seed of SEEDS) {
  test(`10 人で 5 MB：送信者だけに頼らず、全員に届く（種 ${seed}）`, async () => {
    const swarm = full(seed, 10);
    const [a, ...others] = swarm.peers as [Peer, ...Peer[]];
    const file = await sample(5 * MB);
    const started = swarm.net.now;
    a.files.share(file.id, file.chunks);
    const results = others.map((p) => fetch(swarm, p, file, a));
    await swarm.net.run(60_000);
    const last = Math.max(...results.map((r) => r.at ?? Infinity)) - started;
    const copies = a.sent / (5 * MB);
    console.log(`全員に届くまで ${(last / 1000).toFixed(1)} 秒、送信者は ${copies.toFixed(1)} 個分を送信（全員分なら 9 個分、36 秒）`);
    assert.ok(last < 20_000);
    assert.ok(copies < 4);
    assert.ok(swarm.peers.every((p) => p.violations.length === 0));
    assert.equal(swarm.peers.reduce((n, p) => n + p.sent, 0) / (5 * MB) < 9.2, true, "重ねて送っている");
  });

  test(`接続が何度も切れ、持ち主が途中で去っても、届く（種 ${seed}）`, async () => {
    const swarm = full(seed, 8);
    const [a, ...others] = swarm.peers as [Peer, ...Peer[]];
    const file = await sample(5 * MB);
    a.files.share(file.id, file.chunks);
    const results = others.map((p) => fetch(swarm, p, file, a));
    const { net } = swarm;
    for (let i = 0; i < 30; i++) {
      net.after(net.random() * 12_000, () => {
        const [x, y] = [0, 0].map(() => swarm.peers[Math.floor(net.random() * swarm.peers.length)]!) as [Peer, Peer];
        if (x === y) return;
        swarm.cut(x, y);
        net.after(500, () => { if (swarm.peers.includes(x) && swarm.peers.includes(y)) swarm.link(x, y); });
      });
    }
    net.after(12_000, () => swarm.leave(a));
    await net.run(80_000);
    assert.deepEqual(results.map((r) => r.code), results.map(() => undefined));
    assert.ok(results.every((r) => r.at));
  });
}

test("誤った断片を送る人がいても、正しい人から集め直し、誰が送ったかが分かる", async () => {
  const swarm = full(1, 4);
  const [a, evil, b] = swarm.peers as [Peer, Peer, Peer];
  const file = await sample(3 * MB);
  a.files.share(file.id, file.chunks);
  evil.files.share(file.id, file.chunks);
  evil.tamper = (data) => {
    if (typeof data !== "string") data[data.length - 1]! ^= 1;
    return data;
  };
  const result = fetch(swarm, b, file, a);
  await swarm.net.run(30_000);
  assert.ok(result.at);
  assert.ok(b.violations.length > 0 && b.violations.every((id) => id === evil.id));
});

test("持っていると言って何も送らない人がいても、終わる", async () => {
  const swarm = full(1, 3);
  const [a, silent, b] = swarm.peers as [Peer, Peer, Peer];
  const file = await sample(3 * MB);
  a.files.share(file.id, file.chunks);
  silent.files.share(file.id, file.chunks);
  silent.tamper = (data) => (typeof data === "string" ? data : null);
  const result = fetch(swarm, b, file, a);
  await swarm.net.run(40_000);
  assert.ok(result.at);
});

test("残りを持つ人がいなければ、いつまでも待たずに失敗する", async () => {
  const swarm = full(1, 3);
  const [a, b, c] = swarm.peers as [Peer, Peer, Peer];
  const file = await sample(5 * MB);
  a.files.share(file.id, file.chunks);
  const results = [b, c].map((p) => fetch(swarm, p, file, a));
  await swarm.net.run(1000);
  swarm.leave(a);
  await swarm.net.run(15_000);
  assert.deepEqual(results.map((r) => r.code), ["file-lost", "file-lost"]);

  // 送信者がいても、持っていなければあきらめる。後から、もう一度試せる。
  const other = await sample(MB);
  const result = fetch(swarm, b, other, c);
  await swarm.net.run(70_000);
  assert.equal(result.code, "file-lost");
  c.files.share(other.id, other.chunks);
  const again = fetch(swarm, b, other, c);
  await swarm.net.run(5000);
  assert.ok(again.at);
});

test("送った人からだけ受け取るとき：ほかの人が持っていても使わず、配りもせず、送った人が去ればすぐ失敗する", async () => {
  const swarm = new Swarm(1);
  const [a, b, c, d] = [swarm.add(), swarm.add(), swarm.add(), swarm.add()];
  // d は a と繋がっていない。
  for (const [x, y] of [[a, b], [a, c], [b, c], [b, d], [c, d]] as const) swarm.link(x, y);
  const only = (peer: Peer, { id, manifest }: Sample) => {
    const result: { size?: number; code?: string } = {};
    peer.files.fetch(id, manifest, a.id, undefined, true).then(
      (got) => (result.size = got.reduce((n, x) => n + x.length, 0)),
      (e) => (result.code = e.code),
    );
    return result;
  };
  const file = await sample(MB);
  a.files.share(file.id, file.chunks);
  // b は、ふつうに受け取って持っている。
  const shared = fetch(swarm, b, file, a);
  await swarm.net.run(5000);
  assert.ok(shared.at);
  const before = b.sent;
  const results = [only(c, file), only(d, file)];
  await swarm.net.run(10_000);
  assert.deepEqual(results.map((r) => r.size), [MB, MB]);
  assert.deepEqual([b.sent - before, c.sent, d.sent], [0, 0, 0], "送った人以外が渡した");
  assert.deepEqual(swarm.peers.flatMap((p) => p.violations), []);

  // 受け取り終わった人は、もう持っていない。送った人が去れば、b が持っていても受け取れない。
  swarm.leave(a);
  const late = only(c, file);
  await swarm.net.run(2000);
  assert.equal(late.code, "file-lost");
});

test("目録を知らない人には、断片もその有無も分からない", async () => {
  const swarm = full(1, 3);
  const [a, b, c] = swarm.peers as [Peer, Peer, Peer];
  const heard: string[] = [];
  for (const p of [a, b]) p.tamper = (data) => { if (typeof data === "string") heard.push(data); return data; };
  const received: string[] = [];
  const receive = c.files.receive.bind(c.files);
  c.files.receive = (from, control) => { received.push(control.type); receive(from, control); };
  const file = await sample(MB);
  a.files.share(file.id, file.chunks);
  const result = fetch(swarm, b, file, a);
  await swarm.net.run(5000);
  assert.ok(result.at);
  // 集める人は全員に聞くが、持っていると知らせるのは、聞いてきた人だけ。
  assert.ok(received.length > 0 && received.every((type) => type === "seek"));
  assert.ok(heard.length > 0);
});

test("持つ量の上限を超えたら、古いファイルから配るのをやめる", async () => {
  const swarm = new Swarm(1);
  const [a, b] = [swarm.add(3 * MB), swarm.add()];
  swarm.link(a, b);
  const files = [await sample(2 * MB), await sample(2 * MB)];
  for (const f of files) a.files.share(f.id, f.chunks);
  const results = files.map((f) => fetch(swarm, b, f, a));
  await swarm.net.run(70_000);
  assert.equal(results[0]!.code, "file-lost");
  assert.ok(results[1]!.at);
});

test("自分が送ったファイルは、上限を超えても、元のファイルから読んで配り続ける", async () => {
  const swarm = new Swarm(1);
  const [a, b] = [swarm.add(3 * MB), swarm.add()];
  swarm.link(a, b);
  const files = [await sample(2 * MB + 5), await sample(2 * MB), await sample(2 * MB)];
  const broken = Object.assign(new Blob(), { slice: () => ({ arrayBuffer: () => Promise.reject(new Error("消された")) }) });
  files.forEach((f, i) => a.files.share(f.id, f.chunks, undefined, i === 1 ? broken : new Blob(f.chunks)));
  const results = files.map((f) => fetch(swarm, b, f, a));
  const own = await a.files.fetch(files[0]!.id, files[0]!.manifest, a.id);
  assert.deepEqual(own.map((c) => c.length), files[0]!.chunks.map((c) => c.length));
  for (let i = 0; i < 100; i++) {
    await swarm.net.run(1000);
    await new Promise((done) => setTimeout(done, 2)); // 読み終わるのを待つ。
  }
  assert.ok(results[0]!.at && results[2]!.at, "配れない");
  assert.equal(results[1]!.code, "file-lost", "元が読めないときに、あきらめない");
  assert.deepEqual([...a.violations, ...b.violations], []);
});

test("壊れた断片と、頼んでいない断片を受け取っても乱れない", async () => {
  const swarm = full(1, 2);
  const [a, b] = swarm.peers as [Peer, Peer];
  for (const size of [0, 1, 22, 16 * 1024 + 1]) await b.files.receivePiece(a.id, new Uint8Array(size));
  assert.equal(b.violations.length, 4);
  await b.files.receivePiece(a.id, new Uint8Array(500));
  assert.equal(b.violations.length, 4);
  for (const bad of [
    '{"type":"want","file":"x","chunk":0}', '{"type":"want","file":"AAAAAAAAAAAAAAAAAAAAAA","chunk":80}',
    '{"type":"holds","file":"AAAAAAAAAAAAAAAAAAAAAA","chunks":[-1]}', '{"type":"seek","file":"AAAAAAAAAAAAAAAAAAAAAA"}',
    `{"type":"holds","file":"AAAAAAAAAAAAAAAAAAAAAA","chunks":[${"0,".repeat(80)}0]}`,
  ]) assert.equal(parseControl(bad), "malformed");
});

function jpeg(size: number): Bytes {
  const bytes = new Uint8Array(size);
  bytes.set([0xff, 0xd8]);
  return bytes;
}

test("目録は、項目を 1 つでも誤ると拒否する", async () => {
  const { manifest } = await sample(CHUNK_SIZE + 1);
  assert.deepEqual(readManifest({ ...manifest, extra: 1 }), manifest);
  const wrong: Record<string, unknown>[] = [
    { name: "" }, { name: "a\nb" }, { name: "exe\u202egnp.x" }, { name: "x".repeat(201) }, { name: 1 },
    { mime: "" }, { mime: "text" }, { mime: "text/html; a=b" }, { mime: "TEXT/HTML" },
    { size: 0 }, { size: 1.5 }, { size: CHUNK_SIZE }, { size: MAX_FILE_SIZE + 1 }, { size: "1" },
    { preview: "" }, { preview: 1 }, { preview: null }, { preview: toBase64Url(utf8("<svg>")) },
    { preview: toBase64Url(jpeg(MAX_PREVIEW + 1)) },
    { chunks: [] }, { chunks: [manifest.chunks[0], "x"] }, { chunks: "ab" }, { salt: "" }, { salt: undefined },
  ];
  for (const w of wrong) assert.equal(readManifest({ ...manifest, ...w }), null, JSON.stringify(w));
  for (const w of [null, 1, "x", []]) assert.equal(readManifest(w), null);

  // いちばん長い目録でも、1 通に収まる。
  const largest = {
    ...manifest, name: "😀".repeat(MAX_FILE_NAME), mime: `a/${"x".repeat(98)}`, size: MAX_FILE_SIZE,
    chunks: Array(MAX_CHUNKS).fill(manifest.chunks[0]), preview: toBase64Url(jpeg(MAX_PREVIEW)),
  };
  assert.deepEqual(readManifest(largest), largest);
  const size = sealedSize({ type: "vein.file", typeVersion: 1, format: Format.Json, body: utf8(JSON.stringify(largest)) });
  assert.ok(size <= MAX_ENVELOPE_SIZE, `${size}`);
});
