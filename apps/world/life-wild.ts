// 街以外で動くもの。森のちょうちょとりす、雪山の雪とそり、砂漠のらくだと転がる草、月面の探査車と流れ星。

import type { Parts } from "./draw.ts";
import { RADIUS, gap } from "./land.ts";
import type { Land } from "./land.ts";
import { facing, fract, glide, hash, lerp, lerpVec, model, smooth, stick } from "./life.ts";
import type { Scene } from "./life.ts";
import { multiply, place } from "./matrix.ts";
import type { Vec } from "./matrix.ts";

const INK: Vec = [0.16, 0.14, 0.16];
const WHITE: Vec = [0.97, 0.96, 0.93];
const GOLD: Vec = [0.95, 0.74, 0.3];
const WOOD: Vec = [0.55, 0.38, 0.25];

// ---- 森 ----

const PETALS: Vec[] = [[0.95, 0.5, 0.5], [0.98, 0.82, 0.4], [0.97, 0.95, 0.92], [0.72, 0.6, 0.88]];
/** 花を植えて、咲いている所を返す。 */
function plantFlowers(land: Land): Vec[] {
  const flowers: Vec[] = [];
  for (let i = 0; i < 48; i++) {
    const angle = (Math.floor(i / 8) / 6) * Math.PI * 2 + 0.5 + (hash(i) - 0.5) * 0.4;
    const far = 10 + hash(i * 3) * 4.5;
    const [x, z, high] = [Math.sin(angle) * far, Math.cos(angle) * far, 0.4 + hash(i * 7) * 0.3];
    if (!land.isFree(x, z, 0.4)) continue;
    land.put("tube", [x, high / 2, z], [0.06, high, 0.06], [0.3, 0.55, 0.28]);
    land.put("ball", [x, high, z], [0.4, 0.16, 0.4], PETALS[Math.floor(i / 2) % PETALS.length]!);
    land.put("ball", [x, high + 0.06, z], [0.15, 0.12, 0.15], GOLD);
    flowers.push([x, high + 0.2, z]);
  }
  return flowers;
}

function drawButterfly(parts: Parts, flowers: Vec[], time: number, i: number): void {
  const beat = time / 7 + hash(i) * 50;
  const pick = (n: number) => flowers[Math.floor(hash(n * 7 + i * 31) * flowers.length)]!;
  const [from, to] = [pick(Math.floor(beat)), pick(Math.floor(beat) + 1)];
  // 花から花へ。着いたら、羽をゆっくり動かして休む。
  const go = smooth(fract(beat) / 0.75);
  const flying = Math.sin(go * Math.PI);
  const [x, y, z] = lerpVec(from, to, go);
  const at: Vec = [x + Math.sin(time * 2.3 + i) * 0.7 * flying, y + flying * (1.3 + Math.sin(time * 5 + i) * 0.35), z + Math.cos(time * 1.9 + i) * 0.7 * flying];
  const base = place(at, [1.5, 1.5, 1.5], facing(to[0] - from[0], to[2] - from[2] || 0.01), 0.25);
  parts.add("ball", multiply(base, place([0, 0, 0], [0.05, 0.05, 0.24])), INK);
  const flap = flying > 0.02 ? Math.sin(time * 16 + i) * 0.95 + 0.2 : 0.75 + Math.sin(time * 2.2 + i) * 0.5;
  const paint = PETALS[(i + 1) % PETALS.length]!;
  for (const side of [-1, 1]) {
    const wing = multiply(base, place([0, 0, 0], [1, 1, 1], 0, 0, side * flap));
    parts.add("ball", multiply(wing, place([side * 0.16, 0, -0.06], [0.32, 0.062, 0.24], side * 0.4)), paint, 0.6);
    parts.add("ball", multiply(wing, place([side * 0.12, 0, 0.1], [0.22, 0.062, 0.2])), paint, 0.6);
  }
}

