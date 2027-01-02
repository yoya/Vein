import assert from "node:assert/strict";
import { test } from "node:test";
import { LANDS } from "../../apps/common/land.ts";
import { daylight, hourOf } from "../../apps/world/daylight.ts";
import { landOf } from "../../apps/world/lands.ts";

test("3D の明るさは、昼は元の色のままで、夜も見える明るさを残し、日付が変わっても飛ばない", () => {
  for (const id of Object.keys(LANDS)) {
    const { sky, airless } = landOf(id);
    const at = (hour: number) => daylight(hour, sky, airless);
    assert.deepEqual([at(12).sky, at(12).tint, at(12).dark].flat(), [...sky, 1, 1, 1, 0]);
    let before = at(23.99);
    for (let hour = 0; hour < 24; hour += 0.05) {
      const now = at(hour);
      const numbers = [...now.sky, ...now.tint, now.dark, now.night];
      assert.ok(numbers.every((v) => v >= 0 && v <= 1), `${id} ${hour}`);
      assert.ok(now.tint.every((v) => v > 0.4), `${id} ${hour} は暗すぎる`);
      [...before.sky, ...before.tint, before.dark, before.night].forEach((v, i) => assert.ok(Math.abs(v - numbers[i]!) < 0.08, `${id} ${hour} で飛ぶ`));
      before = now;
    }
    assert.equal(at(0).dark, airless ? 0 : 1);
  }
  assert.equal(hourOf(new Date(2027, 0, 1, 18, 30, 0)), 18.5);
});
