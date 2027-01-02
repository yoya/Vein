// 街以外の地形。どれも、始めに立つ所（中心から 7 m の輪）と、その後ろのカメラの周りは空けておく。

import type { Vec } from "./matrix.ts";
import { Land, RADIUS } from "./land.ts";
import { startDesert, startForest, startMoon, startSnow } from "./life-wild.ts";
import { BISCUIT, BLACK, CERULEAN, CLOUD, LEAF, LEMON, MILK, OCHRE, ORANGE, SAP, SKY, SNOWFIELD, UMBER, VERMILION, VIRIDIAN, WISTERIA, mix } from "./palette.ts";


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
  land.put("tube", [x, y + 0.9 * size, z], [0.45 * size, 1.8 * size, 0.45 * size], UMBER);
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
    land.put("ball", [Math.sin(angle) * 0.9, 0.12, Math.cos(angle) * 0.9], [0.45, 0.35, 0.45], CLOUD);
  }
  for (const yaw of [0.3, 1.4, 2.5]) land.put("box", [0, 0.2, 0], [1.3, 0.2, 0.2], UMBER, yaw);
  land.put("cone", [0, 0.75, 0], [0.8, 1.2, 0.8], ORANGE, 0, 1);
  land.put("cone", [0.1, 0.55, 0.1], [0.5, 0.8, 0.5], LEMON, 0, 1);
  land.solids.push({ x: 0, z: 0, size: 1, top: 1.2 });
  for (let i = 0; i < 4; i++) {
    const yaw = (i * Math.PI) / 2 + 0.4;
    const [x, z] = [Math.sin(yaw) * 3.4, Math.cos(yaw) * 3.4];
    land.put("box", [x, 0.22, z], [2, 0.44, 0.6], UMBER, yaw);
    land.solids.push({ x, z, size: 0.6, top: 0.44 });
  }
  land.places.push(["たき火", 0, 5.5]);
}

/** 森。池、乗れるきのこ、大きな木の丘。 */
export function buildForest(): Land {
  const land = new Land(1201);
  land.sky = mix(SKY, LEAF, 0.25);
  land.ground(mix(BISCUIT, OCHRE, 0.5), SAP);
  land.put("tube", [0, -0.48, 0], [30, 1, 30], mix(LEAF, SAP, 0.3));
  campfire(land);

  // 池と桟橋。
  land.put("tube", [-32, -0.475, 12], [25, 1, 25], mix(BISCUIT, OCHRE, 0.5));
  land.put("tube", [-32, -0.465, 12], [22, 1, 22], mix(CERULEAN, SKY, 0.4), 0, 0.15);
  land.put("box", [-26, 0.3, 12], [12, 0.2, 2.4], UMBER);
  for (const x of [-31, -26, -21]) for (const z of [11, 13]) land.put("tube", [x, 0.4, z], [0.25, 0.8, 0.25], mix(UMBER, BLACK, 0.3));
  land.solids.push({ x: -26, z: 12, size: 6, depth: 1.2, top: 0.4 });
  for (const [x, z] of [[-38, 7], [-35, 18], [-40, 14], [-33, 4]] as const) land.put("tube", [x, 0.05, z], [1.5, 0.04, 1.5], SAP);
  // 池の中には、木を植えない。
  const pond = { x: -32, z: 12, size: 11, top: 0 };
  land.solids.push(pond);

  // 大きな木の丘。
  land.hill(28, -26, 15, 5, 4.8, (up) => mix(SAP, LEAF, up * 0.6));
  land.put("tube", [28, 9.3, -26], [2.6, 9, 2.6], UMBER);
  for (const [x, y, z, size] of [[0, 15, 0, 10], [-4, 13, 2, 7], [4, 13.5, 1.5, 7], [0, 13, -4, 7], [1, 17.5, 0, 6.5]] as const) {
    land.put("ball", [28 + x, y, -26 + z], [size, size * 0.75, size], mix(SAP, LEAF, (y - 13) / 10));
  }
  land.solids.push({ x: 28, z: -26, size: 1.3, top: 16 });

  // きのこ。跳べば乗れる。
  for (const [x, z, size] of [[17, 18, 1], [20, 20.5, 1.5], [24, 20, 2.1], [-18, -20, 1], [-21, -18, 1.5], [-15, -26, 1.2]] as const) {
    const [wide, top] = [1.3 * size, 1 * size];
    land.put("tube", [x, top / 2, z], [0.7 * size, top, 0.7 * size], MILK);
    land.put("ball", [x, top, z], [2 * wide, 0.9 * size, 2 * wide], VERMILION);
    for (const a of [0.5, 2.6, 4.7]) {
      land.put("ball", [x + Math.sin(a) * wide * 0.5, top + 0.36 * size, z + Math.cos(a) * wide * 0.5], [0.4 * size, 0.18 * size, 0.4 * size], MILK);
    }
    land.solids.push({ x, z, size: wide * 0.85, top: top + 0.35 * size });
  }

  scatter(land, 190, 2, (x, y, z, size) => pine(land, x, y, z, size, mix(VIRIDIAN, SAP, land.random())));
  scatter(land, 50, 0.8, (x, y, z, size) => rock(land, x, y, z, size * 0.6, CLOUD));
  startForest(land);
  land.places.push(["池", -32, 12], ["大きな木", 28, -26]);
  return land;
}

