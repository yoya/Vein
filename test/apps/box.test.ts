import assert from "node:assert/strict";
import { test } from "node:test";

// 画面の部品を読み込むが、作らなければ動かない。
Object.assign(globalThis, { location: { search: "" } });
const { isBox, mergeBoxes, signText } = await import("../../apps/world/box.ts");
const { wrap } = await import("../../apps/world/sign.ts");
type Box = import("../../apps/world/box.ts").Box;

const box: Box = { id: "b1", x: 1, y: 0, z: 2, yaw: 0.5, list: { songs: [], gone: [] } };
const song = { id: "n/1", name: "曲", ms: 1000, at: 1 };

test("ミュージックボックスは、どの順に届いても同じになり、片付けたら戻らない", () => {
  const a = { ...box, list: { songs: [song], gone: [], play: { n: 1, id: "n/1", at: 5 } } };
  const moved = { ...box, x: 9 };
  const mine = { ...box, by: "node1" };
  assert.deepEqual(mergeBoxes(mine, moved), mergeBoxes(moved, mine));
  assert.equal(mergeBoxes(moved, mine).by, "node1"); // 前の版が書き直しても、置いた人は消えない。
  const gone: Box = { ...box, gone: true };
  assert.deepEqual(mergeBoxes(a, moved), mergeBoxes(moved, a));
  assert.equal(mergeBoxes(a, box).list.songs.length, 1);
  const removed = { ...box, gone: true, list: { songs: [], gone: [] } };
  for (const [x, y] of [[a, gone], [gone, a]] as const) assert.deepEqual(mergeBoxes(mergeBoxes(x, y), a), removed);
});

test("形の違うミュージックボックスは受け取らない", () => {
  assert.ok(isBox(box));
  for (const bad of [null, {}, { ...box, id: "a/b" }, { ...box, x: 100 }, { ...box, y: -1 }, { ...box, yaw: NaN }, { ...box, gone: false }, { ...box, by: "a b" }, { ...box, by: 1 }, { ...box, list: {} }]) {
    assert.ok(!isBox(bad), JSON.stringify(bad));
  }
});

test("看板には曲名を出し、止めているときは文字でも示す", () => {
  const now = { song, position: 0, paused: false };
  assert.equal(signText(now), "♪ 曲");
  assert.equal(signText({ ...now, paused: true }), "停止中：曲");
  assert.equal(signText(now, "受信中"), "受信中：曲");
  assert.equal(signText({ ...now, song: { ...song, name: "" } }), "♪ 曲名なし");
});

test("看板の文字は 2 行までに収め、入りきらなければ「…」で切る", () => {
  const width = (text: string) => [...text].length;
  assert.deepEqual(wrap("短い曲", 10, width), ["短い曲"]);
  assert.deepEqual(wrap("あいうえおかきくけこさし", 10, width), ["あいうえおかきくけこ", "さし"]);
  assert.deepEqual(wrap("Moon River Waltz", 12, width), ["Moon River", "Waltz"]);
  for (const text of ["あ".repeat(60), "🎵".repeat(60), "a b ".repeat(15), " ".repeat(60)]) {
    const lines = wrap(text, 10, width);
    assert.ok(lines.length <= 2 && lines.every((line) => width(line) <= 10 && !/[\uD800-\uDBFF]$/.test(line)), JSON.stringify(lines));
  }
  assert.equal(wrap("あ".repeat(60), 10, width)[1], `${"あ".repeat(9)}…`);
});
