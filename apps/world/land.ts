// 歩き回る場所 1 つ分。置いたものから、描く形、地図、ぶつかる判定を作る。
// 全員が同じ計算で作るので、形を送り合わなくてよい。

import { Parts } from "./draw.ts";
import { place } from "./matrix.ts";
import type { Shape } from "./draw.ts";
import type { Scene } from "./life.ts";
import type { Vec } from "./matrix.ts";
import { CERULEAN, SKY, mix } from "./palette.ts";

/** 歩ける範囲の半径。位置の検査にも使うので、どの地形でも同じにする。 */
export const RADIUS = 58;
/** この高さまでは、跳ばずに上れる。 */
const STEP = 0.45;
/** 人の太さ。 */
const BODY = 0.35;
/** 丘の 1 段。STEP より低くして、歩いて上れるようにする。 */
const TIER = 0.4;

/** ぶつかるもの。上には乗れる。depth があれば箱、なければ筒。 */
export interface Solid {
  x: number;
  z: number;
  size: number;
  /** 箱の奥行きの半分。 */
  depth?: number;
  top: number;
  /** 丘の段。上に木などを置いてよい。 */
  hill?: boolean;
}

/** 自分で動くもの。人は通り抜けられず、押しのけられる。 */
export interface Thing {
  x: number;
  /** 足元の高さ。 */
  y: number;
  z: number;
  /** 半径。0 なら、ぶつからない。 */
  size: number;
  top: number;
  /** 地図に出す絵文字。 */
  mark?: string;
}

export class Land {
  readonly parts = new Parts();
  /** 置いたもの。地図に使う。 */
  readonly plan: { shape: Shape; at: Vec; size: Vec; color: Vec; yaw: number }[] = [];
  readonly solids: Solid[] = [];
  /** 足元にはないが、カメラを入れない所。 */
  readonly hoods: { at: Vec; height: number; size: number }[] = [];
  /** 地図に書く名前。 */
  readonly places: (readonly [name: string, x: number, z: number])[] = [];
  /** 動くものを描く。 */
  moving?: (parts: Parts, scene: Scene) => void;
  /** その時刻（秒）に、動くものがある所。 */
  things?: (time: number) => Thing[];
  /** 動くものの通り道か。ここには、木や箱を置かない。 */
  keepOff?: (x: number, z: number, margin: number) => boolean;
  sky: Vec = SKY;
  /** 空気がなく、時刻で明るさが変わらない所。 */
  airless = false;
  /** 歩ける範囲の外の色。 */
  sea = mix(CERULEAN, SKY, 0.4);
  gravity = 20;
  #seed: number;

  constructor(seed: number) {
    this.#seed = seed;
  }

  /** 毎回同じ並びになる乱数。 */
  random(): number {
    this.#seed = (Math.imul(this.#seed, 1664525) + 1013904223) >>> 0;
    return this.#seed / 2 ** 32;
  }
  between(from: number, to: number): number {
    return from + this.random() * (to - from);
  }

  put(shape: Shape, at: Vec, size: Vec, color: Vec, yaw = 0, glow = 0): void {
    this.parts.add(shape, place(at, size, yaw), color, glow);
    this.plan.push({ shape, at, size, color, yaw });
  }

  /** 外側、縁、歩く地面。 */
  ground(shore: Vec, color: Vec): void {
    this.put("tube", [0, -1.1, 0], [900, 1, 900], this.sea);
    this.put("tube", [0, -0.6, 0], [2 * RADIUS + 14, 0.9, 2 * RADIUS + 14], shore);
    this.put("tube", [0, -0.5, 0], [2 * RADIUS, 1, 2 * RADIUS], color);
  }

  /** 歩いて上れる丘。flat は頂上の半径。色は、高さの割合（0〜1）で決める。 */
  hill(x: number, z: number, radius: number, flat: number, height: number, color: (up: number) => Vec): void {
    const count = Math.round(height / TIER);
    for (let i = 0; i < count; i++) {
      const size = radius + ((flat - radius) * i) / Math.max(1, count - 1);
      this.put("tube", [x, (i + 0.5) * TIER, z], [2 * size, TIER, 2 * size], color(i / count));
      this.solids.push({ x, z, size, top: (i + 1) * TIER, hill: true });
    }
  }

  /** 丘の段を除き、margin より近くに何もなく、動くものも通らないか。 */
  isFree(x: number, z: number, margin: number): boolean {
    return !this.keepOff?.(x, z, margin) && !this.solids.some((solid) => !solid.hill && gap(solid, x, z) < margin);
  }

  /** y の高さにいる人の、足元の高さ。 */
  floorAt(x: number, y: number, z: number): number {
    let floor = 0;
    for (const solid of this.solids) if (solid.top <= y + STEP && solid.top > floor && gap(solid, x, z) < 0) floor = solid.top;
    return floor;
  }

  /** ぶつかるものと範囲の外から、押し戻した場所。 */
  pushOut(x: number, y: number, z: number): { x: number; z: number } {
    for (const solid of this.solids) {
      if (solid.top <= y + STEP) continue;
      const inside = BODY - gap(solid, x, z);
      if (inside <= 0) continue;
      const [dx, dz] = [x - solid.x, z - solid.z];
      if (solid.depth === undefined) {
        const length = Math.hypot(dx, dz) || 1;
        x += ((dx || 1) / length) * inside;
        z += (dz / length) * inside;
      } else if (Math.abs(dx) - solid.size > Math.abs(dz) - solid.depth) x += Math.sign(dx) * inside;
      else z += Math.sign(dz || 1) * inside;
    }
    const far = Math.hypot(x, z);
    return far > RADIUS ? { x: (x / far) * RADIUS, z: (z / far) * RADIUS } : { x, z };
  }

  /** 動くものに押しのけられた場所。 */
  shove(x: number, y: number, z: number, time: number): { x: number; z: number } {
    for (const thing of this.things?.(time) ?? []) {
      if (thing.size === 0 || y >= thing.top || y < thing.y - 1.5) continue;
      const [dx, dz] = [x - thing.x || 0.001, z - thing.z];
      const far = Math.hypot(dx, dz);
      const reach = thing.size + BODY;
      if (far < reach) [x, z] = [thing.x + (dx / far) * reach, thing.z + (dz / far) * reach];
    }
    return { x, z };
  }

  /** ものの中か。カメラが壁に入らないようにするために使う。 */
  isInside(x: number, y: number, z: number): boolean {
    return y < 0.2 || this.hoods.some(({ at, height, size }) => Math.abs(y - at[1]) < height && Math.hypot(x - at[0], z - at[2]) < size) ||
      this.solids.some((solid) => y < solid.top && solid.size > 0.5 && gap(solid, x, z) < 0.3);
  }
}

/** その場所から、ものの縁までの距離。中なら負。 */
export function gap({ x, z, size, depth }: Solid, px: number, pz: number): number {
  const [dx, dz] = [Math.abs(px - x), Math.abs(pz - z)];
  return depth === undefined ? Math.hypot(dx, dz) - size : Math.max(dx - size, dz - depth);
}
