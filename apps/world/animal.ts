// デフォルメした動物の姿。頭を大きく、体と手足を小さくする。前は z の負の向き。

import { multiply, place } from "./draw.ts";
import type { Matrix, Parts, Shape, Vec } from "./draw.ts";

interface Look {
  name: string;
  fur: Vec;
  /** 口のまわりと、しっぽの先。 */
  pale: Vec;
  /** 手足と耳。なければ fur と同じ。 */
  limbs?: Vec;
  /** 瞳。なければ茶色。 */
  iris?: Vec;
  ears: "pointed" | "round" | "long" | "floppy" | "none";
  tail: "thin" | "puff" | "bushy" | "none";
}
const WHITE: Vec = [0.97, 0.95, 0.92];
const BLACK: Vec = [0.2, 0.21, 0.24];
const PINK: Vec = [0.96, 0.66, 0.68];
const ORANGE: Vec = [0.97, 0.62, 0.2];
const EYE: Vec = [0.13, 0.09, 0.1];
const BROWN: Vec = [0.5, 0.3, 0.2];

export const ANIMALS: Record<string, Look> = {
  cat: { name: "ねこ", fur: [0.95, 0.72, 0.42], pale: WHITE, iris: [0.3, 0.55, 0.4], ears: "pointed", tail: "thin" },
  dog: { name: "いぬ", fur: [0.87, 0.7, 0.5], pale: WHITE, limbs: [0.6, 0.42, 0.28], ears: "floppy", tail: "thin" },
  rabbit: { name: "うさぎ", fur: [0.96, 0.93, 0.9], pale: WHITE, iris: [0.68, 0.28, 0.36], ears: "long", tail: "puff" },
  bear: { name: "くま", fur: [0.62, 0.43, 0.3], pale: [0.9, 0.77, 0.6], ears: "round", tail: "puff" },
  panda: { name: "パンダ", fur: WHITE, pale: WHITE, limbs: BLACK, ears: "round", tail: "puff" },
  fox: { name: "きつね", fur: [0.93, 0.55, 0.25], pale: WHITE, limbs: [0.4, 0.26, 0.2], ears: "pointed", tail: "bushy" },
  penguin: { name: "ペンギン", fur: [0.27, 0.35, 0.48], pale: WHITE, iris: [0.25, 0.42, 0.65], ears: "none", tail: "none" },
  frog: { name: "かえる", fur: [0.52, 0.78, 0.38], pale: [0.85, 0.93, 0.66], ears: "none", tail: "none" },
};
/** 日陰でも顔が暗く沈まないようにする明るさ。 */
const SOFT = 0.3;
const IDS = Object.keys(ANIMALS);

/** 動物を送らない前の版や、知らない動物の人には、服の色から決めたものを見せる。 */
export const animalOf = (animal: string | undefined, hue: number): string =>
  animal !== undefined && Object.hasOwn(ANIMALS, animal) ? animal : IDS[hue % IDS.length]!;

export interface Motion {
  cloth: Vec;
  /** 足の振り。 */
  swing: number;
  /** 左右の腕を横へ上げる角度。 */
  raise: readonly [number, number];
  /** 声の大きさ。0〜1。 */
  loud: number;
  time: number;
  /** 細部も描くか。 */
  fine: boolean;
}

