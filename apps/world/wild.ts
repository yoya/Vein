// 街以外の地形。どれも、始めに立つ所（中心から 7 m の輪）と、その後ろのカメラの周りは空けておく。

import type { Vec } from "./matrix.ts";
import { Land, RADIUS } from "./land.ts";

const WOOD: Vec = [0.5, 0.35, 0.23];
const SNOW: Vec = [0.96, 0.97, 0.99];
const FIRE: Vec = [1, 0.62, 0.25];

const mix = (a: Vec, b: Vec, t: number): Vec => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** 空いている所に、ばらまく。丘の上にも置く。margin は、ほかのものとの間。 */
function scatter(land: Land, count: number, margin: number, put: (x: number, y: number, z: number, size: number) => void): void {
  for (let i = 0; i < count; i++) {
    const [angle, far, size] = [land.random() * Math.PI * 2, 18 + Math.sqrt(land.random()) * (RADIUS - 20), land.between(0.8, 1.4)];
    const [x, z] = [Math.sin(angle) * far, Math.cos(angle) * far];
    if (land.isFree(x, z, margin)) put(x, land.floorAt(x, 99, z), z, size);
  }
}

/** とがった木。tip は、先のほうの色。 */
function pine(land: Land, x: number, y: number, z: number, size: number, leaf: Vec, tip = leaf): void {
  land.put("tube", [x, y + 0.9 * size, z], [0.45 * size, 1.8 * size, 0.45 * size], WOOD);
  for (let n = 0; n < 4; n++) {
    const wide = (3.2 - n * 0.7) * size;
    land.put("cone", [x, y + (2.2 + n * 1.1) * size, z], [wide, 1.9 * size, wide], mix(leaf, tip, n / 3));
  }
  land.solids.push({ x, z, size: 0.25 * size, top: y + 5 * size });
}

function rock(land: Land, x: number, y: number, z: number, size: number, color: Vec): void {
  land.put("ball", [x, y + 0.2 * size, z], [1.8 * size, 1.3 * size, 1.5 * size], color, size * 9);
  land.solids.push({ x, z, size: 0.7 * size, top: y + 0.75 * size });
}

/** たき火と、丸太の腰かけ。 */
function campfire(land: Land): void {
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2;
    land.put("ball", [Math.sin(angle) * 0.9, 0.12, Math.cos(angle) * 0.9], [0.45, 0.35, 0.45], [0.55, 0.54, 0.52]);
  }
  for (const yaw of [0.3, 1.4, 2.5]) land.put("box", [0, 0.2, 0], [1.3, 0.2, 0.2], WOOD, yaw);
  land.put("cone", [0, 0.75, 0], [0.8, 1.2, 0.8], FIRE, 0, 1);
  land.put("cone", [0.1, 0.55, 0.1], [0.5, 0.8, 0.5], [1, 0.85, 0.45], 0, 1);
  land.solids.push({ x: 0, z: 0, size: 1, top: 1.2 });
  for (let i = 0; i < 4; i++) {
    const yaw = (i * Math.PI) / 2 + 0.4;
    const [x, z] = [Math.sin(yaw) * 3.4, Math.cos(yaw) * 3.4];
    land.put("box", [x, 0.22, z], [2, 0.44, 0.6], WOOD, yaw);
    land.solids.push({ x, z, size: 0.6, top: 0.44 });
  }
  land.places.push(["たき火", 0, 5.5]);
}

