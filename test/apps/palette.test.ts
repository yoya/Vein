import assert from "node:assert/strict";
import { test } from "node:test";
import { ANIMALS } from "../../apps/common/avatar.ts";
import { LANDS } from "../../apps/common/land.ts";
import { drawAnimal } from "../../apps/world/animal.ts";
import { Parts } from "../../apps/world/draw.ts";
import { landOf } from "../../apps/world/lands.ts";
import { place } from "../../apps/world/matrix.ts";
import type { Vec } from "../../apps/world/matrix.ts";
import { MILK, PALETTE, SNOWFIELD } from "../../apps/world/palette.ts";

/** パレットの 2 色を結ぶ線からの、一番近い距離。0 なら、パレットの色か、2 色を混ぜた色。 */
function away(color: Vec): number {
  let best = Infinity;
  const colors = [...PALETTE, SNOWFIELD];
  for (const a of colors) for (const b of colors) {
    const [ab, ac] = [b.map((v, i) => v - a[i]!), color.map((v, i) => v - a[i]!)];
    const long = ab.reduce((sum, v) => sum + v * v, 0);
    const t = long ? Math.min(1, Math.max(0, ab.reduce((sum, v, i) => sum + v * ac[i]!, 0) / long)) : 0;
    best = Math.min(best, Math.hypot(...ac.map((v, i) => v - ab[i]! * t)));
  }
  return best;
}

function check(parts: Parts, where: string): void {
  const seen = new Set<string>();
  for (const { numbers, count } of parts.data.values()) for (let i = 0; i < count; i++) seen.add([...numbers.subarray(i * 20 + 16, i * 20 + 19)].join());
  assert.ok(seen.size > 2, where);
  for (const text of seen) {
    const color = text.split(",").map(Number) as unknown as Vec;
    if (Math.max(...color) > 1) continue; // 星の光。
    assert.ok(away(color) < 0.004, `${where}に、パレットから作れない色がある: ${text}`);
  }
}

test("3D の色は、16 色のパレットの色か、そのうちの 2 色を混ぜた色だけを使う", () => {
  assert.equal(new Set(PALETTE.map(String)).size, 16);
  for (const [id, name] of Object.entries(LANDS)) {
    const land = landOf(id);
    check(land.parts, name);
    const moving = new Parts();
    for (let time = 0; time < 400; time += 7.3) land.moving?.(moving, { now: new Date(2027, 0, 1, 10, 9, 8), time, people: [], eye: [0, 3, 8] });
    check(moving, `${name}の動くもの`);
  }
  for (const [id, name] of Object.entries(ANIMALS)) {
    const parts = new Parts();
    drawAnimal(parts, place([0, 0, 0], [1, 1, 1]), id, { cloth: MILK, swing: 0, raise: [0, 0], loud: 1, time: 1, fine: true });
    check(parts, name);
  }
});
