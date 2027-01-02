// 人の姿と動き。位置はとびとびに届くので、次に届くころまでかけて、なめらかに動かす。

import { animalOf, drawAnimal } from "./animal.ts";
import { place } from "./matrix.ts";
import type { Parts } from "./draw.ts";
import type { Vec } from "./matrix.ts";
import { RADIUS } from "./land.ts";

/** 全員に送る、自分の様子。 */
export interface Pose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** 服の色相。0〜359。 */
  hue: number;
  act: Act;
  /** 動物の種類。前の版は送らない。 */
  animal?: string;
}
export type Act = "" | "wave" | "dance";

const MAX_Y = 30;
/** これより離れた所に移ったら、歩かせずに、すぐ移す。 */
const JUMP = 15;

export function isPose(data: unknown): data is Pose {
  const { x, y, z, yaw, hue, act, animal } = (data ?? {}) as Partial<Pose>;
  return [x, y, z, yaw].every(Number.isFinite) && Math.hypot(x!, z!) <= RADIUS + 1 && y! >= 0 && y! <= MAX_Y &&
    Number.isInteger(hue) && hue! >= 0 && hue! < 360 && (act === "" || act === "wave" || act === "dance") &&
    (animal === undefined || (typeof animal === "string" && animal.length <= 20));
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

  /** fine を false にすると、遠くでは見えない細部を省く。 */
  draw(parts: Parts, time: number, fine = true): void {
    const { x, y, z, yaw, hue, act, animal } = this.pose;
    const dancing = act === "dance";
    const beat = time * 7;
    const swing = Math.sin(this.#stride) * 0.8 * this.#speed;
    const bounce = Math.abs(Math.cos(this.#stride)) * 0.06 * this.#speed + (dancing ? Math.abs(Math.sin(beat)) * 0.15 : 0);
    // 歩くと、左右に揺れる。
    const roll = dancing ? Math.sin(beat) * 0.12 : Math.sin(this.#stride) * 0.07 * this.#speed;
    const body = place([x, y + bounce, z], [1, 1, 1], yaw + (dancing ? Math.sin(beat / 2) * 0.5 : 0), 0, roll);
    const raise = (side: number) =>
      dancing ? 1.9 + Math.sin(beat + side) * 0.5 : act === "wave" && side === 1 ? 2.1 + Math.sin(time * 12) * 0.4 : 0.5;
    drawAnimal(parts, body, animalOf(animal, hue), { cloth: color(hue, 0.55, 0.6), swing, raise: [raise(-1), raise(1)], loud: this.loud, time, fine });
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