/** 森。池、乗れるきのこ、大きな木の丘。 */
export function buildForest(): Land {
  const land = new Land(1201);
  land.sky = [0.76, 0.88, 0.85];
  land.ground([0.8, 0.78, 0.58], [0.36, 0.58, 0.33]);
  land.put("tube", [0, -0.48, 0], [30, 1, 30], [0.5, 0.68, 0.38]);
  campfire(land);

  // 池と桟橋。
  land.put("tube", [-32, -0.475, 12], [25, 1, 25], [0.72, 0.68, 0.5]);
  land.put("tube", [-32, -0.465, 12], [22, 1, 22], [0.35, 0.66, 0.72], 0, 0.15);
  land.put("box", [-26, 0.3, 12], [12, 0.2, 2.4], WOOD);
  for (const x of [-31, -26, -21]) for (const z of [11, 13]) land.put("tube", [x, 0.4, z], [0.25, 0.8, 0.25], mix(WOOD, [0, 0, 0], 0.3));
  land.solids.push({ x: -26, z: 12, size: 6, depth: 1.2, top: 0.4 });
  for (const [x, z] of [[-38, 7], [-35, 18], [-40, 14], [-33, 4]] as const) land.put("tube", [x, 0.05, z], [1.5, 0.04, 1.5], [0.3, 0.62, 0.35]);
  // 池の中には、木を植えない。
  const pond = { x: -32, z: 12, size: 11, top: 0 };
  land.solids.push(pond);

  // 大きな木の丘。
  land.hill(28, -26, 15, 5, 4.8, (up) => mix([0.38, 0.6, 0.34], [0.55, 0.74, 0.42], up));
  land.put("tube", [28, 9.3, -26], [2.6, 9, 2.6], WOOD);
  for (const [x, y, z, size] of [[0, 15, 0, 10], [-4, 13, 2, 7], [4, 13.5, 1.5, 7], [0, 13, -4, 7], [1, 17.5, 0, 6.5]] as const) {
    land.put("ball", [28 + x, y, -26 + z], [size, size * 0.75, size], mix([0.25, 0.52, 0.28], [0.42, 0.68, 0.34], (y - 13) / 5));
  }
  land.solids.push({ x: 28, z: -26, size: 1.3, top: 16 });

  // きのこ。跳べば乗れる。
  for (const [x, z, size] of [[17, 18, 1], [20, 20.5, 1.5], [24, 20, 2.1], [-18, -20, 1], [-21, -18, 1.5], [-15, -26, 1.2]] as const) {
    const [wide, top] = [1.3 * size, 1 * size];
    land.put("tube", [x, top / 2, z], [0.7 * size, top, 0.7 * size], [0.95, 0.91, 0.82]);
    land.put("ball", [x, top, z], [2 * wide, 0.9 * size, 2 * wide], [0.83, 0.3, 0.25]);
    for (const a of [0.5, 2.6, 4.7]) {
      land.put("ball", [x + Math.sin(a) * wide * 0.5, top + 0.36 * size, z + Math.cos(a) * wide * 0.5], [0.4 * size, 0.18 * size, 0.4 * size], SNOW);
    }
    land.solids.push({ x, z, size: wide * 0.85, top: top + 0.35 * size });
  }

  scatter(land, 190, 2, (x, y, z, size) => pine(land, x, y, z, size, mix([0.16, 0.42, 0.27], [0.3, 0.55, 0.3], land.random())));
  scatter(land, 50, 0.8, (x, y, z, size) => rock(land, x, y, z, size * 0.6, [0.58, 0.6, 0.55]));
  land.places.push(["池", -32, 12], ["大きな木", 28, -26]);
  return land;
}

