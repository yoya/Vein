// 参加者の紹介（vein.profile）を読む。設計は docs/DESIGN.md の 6.6。

import { isTypeName, readJson } from "../protocol/envelope.ts";
import type { Content } from "../protocol/envelope.ts";
import { isDisplayName } from "../protocol/room.ts";

export const MAX_LISTED_TYPES = 64;
/** ルーム名を変えた回数の上限。 */
export const MAX_ROOM_NAME_COUNT = 1_000_000_000;

/** 画面に出すルーム名と、変えた回数。回数の多いほうが新しい。 */
export interface RoomName {
  name: string;
  n: number;
}

export interface Introduction {
  name: string;
  app: string;
  types: string[];
  /** 前の版の相手にはない。 */
  room: RoomName | undefined;
  /** まだ確かめていない、本人の証明とアイコン。 */
  person: unknown;
  icon: unknown;
}

/** 形が正しくなければ undefined。 */
export function readProfile(content: Content): Introduction | undefined {
  const data = readJson(content) as Record<string, unknown> | null | undefined;
  if (typeof data !== "object" || data === null) return undefined;
  const { name, app, types, room, person, icon } = data;
  if (typeof name !== "string" || !isDisplayName(name)) return undefined;
  if (typeof app !== "string" || !isTypeName(app)) return undefined;
  if (!Array.isArray(types) || types.length > MAX_LISTED_TYPES) return undefined;
  if (!types.every((t) => typeof t === "string" && isTypeName(t))) return undefined;
  return { name, app, types, room: readRoomName(room), person, icon };
}

function readRoomName(room: unknown): RoomName | undefined {
  const { name, n } = (room ?? {}) as Partial<RoomName>;
  if (typeof name !== "string" || !isDisplayName(name)) return undefined;
  if (!Number.isInteger(n) || n! < 0 || n! > MAX_ROOM_NAME_COUNT) return undefined;
  return { name, n: n! };
}
