// デフォルメした動物の姿。頭を大きく、体と手足を小さくする。前は z の負の向き。

import type { ANIMALS } from "../common/avatar.ts";
import { multiply, place } from "./matrix.ts";
import type { Parts, Shape } from "./draw.ts";
import type { Matrix, Vec } from "./matrix.ts";

interface Look {
  fur: Vec;
  /** 口のまわり、お腹、しっぽの先。 */
  pale: Vec;
  /** 手足と耳。なければ fur と同じ。 */
  limbs?: Vec;
  /** 瞳。なければ茶色。 */
  iris?: Vec;
  ears: "pointed" | "round" | "long" | "floppy" | "none";
  tail: "thin" | "puff" | "bushy" | "none";
}
const WHITE: Vec = [0.97, 0.95, 0.92];
const GINGER: Vec = [0.92, 0.52, 0.19];
const CHARCOAL: Vec = [0.24, 0.22, 0.24];
const PINK: Vec = [0.96, 0.66, 0.68];
const ORANGE: Vec = [0.97, 0.62, 0.2];
const BEAK: Vec = [0.95, 0.42, 0.22];
const CREST: Vec = [0.98, 0.8, 0.25];
const EYE: Vec = [0.13, 0.09, 0.1];
const BROWN: Vec = [0.5, 0.3, 0.2];

const LOOKS: Record<keyof typeof ANIMALS, Look> = {
  cat: { fur: WHITE, pale: WHITE, iris: [0.3, 0.55, 0.4], ears: "pointed", tail: "thin" },
  dog: { fur: [0.87, 0.7, 0.5], pale: WHITE, limbs: [0.6, 0.42, 0.28], ears: "floppy", tail: "thin" },
  rabbit: { fur: [0.96, 0.93, 0.9], pale: WHITE, iris: [0.68, 0.28, 0.36], ears: "long", tail: "puff" },
  bear: { fur: [0.62, 0.43, 0.3], pale: [0.9, 0.77, 0.6], ears: "round", tail: "puff" },
  panda: { fur: [0.64, 0.7, 0.76], pale: WHITE, ears: "round", tail: "none" },
  fox: { fur: [0.93, 0.55, 0.25], pale: WHITE, limbs: [0.4, 0.26, 0.2], ears: "pointed", tail: "bushy" },
  penguin: { fur: [0.2, 0.23, 0.32], pale: WHITE, iris: [0.72, 0.27, 0.2], ears: "none", tail: "none" },
  frog: { fur: [0.52, 0.78, 0.38], pale: [0.85, 0.93, 0.66], ears: "none", tail: "none" },
};
/** 日陰でも顔が暗く沈まないようにする明るさ。 */
const SOFT = 0.3;
const IDS = Object.keys(LOOKS);