/** 雪山。歩いて頂上まで登れる。 */
export function buildSnow(): Land {
  const land = new Land(3776);
  land.sky = [0.78, 0.86, 0.94];
  land.sea = [0.42, 0.6, 0.72];
  land.ground([0.78, 0.87, 0.93], [0.91, 0.94, 0.97]);
  land.put("tube", [0, -0.48, 0], [30, 1, 30], [0.85, 0.9, 0.95]);

  // 大きな雪だるま。
  for (const [y, size] of [[1.1, 2.6], [2.8, 1.9]] as const) land.put("ball", [0, y, 0], [size, size, size], SNOW);
  land.put("tube", [0, 3.75, 0], [1.3, 0.12, 1.3], [0.8, 0.3, 0.27]);
  land.put("tube", [0, 4.1, 0], [0.85, 0.7, 0.85], [0.8, 0.3, 0.27]);
  for (const side of [-1, 1]) land.put("ball", [side * 0.32, 3.05, 0.84], [0.16, 0.2, 0.12], [0.1, 0.1, 0.12]);
  land.put("ball", [0, 2.8, 1], [0.2, 0.2, 0.7], [0.95, 0.55, 0.2]);
  for (const y of [0.9, 1.35]) land.put("ball", [0, y, 1.28], [0.18, 0.18, 0.12], [0.1, 0.1, 0.12]);
  land.solids.push({ x: 0, z: 0, size: 1.3, top: 4.4 });

  // 山と、頂上の旗。
  const stone: Vec = [0.55, 0.6, 0.68];
  land.hill(0, -37, 20, 2.5, 13.2, (up) => (up > 0.4 ? [1.08, 1.09, 1.12] : mix(stone, [0.75, 0.8, 0.87], up / 0.4)));
  land.hill(-27, -31, 13, 2, 6, (up) => mix(stone, SNOW, up));
  land.hill(27, -33, 12, 2, 4.8, (up) => mix(stone, SNOW, up));
  land.put("tube", [0, 14.7, -37], [0.12, 3, 0.12], WOOD);
  land.put("box", [0.75, 15.7, -37], [1.4, 0.8, 0.06], [0.85, 0.3, 0.28], 0, 0.3);
  land.solids.push({ x: 0, z: -37, size: 0.1, top: 16.2 });

  // 凍った湖。
  land.put("tube", [-32, -0.47, 14], [26, 1, 26], SNOW);
  land.put("tube", [-32, -0.46, 14], [23, 1, 23], [0.68, 0.85, 0.94], 0, 0.15);
  land.solids.push({ x: -32, z: 14, size: 11.5, top: 0 });

  // 山小屋。
  for (const [x, z, face] of [[24, 14, -1], [32, 26, -1], [18, 32, -1]] as const) {
    land.put("box", [x, 1.5, z], [6, 3, 5], [0.6, 0.42, 0.28]);
    for (let n = 0; n < 5; n++) land.put("box", [x, 3.2 + n * 0.42, z], [6.8 * (1 - n * 0.2), 0.44, 5.8], n > 0 ? SNOW : [0.82, 0.87, 0.93]);
    land.put("box", [x + 1.9, 4.6, z + 1], [0.8, 2, 0.8], stone);
    land.put("box", [x, 1.05, z + face * 2.5], [1.1, 2.1, 0.12], [0.35, 0.24, 0.17]);
    for (const side of [-1.9, 1.9]) land.put("box", [x + side, 1.7, z + face * 2.5], [0.9, 0.9, 0.12], [1, 0.86, 0.5], 0, 0.9);
    land.solids.push({ x, z, size: 3, depth: 2.5, top: 5 });
  }

  scatter(land, 120, 2, (x, y, z, size) => pine(land, x, y, z, size, [0.24, 0.45, 0.4], SNOW));
  scatter(land, 30, 1, (x, y, z, size) => rock(land, x, y, z, size * 0.7, mix(stone, SNOW, 0.5)));
  land.places.push(["雪だるま", 0, 5.5], ["山頂", 0, -37], ["凍った湖", -32, 14], ["山小屋", 25, 21]);
  return land;
}

