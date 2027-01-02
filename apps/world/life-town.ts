// 街で動くもの。汽車、小鳥、気球、噴水。

import type { Parts } from "./draw.ts";
import type { Land, Thing } from "./land.ts";
import { facing, fract, glide, hash, lerp, lerpVec, model, smooth } from "./life.ts";
import type { Scene } from "./life.ts";
import { multiply, place } from "./matrix.ts";
import type { Vec } from "./matrix.ts";

const INK: Vec = [0.16, 0.15, 0.18];
const RED: Vec = [0.78, 0.26, 0.22];
const GOLD: Vec = [0.95, 0.74, 0.3];
const CREAM: Vec = [0.97, 0.92, 0.8];
const LAMP: Vec = [1, 0.9, 0.6];
const WOOD: Vec = [0.55, 0.38, 0.25];
const STEEL: Vec = [0.5, 0.52, 0.56];

// ---- 汽車 ----

/** 線路の半径。家の外側を回る。 */
export const RAIL = 50;
/** 駅に止まる秒数と、一周する秒数。 */
const [REST, LAP] = [20, 50];
/** 車両の間と、車両の数（機関車も入れる）。 */
const [PITCH, CARS] = [3.4, 4];

/** 列車の真ん中が、駅から回った角度。 */
const turned = (time: number) => {
  const p = time % (REST + LAP);
  return p < REST ? 0 : glide((p - REST) / LAP) * Math.PI * 2;
};
/** 前から n 両目の場所と向き。機関車は 0。 */
function carAt(time: number, n: number): { x: number; z: number; yaw: number } {
  const angle = turned(time) + (((CARS - 1) / 2 - n) * PITCH) / RAIL;
  return { x: Math.sin(angle) * RAIL, z: Math.cos(angle) * RAIL, yaw: angle - Math.PI / 2 };
}

/** 線路と駅。 */
export function buildRails(land: Land): void {
  const count = 120;
  const long = (2 * Math.PI * RAIL) / count;
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    const at = (far: number, y: number): Vec => [Math.sin(angle) * far, y, Math.cos(angle) * far];
    land.put("box", at(RAIL, 0.03), [0.35, 0.08, 1.9], WOOD, angle);
    for (const side of [-0.55, 0.55]) land.put("box", at(RAIL + side, 0.1), [long * (1 + side / RAIL) + 0.02, 0.1, 0.1], STEEL, angle);
  }
  // 駅は、南の道の突き当たり。
  land.put("box", [0, 0.2, 47.1], [13, 0.4, 2.2], [0.8, 0.77, 0.7]);
  land.put("box", [0, 0.405, 48.05], [13, 0.02, 0.16], GOLD);
  land.solids.push({ x: 0, z: 47.1, size: 6.5, depth: 1.1, top: 0.4 });
  for (const x of [-5.4, 5.4]) {
    land.put("tube", [x, 1.9, 46.5], [0.18, 3, 0.18], [0.13, 0.36, 0.28]);
    land.solids.push({ x, z: 46.5, size: 0.1, top: 3.4 });
  }
  for (let n = 0; n < 3; n++) land.put("box", [0, 3.45 + n * 0.22, 46.9], [12.4, 0.24, 2.8 - n * 0.9], RED);
  land.put("box", [0, 2.8, 46.5], [2.5, 0.8, 0.1], [0.13, 0.36, 0.28]);
  land.put("box", [0, 2.8, 46.5], [2.3, 0.6, 0.14], CREAM, 0, 0.6);
  land.hoods.push({ at: [0, 3.6, 46.9], height: 0.6, size: 3 });
  land.places.push(["駅", 0, 45]);
  land.keepOff = (x, z, margin) => Math.abs(Math.hypot(x, z) - RAIL) < 1.3 + margin;
}

