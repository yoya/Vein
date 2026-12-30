import assert from "node:assert/strict";
import { test } from "node:test";
import { fromBase64Url } from "../../src/protocol/bytes.ts";
import type { Bytes } from "../../src/protocol/bytes.ts";
import { Net, random, text } from "./net.ts";
import type { Node } from "./net.ts";

const SEEDS = process.env.SEED ? [Number(process.env.SEED)] : [1, 2, 3];
const bodies = (node: Node, from: Node) => node.messages.filter((m) => m.from === from.id).map((m) => m.body);
const code = (expected: string) => (e: { code?: string }) => e.code === expected;

async function mesh(net: Net, count: number, relay = false): Promise<Node[]> {
  for (let i = 0; i < count; i++) {
    const node = await net.join(relay);
    for (const other of net.nodes) net.link(node, other);
  }
  await net.run(3000);
  return [...net.nodes];
}

/** 全員が約 5 人と繋がり、全体が 1 つになるように繋ぐ。 */
function wire(net: Net, degree = 5): void {
  const nodes = [...net.nodes];
  nodes.forEach((n, i) => net.link(n, nodes[(i + 1) % nodes.length]!));
  for (const n of nodes) {
    for (let tries = 0; net.neighbors(n).length < degree && tries < 50; tries++) {
      const other = nodes[Math.floor(net.random() * nodes.length)]!;
      if (net.neighbors(other).length <= degree) net.link(n, other);
    }
  }
}

for (const seed of SEEDS) {
  test(`全員直接：10 人の全部が、欠けず、重複せず、順番どおりに届く（種 ${seed}）`, async () => {
    const net = new Net(seed);
    const nodes = await mesh(net, 10);
    const before = net.envelopes;
    for (let i = 0; i < 20; i++) {
      for (const n of nodes) net.after(net.random() * 10_000, () => n.delivery.send(text(`${n.id}`)));
    }
    await net.run(20_000);
    for (const a of nodes) for (const b of nodes) if (a !== b) assert.equal(bodies(a, b).length, 20);
    // 200 通を 9 人ずつに送る分だけで、送り直しの無駄がない。
    assert.equal(net.envelopes - before, 200 * 9);
  });

  test(`ピアリレー：接続が切れ、人が抜けても、残った全員に届く（種 ${seed}）`, async () => {
    const net = new Net(seed);
    for (let i = 0; i < 40; i++) await net.join(true);
    wire(net);
    await net.run(5000);
    const nodes = [...net.nodes];
    const sent = new Map(nodes.map((n) => [n, [] as string[]]));
    for (let i = 0; i < 120; i++) {
      net.after(net.random() * 15_000, async () => {
        const n = net.nodes[Math.floor(net.random() * net.nodes.length)]!;
        const body = `${sent.get(n)!.length}`;
        sent.get(n)!.push(body);
        await n.delivery.send(text(body));
      });
    }
    for (let i = 0; i < 40; i++) {
      net.after(net.random() * 15_000, () => {
        const a = net.nodes[Math.floor(net.random() * net.nodes.length)]!;
        const b = net.neighbors(a)[0];
        if (b) net.cut(a, b);
        net.after(300, () => wire(net));
      });
    }
    for (let i = 0; i < 6; i++) {
      net.after(net.random() * 15_000, () => {
        net.leave(net.nodes[Math.floor(net.random() * net.nodes.length)]!);
        net.after(300, () => wire(net));
      });
    }
    await net.run(35_000);
    for (const a of net.nodes) {
      assert.deepEqual(a.accused, []);
      for (const b of net.nodes) if (a !== b) assert.deepEqual(bodies(a, b), sent.get(b)!, "欠けたか、順番が違う");
    }
  });

  test(`途中参加：参加した後の分は全部届き、前の分は届かない（種 ${seed}）`, async () => {
    const net = new Net(seed);
    const [a, b] = await mesh(net, 2) as [Node, Node];
    await a.delivery.send(text("前"));
    await net.run(1000);
    const c = await net.join();
    // 繋がる前に送られたもの。
    await a.delivery.send(text("参加後、接続前"));
    net.link(c, b);
    await net.run(200);
    net.link(c, a);
    await net.run(100);
    await a.delivery.send(text("接続後"));
    await net.run(600);
    assert.deepEqual(bodies(c, a), ["参加後、接続前", "接続後"]);
    assert.deepEqual(c.gaps, []);
  });
}

