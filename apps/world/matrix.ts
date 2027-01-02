// 3D の向きと場所の計算。カメラと、影を写す太陽からの見え方も作る。

export type Vec = readonly [number, number, number];
/** 4×4 の行列。列ごとに並べる。 */
export type Matrix = Float32Array;

export function multiply(a: Matrix, b: Matrix): Matrix {
  const out = new Float32Array(16);
  for (let c = 0; c < 16; c += 4) {
    const x = b[c]!, y = b[c + 1]!, z = b[c + 2]!, w = b[c + 3]!;
    for (let r = 0; r < 4; r++) out[c + r] = a[r]! * x + a[4 + r]! * y + a[8 + r]! * z + a[12 + r]! * w;
  }
  return out;
}

/** 大きさを変え、z・x・y 軸の順に回し、動かす行列。 */
export function place([x, y, z]: Vec, [sx, sy, sz]: Vec = [1, 1, 1], yaw = 0, pitch = 0, roll = 0): Matrix {
  const [a, b] = [Math.cos(yaw), Math.sin(yaw)];
  const [c, d] = [Math.cos(pitch), Math.sin(pitch)];
  const [e, f] = [Math.cos(roll), Math.sin(roll)];
  return new Float32Array([
    (a * e + b * d * f) * sx, c * f * sx, (a * d * f - b * e) * sx, 0,
    (b * d * e - a * f) * sy, c * e * sy, (b * f + a * d * e) * sy, 0,
    b * c * sz, -d * sz, a * c * sz, 0,
    x, y, z, 1,
  ]);
}

export function normalize([x, y, z]: Vec): Vec {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 太陽のある向き。 */
export const SUN: Vec = normalize([0.55, 0.75, 0.35]);
/** 影を写す絵の、1 辺の画素数。 */
export const SHADOW_SIZE = 2048;
/** 影を付ける範囲の半径。 */
const SHADOW_RANGE = 32;
/** 縦の視野角。 */
const FOV = 1;

export type Basis = [right: Vec, up: Vec, back: Vec];

/** back は、見る向きの逆。 */
export function axes(back: Vec): Basis {
  const right = normalize(cross([0, 1, 0], back));
  return [right, cross(back, right), back];
}

export function lookAt(eye: Vec, [r, u, b]: Basis): Matrix {
  return new Float32Array([r[0], u[0], b[0], 0, r[1], u[1], b[1], 0, r[2], u[2], b[2], 0, -dot(r, eye), -dot(u, eye), -dot(b, eye), 1]);
}

/** 縦長の画面では、横が狭くなりすぎないように、縦を広げる。 */
export const focal = (aspect: number) => 1 / Math.tan(FOV / 2) / Math.max(1, Math.min(1.5, 1 / aspect));

export function perspective(aspect: number): Matrix {
  const [near, far] = [0.1, 500];
  const f = focal(aspect);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
}

/** 太陽から、focus の周りだけを見る。 */
export function sunView(focus: Vec): Matrix {
  const [r, u, b] = axes(SUN);
  // 影の絵の 1 画素ずつ動かす。細かく動かすと、影の縁がちらつく。
  const step = (2 * SHADOW_RANGE) / SHADOW_SIZE;
  const snap = (axis: Vec) => Math.round(dot(axis, focus) / step) * step;
  const [s, d] = [1 / SHADOW_RANGE, 1 / 80];
  return new Float32Array([
    r[0] * s, u[0] * s, -b[0] * d, 0, r[1] * s, u[1] * s, -b[1] * d, 0, r[2] * s, u[2] * s, -b[2] * d, 0,
    -snap(r) * s, -snap(u) * s, dot(b, focus) * d, 1,
  ]);
}
