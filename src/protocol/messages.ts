// ノードとスーパーノードの間のメッセージ。設計は docs/DESIGN.md の 3.2。

import { fromBase64Url, utf8 } from "./bytes.ts";

export const PROTOCOL_VERSION = 1;
export const MAX_MESSAGE_SIZE = 64 * 1024;
export const CHALLENGE_SIZE = 32;

const ID_SIZE = 16;
const HASH_SIZE = 32;
const PUBLIC_KEY_SIZE = 65;
const SIGNATURE_SIZE = 64;
const MAX_MEMBERS = 1000;

/** バイト列は、すべて base64url の文字列で表す。 */
export interface Member {
  nodeId: string;
  publicKey: string;
  proof: string;
}

export interface TurnAccess {
  urls: string[];
  username: string;
  password: string;
  /** 1 ノードが中継で送れる量の上限。毎秒のバイト数。 */
  rate: number;
}

export interface SignalContent {
  /** 署名したままの JSON。中継する側は解釈しない。 */
  body: string;
  signature: string;
}

export type ErrorReason = "version" | "bad-request" | "denied" | "room-full" | "rate-limited" | "replaced";

export type JoinMessage = {
  type: "join";
  version: number;
  roomId: string;
  admission: string;
  publicKey: string;
  proof: string;
  /** ノードが接続したつもりの URL。別のスーパーノードへの使い回しを防ぐ。 */
  server: string;
  signature: string;
};

export type ClientMessage =
  | JoinMessage
  | ({ type: "signal"; to: string } & SignalContent)
  | { type: "turn-credentials" }
  | { type: "alive" }
  | { type: "leave" };

export type ServerMessage =
  | { type: "hello"; version: number; challenge: string }
  | { type: "welcome"; members: Member[]; turn: TurnAccess }
  | { type: "member-join"; member: Member }
  | { type: "member-leave"; nodeId: string }
  | ({ type: "signal"; from: string } & SignalContent)
  | { type: "turn-credentials"; turn: TurnAccess }
  | { type: "alive" }
  | { type: "error"; reason: ErrorReason };

export const JOIN_LABEL = "vein/1 join";
export const SIGNAL_LABEL = "vein/1 signal";

/** join の署名の対象。 */
export function joinParts(challenge: string, roomId: string, server: string): Uint8Array[] {
  return [required(challenge), required(roomId), utf8(server)];
}

/** signal の署名の対象。 */
export function signalParts(roomId: string, from: string, to: string, body: string): Uint8Array[] {
  return [required(roomId), required(from), required(to), utf8(body)];
}

function required(text: string): Uint8Array {
  const bytes = fromBase64Url(text);
  if (!bytes) throw new TypeError("base64url ではない");
  return bytes;
}

/** 形式が正しくなければ null。 */
export function parseClientMessage(text: string): ClientMessage | null {
  const m = parseObject(text);
  switch (m?.type) {
    case "join":
      return Number.isInteger(m.version) &&
        isBytes(m.roomId, ID_SIZE) &&
        isBytes(m.admission, HASH_SIZE) &&
        isBytes(m.publicKey, PUBLIC_KEY_SIZE) &&
        isBytes(m.proof, HASH_SIZE) &&
        typeof m.server === "string" &&
        isBytes(m.signature, SIGNATURE_SIZE)
        ? (m as ClientMessage)
        : null;
    case "signal":
      return isBytes(m.to, ID_SIZE) && isSignal(m) ? (m as ClientMessage) : null;
    case "turn-credentials":
    case "alive":
    case "leave":
      return { type: m.type };
    default:
      return null;
  }
}

/** 形式が正しくなければ null。スーパーノードも信用しないので、同じように検査する。 */
export function parseServerMessage(text: string): ServerMessage | null {
  const m = parseObject(text);
  switch (m?.type) {
    case "hello":
      return Number.isInteger(m.version) && isBytes(m.challenge, CHALLENGE_SIZE) ? (m as ServerMessage) : null;
    case "welcome":
      return Array.isArray(m.members) &&
        m.members.length <= MAX_MEMBERS &&
        m.members.every(isMember) &&
        isTurn(m.turn)
        ? (m as ServerMessage)
        : null;
    case "member-join":
      return isMember(m.member) ? (m as ServerMessage) : null;
    case "member-leave":
      return isBytes(m.nodeId, ID_SIZE) ? (m as ServerMessage) : null;
    case "signal":
      return isBytes(m.from, ID_SIZE) && isSignal(m) ? (m as ServerMessage) : null;
    case "turn-credentials":
      return isTurn(m.turn) ? (m as ServerMessage) : null;
    case "alive":
      return { type: "alive" };
    case "error":
      return typeof m.reason === "string" ? (m as ServerMessage) : null;
    default:
      return null;
  }
}

type Fields = Record<string, unknown>;

function parseObject(text: string): Fields | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? (value as Fields) : null;
  } catch {
    return null;
  }
}

function isBytes(value: unknown, size: number): boolean {
  return typeof value === "string" && value.length < 200 && fromBase64Url(value)?.length === size;
}

function isSignal(m: Fields): boolean {
  return typeof m.body === "string" && isBytes(m.signature, SIGNATURE_SIZE);
}

function isMember(value: unknown): boolean {
  const m = value as Fields | null;
  return (
    typeof m === "object" &&
    m !== null &&
    isBytes(m.nodeId, ID_SIZE) &&
    isBytes(m.publicKey, PUBLIC_KEY_SIZE) &&
    isBytes(m.proof, HASH_SIZE)
  );
}

function isTurn(value: unknown): boolean {
  const t = value as Fields | null;
  return (
    typeof t === "object" &&
    t !== null &&
    Array.isArray(t.urls) &&
    t.urls.every((u) => typeof u === "string" && /^(stun|turns?):/.test(u)) &&
    typeof t.username === "string" &&
    typeof t.password === "string" &&
    typeof t.rate === "number" &&
    t.rate > 0
  );
}