test("ピアリレー：100 人に 0.5 秒以内に届き、後から来た人にも全員の名前が届く", async () => {
  const net = new Net(7);
  for (let i = 0; i < 100; i++) {
    const n = await net.join(true);
    await n.delivery.setProfile(text(`名前 ${i}`, "vein.profile"));
  }
  wire(net);
  await net.run(12_000);
  for (const n of net.nodes) assert.equal(n.profiles.size, 99);
  const late = await net.join(true);
  for (const other of net.nodes.slice(0, 5)) net.link(late, other);
  await net.run(5000);
  assert.equal(late.profiles.size, 100);

  const nodes = [...net.nodes];
  const [envelopes, control] = [net.envelopes, net.controlBytes];
  const at = net.now;
  for (const n of nodes.slice(0, 20)) await n.delivery.send(text("x"));
  await net.run(10_000);
  let worst = 0;
  for (const n of nodes) {
    const mine = n.messages.filter((m) => m.at >= at);
    assert.equal(mine.length, nodes.indexOf(n) < 20 ? 19 : 20);
    for (const m of mine) worst = Math.max(worst, m.at - at);
  }
  assert.ok(worst < 500, `一番遅い到着は ${worst} ミリ秒`);
  console.log(`最も遅い到着 ${worst.toFixed(0)}ms、1 通を 1 人あたり ${((net.envelopes - envelopes) / 20 / 101).toFixed(1)} 回送信、`
    + `受信状況の交換は 1 人あたり ${((net.controlBytes - control) * 8 / 10 / 101 / 1000).toFixed(0)} kbps`);
});

test("嘘の始点を言う隣がいても、送信者本人か、正直な隣に従う", async () => {
  const net = new Net(1);
  const [a, liar, honest] = await mesh(net, 3, true) as [Node, Node, Node];
  await a.delivery.send(text("前"));
  await net.run(3000);
  net.tamper = (from, _to, data) => {
    if (from !== liar || typeof data !== "string") return data;
    const c = JSON.parse(data);
    if (c.start) for (const id of Object.keys(c.start)) c.start[id] = 4_000_000_000;
    return JSON.stringify(c);
  };
  const viaSender = await net.join(true);
  net.link(viaSender, liar);
  await net.run(3000);
  net.link(viaSender, a);
  const viaHonest = await net.join(true);
  net.link(viaHonest, liar);
  net.link(viaHonest, honest);
  await net.run(3000);
  await a.delivery.send(text("後"));
  await net.run(3000);
  assert.deepEqual(bodies(viaSender, a), ["後"]);
  assert.deepEqual(bodies(viaHonest, a), ["後"]);
});

test("途中の人による書き換えとなりすましは届かず、繰り返せば分かる", async () => {
  const net = new Net(1);
  const [a, evil, c] = [await net.join(true), await net.join(true), await net.join(true)];
  net.link(a, evil);
  net.link(evil, c);
  await net.run(3000);
  net.tamper = (from, _to, data) => {
    if (from !== evil || typeof data === "string") return data;
    const copy = data.slice() as Bytes;
    copy[copy.length - 70]! ^= 1;
    return copy;
  };
  for (let i = 0; i < 25; i++) await a.delivery.send(text("本物"));
  await net.run(1000);
  assert.deepEqual(c.messages, []);
  assert.deepEqual(c.accused, [evil.id]);
  // 偽物を受け取った後でも、本物は届く。
  net.tamper = (_f, _t, data) => data;
  net.link(a, c);
  await net.run(3000);
  assert.equal(bodies(c, a).length, 25);
  assert.deepEqual(a.accused, []);
});

