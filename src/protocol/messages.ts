// ノードとスーパーノードの間のメッセージ。設計は docs/DESIGN.md の 3.2。

import { fromBase64Url, utf8 } from "./bytes.ts";
import { isDisplayName } from "./room.ts";

export const PROTOCOL_VERSION = 1;
export const MAX_MESSAGE_SIZE = 64 * 1024;
export const CHALLENGE_SIZE = 32;

const ID_SIZE = 16;
const HASH_SIZE = 32;
const PUBLIC_KEY_SIZE = 65;
const SIGNATURE_SIZE = 64;
const MAX_MEMBERS = 1000;
/** 一覧の長さ。最長の名前でも、1 通に収まる。 */
export const MAX_LISTED_ROOMS = 200;

/** バイト列は、すべて base64url の文字列で表す。 */
export interface Member {
  nodeId: string;
  publicKey: string;
  /** public room にはない。 */
  proof?: string;
}

/** 一覧に載っている public room。 */
export interface ListedRoom {
  name: string;
  members: number;
}

export interface TurnAccess {
  urls: string[];
  username: string;
  password: string;
  /** 1 ノードが中継で送れる量の上限。毎秒のバイト数。 */
  rate: number;
}

/** 誰と繋がるか。設計は docs/DESIGN.md の 7.2。 */
export interface Assignment {
  /** 全員と繋がる。false なら peers とだけ繋がる。 */
  all: boolean;
  peers: string[];
  /** 受け取ったものを、次へ渡すか。 */
  forward: boolean;
}

export interface SignalContent {
  /** 署名したままの JSON。中継する側は解釈しない。 */
  body: string;
  signature: string;
}

export type ErrorReason = "version" | "bad-request" | "denied" | "room-full" | "rate-limited" | "replaced" | "public-off" | "banned" | "closed";

export type JoinMessage = {
  type: "join";
  version: number;
  roomId: string;
  /** private room だけ。 */
  admission?: string;
  publicKey: string;
  proof?: string;
  /** public room だけ。list は、一覧に載せるときのルーム名。最初に入った人の分だけが効く。 */
  public?: { list?: string };
  /** ノードが接続したつもりの URL。別のスーパーノードへの使い回しを防ぐ。 */
  server: string;
  signature: string;
  /** 次へ渡す役を引き受けるか。省けば引き受ける。 */
  forward?: boolean;
};

export type ClientMessage =
  | JoinMessage
  | ({ type: "signal"; to: string } & SignalContent)
  | { type: "turn-credentials" }
  | { type: "alive" }
  /** 話したい。全員直接のルームでも送る。ピアリレーに切り替わったときの順番になる。 */
  | { type: "mic-request" }
  | { type: "mic-release" }
  | { type: "leave" }
  /** public room の作成者だけ。退出させる。 */
  | { type: "kick"; nodeId: string }
  /** public room の作成者だけ。自分が抜けたときに、作成者を引き継ぐ人を決める。 */
  | { type: "owner"; nodeId: string }
  /** public room の一覧。参加する前でも聞ける。 */
  | { type: "list" }
  /** 今の時刻を尋ねる。welcome に now がないスーパーノードは知らないので、送ると切られる。 */
  | { type: "clock" };

export type ServerMessage =
  | { type: "hello"; version: number; challenge: string }
  | { type: "welcome"; members: Member[]; turn: TurnAccess; topology: Assignment; listed?: boolean; owner?: string; now?: number }
  /** スーパーノードの時刻（ミリ秒）。 */
  | { type: "clock"; now: number }
  /** public room の作成者が替わった。 */
  | { type: "owner"; nodeId: string }
  /** open は、public room を使えるか。 */
  | { type: "list"; open: boolean; rooms: ListedRoom[] }
  | ({ type: "topology" } & Assignment)
  /** ピアリレーのルームで、話してよい人と、順番を待つ人。早い順。limit は、同時に話せる人数。 */
  | { type: "speakers"; speakers: string[]; waiting: string[]; limit: number }
  /** 待っている人がいるので、話す時間を終わらせた。 */
  | { type: "mic-expired" }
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
        isBytes(m.publicKey, PUBLIC_KEY_SIZE) &&
        (m.public === undefined
          ? isBytes(m.admission, HASH_SIZE) && isBytes(m.proof, HASH_SIZE)
          : m.admission === undefined && m.proof === undefined && isPublic(m.public)) &&
        typeof m.server === "string" &&
        isBytes(m.signature, SIGNATURE_SIZE) &&
        (m.forward === undefined || typeof m.forward === "boolean")
        ? (m as ClientMessage)
        : null;
    case "signal":
      return isBytes(m.to, ID_SIZE) && isSignal(m) ? (m as ClientMessage) : null;
    case "kick":
    case "owner":
      return isBytes(m.nodeId, ID_SIZE) ? (m as ClientMessage) : null;
    case "turn-credentials":
    case "alive":
    case "mic-request":
    case "mic-release":
    case "leave":
    case "list":
    case "clock":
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
        isTurn(m.turn) &&
        isAssignment(m.topology) &&
        (m.listed === undefined || typeof m.listed === "boolean") &&
        (m.owner === undefined || isBytes(m.owner, ID_SIZE)) &&
        (m.now === undefined || isTime(m.now))
        ? (m as ServerMessage)
        : null;
    case "list":
      return typeof m.open === "boolean" && Array.isArray(m.rooms) && m.rooms.length <= MAX_LISTED_ROOMS && m.rooms.every(isListedRoom)
        ? (m as ServerMessage)
        : null;
    case "topology":
      return isAssignment(m) ? (m as ServerMessage) : null;
    case "mic-expired":
      return { type: m.type };
    case "speakers":
      return isIdList(m.speakers) && isIdList(m.waiting) && Number.isInteger(m.limit) ? (m as ServerMessage) : null;
    case "member-join":
      return isMember(m.member) ? (m as ServerMessage) : null;
    case "member-leave":
    case "owner":
      return isBytes(m.nodeId, ID_SIZE) ? (m as ServerMessage) : null;
    case "signal":
      return isBytes(m.from, ID_SIZE) && isSignal(m) ? (m as ServerMessage) : null;
    case "turn-credentials":
      return isTurn(m.turn) ? (m as ServerMessage) : null;
    case "alive":
      return { type: "alive" };
    case "clock":
      return isTime(m.now) ? (m as ServerMessage) : null;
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

function isTime(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0;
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
    (m.proof === undefined || isBytes(m.proof, HASH_SIZE))
  );
}

function isPublic(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const { list } = value as Fields;
  return list === undefined || (typeof list === "string" && isDisplayName(list));
}

function isListedRoom(value: unknown): boolean {
  const r = value as Fields | null;
  return typeof r === "object" && r !== null && typeof r.name === "string" && isDisplayName(r.name) && Number.isInteger(r.members);
}

function isAssignment(value: unknown): boolean {
  const t = value as Fields | null;
  return (
    typeof t === "object" &&
    t !== null &&
    typeof t.all === "boolean" &&
    typeof t.forward === "boolean" &&
    isIdList(t.peers)
  );
}

function isIdList(value: unknown): boolean {
  return Array.isArray(value) && value.length <= MAX_MEMBERS && value.every((id) => isBytes(id, ID_SIZE));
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