/** 砂漠。オアシス、登れるピラミッド、遺跡。 */
export function buildDesert(): Land {
  const land = new Land(2560);
  land.sky = [0.96, 0.87, 0.73];
  land.sea = [0.88, 0.74, 0.5];
  const sand: Vec = [0.93, 0.8, 0.56];
  const block: Vec = [0.85, 0.7, 0.45];
  land.ground([0.9, 0.77, 0.53], sand);

  // オアシス。水は浅く、歩いて渡れる。
  land.put("tube", [0, -0.48, 0], [12, 1, 12], [0.56, 0.7, 0.38]);
  land.put("tube", [0, -0.47, 0], [9, 1, 9], [0.3, 0.68, 0.74], 0, 0.2);
  const palm = (x: number, y: number, z: number, size: number) => {
    for (let n = 0; n < 10; n++) land.put("tube", [x + n * n * 0.01 * size, y + (n + 0.5) * 0.45 * size, z], [(0.5 - n * 0.015) * size, 0.47 * size, (0.5 - n * 0.015) * size], n % 2 ? WOOD : [0.6, 0.44, 0.28]);
    const [tx, ty] = [x + 0.85 * size, y + 4.55 * size];
    for (let n = 0; n < 7; n++) {
      const yaw = (n / 7) * Math.PI * 2;
      for (const [far, down, long] of [[0.8, 0, 1.7], [2, 0.45, 1.4]] as const) {
        land.put("ball", [tx + Math.sin(yaw) * far * size, ty - down * size, z + Math.cos(yaw) * far * size], [0.6 * size, 0.16 * size, long * size], [0.32, 0.58, 0.28], yaw);
      }
    }
    land.solids.push({ x, z, size: 0.25 * size, top: y + 4.6 * size });
  };
  for (const [x, z, size] of [[3.5, 3.2, 1], [-3.9, 2.6, 1.15], [-2.5, -4.2, 0.95]] as const) palm(x, 0, z, size);

  // ピラミッド。1 段ずつ、歩いて登れる。
  for (const [x, z, half, count] of [[0, -36, 14, 22], [30, -25, 8, 12], [-28, -30, 9, 13]] as const) {
    for (let n = 0; n < count; n++) {
      const size = half * (1 - n / count) + 0.4;
      land.put("box", [x, (n + 0.5) * 0.4, z], [2 * size, 0.4, 2 * size], n % 2 ? block : mix(block, sand, 0.45));
      land.solids.push({ x, z, size, depth: size, top: (n + 1) * 0.4 });
    }
  }

  // 遺跡の柱。折れたものもある。
  for (let i = 0; i < 10; i++) {
    const [x, z, height] = [24 + (i % 5) * 4, 14 + Math.floor(i / 5) * 9, [5, 2.2, 5, 3.4, 5, 5, 5, 1.2, 5, 2.8][i]!];
    land.put("box", [x, 0.2, z], [1.9, 0.4, 1.9], block);
    land.put("tube", [x, height / 2, z], [1.2, height, 1.2], [0.9, 0.8, 0.62]);
    land.solids.push({ x, z, size: 0.95, depth: 0.95, top: 0.4 }, { x, z, size: 0.6, top: height });
    if (height === 5) land.put("box", [x, 5.15, z], [1.8, 0.3, 1.8], block);
  }

  land.hill(-34, 10, 15, 3, 2.8, (up) => mix(sand, [0.98, 0.88, 0.66], up));
  land.hill(-12, 38, 14, 3, 2.4, (up) => mix(sand, [0.98, 0.88, 0.66], up));
  scatter(land, 45, 2, (x, y, z, size) => {
    // サボテン。
    const green: Vec = [0.35, 0.58, 0.36];
    land.put("tube", [x, y + 1.1 * size, z], [0.6 * size, 2.2 * size, 0.6 * size], green);
    land.put("ball", [x, y + 2.2 * size, z], [0.6 * size, 0.6 * size, 0.6 * size], green);
    for (const side of [-1, 1]) {
      const low = side < 0 ? 0.9 : 1.3;
      land.put("box", [x + side * 0.45 * size, y + low * size, z], [0.6 * size, 0.3 * size, 0.3 * size], green);
      land.put("tube", [x + side * 0.75 * size, y + (low + 0.35) * size, z], [0.34 * size, 0.9 * size, 0.34 * size], green);
      land.put("ball", [x + side * 0.75 * size, y + (low + 0.8) * size, z], [0.34 * size, 0.34 * size, 0.34 * size], green);
    }
    land.solids.push({ x, z, size: 0.5 * size, top: y + 2.4 * size });
  });
  scatter(land, 12, 3, palm);
  scatter(land, 35, 1, (x, y, z, size) => rock(land, x, y, z, size * 0.6, [0.76, 0.6, 0.42]));
  land.places.push(["オアシス", 0, 5.5], ["ピラミッド", 0, -36], ["遺跡", 32, 18.5]);
  return land;
}

