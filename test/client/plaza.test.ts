// 仮想空間の土台。設計は docs/DESIGN.md の 7.6。

import assert from "node:assert/strict";
import { test } from "node:test";
import { Crowd } from "./crowd.ts";
import { text } from "./net.ts";
import type { Node } from "./net.ts";

test("100 人が、全員へ粗く、近くの 8 人へ細かく位置を送っても、送信は 1 人あたり 1.5 Mbps に収まる", async () => {
  const crowd = new Crowd(1);
  const { net } = crowd;
  net.dials = true;
  for (let i = 0; i < 100; i++) await crowd.enter(i % 5 === 4);
  const nodes = [...net.nodes];
  const at = new Map(nodes.map((n) => [n, [net.random() * 100, net.random() * 100] as const]));
  const near = new Map(nodes.map((n) => {
    const far = (o: Node) => Math.hypot(at.get(o)![0] - at.get(n)![0], at.get(o)![1] - at.get(n)![1]);
    return [n, nodes.filter((o) => o !== n).sort((a, b) => far(a) - far(b)).slice(0, 8)];
  }));
  for (const n of nodes) n.delivery.setNear(near.get(n)!.map((o) => o.id));
  await net.run(8000);
  const sent = new Map<Node, number>();
  net.tamper = (from, _to, data) => {
    // UDP・DTLS・SCTP の見出しを、1 通 85 バイトとする。
    sent.set(from, (sent.get(from) ?? 0) + data.length + 85);
    return data;
  };
  const SECONDS = 1;
  const position = (n: Node, i: number) => JSON.stringify({ x: at.get(n)![0].toFixed(2), y: at.get(n)![1].toFixed(2), i });
  for (const n of nodes) {
    n.values.length = 0;
    const offset = net.random() * 100;
    for (let i = 0; i < SECONDS * 10; i++) net.after(offset + i * 100, () => {
      n.delivery.publish(text(position(n, i), "test.fine"), true);
      if (i % 10 === 0) n.delivery.publish(text(`全員 ${i}`, "test.rough"));
    });
  }
  await net.run(SECONDS * 1000);
  const rates = nodes.map((n) => (sent.get(n)! * 8) / SECONDS / 1e6).sort((a, b) => a - b);
  console.log(`位置の共有: 送信は中央 ${rates[50]!.toFixed(2)}・最大 ${rates.at(-1)!.toFixed(2)} Mbps`);
  assert.ok(rates.at(-1)! <= 1.5);
  await net.run(2000);
  for (const n of nodes) {
    const rough = new Set(n.values.filter((v) => v.body.startsWith("全員")).map((v) => v.from));
    assert.equal(rough.size, 99);
    const fine = n.values.filter((v) => !v.body.startsWith("全員"));
    for (const from of nodes) {
      const count = fine.filter((v) => v.from === from.id).length;
      assert.equal(count, near.get(from)!.includes(n) ? SECONDS * 10 : 0);
    }
  }
});