function drawTrain(parts: Parts, time: number): void {
  const roll = turned(time) * RAIL;
  for (let n = 0; n < CARS; n++) {
    const { x, z, yaw } = carAt(time, n);
    const put = model(parts, place([x, 0.15, z], [1, 1, 1], yaw));
    const wheels = (spots: number[], size: number) => {
      for (const at of spots) for (const side of [-0.62, 0.62]) put("tube", [side, size / 2, at], [size, 0.16, size], INK, { roll: Math.PI / 2 });
    };
    if (n > 0) {
      const paint = ([[0.24, 0.5, 0.56], GOLD, [0.35, 0.58, 0.36]] as Vec[])[n - 1]!;
      wheels([-0.9, 0.9], 0.6);
      put("box", [0, 0.55, -1.6], [0.16, 0.12, 0.8], INK);
      put("box", [0, 1, 0], [1.45, 0.8, 2.8], paint);
      put("box", [0, 1.42, 0], [1.55, 0.1, 2.9], CREAM);
      for (const sx of [-0.62, 0.62]) for (const sz of [-1.25, 1.25]) put("box", [sx, 1.85, sz], [0.1, 0.9, 0.1], CREAM);
      put("box", [0, 2.36, 0], [1.7, 0.16, 3.05], paint);
      continue;
    }
    wheels([-1, -0.1, 0.9], 0.8);
    for (const side of [-0.74, 0.74]) put("box", [side, 0.4 + Math.sin(roll / 0.4) * 0.16, -0.1 - Math.cos(roll / 0.4) * 0.16], [0.07, 0.1, 1.9], STEEL);
    put("box", [0, 0.62, 0], [1.2, 0.3, 3], INK);
    put("box", [0, 0.32, -1.6], [1.25, 0.34, 0.36], RED);
    put("tube", [0, 1.25, -0.5], [1.08, 2, 1.08], [0.15, 0.38, 0.33], { pitch: Math.PI / 2 });
    put("tube", [0, 1.25, -1.5], [0.86, 0.1, 0.86], INK, { pitch: Math.PI / 2 });
    put("ball", [0, 1.25, -1.58], [0.34, 0.34, 0.2], LAMP, { glow: 0.9 });
    for (const at of [-1.1, 0.1]) put("tube", [0, 1.25, at], [1.13, 0.1, 1.13], GOLD, { pitch: Math.PI / 2 });
    put("tube", [0, 2, -1.05], [0.3, 0.7, 0.3], INK);
    put("tube", [0, 2.36, -1.05], [0.46, 0.16, 0.46], RED);
    put("ball", [0, 1.82, -0.35], [0.46, 0.44, 0.46], GOLD);
    put("box", [0, 1.55, 0.98], [1.45, 1.6, 1.1], RED);
    for (const side of [-0.73, 0.73]) put("box", [side, 1.85, 0.98], [0.04, 0.5, 0.6], LAMP, { glow: 0.7 });
    put("box", [0, 2.42, 0.95], [1.75, 0.16, 1.5], INK);
  }
  // 煙。吐いた所に残って、昇りながら膨らみ、消える。止まっている間は少ない。
  const every = 0.45;
  for (let i = 0; i < 7; i++) {
    const born = (Math.floor(time / every) - i) * every;
    const [age, { x, z, yaw }] = [(time - born) / (every * 7), carAt(born, 0)];
    const puff = (0.25 + age * 0.8) * (1 - age ** 3) * (born % (REST + LAP) < REST ? 0.5 : 1);
    parts.add("ball", place([x - Math.sin(yaw) * 1.05 + Math.sin(born * 9) * age * 0.4, 2.75 + age * 2.6, z - Math.cos(yaw) * 1.05], [puff, puff * 0.85, puff]), [0.95, 0.94, 0.92], 0.6);
  }
}

// ---- 小鳥 ----

/** この距離まで人が来ると飛び立ち、これより離れると戻る。 */
const [SCARED, CALM] = [3.6, 6.5];
/** 人が離れてから、戻り始めるまでの秒数。 */
const WARY = 5;
const FEATHERS: Vec[] = [[0.45, 0.66, 0.85], [0.95, 0.78, 0.36], [0.94, 0.93, 0.9], [0.88, 0.52, 0.45]];

/** 1 つの群れ。見えている人に反応するので、飛び立つ瞬間は、画面ごとに少しずれる。 */
export class Flock {
  /** 0 は地面、1 は空。 */
  lift = 0;
  #calmAt = 0;
  #before = 0;
  readonly #x: number;
  readonly #z: number;
  readonly #count: number;

