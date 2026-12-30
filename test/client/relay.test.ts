// スーパーノードの割り当てどおりに繋いだ、大人数のルーム。設計は docs/DESIGN.md の 7 章。

import assert from "node:assert/strict";
import { test } from "node:test";
import { Crowd } from "./crowd.ts";
import { text } from "./net.ts";

const SEEDS = process.env.SEED ? [Number(process.env.SEED)] : [1, 2];

for (const seed of SEEDS) {
  test(`人数が 5 人から 30 人に増えて 6 人に減る間も、欠けず、重ならない（種 ${seed}）`, async () => {
    const crowd = new Crowd(seed);
    const { net } = crowd;
    for (let i = 0; i < 5; i++) await crowd.enter();
    for (let i = 0; i < 25; i++) net.after(3000 + i * 400, () => void crowd.enter(i % 4 === 0));
    for (let i = 0; i < 24; i++) {
      net.after(18_000 + i * 700, () => crowd.leave(net.nodes[Math.floor(net.random() * net.nodes.length)]!));
    }
    for (let i = 0; i < 250; i++) {
      net.after(2000 + net.random() * 36_000, () => crowd.say(net.nodes[Math.floor(net.random() * net.nodes.length)]!));
    }
    await net.run(16_000);
    assert.equal(net.nodes.length, 30);
    assert.ok(net.nodes.every((n) => net.neighbors(n).length < 15));
    await net.run(40_000);
    assert.equal(net.nodes.length, 6);
    assert.ok(net.nodes.every((n) => net.neighbors(n).length === 5 && !n.delivery.relay));
    crowd.verify();
  });

  test(`途中の人が何も言わずに止まっても、残った全員に届く（種 ${seed}）`, async () => {
    const crowd = new Crowd(seed);
    const { net } = crowd;
    for (let i = 0; i < 30; i++) await crowd.enter(i % 4 === 3);
    await net.run(6000);
    for (let i = 0; i < 100; i++) {
      net.after(net.random() * 20_000, () => crowd.say(net.nodes[Math.floor(net.random() * net.nodes.length)]!));
    }
    for (let i = 0; i < 3; i++) {
      net.after(3000 + i * 5000, () => crowd.crash(net.nodes[Math.floor(net.random() * net.nodes.length)]!));
    }
    await net.run(35_000);
    crowd.verify();
    // 渡さない人は、ほかの人のものを、頼まれない限り渡さない。
    for (const phone of crowd.phones) assert.equal(phone.delivery.relay, false);
  });
}

test("100 人のルームで、文字は 95% が 0.5 秒以内に届く。1 人宛てと、近くの人だけの値も届く", async () => {
  const crowd = new Crowd(1);
  const { net } = crowd;
  net.dials = true;
  for (let i = 0; i < 100; i++) await crowd.enter(i % 5 === 4);
  await net.run(8000);
  const nodes = [...net.nodes];
  const before = net.envelopes;
  for (let i = 0; i < 40; i++) net.after(i * 100, () => crowd.say(nodes[(i * 7) % 100]!));
  await net.run(10_000);
  crowd.verify();
  const delays = nodes.flatMap((n) => n.messages.map((m) => {
    const from = nodes.find((x) => x.id === m.from)!;
    return m.at - crowd.sent.get(from)![Number(m.body)]!.at;
  })).sort((a, b) => a - b);
  const p95 = delays[Math.floor(delays.length * 0.95)]!;
  console.log(`100 人: 中央 ${delays[delays.length >> 1]!.toFixed(0)}・95% ${p95.toFixed(0)}・最大 ${delays.at(-1)!.toFixed(0)} ミリ秒、`
    + `1 通を 1 人あたり ${((net.envelopes - before) / 40 / 100).toFixed(1)} 回送信`);
  assert.ok(p95 <= 500);

  const [a, b, c] = [nodes[0]!, nodes.find((n) => !net.linked(nodes[0]!, n) && n !== nodes[0])!, nodes.at(-1)!];
  let arrived = false;
  void a.delivery.sendTo(b.id, text("秘密")).then(() => (arrived = true));
  await net.settle();
  await net.run(1500);
  assert.ok(arrived);
  assert.deepEqual(b.messages.filter((m) => m.direct).map((m) => m.body), ["秘密"]);
  assert.ok(nodes.every((n) => n === b || n.messages.every((m) => !m.direct)));
  a.delivery.setNear([c.id]);
  await net.run(500);
  for (const n of nodes) n.values.length = 0;
  for (let i = 1; i <= 20; i++) net.after(i * 100, () => {
    a.delivery.publish(text(`近く ${i}`, "test.fine"), true);
    if (i % 10 === 0) a.delivery.publish(text(`全員 ${i}`, "test.rough"));
  });
  await net.run(4000);
  assert.equal(c.values.filter((v) => v.body.startsWith("近く")).length, 20);
  for (const n of nodes) {
    if (n !== c) assert.ok(n.values.every((v) => v.body.startsWith("全員")), "近くの人だけの値が、ほかに届いた");
    if (n !== a) assert.equal(n.values.filter((v) => v.body.startsWith("全員")).length, 2);
  }
});