/** 足元が原点の body に、動物を 1 匹置く。 */
export function drawAnimal(parts: Parts, body: Matrix, id: string, { cloth, swing, raise, loud, time, fine }: Motion): void {
  const { fur, pale, limbs = fur, iris = BROWN, ears, tail } = ANIMALS[id]!;
  const add = (shape: Shape, at: Vec, size: Vec, paint: Vec, parent = body, pitch = 0, roll = 0, glow = SOFT) =>
    parts.add(shape, multiply(parent, place(at, size, 0, pitch, roll)), paint, glow);
  const joint = (at: Vec, yaw: number, pitch: number, roll = 0) => multiply(body, place(at, [1, 1, 1], yaw, pitch, roll));
  const penguin = id === "penguin";
  const frog = id === "frog";

  // 服を着た体と、大きな頭。
  add("ball", [0, 0.5, 0], [0.56, 0.58, 0.5], cloth);
  add("ball", [0, 1.08, 0], [0.92, 0.8, 0.8], fur);

  // 顔。目は顔の丸みに沿わせ、低めに、離して置く。まばたきは、動物ごとに少しずらす。
  const panda = id === "panda";
  const blink = (time + IDS.indexOf(id) * 0.7) % 4 < 0.12 ? 0.12 : 1;
  const [eyeX, eyeY, eyeZ, eyeYaw] = frog ? [0.26, 1.44, -0.225, 0.15] : penguin ? [0.21, 1.03, -0.4, 0.2] : [0.225, 1.04, -0.345, 0.45];
  for (const side of [-1, 1]) {
    if (penguin) add("ball", [side * 0.17, 1.0, -0.17], [0.46, 0.54, 0.48], pale);
    if (frog) add("ball", [side * 0.26, 1.42, -0.06], [0.36, 0.36, 0.34], fur);
    const eye = joint([side * eyeX, eyeY, eyeZ], -side * eyeYaw, 0);
    // 目のまわりの模様。犬は片目だけ。
    if (panda) add("ball", [side * 0.02, -0.02, 0.005], [0.27, 0.3, 0.06], BLACK, eye, 0, side * 0.6);
    if (id === "dog" && side === 1) add("ball", [0, 0.02, 0.015], [0.3, 0.34, 0.06], limbs, eye);
    const out = panda ? -0.022 : 0;
    add("ball", [0, 0, out], [0.18, 0.21 * blink, 0.05], panda ? [0.04, 0.03, 0.04] : EYE, eye);
    if (!fine) continue;
    if (blink === 1) {
      add("ball", [0, -0.04, out - 0.014], [0.125, 0.105, 0.034], iris, eye, 0, 0, 0.7);
      add("ball", [0.028, 0.045, out - 0.02], [0.075, 0.08, 0.034], [1, 1, 1], eye, 0, 0, 1);
      add("ball", [-0.035, -0.05, out - 0.024], [0.034, 0.034, 0.026], [1, 1, 1], eye, 0, 0, 1);
    }
    // 頬。
    add("ball", [0, 0, 0], [0.15, 0.085, 0.04], PINK, joint([side * 0.31, 0.9, penguin ? -0.33 : -0.25], -side * 0.8, 0));
    // 猫のひげ。
    if (id === "cat") for (const n of [0, 1]) add("tube", [side * 0.37, 0.95 - n * 0.06, -0.27], [0.012, 0.26, 0.012], WHITE, body, 0, Math.PI / 2 + side * (0.12 - n * 0.24));
  }
  if (id === "cat") {
    // 額の縞。
    for (const n of [-1, 0, 1]) add("ball", [n * 0.1, 1.37 - Math.abs(n) * 0.015, -0.25], [0.05, 0.2 - Math.abs(n) * 0.05, 0.1], [0.78, 0.48, 0.22], body, 0.75);
  }
  const mouth = 0.02 + loud * 0.14;
  if (penguin) {
    add("cone", [0, 0.95, -0.44], [0.16, 0.14, 0.09], ORANGE, body, -Math.PI / 2);
    if (fine) add("ball", [0, 0.89 - loud * 0.05, -0.4], [0.11, 0.04 + loud * 0.06, 0.1], ORANGE);
  } else if (frog) {
    add("ball", [0, 0.94, -0.14], [0.7, 0.44, 0.5], pale);
    if (fine) add("ball", [0, 0.97, -0.385], [0.3 - loud * 0.1, mouth, 0.05], [0.5, 0.25, 0.25]);
  } else {
    add("ball", [0, 0.91, -0.34], [0.31, 0.21, 0.2], pale);
    add("ball", [0, 0.965, -0.425], [0.085, 0.06, 0.05], id === "cat" || id === "rabbit" ? PINK : EYE);
    if (fine) add("ball", [0, 0.875, -0.43], [0.08, mouth, 0.04], [0.5, 0.22, 0.22]);
  }

  for (const side of [-1, 1]) {
    if (ears === "pointed") {
      add("cone", [side * 0.28, 1.5, 0], [0.32, 0.38, 0.2], limbs, body, 0, -side * 0.3);
      if (fine) add("cone", [side * 0.28, 1.47, -0.05], [0.19, 0.26, 0.14], PINK, body, 0, -side * 0.3);
    } else if (ears === "round") {
      add("ball", [side * 0.34, 1.42, 0], [0.32, 0.32, 0.18], limbs);
      if (fine) add("ball", [side * 0.34, 1.41, -0.06], [0.19, 0.19, 0.1], panda ? limbs : pale);
    } else if (ears === "long") {
      add("ball", [side * 0.19, 1.67, 0.02], [0.21, 0.62, 0.15], limbs, body, 0, -side * 0.15);
      add("ball", [side * 0.19, 1.67, -0.04], [0.11, 0.46, 0.08], PINK, body, 0, -side * 0.15);
    } else if (ears === "floppy") {
      add("ball", [side * 0.45, 1.14, 0], [0.17, 0.52, 0.3], limbs, body, 0, side * 0.25);
    }

    const leg = joint([side * 0.14, 0.3, 0], 0, side * swing);
    const foot = penguin ? ORANGE : limbs;
    add("ball", [0, -0.1, 0], [0.21, 0.34, 0.21], foot, leg);
    if (fine) add("ball", [0, -0.23, -0.05], [0.23, 0.14, 0.31], foot, leg);
    const arm = joint([side * 0.25, 0.67, 0], 0, -side * swing, side * raise[side < 0 ? 0 : 1]);
    add("ball", [0, -0.15, 0], [penguin ? 0.1 : 0.18, 0.38, 0.19], limbs, arm);
  }

  // しっぽは、付け根から後ろへ伸ばして、左右に振る。
  const root = joint([0, 0.4, 0.2], Math.sin(time * 4) * 0.35, 0);
  if (tail === "puff") add("ball", [0, 0, 0.08], [0.22, 0.22, 0.2], id === "rabbit" ? WHITE : limbs === BLACK ? WHITE : fur, root);
  if (tail === "thin") {
    add("ball", [0, 0.06, 0.16], [0.1, 0.1, 0.36], fur, root, -0.5);
    add("ball", [0, 0.25, 0.3], [0.1, 0.36, 0.1], fur, root, 0.15);
  }
  if (tail === "bushy") {
    add("ball", [0, 0.08, 0.27], [0.27, 0.29, 0.62], fur, root, -0.4);
    add("ball", [0, 0.18, 0.5], [0.2, 0.21, 0.26], pale, root, -0.4);
  }
}
