// 街。広場を家と木が囲む。

import { place } from "./matrix.ts";
import type { Parts } from "./draw.ts";
import type { Vec } from "./matrix.ts";
import { Land, RADIUS, gap } from "./land.ts";
import { buildRails, startTown } from "./life-town.ts";
import { BISCUIT, BLACK, CERULEAN, LEAF, LEMON, MILK, PINK, SAP, SKY, UMBER, VERMILION, VIRIDIAN, WISTERIA, mix } from "./palette.ts";


// 街頭時計の場所。
const CLOCK: Vec = [11, 4.3, -11];
/** 文字盤の向き。1 面は噴水を向く。 */
const FACES = [0, 1, 2, 3].map((i) => ((i + 0.5) * Math.PI) / 2);
/** 文字盤の上の細い棒。中心から from〜to の所に、12 時から時計回りに angle だけ傾けて置く。out は柱の中心からの距離。 */
function hand(parts: Parts, yaw: number, angle: number, from: number, to: number, width: number, out: number, color: Vec): void {
  const [far, right, up] = [(from + to) / 2, Math.sin(angle), Math.cos(angle)];
  parts.add("box", place([
    CLOCK[0] + Math.sin(yaw) * out + Math.cos(yaw) * right * far,
    CLOCK[1] + up * far,
    CLOCK[2] + Math.cos(yaw) * out - Math.sin(yaw) * right * far,
  ], [width, to - from, 0.02], yaw, 0, -angle), color, 0.5);
}

/** 街頭時計の針。見ている人の端末の時刻を指す。 */
export function drawClock(parts: Parts, now: Date): void {
  const seconds = now.getSeconds();
  const minutes = now.getMinutes() + seconds / 60;
  const hours = (now.getHours() % 12) + minutes / 60;
  for (const yaw of FACES) {
    hand(parts, yaw, (hours / 12) * Math.PI * 2, -0.08, 0.38, 0.085, 0.92, BLACK);
    hand(parts, yaw, (minutes / 60) * Math.PI * 2, -0.1, 0.58, 0.055, 0.945, BLACK);
    hand(parts, yaw, (seconds / 60) * Math.PI * 2, -0.14, 0.62, 0.02, 0.97, VERMILION);
  }
}

