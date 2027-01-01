import assert from "node:assert/strict";
import { test } from "node:test";
import { deviceName, isDevices, mergeDevices } from "../../apps/common/devices.ts";
import type { Device } from "../../apps/common/devices.ts";

test("端末の一覧は、どの順に届いても同じになり、削除は戻らない", () => {
  const lists: Device[][] = [
    [{ id: "a", name: "Mac", seen: 5 }, { id: "b", name: "古い名前", seen: 1, removed: true }],
    [{ id: "b", name: "iPhone", seen: 9 }],
    [{ id: "b", name: "iPhone", seen: 3, removed: true, gone: true }, { id: "c", name: "iPad", seen: 9 }],
  ];
  const expected = [{ id: "b", name: "iPhone", seen: 9, removed: true, gone: true }, { id: "c", name: "iPad", seen: 9 }, { id: "a", name: "Mac", seen: 5 }];
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const merged = order.reduce<Device[]>((now, i) => mergeDevices(now, lists[i]!), []);
    assert.deepEqual(merged, expected);
    assert.deepEqual(mergeDevices(merged, merged), merged);
  }
});

test("端末の一覧は 50 台までで、最後に使ったのが古いものから捨てる", () => {
  const list = Array.from({ length: 50 }, (_, i) => ({ id: `d${i}`, name: "Mac", seen: i }));
  const merged = mergeDevices(list, [{ id: "new", name: "iPad", seen: 100 }]);
  assert.equal(merged.length, 50);
  assert.equal(merged[0]!.id, "new");
  assert.ok(!merged.some((d) => d.id === "d0"));
  assert.ok(isDevices(merged));
});

test("形の違う一覧は受け取らない", () => {
  const good = { id: "a", name: "Mac", seen: 1 };
  assert.ok(isDevices([good, { ...good, removed: true }]));
  for (const bad of [null, {}, [null], [{ ...good, id: "" }], [{ ...good, name: "あ".repeat(41) }], [{ ...good, seen: -1 }], [{ ...good, seen: NaN }], [{ ...good, removed: 1 }], Array(51).fill(good)]) {
    assert.ok(!isDevices(bad), JSON.stringify(bad));
  }
});

test("端末の名前は、機種とブラウザから決める", () => {
  const safari = "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/604.1";
  const chrome = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
  assert.equal(deviceName(`Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) ${safari}`, 5), "iPhone の Safari");
  assert.equal(deviceName(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${safari}`, 0), "Mac の Safari");
  assert.equal(deviceName(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${safari}`, 5), "iPad の Safari");
  assert.equal(deviceName(`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Edg/159.0.0.0`, 0), "Windows の Edge");
  assert.equal(deviceName(`Mozilla/5.0 (Linux; Android 10; K) ${chrome}`, 5), "Android の Chrome");
  assert.equal(deviceName("", 0), "端末 の ブラウザ");
});