/** 前は z の負の向き。pitch が正なら上を向く。 */
function drawSquirrel(parts: Parts, at: Vec, yaw: number, pitch: number, time: number): void {
  const put = model(parts, place(at, [1.6, 1.6, 1.6], yaw, pitch));
  const fur: Vec = [0.72, 0.43, 0.24];
  put("ball", [0, 0.14, 0], [0.22, 0.22, 0.36], fur);
  put("ball", [0, 0.1, -0.02], [0.15, 0.16, 0.32], WHITE);
  put("ball", [0, 0.25, -0.2], [0.2, 0.19, 0.2], fur);
  for (const side of [-1, 1]) {
    put("cone", [side * 0.06, 0.37, -0.18], [0.06, 0.12, 0.05], fur);
    put("ball", [side * 0.07, 0.28, -0.275], [0.035, 0.045, 0.03], INK);
  }
  const sway = Math.sin(time * 6) * 0.05;
  put("ball", [sway, 0.24, 0.24], [0.2, 0.4, 0.2], [0.82, 0.53, 0.3], { pitch: 0.3 });
  put("ball", [sway, 0.42, 0.33], [0.18, 0.2, 0.2], [0.9, 0.66, 0.42]);
}

/** 木の根元。size は幹の半径。 */
interface Trunk { x: number; z: number; size: number }
/** 平らな所にあり、間に何もない、近くの木の組を選ぶ。 */
function pairTrees(land: Land, count: number): [Trunk, Trunk][] {
  const trees = land.solids.filter(({ x, z, size, top, hill, depth }) =>
    !hill && depth === undefined && size < 0.4 && Math.abs(top - size * 20) < 0.01 && Math.hypot(x, z) < 42);
  const pairs: [Trunk, Trunk][] = [];
  const used = new Set<Trunk>();
  for (const a of trees.sort((p, q) => Math.hypot(p.x, p.z) - Math.hypot(q.x, q.z))) {
    if (pairs.length === count) break;
    const b = trees.find((t) => {
      const far = Math.hypot(t.x - a.x, t.z - a.z);
      return t !== a && !used.has(a) && !used.has(t) && far > 4 && far < 11 &&
        land.solids.every((s) => s === a || s === t || Array.from({ length: 9 }, (_, i) => i / 8).every((f) => gap(s, lerp(a.x, t.x, f), lerp(a.z, t.z, f)) > 0.3));
    });
    if (!b) continue;
    used.add(a).add(b);
    pairs.push([a, b]);
  }
  return pairs;
}
/** 0 → 1 → 0 と往復し、両端で休む。戻りかどうかも返す。 */
function shuttle(time: number, period: number, rest: number): [at: number, back: boolean] {
  const u = fract(time / period) * 2;
  return [u < 1 ? smooth(u / (1 - rest)) : 1 - smooth((u - 1) / (1 - rest)), u >= 1];
}
/** 木から降りて、隣の木まで走り、登って葉に隠れる。 */
function drawRunner(parts: Parts, [a, b]: [Trunk, Trunk], time: number, i: number): void {
  const [s, back] = shuttle(time + hash(i) * 30, 17 + i * 2, 0.35);
  const toward = Math.atan2(b.x - a.x, b.z - a.z);
  const climb = 0.25;
  const [tree, out, up] = s < climb ? [a, toward, 1 - s / climb] : s > 1 - climb ? [b, toward + Math.PI, 1 - (1 - s) / climb] : [a, toward, 0];
  const side = (t: Trunk, angle: number): Vec => [t.x + Math.sin(angle) * (t.size + 0.05), 0, t.z + Math.cos(angle) * (t.size + 0.05)];
  if (up > 0) {
    const [x, , z] = side(tree, out);
    const rising = tree === a ? back : !back;
    return drawSquirrel(parts, [x, 0.25 + up * 2.2, z], rising ? out : out + Math.PI, rising ? Math.PI / 2 : -Math.PI / 2, time);
  }
  const f = (s - climb) / (1 - 2 * climb);
  const [x, , z] = lerpVec(side(a, toward), side(b, toward + Math.PI), f);
  drawSquirrel(parts, [x, Math.abs(Math.sin(f * 26)) * 0.16, z], toward + (back ? 0 : Math.PI), 0, time);
}