/** 雪山。歩いて頂上まで登れる。 */
export function buildSnow(): Land {
  const land = new Land(3776);
  land.sky = mix(SKY, MILK, 0.4);
  land.sea = mix(CERULEAN, SKY, 0.4);
  land.ground(SKY, mix(SNOWFIELD, MILK, 0.3));
  land.put("tube", [0, -0.48, 0], [30, 1, 30], SNOWFIELD);

  // 大きな雪だるま。
  for (const [y, size] of [[1.1, 2.6], [2.8, 1.9]] as const) land.put("ball", [0, y, 0], [size, size, size], MILK);
  land.put("tube", [0, 3.75, 0], [1.3, 0.12, 1.3], VERMILION);
  land.put("tube", [0, 4.1, 0], [0.85, 0.7, 0.85], VERMILION);
  for (const side of [-1, 1]) land.put("ball", [side * 0.32, 3.05, 0.84], [0.16, 0.2, 0.12], BLACK);
  land.put("ball", [0, 2.8, 1], [0.2, 0.2, 0.7], ORANGE);
  for (const y of [0.9, 1.35]) land.put("ball", [0, y, 1.28], [0.18, 0.18, 0.12], BLACK);
  land.solids.push({ x: 0, z: 0, size: 1.3, top: 4.4 });

  // 山と、頂上の旗。
  land.hill(0, -37, 20, 2.5, 13.2, (up) => (up > 0.4 ? MILK : CLOUD));
  land.hill(-27, -31, 13, 2, 6, (up) => mix(CLOUD, MILK, up));
  land.hill(27, -33, 12, 2, 4.8, (up) => mix(CLOUD, MILK, up));
  land.put("tube", [0, 14.7, -37], [0.12, 3, 0.12], UMBER);
  land.put("box", [0.75, 15.7, -37], [1.4, 0.8, 0.06], VERMILION, 0, 0.3);
  land.solids.push({ x: 0, z: -37, size: 0.1, top: 16.2 });

  startSnow(land);

  // 凍った湖。
  land.put("tube", [-32, -0.47, 14], [26, 1, 26], MILK);
  land.put("tube", [-32, -0.46, 14], [23, 1, 23], SKY, 0, 0.15);
  land.solids.push({ x: -32, z: 14, size: 11.5, top: 0 });

  // 山小屋。
  for (const [x, z, face] of [[24, 14, -1], [32, 26, -1], [18, 32, -1]] as const) {
    land.put("box", [x, 1.5, z], [6, 3, 5], mix(UMBER, OCHRE, 0.25));
    for (let n = 0; n < 5; n++) land.put("box", [x, 3.2 + n * 0.42, z], [6.8 * (1 - n * 0.2), 0.44, 5.8], n > 0 ? MILK : mix(MILK, SKY, 0.4));
    land.put("box", [x + 1.9, 4.6, z + 1], [0.8, 2, 0.8], CLOUD);
    land.put("box", [x, 1.05, z + face * 2.5], [1.1, 2.1, 0.12], mix(UMBER, BLACK, 0.4));
    for (const side of [-1.9, 1.9]) land.put("box", [x + side, 1.7, z + face * 2.5], [0.9, 0.9, 0.12], LEMON, 0, 0.9);
    land.solids.push({ x, z, size: 3, depth: 2.5, top: 5 });
  }

  scatter(land, 120, 2, (x, y, z, size) => pine(land, x, y, z, size, VIRIDIAN, MILK));
  scatter(land, 30, 1, (x, y, z, size) => rock(land, x, y, z, size * 0.7, mix(CLOUD, MILK, 0.5)));
  land.places.push(["雪だるま", 0, 5.5], ["山頂", 0, -37], ["凍った湖", -32, 14], ["山小屋", 25, 21]);
  return land;
}

