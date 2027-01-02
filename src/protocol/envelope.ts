// ノード間を流れるデータの形。設計は docs/DESIGN.md の 6.1。

import { fromBase64Url, toBase64Url, utf8 } from "./bytes.ts";
import type { Bytes } from "./bytes.ts";
import type { Identity, Peer } from "./identity.ts";

const VERSION = 1;
const LABEL = "vein/1 envelope";
const ID_SIZE = 16;
const SIGNATURE_SIZE = 64;
/** 版、区分、段数、最大の段数、送信者、連番、種類名の長さ。 */
const FIXED_SIZE = 4 + ID_SIZE + 4 + 1;
/** 種類の版、本文の形。 */
const AFTER_TYPE_SIZE = 3;
const HOPS_OFFSET = 2;

/** 1 通の上限。大きな画像の送信中に、ほかのデータを待たせないため。 */
export const MAX_ENVELOPE_SIZE = 16 * 1024;
export const MAX_HOPS = 8;

export const Kind = {
  /** 全員に、確実に届ける。 */
  Message: 1,
  /** 最新の値だけが届けばよい。 */
  Value: 2,
  Audio: 3,
  /** 特定のノードだけに、確実に届ける。 */
  Direct: 4,
  /** 名前などの紹介。最新の 1 通を全員が持ち、後から来た人に渡す。 */
  Profile: 5,
} as const;
export type Kind = (typeof Kind)[keyof typeof Kind];

export const Format = { Binary: 0, Json: 1 } as const;
export type Format = (typeof Format)[keyof typeof Format];

export interface Content {
  type: string;
  typeVersion: number;
  format: Format;
  body: Bytes;
}

export interface Envelope extends Content {
  kind: Kind;
  hops: number;
  maxHops: number;
  sender: string;
  seq: number;
}

export function isTypeName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name);
}

/** Vein 自身が決めた種類の中身を作る。 */
export function toJson(type: string, data: unknown): Content {
  return { type, typeVersion: 1, format: Format.Json, body: utf8(JSON.stringify(data)) };
}

/** 中身を読む。正しい JSON でなければ undefined。JSON でない形なら、バイト列のまま返す。 */
export function readJson({ format, body }: Content): unknown {
  if (format === Format.Binary) return body;
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return undefined;
  }
}

/** 封筒に入れたときの大きさ。 */
export function sealedSize({ type, body }: Content): number {
  return FIXED_SIZE + type.length + AFTER_TYPE_SIZE + body.length + SIGNATURE_SIZE;
}

/** 署名して封をする。to は、特定のノード宛てのときの宛先。 */
export async function seal(
  me: Identity,
  roomId: string,
  { kind, maxHops, seq, type, typeVersion, format, body }: Content & Pick<Envelope, "kind" | "maxHops" | "seq">,
  to?: string,
): Promise<Bytes> {
  const size = sealedSize({ type, typeVersion, format, body });
  if (size > MAX_ENVELOPE_SIZE) throw new RangeError("封筒が大きすぎる");
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  bytes.set([VERSION, kind, 1, maxHops]);
  bytes.set(fromBase64Url(me.nodeId)!, 4);
  view.setUint32(4 + ID_SIZE, seq);
  bytes[FIXED_SIZE - 1] = type.length;
  bytes.set(utf8(type), FIXED_SIZE);
  view.setUint16(FIXED_SIZE + type.length, typeVersion);
  bytes[FIXED_SIZE + type.length + 2] = format;
  bytes.set(body, FIXED_SIZE + type.length + AFTER_TYPE_SIZE);
  bytes.set(await me.sign(LABEL, ...signedParts(bytes, roomId, to)), size - SIGNATURE_SIZE);
  return bytes;
}

/**
 * 封筒を読む。署名はまだ確かめない。
 * 形が正しくなければ "malformed"。新しい版が足したものなら "unknown" で、送り手の誤りではない。
 */
export function readEnvelope(bytes: Bytes): Envelope | "malformed" | "unknown" {
  if (bytes.length > MAX_ENVELOPE_SIZE || bytes.length < 2) return "malformed";
  const [version, kind] = bytes as unknown as [number, number];
  if (version !== VERSION || kind < Kind.Message || kind > Kind.Profile) return "unknown";
  if (bytes.length < FIXED_SIZE + AFTER_TYPE_SIZE + SIGNATURE_SIZE) return "malformed";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hops = bytes[HOPS_OFFSET]!;
  const maxHops = bytes[3]!;
  const seq = view.getUint32(4 + ID_SIZE);
  const typeLength = bytes[FIXED_SIZE - 1]!;
  const bodyStart = FIXED_SIZE + typeLength + AFTER_TYPE_SIZE;
  const bodyEnd = bytes.length - SIGNATURE_SIZE;
  if (hops < 1 || hops > maxHops || maxHops > MAX_HOPS || seq === 0 || bodyStart > bodyEnd) return "malformed";
  // 全員に確実に届けるものは、範囲を狭められない。狭めると、抜けを補えなくなる。
  if ((kind === Kind.Message || kind === Kind.Profile) && maxHops !== MAX_HOPS) return "malformed";
  if (kind === Kind.Direct && maxHops !== 1) return "malformed";

  const type = new TextDecoder().decode(bytes.subarray(FIXED_SIZE, FIXED_SIZE + typeLength));
  if (kind === Kind.Audio ? type !== "" : !isTypeName(type)) return "malformed";
  const format = bytes[bodyStart - 1]!;
  if (format !== Format.Binary && format !== Format.Json) return "unknown";
  return {
    kind: kind as Kind,
    hops,
    maxHops,
    sender: toBase64Url(bytes.subarray(4, 4 + ID_SIZE)),
    seq,
    type,
    typeVersion: view.getUint16(FIXED_SIZE + typeLength),
    format,
    body: bytes.slice(bodyStart, bodyEnd),
  };
}

export function verifyEnvelope(sender: Peer, roomId: string, bytes: Bytes, to?: string): Promise<boolean> {
  const signature = bytes.slice(bytes.length - SIGNATURE_SIZE);
  return sender.verify(signature, LABEL, ...signedParts(bytes, roomId, to));
}

/** 段数だけを変えた写しを作る。 */
export function withHops(bytes: Bytes, hops: number): Bytes {
  const copy = bytes.slice();
  copy[HOPS_OFFSET] = hops;
  return copy;
}

/** 署名の対象。次へ渡す人が書き換える段数だけを除く。 */
function signedParts(bytes: Bytes, roomId: string, to: string | undefined): Uint8Array[] {
  return [
    fromBase64Url(roomId)!,
    to === undefined ? new Uint8Array(0) : fromBase64Url(to)!,
    bytes.subarray(0, HOPS_OFFSET),
    bytes.subarray(HOPS_OFFSET + 1, bytes.length - SIGNATURE_SIZE),
  ];
}