export function startForest(land: Land): void {
  const flowers = plantFlowers(land);
  const pairs = pairTrees(land, 4);
  land.moving = (parts, { time }) => {
    for (let i = 0; i < 16; i++) drawButterfly(parts, flowers, time, i);
    pairs.forEach((pair, i) => drawRunner(parts, pair, time, i));
    // 大きな木の幹を、回りながら上り下りする 2 匹。
    for (const i of [0, 1]) {
      const [s, back] = shuttle(time + i * 8, 21 + i * 3, 0.2);
      const out = s * 7 + i * Math.PI;
      const at: Vec = [28 + Math.sin(out) * 1.34, 5.1 + s * 5, -26 + Math.cos(out) * 1.34];
      drawSquirrel(parts, at, back ? out + Math.PI : out, back ? -Math.PI / 2 : Math.PI / 2, time);
    }
  };
}

// ---- 雪山 ----

/** そりのコース。右の丘の頂上から、南へまっすぐ下る。 */
const SLED = { x: 27, hill: -33, top: -31, end: -8 };
/** コースの高さ。丘の段を、なめらかにつなぐ。 */
function slope(z: number): number {
  const r = z - SLED.hill;
  return r < 2 ? 4.8 : r < 12 ? 0.4 + (4.4 * (12 - r)) / 10 : Math.max(0, 0.4 * (13 - r));
}
/** そりの位置（0 が頂上、1 が下）と、登っている所か。 */
function sledRun(time: number): { z: number; climbing: boolean } {
  const p = time % 30;
  const s = p < 3 ? 0 : p < 10 ? smooth((p - 3) / 7) : p < 13 ? 1 : p < 28 ? 1 - glide((p - 13) / 15) : 0;
  return { z: lerp(SLED.top, SLED.end, s), climbing: p >= 13 && p < 28 };
}

function drawSled(parts: Parts, time: number): void {
  const { z, climbing } = sledRun(time);
  const y = slope(z) + 0.1;
  const red: Vec = [0.82, 0.28, 0.25];
  const base = place([SLED.x, y, z], [1, 1, 1], Math.PI, Math.atan2(slope(z + 0.5) - slope(z - 0.5), 1));
  const put = model(parts, base);
  for (const side of [-0.42, 0.42]) {
    put("box", [side, 0.08, 0.1], [0.1, 0.1, 2], GOLD);
    put("box", [side, 0.28, -1], [0.1, 0.5, 0.1], GOLD, { pitch: -0.4 });
    for (const at of [-0.5, 0.6]) put("box", [side, 0.22, at], [0.1, 0.24, 0.1], WOOD);
  }
  put("box", [0, 0.38, 0.05], [1, 0.12, 1.8], red);
  put("box", [0, 0.68, 0.9], [1, 0.6, 0.12], red);
  put("box", [0, 0.48, -0.1], [0.8, 0.1, 1.2], WHITE);
  // 頂上の柱から、綱で引き上げる。
  if (climbing) stick(parts, "tube", [SLED.x, slope(SLED.hill) + 1.1, SLED.hill], [SLED.x, y + 0.5, z - 0.9], 0.05, INK);
  else if (z > SLED.top + 1 && z < SLED.end - 0.5) {
    for (let i = 0; i < 6; i++) {
      const f = fract(time * 2.2 + i / 6);
      parts.add("ball", place([SLED.x + (i % 2 ? 1 : -1) * (0.4 + f * 0.7), y + Math.sin(f * Math.PI) * 0.6, z - 0.7 - f * 1.6], [0.3 * (1 - f), 0.3 * (1 - f), 0.3 * (1 - f)]), WHITE, 0.6);
    }
  }
}

/** 見ている人の周りにだけ降らせる。粒は場所に留まって見え、範囲を出ると反対側から入る。 */
function drawSnowfall(parts: Parts, { time, eye }: Scene): void {
  const wrap = (v: number, center: number, size: number) => center + fract((v - center) / size + 0.5) * size - size / 2;
  for (let i = 0; i < 260; i++) {
    const at: Vec = [
      wrap(hash(i) * 30 + time * 0.5 + Math.sin(time * 0.8 + i) * 0.5, eye[0], 30),
      wrap(hash(i + 500) * 14 - time * (0.9 + hash(i + 900) * 0.7), eye[1] + 1, 14),
      wrap(hash(i + 300) * 30 + Math.cos(time * 0.7 + i) * 0.5, eye[2], 30),
    ];
    if (at[1] < 0 || Math.hypot(at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]) < 2) continue;
    const size = 0.06 + hash(i + 700) * 0.05;
    parts.add("box", place(at, [size, size, size], i, time + i), WHITE, 0.9);
  }
}