/** 砂漠。オアシス、登れるピラミッド、遺跡。 */
export function buildDesert(): Land {
  const land = new Land(2560);
  land.sky = mix(BISCUIT, MILK, 0.45);
  land.sea = mix(BISCUIT, OCHRE, 0.3);
  const sand = mix(BISCUIT, OCHRE, 0.2);
  const block = mix(BISCUIT, OCHRE, 0.5);
  land.ground(mix(BISCUIT, OCHRE, 0.3), sand);

  // オアシス。水は浅く、歩いて渡れる。
  land.put("tube", [0, -0.48, 0], [12, 1, 12], mix(LEAF, SAP, 0.15));
  land.put("tube", [0, -0.47, 0], [9, 1, 9], mix(CERULEAN, SKY, 0.4), 0, 0.2);
  const palm = (x: number, y: number, z: number, size: number) => {
    for (let n = 0; n < 10; n++) land.put("tube", [x + n * n * 0.01 * size, y + (n + 0.5) * 0.45 * size, z], [(0.5 - n * 0.015) * size, 0.47 * size, (0.5 - n * 0.015) * size], n % 2 ? UMBER : mix(UMBER, OCHRE, 0.25));
    const [tx, ty] = [x + 0.85 * size, y + 4.55 * size];
    for (let n = 0; n < 7; n++) {
      const yaw = (n / 7) * Math.PI * 2;
      for (const [far, down, long] of [[0.8, 0, 1.7], [2, 0.45, 1.4]] as const) {
        land.put("ball", [tx + Math.sin(yaw) * far * size, ty - down * size, z + Math.cos(yaw) * far * size], [0.6 * size, 0.16 * size, long * size], SAP, yaw);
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
    land.put("tube", [x, height / 2, z], [1.2, height, 1.2], BISCUIT);
    land.solids.push({ x, z, size: 0.95, depth: 0.95, top: 0.4 }, { x, z, size: 0.6, top: height });
    if (height === 5) land.put("box", [x, 5.15, z], [1.8, 0.3, 1.8], block);
  }

  land.hill(-34, 10, 15, 3, 2.8, (up) => mix(sand, BISCUIT, up));
  land.hill(-12, 38, 14, 3, 2.4, (up) => mix(sand, BISCUIT, up));
  startDesert(land);
  scatter(land, 45, 2, (x, y, z, size) => {
    // サボテン。
    land.put("tube", [x, y + 1.1 * size, z], [0.6 * size, 2.2 * size, 0.6 * size], SAP);
    land.put("ball", [x, y + 2.2 * size, z], [0.6 * size, 0.6 * size, 0.6 * size], SAP);
    for (const side of [-1, 1]) {
      const low = side < 0 ? 0.9 : 1.3;
      land.put("box", [x + side * 0.45 * size, y + low * size, z], [0.6 * size, 0.3 * size, 0.3 * size], SAP);
      land.put("tube", [x + side * 0.75 * size, y + (low + 0.35) * size, z], [0.34 * size, 0.9 * size, 0.34 * size], SAP);
      land.put("ball", [x + side * 0.75 * size, y + (low + 0.8) * size, z], [0.34 * size, 0.34 * size, 0.34 * size], SAP);
    }
    land.solids.push({ x, z, size: 0.5 * size, top: y + 2.4 * size });
  });
  scatter(land, 12, 3, palm);
  scatter(land, 35, 1, (x, y, z, size) => rock(land, x, y, z, size * 0.6, mix(OCHRE, UMBER, 0.2)));
  land.places.push(["オアシス", 0, 5.5], ["ピラミッド", 0, -36], ["遺跡", 32, 18.5]);
  return land;
}

/** 月面。高く跳べる。 */
export function buildMoon(): Land {
  const land = new Land(1969);
  land.sky = mix(BLACK, [0, 0.02, 0.12], 0.75); // 夜空だけは、墨より暗くする。
  land.airless = true;
  land.sea = mix(CLOUD, BLACK, 0.4);
  land.gravity = 5;
  const dust = mix(CLOUD, WISTERIA, 0.35);
  const metal = mix(MILK, CLOUD, 0.2);
  land.ground(mix(CLOUD, BLACK, 0.15), dust);

  // 着陸船。
  land.put("tube", [0, 1.7, 0], [3, 1.4, 3], OCHRE);
  land.put("ball", [0, 3.1, 0], [2.6, 2.3, 2.6], metal);
  land.put("box", [0, 3.1, 1.15], [1, 0.7, 0.3], CERULEAN, 0, 0.6);
  land.put("cone", [0, 0.75, 0], [1.5, 0.9, 1.5], mix(CLOUD, BLACK, 0.7));
  for (let i = 0; i < 4; i++) {
    const angle = ((i + 0.5) * Math.PI) / 2;
    const [x, z] = [Math.sin(angle) * 2, Math.cos(angle) * 2];
    land.put("tube", [x, 0.8, z], [0.16, 1.6, 0.16], metal);
    land.put("box", [x * 0.85, 1.55, z * 0.85], [0.16, 0.16, 1], metal, angle);
    land.put("tube", [x, 0.08, z], [0.9, 0.16, 0.9], OCHRE);
  }
  land.solids.push({ x: 0, z: 0, size: 1.9, top: 2.4 }, { x: 0, z: 0, size: 1.1, top: 4.2 });

  // 基地のドーム。
  for (const [x, z, size] of [[28, -20, 6], [38, -10, 4], [36, -28, 3.5]] as const) {
    land.put("tube", [x, 0.3, z], [2 * size + 0.6, 0.6, 2 * size + 0.6], metal);
    land.put("ball", [x, 0.5, z], [2 * size, 1.5 * size, 2 * size], SKY, 0, 0.25);
    for (const tilt of [0, Math.PI / 2]) land.put("ball", [x, 0.5, z], [2 * size + 0.1, 1.5 * size + 0.1, 0.35], metal, tilt);
    land.solids.push({ x, z, size: size + 0.3, top: 0.6 }, { x, z, size: size * 0.9, top: 0.5 + size * 0.45 }, { x, z, size: size * 0.55, top: 0.5 + size * 0.7 });
  }

  // 旗。探査車は走り回るので、startMoon で描く。
  startMoon(land);
  land.put("tube", [-17, 1.6, -8], [0.1, 3.2, 0.1], metal);
  land.put("box", [-16.2, 2.7, -8], [1.5, 0.9, 0.06], VIRIDIAN, 0, 0.5);
  land.solids.push({ x: -17, z: -8, size: 0.1, top: 3.2 });

  // クレーター。縁は低い丘で、中は暗い。
  for (const [x, z, size] of [[-30, 20, 11], [14, 38, 8], [-10, -36, 9], [44, 14, 6], [-44, -6, 5], [-14, 24, 4], [20, -44, 5]] as const) {
    land.put("tube", [x, -0.3, z], [2 * size, 1, 2 * size], mix(CLOUD, MILK, 0.35));
    land.put("tube", [x, -0.29, z], [1.7 * size, 1, 1.7 * size], mix(CLOUD, BLACK, 0.25));
    land.put("tube", [x, -0.28, z], [1.2 * size, 1, 1.2 * size], mix(CLOUD, BLACK, 0.35));
    land.solids.push({ x, z, size, top: 0.2, hill: true });
  }
  land.hill(-34, -28, 14, 3, 6.4, (up) => mix(CLOUD, MILK, up * 0.6));
  scatter(land, 90, 1, (x, y, z, size) => rock(land, x, y, z, size * land.between(0.4, 1.3), mix(CLOUD, BLACK, 0.15)));

  // 空の地球と星。歩いては行けないので、地図には載せない。
  const far = (x: number, y: number, z: number, size: number, color: Vec) => {
    land.parts.add("ball", new Float32Array([size, 0, 0, 0, 0, size, 0, 0, 0, 0, size, 0, x, y, z, 1]), color, 1);
  };
  far(-48, 42, -72, 15, CERULEAN);
  far(-45, 44, -67.5, 8, LEAF);
  far(-52, 38, -68.5, 7, MILK);
  for (let i = 0; i < 130; i++) {
    const [angle, up] = [land.random() * Math.PI * 2, land.between(0.12, 1.3)];
    far(Math.sin(angle) * Math.cos(up) * 120, Math.sin(up) * 120, Math.cos(angle) * Math.cos(up) * 120, land.between(0.3, 0.9), [1.6, 1.6, 1.5]);
  }
  land.places.push(["着陸船", 0, 5.5], ["基地", 32, -18], ["クレーター", -30, 20], ["丘", -34, -28]);
  return land;
}
