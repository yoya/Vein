import assert from "node:assert/strict";
import { test } from "node:test";
import { fromBase64Url, toBase64Url } from "../../src/protocol/bytes.ts";
import type { Bytes } from "../../src/protocol/bytes.ts";
import { History, MAX_PAST, MAX_PAST_AGE } from "../../src/client/history.ts";
import { formatControl, parseControl } from "../../src/client/control.ts";
import type { Past } from "../../src/client/control.ts";
import { Net, text } from "./net.ts";
import type { Node } from "./net.ts";

const past = (node: Node) => node.past.map((m) => m.body);

async function group(count: number): Promise<[Net, ...Node[]]> {
  const net = new Net(1);
  for (let i = 0; i < count; i++) await enter(net, `名前 ${i}`);
  await net.run(3000);
  return [net, ...net.nodes];
}

async function enter(net: Net, name: string): Promise<Node> {
  const node = await net.join();
  await node.delivery.setProfile(text(name, "vein.profile"));
  for (const other of net.nodes) net.link(node, other);
  return node;
}

/** 過去の分の返事だけを書き換える。 */
function rewrite(net: Net, evil: Node, change: (p: { authors: Record<string, { key: string }>; items: [string, number][]; more: boolean }) => void): void {
  net.tamper = (from, _to, data) => {
    if (from !== evil || typeof data !== "string" || !data.startsWith('{"type":"past",')) return data;
    const p = JSON.parse(data);
    change(p);
    return JSON.stringify(p);
  };
}

test("後から来た人に、去った人の分も、名前を付けて時刻の順に届く。1 人宛てのものは届かない", async () => {
  const [net, a, b, c] = await group(3) as [Net, Node, Node, Node];
  const start = net.now;
  await a.delivery.send(text("1"));
  await net.run(1000);
  await b.delivery.send(text("2"));
  void a.delivery.sendTo(b.id, text("秘密"));
  await net.run(1000);
  await a.delivery.send(text("3"));
  await net.run(1000);
  net.leave(a);
  await net.run(10 * 60_000); // 送り直しのために持つ 2 分より、ずっと後。
  const late = await enter(net, "後");
  await b.delivery.send(text("4"));
  await net.run(5000);
  assert.deepEqual(late.past.map(({ from, body, name }) => [from, body, name]), [
    [a.id, "1", "名前 0"], [b.id, "2", "名前 1"], [a.id, "3", "名前 0"],
  ]);
  for (const [i, m] of late.past.entries()) assert.ok(Math.abs(m.at - (start + i * 1000)) < 300, "時刻が違う");
  assert.deepEqual(late.messages.map((m) => m.body), ["4"]);
  assert.deepEqual([late.gaps, late.accused, b.past, c.past], [[], [], [], []]);
  // 受け取った人が、さらに次の人に渡せる。
  net.leave(b);
  net.leave(c);
  const later = await enter(net, "さらに後");
  await net.run(5000);
  assert.deepEqual(past(later), ["1", "2", "3", "4"]);
});

test("1 人が隠しても、書き換えても、ほかの人から正しく届く", async () => {
  const changes: Parameters<typeof rewrite>[2][] = [
    (p) => { p.items = []; },
    (p) => { p.items[0]![0] = flip(p.items[0]![0], 60); },
    (p) => { for (const about of Object.values(p.authors)) about.key = flip(about.key, 10); },
    (p) => { p.authors = {}; },
    (p) => { p.more = true; },
  ];
  for (const [i, change] of changes.entries()) {
    const [net, evil, a, b] = await group(3) as [Net, Node, Node, Node];
    for (const n of [1, 2, 3]) await a.delivery.send(text(`${n}`));
    await net.run(1000);
    rewrite(net, evil, change);
    const late = await net.join();
    net.link(late, evil); // 最初に、悪い人に聞かせる。
    await net.run(4000);
    net.link(late, a);
    net.link(late, b);
    await net.run(15_000);
    assert.deepEqual(past(late).sort(), ["1", "2", "3"], `${i} 番目の攻撃`);
  }
});

test("1 人宛てのものを、過去の分として第三者に見せられない", async () => {
  const [net, a, evil] = await group(2) as [Net, Node, Node];
  let secret: Bytes | undefined;
  net.tamper = (from, _to, data) => {
    if (from === a && typeof data !== "string" && data[1] === 4) secret = data;
    return data;
  };
  await a.delivery.send(text("公開"));
  void a.delivery.sendTo(evil.id, text("秘密"));
  await net.run(1000);
  rewrite(net, evil, (p) => { p.items = [[toBase64Url(secret!), 0]]; });
  const late = await net.join();
  net.link(late, evil);
  await net.run(5000);
  assert.ok(secret);
  assert.deepEqual([late.past, late.messages], [[], []]);
});

test("画面を長く閉じていて失った分も、戻れば過去の分として届く", async () => {
  const [net, phone, b, c] = await group(3) as [Net, Node, Node, Node];
  await b.delivery.send(text("1"));
  await net.run(1000);
  for (const other of [b, c]) {
    net.cut(phone, other);
    other.delivery.removeMember(phone.id);
  }
  await b.delivery.send(text("2"));
  await phone.delivery.send(text("電話"));
  await net.run(10 * 60_000);
  for (const other of [b, c]) {
    other.delivery.addMember(phone.peer, false);
    net.link(phone, other);
  }
  await net.run(2000);
  await b.delivery.send(text("3"));
  await phone.delivery.send(text("電話 2"));
  await net.run(60_000);
  assert.deepEqual(phone.messages.map((m) => m.body), ["1", "3"]);
  assert.deepEqual(past(phone), ["2"]);
  for (const other of [b, c]) {
    assert.deepEqual(past(other), ["電話"]);
    assert.deepEqual(other.messages.filter((m) => m.from === phone.id).map((m) => m.body), ["電話 2"]);
  }
});

