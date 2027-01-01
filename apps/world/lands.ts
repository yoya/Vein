// 地形の ID から、その形を作る。

import type { LANDS } from "../common/land.ts";
import type { Land } from "./land.ts";
import { buildTown } from "./town.ts";
import { buildDesert, buildForest, buildMoon, buildSnow } from "./wild.ts";

export const BUILD: Record<keyof typeof LANDS, () => Land> = {
  town: buildTown, forest: buildForest, snow: buildSnow, desert: buildDesert, moon: buildMoon,
};

const built = new Map<string, Land>();
/** 知らない地形（新しい版のもの）なら、街。 */
export function landOf(id: string): Land {
  const known = Object.hasOwn(BUILD, id) ? (id as keyof typeof BUILD) : "town";
  if (!built.has(known)) built.set(known, BUILD[known]());
  return built.get(known)!;
}