/** 動物を送らない前の版や、知らない動物の人には、服の色から決めたものを見せる。 */
export const animalOf = (animal: string | undefined, hue: number): string =>
  animal !== undefined && Object.hasOwn(LOOKS, animal) ? animal : IDS[hue % IDS.length]!;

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
  const { fur, pale, limbs = fur, iris = BROWN, ears, tail } = LOOKS[id as keyof typeof LOOKS];
  const add = (shape: Shape, at: Vec, size: Vec, paint: Vec, parent = body, pitch = 0, roll = 0, glow = SOFT) =>
    parts.add(shape, multiply(parent, place(at, size, 0, pitch, roll)), paint, glow);
  const joint = (at: Vec, yaw: number, pitch: number, roll = 0) => multiply(body, place(at, [1, 1, 1], yaw, pitch, roll));
  const cat = id === "cat";
  const penguin = id === "penguin";
  const frog = id === "frog";

  // 丸い胴にマフラー。後ろからも結び目が見える。
  add("ball", [0, 0.39, 0.04], [0.8, 0.77, 0.76], fur);
  if (!cat) add("ball", [0, 0.385, -0.23], [0.55, 0.48, 0.31], pale);
  add("ball", [0, 0.65, 0], [0.93, 0.24, 0.87], cloth);
  for (const side of [-1, 1]) {
    // 上げた腕は、大きな頭に隠れないよう、付け根ごと外と上へ寄せる。
    const angle = raise[side < 0 ? 0 : 1];
    const lift = Math.min(1, Math.max(0, angle - 0.5));
    const arm = joint([side * (0.37 + lift * 0.15), 0.52 + lift * 0.2, -0.09], 0, -side * swing, side * angle);
    // ペンギンの腕は、薄くて長いヒレ。
    if (penguin) add("ball", [side * 0.01, -0.16, 0], [0.11, 0.48, 0.27], limbs, arm, 0, side * 0.25);
    else add("ball", [0, -0.14, 0], [0.18, 0.42, 0.26], limbs, arm);
    const foot = joint([side * 0.18, 0.21, -0.08], 0, side * swing);
    add("ball", [0, -0.11, -0.02], [0.29, 0.2, 0.43], penguin ? ORANGE : limbs, foot);
    if (fine) add("ball", [side * 0.084, 0.47, 0.396], [0.15, 0.38 - side * 0.07, 0.1], cloth, body, 0.13, side * 0.38 + Math.sin(time * 3) * 0.09);
  }
  if (fine) add("ball", [0, 0.62, 0.414], [0.22, 0.19, 0.16], cloth);

  // 顔と耳をまとめて横に広げる。耳の先は名前の高さ (2 m) より下に収める。
  // 立っている間も、首を少しかしげる。
  const tilt = Math.sin(time * 1.4 + IDS.indexOf(id)) * 0.05;
  const head = multiply(body, multiply(place([0, 0.7, 0], [1, 1, 1], 0, 0, tilt), place([0, -0.68, 0], [1.25, 0.98, 1.18])));
  const face = (at: Vec, yaw: number) => multiply(head, place(at, [1, 1, 1], yaw));
  add("ball", [0, 1.08, 0], [0.92, 0.8, 0.8], fur, head);

  // 顔。目は顔の丸みに沿わせ、低めに、離して置く。まばたきは、動物ごとに少しずらす。
  const koala = id === "panda";
  const blink = (time + IDS.indexOf(id) * 0.7) % 4 < 0.12 ? 0.12 : 1;
  const [eyeX, eyeY, eyeZ, eyeYaw] = frog ? [0.26, 1.44, -0.225, 0.15] : penguin ? [0.21, 1.03, -0.4, 0.2] : [0.225, 1.04, -0.345, 0.45];
  for (const side of [-1, 1]) {
    if (penguin) add("ball", [side * 0.15, 0.95, -0.17], [0.46, 0.4, 0.47], pale, head);
    if (frog) add("ball", [side * 0.26, 1.42, -0.06], [0.36, 0.36, 0.34], fur, head);
    const eye = face([side * eyeX, eyeY, cat ? eyeZ - 0.014 : eyeZ], -side * eyeYaw);
    // 犬の片目のまわりの模様。
    if (id === "dog" && side === 1) add("ball", [0, 0.02, 0.015], [0.3, 0.34, 0.06], limbs, eye);
    add("ball", [0, 0, 0], [0.138, 0.19 * blink, 0.05], EYE, eye);
    if (!fine) continue;
    if (blink === 1) {
      add("ball", [0, -0.036, -0.013], [0.098, 0.085, 0.034], iris, eye, 0, 0, 0.7);
      add("ball", [0.02, 0.038, -0.019], [0.055, 0.066, 0.034], [1, 1, 1], eye, 0, 0, 1);
      add("ball", [-0.025, -0.044, -0.022], [0.026, 0.03, 0.026], [1, 1, 1], eye, 0, 0, 1);
    }
    // 頬。
    add("ball", [0, 0, 0], [0.13, 0.095, 0.04], PINK, face([side * 0.31, 0.9, penguin ? -0.33 : -0.25], -side * 0.8));
    // 猫のひげ。
    if (cat) for (const n of [0, 1]) add("tube", [side * 0.37, 0.95 - n * 0.06, -0.27], [0.012, 0.26, 0.012], WHITE, head, 0, Math.PI / 2 + side * (0.12 - n * 0.24));
  }
  if (cat) {
    // 茶・黒と白の境目が左右の目を通るハチワレ模様。
    for (const side of [-1, 1]) {
      add("ball", [side * 0.048, 1.12, -0.006], [0.84, 0.75, 0.77], side < 0 ? CHARCOAL : GINGER, head);
    }
    add("ball", [0, 1.09, -0.298], [0.29, 0.56, 0.24], WHITE, head, 0.12);
  }
  if (cat && fine) {
    add("ball", [-0.04, 0.37, 0.08], [0.71, 0.68, 0.67], CHARCOAL);
    add("ball", [0.046, 0.4, 0.075], [0.71, 0.68, 0.67], GINGER);
  }
  const mouth = 0.02 + loud * 0.14;
  if (penguin) {
    add("ball", [0, 0.9, -0.2], [0.42, 0.32, 0.42], pale, head);
    add("ball", [0, 0.965, -0.43], [0.18, 0.1, 0.16], BEAK, head, 0.25);
    if (fine) add("ball", [0, 0.925 - loud * 0.05, -0.42], [0.125, 0.07, 0.11], BEAK, head);
    // イワトビペンギンの飾り羽。目の上を頭の丸みに沿って通り、横へ跳ねる。
    for (const side of [-1, 1]) {
      for (const n of [0, 1, 2]) {
        const a = 0.42 + n * 0.3;
        add("ball", [0, 0, 0], [0.18, 0.05 + n * 0.012, 0.05], CREST, face([side * Math.sin(a) * 0.438, 1.19 + n * 0.022, -Math.cos(a) * 0.382], -side * a), 0, side * 0.1);
        const up = 0.95 + n * 0.38;
        add("cone", [side * (0.4 + Math.sin(up) * 0.1), 1.25 + Math.cos(up) * 0.1 - n * 0.02, -0.1 + n * 0.04], [0.085, 0.27 - n * 0.03, 0.075], CREST, head, 0, -side * up);
      }
    }
  } else if (frog) {
    add("ball", [0, 0.94, -0.14], [0.7, 0.44, 0.5], pale, head);
    if (fine) {
      // 端の上がった、大きな口。話すと、その下が開く。
      for (const x of [-0.16, -0.08, 0, 0.08, 0.16]) {
        const y = 0.94 + x * x * 1.6;
        const z = -0.143 - 0.25 * Math.sqrt(1 - (x / 0.35) ** 2 - ((y - 0.94) / 0.22) ** 2);
        add("tube", [x, y, z], [0.016, 0.092, 0.016], [0.3, 0.2, 0.15], head, 0, Math.PI / 2 + Math.atan(x * 3.2));
      }
      if (loud > 0.05) add("ball", [0, 0.92 - loud * 0.02, -0.375], [0.17, mouth, 0.05], [0.75, 0.32, 0.34], head);
    }
  } else {
    add("ball", [0, 0.91, -0.34], [0.31, 0.21, 0.2], pale, head);
    if (koala) add("ball", [0, 1.018, -0.422], [0.144, 0.206, 0.12], [0.2, 0.17, 0.2], head);
    else add("ball", [0, 0.965, -0.425], [0.085, 0.06, 0.05], cat || id === "rabbit" ? PINK : EYE, head);
    if (fine) {
      // 口は「ω」の形。話すと、その下が開く。
      for (const side of [-1, 1]) for (const a of [-0.9, 0, 0.9]) {
        add("tube", [side * 0.032 + Math.sin(a) * 0.032, 0.908 - Math.cos(a) * 0.032, -0.433], [0.013, 0.034, 0.013], EYE, head, 0, Math.PI / 2 + a);
      }
      if (loud > 0.05) add("ball", [0, 0.868 - loud * 0.02, -0.422], [0.07, mouth, 0.04], [0.75, 0.32, 0.34], head);
    }
  }

  for (const side of [-1, 1]) {
    if (ears === "pointed") {
      add("cone", [side * 0.28, 1.5, 0], [0.32, 0.38, 0.2], cat ? (side < 0 ? CHARCOAL : GINGER) : limbs, head, 0, -side * 0.3);
      if (fine) add("cone", [side * 0.28, 1.47, -0.05], [0.19, 0.26, 0.14], PINK, head, 0, -side * 0.3);
    } else if (koala) {
      add("ball", [side * 0.413, 1.31, 0.035], [0.41, 0.51, 0.26], fur, head);
      if (fine) add("ball", [side * 0.423, 1.31, -0.045], [0.29, 0.37, 0.15], pale, head);
    } else if (ears === "round") {
      add("ball", [side * 0.34, 1.42, 0], [0.32, 0.32, 0.18], limbs, head);
      if (fine) add("ball", [side * 0.34, 1.41, -0.06], [0.19, 0.19, 0.1], pale, head);
    } else if (ears === "long") {
      add("ball", [side * 0.19, 1.62, 0.02], [0.21, 0.62, 0.15], limbs, head, 0, -side * 0.15);
      add("ball", [side * 0.19, 1.62, -0.04], [0.11, 0.46, 0.08], PINK, head, 0, -side * 0.15);
    } else if (ears === "floppy") {
      add("ball", [side * 0.45, 1.14, 0], [0.17, 0.52, 0.3], limbs, head, 0, side * 0.25);
    }
  }

  // しっぽは、付け根から後ろへ伸ばして、左右に振る。
  const root = joint([0, 0.29, 0.35], Math.sin(time * 4) * 0.35, 0);
  if (tail === "puff") add("ball", [0, 0, 0.08], [0.22, 0.22, 0.2], id === "rabbit" ? WHITE : fur, root);
  if (tail === "thin") {
    add("ball", [0, 0.06, 0.16], [0.1, 0.1, 0.36], cat ? GINGER : fur, root, -0.5);
    add("ball", [0, 0.25, 0.3], [0.1, 0.36, 0.1], cat ? CHARCOAL : fur, root, 0.15);
  }
  if (penguin) add("cone", [0, -0.09, 0.07], [0.22, 0.24, 0.1], fur, root, 1.9);
  if (tail === "bushy") {
    add("ball", [0, 0.08, 0.27], [0.27, 0.29, 0.62], fur, root, -0.4);
    add("ball", [0, 0.18, 0.5], [0.2, 0.21, 0.26], pale, root, -0.4);
  }
}
