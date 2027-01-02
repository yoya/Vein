// 自分で動くものの部品。位置は共通の時刻から計算するので、送り合わなくても、全員に同じ所で見える。

import type { Parts, Shape } from "./draw.ts";
import { axes, multiply, normalize, place } from "./matrix.ts";
import type { Matrix, Vec } from "./matrix.ts";

/** 動くものを描くときに渡す、今の様子。 */
export interface Scene {
  /** 見ている人の端末の時計。 */
  now: Date;
  /** 全員で同じ時刻（秒）。 */
  time: number;
  /** 人のいる所。 */
  people: readonly Vec[];
  eye: Vec;
}

/** 番号ごとに決まった、ばらばらの数。0 以上 1 未満。 */
export function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return s - Math.floor(s);
}
export const fract = (n: number) => n - Math.floor(n);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const lerpVec = (a: Vec, b: Vec, t: number): Vec => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const clamp = (t: number) => Math.min(1, Math.max(0, t));
/** 0 から 1 へ、ゆっくり動き出して、ゆっくり止まる。 */
export const smooth = (t: number) => clamp(t) ** 2 * (3 - 2 * clamp(t));
/** 乗り物の動き。速さを上げて、同じ速さで走り、落として止まる。0 から 1 へ。 */
export function glide(t: number): number {
  const [u, a] = [clamp(t), 0.14];
  if (u < a) return u ** 2 / (2 * a * (1 - a));
  if (u > 1 - a) return 1 - (1 - u) ** 2 / (2 * a * (1 - a));
  return (u - a / 2) / (1 - a);
}
/** (dx, dz) へ向く yaw。人と同じく、前は z の負の向き。 */
export const facing = (dx: number, dz: number) => Math.atan2(-dx, -dz);

/** base を原点にして、形を足す関数。 */
export const model = (parts: Parts, base: Matrix) =>
  (shape: Shape, at: Vec, size: Vec, color: Vec, { glow = 0, yaw = 0, pitch = 0, roll = 0 } = {}): void =>
    parts.add(shape, multiply(base, place(at, size, yaw, pitch, roll)), color, glow);

/** 2 点をつなぐ棒。真上と真下には使えない。 */
export function stick(parts: Parts, shape: Shape, from: Vec, to: Vec, width: number, color: Vec, glow = 0): void {
  const d: Vec = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const [r, u] = axes(normalize(d));
  parts.add(shape, new Float32Array([
    r[0] * width, r[1] * width, r[2] * width, 0, ...d, 0, u[0] * width, u[1] * width, u[2] * width, 0, ...lerpVec(from, to, 0.5), 1,
  ]), color, glow);
}