test("1 人宛て：本人だけに届き、切れても届き直し、去れば失敗が分かる", async () => {
  const net = new Net(1);
  const [a, b, c] = await mesh(net, 3, true) as [Node, Node, Node];
  let done = 0;
  void a.delivery.sendTo(b.id, text("1")).then(() => done++);
  await net.settle();
  net.cut(a, b); // 途中で失われる。
  void a.delivery.sendTo(b.id, text("2")).then(() => done++);
  await net.run(3000);
  assert.equal(done, 0);
  net.link(a, b);
  await net.run(1500);
  assert.equal(done, 2);
  assert.deepEqual(b.messages.map((m) => [m.body, m.direct]), [["1", true], ["2", true]]);
  assert.deepEqual(c.messages, []);
  // 受け取った人が第三者に回しても、通らない。
  let copy: Bytes | undefined;
  net.tamper = (_f, _t, data) => { if (typeof data !== "string") copy = data; return data; };
  void a.delivery.sendTo(b.id, text("秘密")).then(() => done++);
  await net.run(1500);
  await c.delivery.receive(b.id, copy!);
  await c.delivery.receive(a.id, copy!);
  assert.deepEqual(c.messages, []);

  net.cut(a, b);
  const failed = assert.rejects(a.delivery.sendTo(b.id, text("3")), code("member-left"));
  await net.settle();
  net.leave(b);
  await failed;
  await assert.rejects(a.delivery.sendTo(b.id, text("4")), code("not-member"));
});

test("補えない時間が過ぎたら、黙って飛ばさずに知らせる", async () => {
  const net = new Net(1);
  const [a, b] = await mesh(net, 2) as [Node, Node];
  await a.delivery.send(text("1"));
  await net.run(1000);
  net.cut(a, b);
  for (const body of ["2", "3"]) await a.delivery.send(text(body));
  await net.run(130_000);
  await a.delivery.send(text("4"));
  net.link(a, b);
  await net.run(5000);
  assert.deepEqual(bodies(b, a), ["1"]);
  await net.run(8000);
  assert.deepEqual(bodies(b, a), ["1", "4"]);
  assert.deepEqual(b.gaps, [{ from: a.id, count: 2, direct: false }]);
});

test("最新の値：間隔を守り、古い値に戻らず、最後の値が届く", async () => {
  const net = new Net(1, 30, 200);
  const [a, b, c] = await mesh(net, 3, true) as [Node, Node, Node];
  const before = net.envelopes;
  for (let i = 1; i <= 300; i++) {
    net.after(i * 10, () => {
      a.delivery.publish(text(`${i}`, "test.x"));
      a.delivery.publish(text(`${i}`, "test.y"));
    });
  }
  await net.run(5000);
  for (const n of [b, c]) {
    const got = n.values.map((v) => Number(v.body));
    assert.equal(got.filter((v) => v === 300).length, 2, "種類ごとの最後の値が届く");
    assert.ok(n.values.length <= 33);
  }
  assert.ok(net.envelopes - before <= 33 * 4);
  net.rtLoss = 0.5;
  for (let i = 1; i <= 50; i++) net.after(i * 100, () => a.delivery.publish(text(`${1000 + i}`, "test.x")));
  await net.run(8000);
  const x = b.values.map((v) => Number(v.body)).filter((v) => v > 1000);
  assert.deepEqual(x, [...x].sort((p, q) => p - q));
});

test("送信が追い付かなくても、詰まりが解ければ全部届く", async () => {
  const net = new Net(1);
  const [a, b] = await mesh(net, 2) as [Node, Node];
  net.cut(a, b);
  let open = false;
  const got: Bytes[] = [];
  a.delivery.linkOpened(b.id, { send: (_c, d) => { if (open && typeof d !== "string") got.push(d); return open; } });
  for (let i = 0; i < 5; i++) await a.delivery.send(text(`${i}`));
  await a.delivery.receive(b.id, JSON.stringify({ type: "have", messages: { [a.id]: 0 }, profiles: {} }));
  assert.equal(got.length, 0);
  open = true;
  await net.run(1000);
  assert.equal(got.length, 5);
});