/** 木を植える前に呼ぶ。 */
export function startSnow(land: Land): void {
  land.keepOff = (x, z, margin) => Math.abs(x - SLED.x) < 0.9 + margin && z > SLED.hill - 1 - margin && z < SLED.end + 1.5 + margin;
  const top = slope(SLED.hill);
  land.put("tube", [SLED.x, top + 0.6, SLED.hill], [0.16, 1.2, 0.16], WOOD);
  land.put("ball", [SLED.x, top + 1.25, SLED.hill], [0.35, 0.35, 0.35], GOLD);
  land.solids.push({ x: SLED.x, z: SLED.hill, size: 0.1, top: top + 1.2 });
  land.places.push(["そり場", SLED.x, SLED.end + 1]);
  land.moving = (parts, scene) => {
    drawSled(parts, scene.time);
    drawSnowfall(parts, scene);
  };
  land.things = (time) => {
    const { z } = sledRun(time);
    return [-0.45, 0.45].map((at, i) => ({ x: SLED.x, y: slope(z), z: z + at, size: 0.7, top: slope(z) + 1, ...(i === 0 && { mark: "🛷" }) }));
  };
}

// ---- 砂漠 ----

/** 歩ける範囲のすぐ外を、ゆっくり一周する。何も置いていないので、ぶつからない。 */
const TRAIL = { radius: RADIUS + 3.4, y: -0.15, lap: 330 };
function camelAt(time: number, n: number): { x: number; z: number; yaw: number } {
  const angle = (time / TRAIL.lap) * Math.PI * 2 - (n * 4.2) / TRAIL.radius;
  return { x: Math.sin(angle) * TRAIL.radius, z: Math.cos(angle) * TRAIL.radius, yaw: angle - Math.PI / 2 };
}
function drawCamel(parts: Parts, time: number, n: number): void {
  const { x, z, yaw } = camelAt(time, n);
  const step = time * 2.4 + n * 1.3;
  const base = place([x, TRAIL.y + Math.abs(Math.sin(step)) * 0.05, z], [1.1, 1.1, 1.1], yaw);
  const put = model(parts, base);
  const fur: Vec = [0.8, 0.6, 0.38];
  const cloth = ([[0.78, 0.28, 0.25], [0.25, 0.52, 0.58], [0.9, 0.66, 0.28], [0.5, 0.4, 0.62]] as Vec[])[n]!;
  put("ball", [0, 1.75, 0], [0.95, 0.95, 1.9], fur);
  for (const at of [-0.38, 0.42]) put("ball", [0, 2.25, at], [0.55, 0.8, 0.6], fur);
  put("ball", [0, 1.84, 0.02], [1.04, 0.9, 1], cloth);
  for (const side of [-1, 1]) {
    put("box", [side * 0.58, 1.65, 0.05], [0.28, 0.5, 0.7], WOOD);
    for (const at of [-0.58, 0.6]) {
      const leg = multiply(base, place([side * 0.28, 1.5, at], [1, 1, 1], 0, Math.sin(step + (side * at > 0 ? 0 : Math.PI)) * 0.32));
      parts.add("tube", multiply(leg, place([0, -0.72, 0], [0.2, 1.45, 0.2])), fur);
      parts.add("ball", multiply(leg, place([0, -1.42, -0.04], [0.28, 0.16, 0.34])), WOOD);
    }
  }
  const nod = Math.sin(step) * 0.05;
  put("ball", [0, 2.08, -1.13], [0.34, 1.25, 0.36], fur, { pitch: -0.55 });
  put("ball", [0, 2.62 + nod, -1.55], [0.4, 0.4, 0.68], fur);
  put("ball", [0, 2.54 + nod, -1.82], [0.3, 0.26, 0.28], [0.9, 0.75, 0.55]);
  for (const side of [-1, 1]) {
    put("ball", [side * 0.17, 2.86 + nod, -1.38], [0.1, 0.17, 0.08], fur);
    put("ball", [side * 0.185, 2.7 + nod, -1.62], [0.05, 0.08, 0.08], INK);
  }
  put("ball", [0, 1.55, 0.98], [0.1, 0.7, 0.1], fur, { pitch: 0.2 });
  // 前のらくだと、綱でつなぐ。
  if (n === 0) return;
  const [back, front] = [camelAt(time, n - 0.45), camelAt(time, n - 0.76)];
  stick(parts, "tube", [back.x, 2.55, back.z], [front.x, 1.95, front.z], 0.05, INK);
}