test("たくさん残っていても、分けて全部届く", async () => {
  const [net, a, b] = await group(2) as [Net, Node, Node];
  for (let i = 0; i < 300; i++) {
    await (i % 2 ? a : b).delivery.send(text(`${i}`.padEnd(3000)));
    await net.run(100);
  }
  await net.run(3000);
  let largest = 0;
  net.tamper = (_f, _t, data) => {
    if (typeof data === "string") largest = Math.max(largest, data.length);
    return data;
  };
  const from = net.now;
  const late = await enter(net, "後");
  while (late.past.length < 300 && net.now < from + 60_000) await net.run(500);
  assert.deepEqual(past(late).map(Number), Array.from({ length: 300 }, (_, i) => i));
  assert.ok(largest < 64 * 1024, `1 回に ${largest} 文字`);
  console.log(`3 KB を 300 通で ${net.now - from} ミリ秒、1 回に最大 ${largest} 文字`);
});

const KEY = new Uint8Array(65);
const id = (n: number) => toBase64Url(new Uint8Array(16).fill(n));

test("本人が消したものは、渡さず、ほかの人が持っていても受け取らない", async () => {
  const [net, a, b, c] = await group(3) as [Net, Node, Node, Node];
  for (const body of ["1", "消す", "3"]) await a.delivery.send(text(body));
  await net.run(1000);
  a.delivery.forget(a.id, 2);
  b.delivery.forget(a.id, 2); // c だけが、まだ持っている。
  net.leave(a);
  net.leave(c);
  await net.run(10 * 60_000);
  const late = await enter(net, "後");
  await net.run(5000);
  assert.deepEqual(past(late), ["1", "3"]);
  assert.deepEqual([late.gaps, late.accused], [[], []]);

  const history = new History();
  for (let i = 1; i <= 5; i++) history.add(id(1), KEY, i, new Uint8Array(1), i);
  history.remove(id(1), 3);
  history.remove(id(1), 7); // まだ届いていないもの。
  assert.deepEqual(history.want(10).have.get(id(1)), [1, 5, 7, 7], "消したものを、また頼む");
  assert.ok(!history.add(id(1), KEY, 3, new Uint8Array(1), 10) && !history.add(id(1), KEY, 7, new Uint8Array(1), 10));
  assert.equal(history.page({ type: "past-want", have: new Map(), within: MAX_PAST_AGE }, 10, () => undefined).items.length, 4);
  for (let i = 8; i <= 1000; i++) history.add(id(1), KEY, i, new Uint8Array(1), i);
  assert.deepEqual(history.want(2000).have.get(id(1)), [1, 1000], "捨てた数が合わない");
});

test("1000 通と 1 か月まで残し、1 人が送りすぎても、ほかの人の分は残る", () => {
  const history = new History();
  const all = (now: number) => history.page({ type: "past-want", have: new Map(), within: MAX_PAST_AGE }, now, () => undefined);
  for (let i = 1; i <= 400; i++) assert.ok(history.add(id(1), KEY, i, new Uint8Array(1), i));
  for (let i = 1; i <= 3000; i++) history.add(id(2), KEY, i, new Uint8Array(1), 1000 + i);
  assert.deepEqual(history.want(5000).have.get(id(1)), [1, 400], "静かな人の分は残る");
  assert.ok(!history.add(id(2), KEY, 5, new Uint8Array(1), 5000), "捨てたものを、また受け取らない");
  for (let i = 1; i <= 300; i++) history.add(id(3), KEY, i, new Uint8Array(1), 6000 + i);
  // いっぱいになったら、一番古いものから捨てる。もう要らない古いものは頼まない。
  assert.equal(history.want(7000).within, 7000 - 201);
  assert.equal(MAX_PAST, 1000);
  history.expire(6000 + MAX_PAST_AGE);
  assert.deepEqual(all(6000 + MAX_PAST_AGE).items.length, 300);
});

test("マイクの知らせの、形の壊れたものを断る", () => {
  assert.deepEqual(parseControl(formatControl({ type: "mic", on: true })), { type: "mic", on: true });
  for (const b of [{ type: "mic" }, { type: "mic", on: 1 }]) assert.equal(parseControl(JSON.stringify(b)), "malformed");
});

test("過去の分のやりとりの、形の壊れたものを断る", () => {
  const good: Past = { type: "past", authors: new Map([[id(1), { key: "AA" }]]), items: [["AA", 5]], more: false };
  assert.deepEqual(parseControl(formatControl(good)), good);
  const want = new History().want(0);
  assert.deepEqual(parseControl(formatControl(want)), want);
  const bad = [
    { type: "past-want" }, { type: "past-want", have: {}, within: -1 }, { type: "past-want", have: { [id(1)]: [1] }, within: 1 },
    { type: "past-want", have: { x: [1, 2] }, within: 1 }, { type: "past", authors: {}, items: [["AA"]], more: false },
    { type: "past", authors: {}, items: [["AA", -1]], more: false }, { type: "past", authors: { [id(1)]: {} }, items: [], more: false },
    { type: "past", authors: {}, items: [], more: 1 }, { type: "past", authors: {}, items: Array(1001).fill(["AA", 1]), more: false },
  ];
  for (const b of bad) assert.equal(parseControl(JSON.stringify(b)), "malformed", JSON.stringify(b).slice(0, 80));
});

function flip(encoded: string, at: number): string {
  const bytes = fromBase64Url(encoded)!;
  bytes[at]! ^= 1;
  return toBase64Url(bytes);
}
