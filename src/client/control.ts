// 隣のノードと ctl で交わす、受信状況のメッセージ。設計は docs/DESIGN.md の 7.4。

import { fromBase64Url } from "../protocol/bytes.ts";

/** nodeId ごとの連番。 */
export type Numbers = Map<string, number>;

export type Control =
  | {
      type: "have";
      /** 送信者ごとに、どこまで続けて受け取ったか。 */
      messages: Numbers;
      /** 持っている紹介の番号。 */
      profiles: Numbers;
      /** 相手が参加した時点の番号。相手の始点になる。繋がった直後だけ付ける。 */
      start?: Numbers;
      /** 相手宛てのうち、受け取りを確かめ終えた番号。繋がった直後だけ付ける。 */
      directStart?: number;
    }
  /** 相手から自分宛てのものを、どこまで受け取ったか。 */
  | { type: "ack"; direct: number };

const MAX_ENTRIES = 1000;

export function formatControl(control: Control): string {
  return JSON.stringify(control, (_key, value) => (value instanceof Map ? Object.fromEntries(value) : value));
}

/** 形が正しくなければ "malformed"。知らない種類なら "unknown"。 */
export function parseControl(text: string): Control | "malformed" | "unknown" {
  let c: Record<string, unknown>;
  try {
    c = JSON.parse(text);
  } catch {
    return "malformed";
  }
  if (typeof c !== "object" || c === null) return "malformed";
  if (c.type === "ack") return isNumber(c.direct) ? { type: "ack", direct: c.direct } : "malformed";
  if (c.type !== "have") return "unknown";
  const messages = readNumbers(c.messages);
  const profiles = readNumbers(c.profiles);
  const start = c.start === undefined ? undefined : readNumbers(c.start);
  if (!messages || !profiles || start === null) return "malformed";
  if (c.directStart !== undefined && !isNumber(c.directStart)) return "malformed";
  return {
    type: "have",
    messages,
    profiles,
    ...(start && { start }),
    ...(c.directStart !== undefined && { directStart: c.directStart }),
  };
}

function isNumber(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 0xffffffff;
}

function readNumbers(value: unknown): Numbers | null {
  if (typeof value !== "object" || value === null) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_ENTRIES) return null;
  const valid = entries.every(([id, n]) => id.length === 22 && fromBase64Url(id) !== null && isNumber(n));
  return valid ? new Map(entries) : null;
}