interface Lane { x: number; z: number; dx: number; dz: number; half: number }
/** 草が転がる、端から端まで大きなもののない道を探す。毎回同じものが見つかる。 */
export function clearLanes(land: Land, count: number): Lane[] {
  const lanes: Lane[] = [];
  const half = (away: number) => Math.sqrt((RADIUS + 5) ** 2 - away ** 2);
  for (let i = 0; i < 4000 && lanes.length < count; i++) {
    const [angle, away] = [hash(i) * Math.PI * 2, lerp(13, 46, hash(i + 5000))];
    const lane: Lane = { x: Math.cos(angle) * away, z: -Math.sin(angle) * away, dx: Math.sin(angle), dz: Math.cos(angle), half: half(away) };
    if (lanes.some((l) => Math.hypot(l.x - lane.x, l.z - lane.z) < 12)) continue;
    let free = true;
    for (let far = -lane.half; free && far < lane.half; far += 0.5) free = land.solids.every((s) => gap(s, lane.x + lane.dx * far, lane.z + lane.dz * far) > 0.8);
    if (free) lanes.push(lane);
  }
  return lanes;
}
function drawTumbleweed(parts: Parts, { x, z, dx, dz, half }: Lane, time: number, i: number): void {
  const run = fract(time / (24 + i * 5) + hash(i));
  const far = run * 2 * half;
  const size = Math.min(1, run * 14, (1 - run) * 14) * (1 + hash(i + 3) * 0.35);
  const hop = Math.abs(Math.sin(far * 0.55)) * 0.55;
  const base = place([x + dx * (far - half), size * 0.55 + hop, z + dz * (far - half)], [size, size, size], facing(dx, dz), -far / 0.55);
  // 枯れ枝を、球の形に絡ませる。
  const tip = (k: number): Vec => {
    const [up, turn] = [hash(k) * 2 - 1, hash(k + 0.5) * Math.PI * 2];
    const wide = Math.sqrt(1 - up ** 2) * 0.55;
    const [x, y, z] = [Math.cos(turn) * wide, up * 0.55, Math.sin(turn) * wide];
    return [0, 1, 2].map((r) => base[r]! * x + base[4 + r]! * y + base[8 + r]! * z + base[12 + r]!) as unknown as Vec;
  };
  for (let n = 0; n < 44; n++) stick(parts, "tube", tip(n * 2), tip(n * 2 + 1), 0.05 * size, n % 2 ? [0.78, 0.6, 0.34] : [0.62, 0.45, 0.25]);
}

/** サボテンなどを置く前に呼ぶ。 */
export function startDesert(land: Land): void {
  const lanes = clearLanes(land, 4);
  land.keepOff = (x, z, margin) => lanes.some((lane) => Math.abs((x - lane.x) * lane.dz - (z - lane.z) * lane.dx) < 0.8 + margin);
  land.moving = (parts, { time }) => {
    for (let n = 0; n < 4; n++) drawCamel(parts, time, n);
    lanes.forEach((lane, i) => drawTumbleweed(parts, lane, time, i));
  };
  land.things = (time) => [{ ...camelAt(time, 1.5), y: 0, size: 0, top: 0, mark: "🐪" }];
}

// ---- 月面 ----

