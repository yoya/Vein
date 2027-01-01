import assert from "node:assert/strict";
import { test } from "node:test";

// 画面の部品を読み込むが、作らなければ動かない。
Object.assign(globalThis, { location: { search: "" } });
const { isBox, mergeBoxes } = await import("../../apps/world/box.ts");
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
