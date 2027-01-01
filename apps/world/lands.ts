// 選べる地形の一覧と、ルームでどれを使うかの決め方。

import type { Land } from "./land.ts";
import { buildTown } from "./town.ts";
import { buildDesert, buildForest, buildMoon, buildSnow } from "./wild.ts";

export const LANDS: Record<string, { name: string; build: () => Land }> = {
  town: { name: "街", build: buildTown },
  forest: { name: "森", build: buildForest },
  snow: { name: "雪山", build: buildSnow },
  desert: { name: "砂漠", build: buildDesert },
  moon: { name: "月面", build: buildMoon },
};

const built = new Map<string, Land>();
/** 知らない地形（新しい版のもの）なら、街。 */
export function landOf(id: string): Land {
  const known = Object.hasOwn(LANDS, id) ? id : "town";
  if (!built.has(known)) built.set(known, LANDS[known]!.build());
  return built.get(known)!;
}

/** ルームの地形。n は、変えるたびに 1 増える。 */
export interface Choice {
  land: string;
  n: number;
}
const MAX_N = 1e9;

export function isChoice(data: unknown): data is Choice {
  const { land, n } = (data ?? {}) as Partial<Choice>;
  return typeof land === "string" && land.length > 0 && land.length <= 20 && Number.isInteger(n) && n! > 0 && n! <= MAX_N;
}

/** 後から変えたほう。同時に変えたときも、届く順番によらず、全員が同じほうを選ぶ。 */
export function isNewer(next: Choice, now: Choice): boolean {
  return next.n > now.n || (next.n === now.n && next.land > now.land);
}
export function choose(land: string, now: Choice): Choice {
  return { land, n: Math.min(now.n + 1, MAX_N) };
}
