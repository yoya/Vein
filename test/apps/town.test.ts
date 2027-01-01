import assert from "node:assert/strict";
import { test } from "node:test";
import { Parts } from "../../apps/world/draw.ts";
import { buildTown, drawClock } from "../../apps/world/town.ts";

/** 描いた棒の中心と、長いほうの向き。STRIDE は 20、行列は列ごと。 */
function bars(parts: Parts): { at: number[]; along: number[] }[] {
  const { numbers, count } = parts.data.get("box")!;
  return Array.from({ length: count }, (_, i) => {
    const m = numbers.subarray(i * 20, i * 20 + 16);
    const length = Math.hypot(m[4]!, m[5]!, m[6]!);
    return { at: [...m.subarray(12, 15)], along: [...m.subarray(4, 7)].map((v) => v / length) };
  });
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-5, `${actual} と ${expected}`);

test("街頭時計の針が、4 面とも、見る人から見て時計回りに時刻を指す", () => {
  const parts = new Parts();
  drawClock(parts, new Date(2027, 0, 1, 15, 0, 0));
  const all = bars(parts);
  assert.equal(all.length, 12);
  for (let face = 0; face < 4; face++) {
    const [hour, minute, second] = all.slice(face * 3, face * 3 + 3) as [typeof all[0], typeof all[0], typeof all[0]];
    const yaw = ((face + 0.5) * Math.PI) / 2;
    // 面の外から見た右は (cos, 0, -sin)。3 時の短針は右、長針と秒針は上。
    near(hour.along[0]!, Math.cos(yaw));
    near(hour.along[1]!, 0);
    near(hour.along[2]!, -Math.sin(yaw));
    near(minute.along[1]!, 1);
    near(second.along[1]!, 1);
  }
});

test("街頭時計の短針は、分に合わせて少しずつ進む", () => {
  const parts = new Parts();
  drawClock(parts, new Date(2027, 0, 1, 1, 30, 0));
  near(bars(parts)[0]!.along[1]!, Math.cos(Math.PI / 4)); // 1 時 30 分は 45 度。
  near(bars(parts)[1]!.along[1]!, -1);
});

test("街頭時計の柱は、通り抜けられない", () => {
  const { x, z } = buildTown().pushOut(11.1, 0, -11);
  assert.ok(Math.hypot(x - 11, z + 11) > 0.6);
});

test("街頭時計の頭に、カメラは入らず、始めに立つ所のカメラからも離れている", () => {
  assert.ok(buildTown().isInside(11, 4.3, -11));
  // 始めは半径 7 m に立ち、カメラは、その 7 m 後ろの少し上。
  const far = 7 + Math.cos(0.35) * 7;
  for (let angle = 0; angle < Math.PI * 2; angle += 0.02) {
    assert.ok(Math.hypot(Math.sin(angle) * far - 11, Math.cos(angle) * far + 11) > 1.9);
  }
});