/** 探査車の道。着陸船の周りを、少しうねりながら一周する。 */
const roverFar = (angle: number) => 23 + 2.5 * Math.sin(3 * angle + 1);
/** 一周を 4 つに分け、止まっては調べる。 */
const [LEG, DRIVE] = [26, 20];
function roverAt(time: number): { x: number; z: number; yaw: number; resting: number } {
  const [leg, p] = [Math.floor(time / LEG) % 4, time % LEG];
  const at = (angle: number) => [Math.sin(angle) * roverFar(angle), Math.cos(angle) * roverFar(angle)] as const;
  const angle = ((leg + glide(p / DRIVE)) / 4) * Math.PI * 2;
  const [[x, z], [nx, nz]] = [at(angle), at(angle + 0.01)];
  return { x, z, yaw: facing(nx - x, nz - z), resting: smooth((p - DRIVE) / 1) * smooth(LEG - p) };
}
function drawRover(parts: Parts, time: number): void {
  const { x, z, yaw, resting } = roverAt(time);
  const metal: Vec = [0.9, 0.91, 0.94];
  const gold: Vec = [0.87, 0.68, 0.32];
  const base = place([x, 0, z], [1, 1, 1], yaw);
  const put = model(parts, base);
  put("box", [0, 0.85, 0], [1.7, 0.35, 3], gold);
  put("box", [0, 1.3, -0.9], [1.2, 0.8, 0.5], metal);
  for (const side of [-0.35, 0.35]) put("ball", [side, 1.4, -1.16], [0.26, 0.26, 0.1], [0.4, 0.8, 0.95], { glow: 0.9 });
  for (const at of [-1.1, 0, 1.1]) for (const side of [-1, 1]) {
    put("ball", [side, 0.42, at], [0.42, 0.84, 0.84], [0.3, 0.31, 0.35]);
    put("ball", [side * 1.14, 0.42, at], [0.16, 0.34, 0.34], metal);
  }
  put("tube", [0, 1.9, 1.05], [0.1, 1.9, 0.1], metal);
  const dish = multiply(base, place([0, 2.9, 1.05], [1, 1, 1], Math.sin(time * 0.6) * 1.2, 0.5));
  parts.add("ball", multiply(dish, place([0, 0, 0], [1.1, 1.1, 0.26])), metal);
  parts.add("ball", multiply(dish, place([0, 0, -0.25], [0.16, 0.16, 0.16])), [0.9, 0.35, 0.3], 0.5);
  // 止まっている間は、腕を伸ばして地面を調べる。
  const arm = multiply(base, place([0.6, 1, -1.5], [1, 1, 1], 0, lerp(0.9, -0.75, resting)));
  parts.add("box", multiply(arm, place([0, 0, -0.55], [0.12, 0.12, 1.1])), metal);
  parts.add("ball", multiply(arm, place([0, 0, -1.15], [0.26, 0.26, 0.26])), gold, resting > 0.9 && time % 1 < 0.5 ? 0.9 : 0);
}

/** 数秒ごとに、空のどこかを 1 つ流れる。 */
function drawMeteor(parts: Parts, time: number): void {
  const every = 5;
  const [n, p] = [Math.floor(time / every), (time % every) / 1.1];
  if (p >= 1) return;
  const sky = (angle: number, up: number): Vec => [Math.sin(angle) * Math.cos(up) * 75, Math.sin(up) * 75, Math.cos(angle) * Math.cos(up) * 75];
  const [angle, up, turn] = [hash(n) * Math.PI * 2, 0.5 + hash(n + 7) * 0.4, hash(n + 3) < 0.5 ? -0.5 : 0.5];
  const [from, to] = [sky(angle, up), sky(angle + turn, up - 0.3)];
  const tail = lerpVec(from, to, Math.max(0, p * 1.4 - 0.4));
  const head = lerpVec(from, to, Math.min(1, p * 1.4 + 0.01));
  const thin = Math.sin(p * Math.PI);
  stick(parts, "cone", head, tail, 0.05 + thin * 0.45, [1.8, 1.8, 1.5], 1);
  parts.add("ball", place(head, [thin, thin, thin]), [2, 2, 1.8], 1);
}

/** 岩を置く前に呼ぶ。 */
export function startMoon(land: Land): void {
  land.keepOff = (x, z, margin) => Math.abs(Math.hypot(x, z) - roverFar(Math.atan2(x, z))) < 1.7 + margin;
  land.moving = (parts, { time }) => {
    drawRover(parts, time);
    drawMeteor(parts, time);
  };
  land.things = (time) => {
    const { x, z, yaw } = roverAt(time);
    return [-0.8, 0.8].map((at, i) => ({ x: x - Math.sin(yaw) * at, y: 0, z: z - Math.cos(yaw) * at, size: 1.25, top: 1.6, ...(i === 0 && { mark: "🚙" }) }));
  };
}
