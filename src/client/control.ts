// 隣のノードと ctl で交わす、受信状況のメッセージ。設計は docs/DESIGN.md の 7.4。

import { fromBase64Url } from "../protocol/bytes.ts";
import { MAX_CHUNKS, isFileId } from "../protocol/file.ts";

/** nodeId ごとの連番。 */
export type Numbers = Map<string, number>;

/** 持っている連番の範囲。始まりと終わりを交互に並べる。 */
export type Ranges = number[];

/** 過去のメッセージのうち、持っていないものが欲しい。設計は docs/DESIGN.md の 7.7。 */
export interface PastWant {
  type: "past-want";
  have: Map<string, Ranges>;
  /** これより古いもの（ミリ秒）は要らない。 */
  within: number;
}

export interface Past {
  type: "past";
  /** 送信者の公開鍵と、紹介の封筒。去った人の分も確かめられるように付ける。 */
  authors: Map<string, { key: string; profile?: string }>;
  /** 封筒と、受け取ってからの時間（ミリ秒）。時計のずれの影響を受けないよう、時刻では渡さない。 */
  items: [envelope: string, age: number][];
  /** まだ続きがある。 */
  more: boolean;
}

export type FileControl =
  /** このファイルを集めている。chunks は、もう持っている断片。相手は holds を返す。 */
  | { type: "seek"; file: string; chunks: number[] }
  /** 持っている断片。増えるたびに、増えた分を送る。 */
  | { type: "holds"; file: string; chunks: number[] }
  /** この断片が欲しい。 */
  | { type: "want"; file: string; chunk: number }
  /** 頼まれた断片を送れない。 */
  | { type: "none"; file: string; chunk: number };

/** 受信状況。変わったときに送る。 */
export interface Have {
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

export type Control =
  | FileControl
  | PastWant
  | Past
  | Have
  /** 相手から自分宛てのものを、どこまで受け取ったか。 */
  | { type: "ack"; direct: number }
  /** 送り手がマイクを入れているか。繋がった直後は、切れているものとする。 */
  | { type: "mic"; on: boolean };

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
  if (c.type === "mic") return typeof c.on === "boolean" ? { type: "mic", on: c.on } : "malformed";
  if (c.type === "seek" || c.type === "holds") {
    const { type, file, chunks } = c;
    if (!isFileId(file) || !Array.isArray(chunks) || chunks.length > MAX_CHUNKS || !chunks.every(isChunk)) {
      return "malformed";
    }
    return { type, file, chunks };
  }
  if (c.type === "want" || c.type === "none") {
    const { type, file, chunk } = c;
    return isFileId(file) && isChunk(chunk) ? { type, file, chunk } : "malformed";
  }
  if (c.type === "past-want") {
    const have = readEntries(c.have, isRanges);
    return have && isAge(c.within) ? { type: "past-want", have, within: c.within } : "malformed";
  }
  if (c.type === "past") {
    const authors = readEntries(c.authors, isAuthor);
    const { items, more } = c;
    if (!authors || !Array.isArray(items) || items.length > MAX_ENTRIES || typeof more !== "boolean") return "malformed";
    return items.every(isPastItem) ? { type: "past", authors, items, more } : "malformed";
  }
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

function isChunk(value: unknown): value is number {
  return isNumber(value) && value < MAX_CHUNKS;
}

function isAge(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isRanges(value: unknown): value is Ranges {
  return Array.isArray(value) && value.length % 2 === 0 && value.length <= 2 * MAX_ENTRIES && value.every(isNumber);
}

function isAuthor(value: unknown): value is { key: string; profile?: string } {
  if (typeof value !== "object" || value === null) return false;
  const { key, profile } = value as Record<string, unknown>;
  return typeof key === "string" && (profile === undefined || typeof profile === "string");
}

function isPastItem(value: unknown): value is [string, number] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && isAge(value[1]);
}

function readNumbers(value: unknown): Numbers | null {
  return readEntries(value, isNumber);
}

/** nodeId ごとの値。 */
function readEntries<T>(value: unknown, isValid: (item: unknown) => item is T): Map<string, T> | null {
  if (typeof value !== "object" || value === null) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_ENTRIES) return null;
  const valid = entries.every(([id, item]) => id.length === 22 && fromBase64Url(id) !== null && isValid(item));
  return valid ? new Map(entries as [string, T][]) : null;
}
