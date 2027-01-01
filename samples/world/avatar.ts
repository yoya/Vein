// 人の姿と動き。位置はとびとびに届くので、次に届くころまでかけて、なめらかに動かす。

import { multiply, place } from "./draw.ts";
import type { Matrix, Parts, Vec } from "./draw.ts";
import { RADIUS } from "./town.ts";

/** 全員に送る、自分の様子。 */
export interface Pose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** 服の色相。0〜359。 */
  hue: number;
  act: Act;
}
export type Act = "" | "wave" | "dance";

const MAX_Y = 30;
/** これより離れた所に移ったら、歩かせずに、すぐ移す。 */
const JUMP = 15;
const SKIN: Vec = [0.96, 0.8, 0.67];
const DARK: Vec = [0.16, 0.18, 0.2];

export function isPose(data: unknown): data is Pose {
  const { x, y, z, yaw, hue, act } = (data ?? {}) as Partial<Pose>;
  return [x, y, z, yaw].every(Number.isFinite) && Math.hypot(x!, z!) <= RADIUS + 1 && y! >= 0 && y! <= MAX_Y &&
    Number.isInteger(hue) && hue! >= 0 && hue! < 360 && (act === "" || act === "wave" || act === "dance");
}

export class Avatar {
  /** 今見せている様子。 */
  pose: Pose;
  /** 最後に届いた時刻。 */
  heardAt = performance.now();
  /** 声の大きさ。0〜1。 */
  loud = 0;
  #from: Pose;
  #to: Pose;
  #time = 0;
  #length = 0.1;
  /** 足の動き。進んだ距離で決める。 */
  #stride = 0;
  #speed = 0;

  constructor(pose: Pose) {
    this.pose = this.#from = this.#to = pose;
  }

  /** 届いた様子へ、動かし始める。 */
  moveTo(pose: Pose): void {
    const now = performance.now();
    // 近くの人からは毎秒 10 回、ほかの人からは毎秒 1 回届く。届く間隔が揺れても止まらないよう、少し長くかける。
    this.#length = Math.min(1.3, Math.max(0.1, (now - this.heardAt) / 1000)) * 1.25;
    this.heardAt = now;
    this.#from = Math.hypot(pose.x - this.pose.x, pose.z - this.pose.z) > JUMP ? pose : this.pose;
    this.#to = pose;
    this.#time = 0;
  }

  step(seconds: number): void {
    this.#time += seconds;
    const t = Math.min(1, this.#time / this.#length);
    const [from, to] = [this.#from, this.#to];
    const mix = (key: "x" | "y" | "z") => from[key] + (to[key] - from[key]) * t;
    this.show({ ...to, x: mix("x"), y: mix("y"), z: mix("z"), yaw: from.yaw + turn(from.yaw, to.yaw) * Math.min(1, t * 2) }, seconds);
  }

  /** 自分の分は、計算した様子をそのまま見せる。 */
  show(pose: Pose, seconds: number): void {
    const distance = Math.hypot(pose.x - this.pose.x, pose.z - this.pose.z);
    this.#stride += Math.min(distance, 1) * 2.4;
    const speed = Math.min(1, distance / Math.max(seconds, 0.001) / 4);
    this.#speed += (speed - this.#speed) * Math.min(1, seconds * 10);
    this.pose = pose;
  }

  draw(parts: Parts, time: number): void {
    const { x, y, z, yaw, hue, act } = this.pose;
    const dancing = act === "dance";
    const beat = time * 7;
    const swing = Math.sin(this.#stride) * 0.8 * this.#speed;
    const bounce = Math.abs(Math.cos(this.#stride)) * 0.06 * this.#speed + (dancing ? Math.abs(Math.sin(beat)) * 0.15 : 0);
    const body = place([x, y + bounce, z], [1, 1, 1], yaw + (dancing ? Math.sin(beat / 2) * 0.5 : 0), 0, dancing ? Math.sin(beat) * 0.1 : 0);
    const cloth = color(hue, 0.55, 0.55);
    const trousers = color(hue, 0.3, 0.3);
    const add = (shape: "ball" | "tube", at: Vec, size: Vec, paint: Vec, parent: Matrix = body) =>
      parts.add(shape, multiply(parent, place(at, size)), paint);

    add("tube", [0, 0.95, 0], [0.46, 0.5, 0.34], cloth);
    add("ball", [0, 1.2, 0], [0.48, 0.3, 0.36], cloth);
    add("ball", [0, 0.7, 0], [0.46, 0.26, 0.34], trousers);
    add("ball", [0, 1.56, 0], [0.5, 0.52, 0.48], SKIN);
    add("ball", [0, 1.65, 0.04], [0.55, 0.45, 0.52], color(hue + 30, 0.25, 0.22));
    for (const side of [-1, 1]) {
      add("ball", [side * 0.1, 1.55, -0.235], [0.06, 0.1, 0.04], DARK);
      const leg = multiply(body, place([side * 0.12, 0.68, 0], [1, 1, 1], 0, side * swing));
      add("tube", [0, -0.3, 0], [0.18, 0.6, 0.18], trousers, leg);
      add("ball", [0, -0.6, -0.05], [0.2, 0.15, 0.32], DARK, leg);
      const raised = dancing ? 2.2 + Math.sin(beat + side) * 0.5 : act === "wave" && side === 1 ? 2.6 + Math.sin(time * 12) * 0.35 : 0.15;
      const arm = multiply(body, place([side * 0.25, 1.22, 0], [1, 1, 1], 0, -side * swing, side * raised));
      add("tube", [0, -0.24, 0], [0.13, 0.48, 0.13], cloth, arm);
      add("ball", [0, -0.5, 0], [0.15, 0.15, 0.15], SKIN, arm);
    }
    // 話すと、口が開く。
    add("ball", [0, 1.42, -0.222], [0.12, 0.02 + this.loud * 0.12, 0.04], [0.55, 0.2, 0.2]);
  }
}

/** 近い回り方での、向きの差。 */
export function turn(from: number, to: number): number {
  const d = (to - from) % (Math.PI * 2);
  return d > Math.PI ? d - Math.PI * 2 : d < -Math.PI ? d + Math.PI * 2 : d;
}

function color(hue: number, saturation: number, lightness: number): Vec {
  const a = saturation * Math.min(lightness, 1 - lightness);
  const f = (n: number) => {
    const k = (n + hue / 30) % 12;
    return lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}