export function buildTown(): Land {
  const land = new Land(4848);
  const { solids } = land;
  const put = land.put.bind(land);
  const random = () => land.random();
  const between = (from: number, to: number) => land.between(from, to);
  land.places.push(["噴水", 0, 5.5], ["舞台", 0, -29], ["時計", 11, -13]);
  startTown(land, (parts, { now }) => drawClock(parts, now));

  // 海、砂浜、草地、広場、道。
  land.ground(mix(BISCUIT, MILK, 0.25), LEAF);
  put("tube", [0, -0.48, 0], [34, 1, 34], MILK);
  put("tube", [0, -0.47, 0], [26, 1, 26], mix(MILK, BISCUIT, 0.5));
  for (let i = 0; i < 4; i++) {
    const yaw = (i * Math.PI) / 2;
    put("box", [Math.sin(yaw) * 34, -0.485, Math.cos(yaw) * 34], [4.5, 1, 36], MILK, yaw);
  }

  buildRails(land);

  // 噴水。
  put("tube", [0, 0.25, 0], [6, 0.5, 6], MILK);
  put("tube", [0, 0.29, 0], [5.2, 0.5, 5.2], mix(CERULEAN, SKY, 0.55), 0, 0.2);
  put("tube", [0, 0.9, 0], [0.7, 1.8, 0.7], MILK);
  put("tube", [0, 1.8, 0], [2.4, 0.25, 2.4], MILK);
  put("ball", [0, 2.2, 0], [0.9, 0.9, 0.9], SKY, 0, 0.3);
  solids.push({ x: 0, z: 0, size: 3, top: 0.5 }, { x: 0, z: 0, size: 1.2, top: 2 });

  // 舞台。
  put("box", [0, 0.2, -23], [12, 0.4, 7], UMBER);
  put("box", [0, 2.6, -26.3], [12, 4.4, 0.3], VIRIDIAN);
  for (const x of [-5.8, 5.8]) {
    put("tube", [x, 2.6, -20], [0.25, 4.8, 0.25], MILK);
    put("ball", [x, 5.1, -20], [0.6, 0.6, 0.6], LEMON, 0, 1);
    solids.push({ x, z: -20, size: 0.15, top: 5 });
  }
  solids.push({ x: 0, z: -23, size: 6, depth: 3.5, top: 0.4 }, { x: 0, z: -26.3, size: 6, depth: 0.15, top: 4.8 });

  // 灯りとベンチ。
  for (let i = 0; i < 8; i++) {
    const angle = ((i + 0.5) / 8) * Math.PI * 2;
    const [x, z] = [Math.sin(angle) * 15.5, Math.cos(angle) * 15.5];
    put("tube", [x, 1.6, z], [0.16, 3.2, 0.16], BLACK);
    put("ball", [x, 3.4, z], [0.55, 0.55, 0.55], LEMON, 0, 1);
    solids.push({ x, z, size: 0.15, top: 3.4 });
    const [bx, bz] = [Math.sin(angle) * 10.5, Math.cos(angle) * 10.5];
    put("box", [bx, 0.38, bz], [2.2, 0.12, 0.7], UMBER, angle);
    for (const side of [-0.8, 0.8]) {
      put("box", [bx + Math.cos(angle) * side, 0.17, bz - Math.sin(angle) * side], [0.12, 0.34, 0.6], BLACK, angle);
    }
    solids.push({ x: bx, z: bz, size: 0.7, top: 0.44 });
  }

  // 街頭時計。四角い頭の 4 面に文字盤がある。針は動くので、drawClock で描く。
  // 始めに立つ所（半径 7 m）の後ろに来るカメラの、さらに外に置く。内側だと、始めから視界をふさぐことがある。
  {
    const [x, y, z] = CLOCK;
    put("tube", [x, 0.15, z], [1.1, 0.3, 1.1], MILK);
    put("tube", [x, 0.5, z], [0.55, 0.5, 0.55], VIRIDIAN);
    put("tube", [x, 1.9, z], [0.26, 3.4, 0.26], VIRIDIAN);
    put("box", CLOCK, [1.7, 1.7, 1.7], VIRIDIAN, FACES[0]);
    put("box", [x, y + 0.92, z], [2, 0.16, 2], MILK, FACES[0]);
    put("cone", [x, y + 1.3, z], [1.6, 0.6, 1.6], VIRIDIAN);
    put("ball", [x, y + 1.65, z], [0.25, 0.25, 0.25], LEMON, 0, 1);
    for (const yaw of FACES) {
      const at: Vec = [x + Math.sin(yaw) * 0.86, y, z + Math.cos(yaw) * 0.86];
      land.parts.add("tube", place(at, [1.5, 0.06, 1.5], yaw, Math.PI / 2), MILK, 0.7);
      for (let i = 0; i < 12; i++) {
        const long = i % 3 === 0;
        hand(land.parts, yaw, (i / 12) * Math.PI * 2, long ? 0.5 : 0.58, 0.68, long ? 0.07 : 0.035, 0.9, BLACK);
      }
    }
    solids.push({ x, z, size: 0.55, top: 0.3 }, { x, z, size: 0.28, top: y + 1.6 });
    land.hoods.push({ at: CLOCK, height: 1.4, size: 1.6 });
  }

  // 家。道を避けて、広場を囲む。
  const WALLS: Vec[] = [mix(MILK, BISCUIT, 0.3), mix(BISCUIT, PINK, 0.5), mix(MILK, LEAF, 0.3), mix(MILK, WISTERIA, 0.3)];
  const ROOFS: Vec[] = [VERMILION, VIRIDIAN, WISTERIA];
  for (let i = 0; i < 12; i++) {
    const angle = ((Math.floor(i / 3) + [0.22, 0.5, 0.78][i % 3]!) / 4) * Math.PI * 2;
    const far = i % 3 === 1 ? 40 : 34;
    const [x, z] = [Math.sin(angle) * far, Math.cos(angle) * far];
    const [w, h, d] = [between(5, 7), between(3.2, 5.5), between(5, 7)];
    put("box", [x, h / 2, z], [w, h, d], WALLS[i % 4]!);
    const roof = ROOFS[i % 3]!;
    for (let n = 0; n < 5; n++) put("box", [x, h + 0.2 + n * 0.4, z], [(w + 0.8) * (1 - n * 0.2), 0.42, d + 0.8], roof);
    // 広場を向く面に、戸と窓。
    const front = Math.abs(x) > Math.abs(z) ? [-Math.sign(x), 0] : [0, -Math.sign(z)];
    const [fx, fz] = front as [number, number];
    const face = (side: number, y: number, size: Vec, color: Vec, glow = 0) => {
      const at: Vec = [x + fx * (w / 2) + fz * side, y, z + fz * (d / 2) + fx * side];
      put("box", at, fx ? [size[2], size[1], size[0]] : size, color, 0, glow);
    };
    face(0, 1.05, [1.1, 2.1, 0.12], UMBER);
    for (const side of [-1.7, 1.7]) face(side, 1.7, [0.9, 0.9, 0.12], LEMON, 0.6);
    solids.push({ x, z, size: w / 2, depth: d / 2, top: h + 2 });
  }

  // 木。ほかのものに重なる所には植えない。
  for (let i = 0; i < 110; i++) {
    const [angle, far, size] = [random() * Math.PI * 2, between(19, RADIUS - 2), between(0.8, 1.4)];
    const [x, z] = [Math.sin(angle) * far, Math.cos(angle) * far];
    const [round, shade] = [random() < 0.55, random()];
    if (Math.min(Math.abs(x), Math.abs(z)) < 4.5 || land.keepOff!(x, z, 1.2) || solids.some((s) => gap(s, x, z) < 1.8)) continue;
    put("tube", [x, 1.1 * size, z], [0.4 * size, 2.2 * size, 0.4 * size], UMBER);
    if (round) {
      const leaf = mix(SAP, LEAF, shade * 0.35);
      put("ball", [x, 3.1 * size, z], [2.8 * size, 2.6 * size, 2.8 * size], leaf);
      put("ball", [x + 0.7 * size, 2.6 * size, z + 0.5 * size], [1.7 * size, 1.5 * size, 1.7 * size], leaf);
    } else {
      const leaf = mix(VIRIDIAN, SAP, shade * 0.35);
      for (let n = 0; n < 3; n++) put("cone", [x, (2.3 + n * 1.1) * size, z], [(2.9 - n * 0.7) * size, 1.8 * size, (2.9 - n * 0.7) * size], leaf);
    }
    solids.push({ x, z, size: 0.22 * size, top: 4 * size });
  }

  // 遠くの島。歩いては行けない。
  for (const [x, z, size] of [[-150, -110, 60], [120, -160, 75], [170, 70, 45], [-120, 150, 55]] as const) {
    put("ball", [x, -2, z], [size, size * 0.55, size * 0.8], mix(SAP, SKY, 0.4));
  }
  return land;
}