  constructor(x: number, z: number, count: number) {
    [this.#x, this.#z, this.#count] = [x, z, count];
  }

  draw(parts: Parts, { time, people }: Scene): void {
    const seconds = Math.min(0.1, Math.max(0, time - this.#before));
    this.#before = time;
    const near = people.reduce((least, [x, y, z]) => Math.min(least, Math.hypot(x - this.#x, y, z - this.#z)), Infinity);
    const flying = this.lift > 0;
    if (near < (flying ? CALM : SCARED)) this.#calmAt = time + WARY;
    const away = time < this.#calmAt;
    this.lift = Math.min(1, Math.max(0, this.lift + (away ? seconds / 1.4 : -seconds / 3.5)));
    for (let i = 0; i < this.#count; i++) this.#drawBird(parts, time, i);
  }

  #drawBird(parts: Parts, time: number, i: number): void {
    // 一斉ではなく、少しずつ遅れて飛ぶ。
    const up = smooth(this.lift * 1.4 - hash(i) * 0.4);
    const ground = (n: number): Vec => [this.#x + (hash(i * 5 + n * 17) - 0.5) * 3, 0, this.#z + (hash(i * 7 + n * 13) - 0.5) * 3];
    // 地面では、ときどき跳ねて場所を変える。
    const beat = time / 2.5 + hash(i * 3) * 9;
    const [n, hop] = [Math.floor(beat), smooth(fract(beat) * 5)];
    const [from, to] = [ground(n), ground(n + 1)];
    const spot = lerpVec(from, to, hop);
    const angle = time * (1 + hash(i) * 0.25) + i * 2.4;
    const wide = 5 + hash(i * 11) * 3;
    const sky: Vec = [this.#x + Math.sin(angle) * wide, 7 + hash(i * 2) * 3 + Math.sin(time * 1.3 + i), this.#z + Math.cos(angle) * wide];
    const at = lerpVec(spot, sky, up);
    const yaw = up > 0.1 ? facing(Math.cos(angle), -Math.sin(angle)) : facing(to[0] - from[0], to[2] - from[2]);
    const peck = up === 0 && hop === 1 && fract(beat * 2.5) < 0.35 ? -0.7 : 0;
    const jump = up === 0 ? Math.sin(hop * Math.PI) * 0.14 : 0;
    const base = place([at[0], at[1] + 0.16 + jump, at[2]], [1.35, 1.35, 1.35], yaw, peck);
    const put = model(parts, base);
    const paint = FEATHERS[i % FEATHERS.length]!;
    put("ball", [0, 0, 0], [0.2, 0.2, 0.28], paint, { glow: 0.3 });
    put("ball", [0, 0.13, -0.12], [0.16, 0.16, 0.16], paint, { glow: 0.3 });
    put("cone", [0, 0.12, -0.22], [0.05, 0.09, 0.05], GOLD, { pitch: -Math.PI / 2 });
    put("box", [0, 0.02, 0.18], [0.1, 0.03, 0.16], paint, { pitch: -0.3 });
    for (const side of [-1, 1]) {
      put("ball", [side * 0.06, 0.16, -0.17], [0.03, 0.035, 0.03], INK);
      if (up <= 0.02) {
        put("ball", [side * 0.095, 0.01, 0.03], [0.05, 0.13, 0.22], paint, { glow: 0.1 });
        continue;
      }
      const arm = multiply(base, place([side * 0.07, 0.04, 0], [1, 1, 1], 0, 0, side * Math.sin(time * 17 + i) * 0.9));
      parts.add("ball", multiply(arm, place([side * 0.13, 0, 0.02], [0.3, 0.05, 0.18])), paint, 0.3);
    }
  }
}

// ---- 気球 ----

function balloonAt(time: number): Vec {
  return [Math.sin((time / 260) * Math.PI * 2) * 30, 15 + Math.sin(time * 0.2) * 1.2, Math.cos((time / 390) * Math.PI * 2) * 27];
}
function drawBalloon(parts: Parts, time: number): void {
  const put = model(parts, place(balloonAt(time), [1, 1, 1], time * 0.05, 0, Math.sin(time * 0.5) * 0.03));
  put("ball", [0, 5, 0], [5.6, 6.2, 5.6], CREAM);
  // 縦の縞。少し大きい薄い球を、向きを変えて重ねる。
  for (let i = 0; i < 4; i++) put("ball", [0, 5, 0], [5.66, 6.26, 1.3], i % 2 ? GOLD : RED, { yaw: (i * Math.PI) / 4 });
  put("cone", [0, 1.95, 0], [2, 1.4, 2], RED, { pitch: Math.PI });
  for (const x of [-0.45, 0.45]) for (const z of [-0.45, 0.45]) put("tube", [x * 1.15, 1.1, z * 1.15], [0.05, 1.8, 0.05], WOOD);
  put("box", [0, 0, 0], [1.2, 0.8, 1.2], [0.72, 0.52, 0.32]);
  put("box", [0, 0.42, 0], [1.34, 0.14, 1.34], WOOD);
  const flame = 0.3 + Math.max(0, Math.sin(time * 0.7)) * (0.35 + 0.1 * Math.sin(time * 31));
  put("cone", [0, 1 + flame / 2, 0], [0.3, flame, 0.3], [1, 0.62, 0.25], { glow: 1 });
}

// ---- 噴水 ----

/** ショーの間隔と長さ（秒）。毎時 0 分から 10 分ごと。 */
export const [SHOW_EVERY, SHOW_LONG] = [600, 45];
/** ショーの盛り上がり。0 は、ふだんの噴水。 */
export function showLevel(time: number): number {
  const p = time % SHOW_EVERY;
  return smooth(Math.min(p / 3, (SHOW_LONG - p) / 3));
}
function drawFountain(parts: Parts, time: number): void {
  const show = showLevel(time);
  const water: Vec = [0.62, 0.86, 0.95];
  const drop = (at: Vec, size: number, color: Vec) => parts.add("ball", place(at, [size, size * 1.2, size]), color, 0.6);
  const jets = 8;
  for (let jet = 0; jet < jets; jet++) {
    const angle = (jet / jets) * Math.PI * 2 + show * Math.sin(time * 0.8) * 0.8;
    const hue = time * 0.8 + jet * 0.8;
    const tint: Vec = [0.72 + 0.28 * Math.sin(hue), 0.72 + 0.28 * Math.sin(hue + 2.1), 0.78 + 0.22 * Math.sin(hue + 4.2)];
    for (let i = 0; i < 6; i++) {
      const f = fract(time * 0.9 + i / 6 + jet * 0.06);
      const [out, high] = [0.3 + f * 2, lerp(2.5, 0.55, f) + 4 * f * (1 - f) * (0.45 + show * 2.6)];
      drop([Math.sin(angle) * out, high, Math.cos(angle) * out], 0.15 + show * 0.07, lerpVec(water, tint, show));
    }
  }
  if (show === 0) return;
  // 真ん中から、高く上がる柱。
  for (let i = 0; i < 16; i++) {
    const f = fract(time * 0.7 + i / 16);
    const sway = Math.sin(time * 2 + f * 5) * 0.35 * f;
    drop([sway, 2.6 + show * 6.5 * (1 - (1 - f) ** 2), Math.cos(i * 2.4) * 0.3 * f], 0.36 * (1 - f * 0.55) * show, i % 3 ? water : [1, 1, 1]);
  }
}

export function startTown(land: Land, before: (parts: Parts, scene: Scene) => void): void {
  const flocks = [new Flock(-13, 0, 9), new Flock(12.5, 3.5, 7)];
  land.moving = (parts, scene) => {
    before(parts, scene);
    drawTrain(parts, scene.time);
    for (const flock of flocks) flock.draw(parts, scene);
    drawBalloon(parts, scene.time);
    drawFountain(parts, scene.time);
    // 駅の名前。広場のほうから読める。
    parts.signs.push({ text: "まちの駅", matrix: place([0, 2.8, 46.41], [2.1, 0.56, 1], Math.PI) });
  };
  land.things = (time): Thing[] => {
    const [x, , z] = balloonAt(time);
    // 車両と車両の間にも入れないように、半両ずつ並べる。
    const cars = Array.from({ length: CARS * 2 - 1 }, (_, i) => ({ ...carAt(time, i / 2), y: 0, size: 1.15, top: 2.5, ...(i === 0 && { mark: "🚂" }) }));
    return [...cars, { x, y: 0, z, size: 0, top: 0, mark: "🎈" }];
  };
}