/** 月面。高く跳べる。 */
export function buildMoon(): Land {
  const land = new Land(1969);
  land.sky = [0.04, 0.05, 0.11];
  land.sea = [0.4, 0.41, 0.46];
  land.gravity = 5;
  const dust: Vec = [0.66, 0.67, 0.71];
  const metal: Vec = [0.9, 0.91, 0.94];
  const gold: Vec = [0.87, 0.68, 0.32];
  land.ground([0.55, 0.56, 0.61], dust);

  // 着陸船。
  land.put("tube", [0, 1.7, 0], [3, 1.4, 3], gold);
  land.put("ball", [0, 3.1, 0], [2.6, 2.3, 2.6], metal);
  land.put("box", [0, 3.1, 1.15], [1, 0.7, 0.3], [0.3, 0.6, 0.72], 0, 0.6);
  land.put("cone", [0, 0.75, 0], [1.5, 0.9, 1.5], [0.35, 0.36, 0.4]);
  for (let i = 0; i < 4; i++) {
    const angle = ((i + 0.5) * Math.PI) / 2;
    const [x, z] = [Math.sin(angle) * 2, Math.cos(angle) * 2];
    land.put("tube", [x, 0.8, z], [0.16, 1.6, 0.16], metal);
    land.put("box", [x * 0.85, 1.55, z * 0.85], [0.16, 0.16, 1], metal, angle);
    land.put("tube", [x, 0.08, z], [0.9, 0.16, 0.9], gold);
  }
  land.solids.push({ x: 0, z: 0, size: 1.9, top: 2.4 }, { x: 0, z: 0, size: 1.1, top: 4.2 });

  // 基地のドーム。
  for (const [x, z, size] of [[28, -20, 6], [38, -10, 4], [36, -28, 3.5]] as const) {
    land.put("tube", [x, 0.3, z], [2 * size + 0.6, 0.6, 2 * size + 0.6], metal);
    land.put("ball", [x, 0.5, z], [2 * size, 1.5 * size, 2 * size], [0.62, 0.8, 0.87], 0, 0.25);
    for (const tilt of [0, Math.PI / 2]) land.put("ball", [x, 0.5, z], [2 * size + 0.1, 1.5 * size + 0.1, 0.35], metal, tilt);
    land.solids.push({ x, z, size: size + 0.3, top: 0.6 }, { x, z, size: size * 0.9, top: 0.5 + size * 0.45 }, { x, z, size: size * 0.55, top: 0.5 + size * 0.7 });
  }

  // 探査車と旗。
  land.put("box", [20, 0.85, 17], [3, 0.35, 1.7], gold);
  land.put("box", [20.9, 1.3, 17], [0.5, 0.8, 1.2], metal);
  land.put("tube", [18.9, 1.9, 17], [0.08, 1.9, 0.08], metal);
  land.put("ball", [18.9, 2.9, 17], [1, 0.3, 1], metal);
  for (const x of [18.9, 20, 21.1]) for (const z of [16, 18]) land.put("ball", [x, 0.42, z], [0.84, 0.84, 0.4], [0.3, 0.31, 0.35]);
  land.solids.push({ x: 20, z: 17, size: 1.6, depth: 1.1, top: 1.05 });
  land.put("tube", [-17, 1.6, -8], [0.1, 3.2, 0.1], metal);
  land.put("box", [-16.2, 2.7, -8], [1.5, 0.9, 0.06], [0.13, 0.6, 0.42], 0, 0.5);
  land.solids.push({ x: -17, z: -8, size: 0.1, top: 3.2 });

  // クレーター。縁は低い丘で、中は暗い。
  for (const [x, z, size] of [[-30, 20, 11], [14, 38, 8], [-10, -36, 9], [44, 14, 6], [-44, -6, 5], [-14, 24, 4], [20, -44, 5]] as const) {
    land.put("tube", [x, -0.3, z], [2 * size, 1, 2 * size], mix(dust, [1, 1, 1], 0.25));
    land.put("tube", [x, -0.29, z], [1.7 * size, 1, 1.7 * size], [0.48, 0.49, 0.54]);
    land.put("tube", [x, -0.28, z], [1.2 * size, 1, 1.2 * size], [0.42, 0.43, 0.48]);
    land.solids.push({ x, z, size, top: 0.2, hill: true });
  }
  land.hill(-34, -28, 14, 3, 6.4, (up) => mix([0.56, 0.57, 0.62], [0.8, 0.81, 0.85], up));
  scatter(land, 90, 1, (x, y, z, size) => rock(land, x, y, z, size * land.between(0.4, 1.3), [0.52, 0.53, 0.58]));

  // 空の地球と星。歩いては行けないので、地図には載せない。
  const far = (x: number, y: number, z: number, size: number, color: Vec) => {
    land.parts.add("ball", new Float32Array([size, 0, 0, 0, 0, size, 0, 0, 0, 0, size, 0, x, y, z, 1]), color, 1);
  };
  far(-48, 42, -72, 15, [0.3, 0.6, 0.95]);
  far(-45, 44, -67.5, 8, [0.45, 0.8, 0.5]);
  far(-52, 38, -68.5, 7, [0.9, 0.95, 1]);
  for (let i = 0; i < 130; i++) {
    const [angle, up] = [land.random() * Math.PI * 2, land.between(0.12, 1.3)];
    far(Math.sin(angle) * Math.cos(up) * 120, Math.sin(up) * 120, Math.cos(angle) * Math.cos(up) * 120, land.between(0.3, 0.9), [1.6, 1.6, 1.5]);
  }
  land.places.push(["着陸船", 0, 5.5], ["基地", 32, -18], ["クレーター", -30, 20], ["丘", -34, -28]);
  return land;
}