test("大きすぎるものと、形の壊れたものを断る", async () => {
  const net = new Net(1);
  const [a, b] = await mesh(net, 2) as [Node, Node];
  await assert.rejects(async () => a.delivery.send(text("x".repeat(17_000))), code("too-large"));
  const next = random(5);
  for (let i = 0; i < 3000; i++) {
    const noise = Uint8Array.from({ length: Math.floor(next() * 200) }, () => next() * 256);
    noise.set([1, 1 + (i % 5), 1, 8].slice(0, noise.length));
    if (i % 2 && noise.length > 24) noise.set(fromBase64Url(a.id)!, 4);
    await b.delivery.receive(a.id, noise);
  }
  for (const bad of ["", "{", "null", "[]", '{"type":"have"}', '{"type":"have","messages":{"x":1},"profiles":{}}', '{"type":"ack","direct":-1}']) {
    await b.delivery.receive(a.id, bad);
  }
  assert.deepEqual(b.accused, [a.id]);
  assert.deepEqual(b.messages, []);
  await a.delivery.send(text("まだ届く"));
  await net.run(1000);
  assert.deepEqual(bodies(b, a), ["まだ届く"]);
});

test("同じものが 2 人の隣から同時に届いても、1 回だけ渡す", async () => {
  const net = new Net(1);
  const [a, b, c] = await mesh(net, 3, true) as [Node, Node, Node];
  const copies: Bytes[] = [];
  net.tamper = (from, _to, data) => {
    if (from === a && typeof data !== "string") copies.push(data);
    return typeof data === "string" ? data : null;
  };
  await a.delivery.setProfile(text("名前", "vein.profile"));
  await a.delivery.send(text("1"));
  await a.delivery.send(text("2"));
  a.delivery.publish(text("値", "test.x"));
  await new Promise((resolve) => setImmediate(resolve)); // publish は、署名が始まるのを待てない。
  await net.settle();
  assert.equal(copies.length, 8);
  await Promise.all(copies.flatMap((copy) => [b.delivery.receive(a.id, copy), b.delivery.receive(c.id, copy)]));
  await net.run(15_000);
  assert.deepEqual(bodies(b, a), ["1", "2"]);
  assert.equal(b.values.length, 1);
  assert.deepEqual(b.gaps, []);
});

test("画面を閉じるなどで、去ったとみなされた人が戻っても、重複せず、続きから届く", async () => {
  for (const away of [30_000, 150_000]) {
    const net = new Net(1);
    const [phone, b, c] = await mesh(net, 3) as [Node, Node, Node];
    const both = async (n: number) => {
      await phone.delivery.send(text(`p${n}`));
      await b.delivery.send(text(`b${n}`));
    };
    for (const n of [1, 2, 3]) await both(n);
    void phone.delivery.sendTo(b.id, text("1 人宛て 1"));
    await net.run(1000);
    // 残った人だけが、去ったとみなす。
    for (const other of [b, c]) {
      net.cut(phone, other);
      other.delivery.removeMember(phone.id);
    }
    await net.run(1000);
    await both(4);
    await net.run(away);
    for (const other of [b, c]) {
      other.delivery.addMember(phone.peer, false);
      net.link(phone, other);
    }
    await net.run(1000);
    await both(5);
    const direct = phone.delivery.sendTo(b.id, text("1 人宛て 2"));
    await net.run(15_000);
    await direct;
    // 2 分を過ぎると、離れている間の分は残っていない。失われたことは分かる。
    const kept = away < 120_000;
    const expected = (x: string) => (kept ? [1, 2, 3, 4, 5] : [1, 2, 3, 5]).map((n) => `${x}${n}`);
    const lost = kept ? [] : [1];
    for (const n of [b, c]) {
      const got = n.messages.filter((m) => m.from === phone.id && !m.direct).map((m) => m.body);
      assert.deepEqual(got, expected("p"));
      assert.deepEqual(n.gaps.filter((g) => g.from === phone.id).map((g) => g.count), lost);
    }
    assert.deepEqual(bodies(phone, b), expected("b"));
    assert.deepEqual(phone.gaps.map((g) => g.count), lost);
    assert.deepEqual(b.messages.filter((m) => m.direct).map((m) => m.body), ["1 人宛て 1", "1 人宛て 2"]);
  }
});
