// アプリ向けの API。設計は docs/DESIGN.md の 9 章。

import type { Bytes } from "../protocol/bytes.ts";
import { utf8 } from "../protocol/bytes.ts";
import { Format, isTypeName } from "../protocol/envelope.ts";
import type { Content } from "../protocol/envelope.ts";
import { VeinError } from "../protocol/errors.ts";
import type { ErrorCode } from "../protocol/errors.ts";
import { createIdentity } from "../protocol/identity.ts";
import { formatInvite, parseInvite } from "../protocol/invite.ts";
import { createRoomKey, normalizeName, openPrivateRoom } from "../protocol/room.ts";
import { Delivery } from "./delivery.ts";
import { Mesh } from "./mesh.ts";

const TICK = 500;
/** 紹介が届くのを待つ時間。過ぎたら、名前なしで知らせる。 */
const PROFILE_WAIT = 5000;
const MAX_WAITING = 1000;
const MAX_TEXT_BYTES = 8 * 1024;
const MAX_LISTED_TYPES = 64;

export interface Profile {
  /** 画面に出す名前。64 文字まで。 */
  name: string;
  /** アプリの名前。例 org.example.chat */
  app: string;
}

export interface Member extends Profile {
  nodeId: string;
  /** その人のアプリが扱える種類。 */
  types: string[];
}

/** 種類ごとの版と、中身の検査。check が false を返したものは、アプリに渡らない。 */
export interface TypeDefinition {
  version: number;
  check(data: unknown, version: number): boolean;
}

export interface JoinOptions {
  profile: Profile;
  /** アプリが独自に使う種類。名前は、自分が持つドメイン名を逆順にしたもので始める。 */
  types?: Record<string, TypeDefinition>;
  /** 直接の経路を使わない。試験用。 */
  relayOnly?: boolean;
}

export interface Incoming {
  from: Member;
  type: string;
  version: number;
  /** JSON の値か、Uint8Array。 */
  data: unknown;
}

export interface RoomEvents {
  "member-join": Member;
  "member-leave": Member;
  /** send で送られたもの。direct は、自分だけに宛てられたもの。 */
  message: Incoming & { direct: boolean };
  /** publish で送られた、最新の値。 */
  value: Incoming;
  /** このアプリが扱えない種類。 */
  unknown: { from: Member; type: string; version: number };
  /** 届かずに失われたメッセージの数。 */
  gap: { from: Member; count: number };
  reconnecting: undefined;
  reconnected: undefined;
  "security-error": { nodeId: string; detail: string };
  /** 戻れない理由で終わった。leave() では起きない。 */
  closed: { reason: ErrorCode };
}

const STANDARD_TYPES: Record<string, TypeDefinition> = {
  "vein.text": {
    version: 1,
    check: (data) => {
      const value = (data as { text?: unknown } | null)?.text;
      return typeof value === "string" && value.length > 0 && utf8(value).length <= MAX_TEXT_BYTES;
    },
  },
};

export async function createRoom(
  options: JoinOptions & { supernode: string; kind?: "private" | "public" },
): Promise<{ room: Room; invite: string }> {
  if (options.kind === "public") throw notSupported();
  const invite = formatInvite({ kind: "private", supernode: options.supernode, roomKey: createRoomKey() });
  return { room: await joinRoom(invite, options), invite };
}

/** invite は、招待 URL の全体か、#vein=… の部分。 */
export async function joinRoom(invite: string, options: JoinOptions): Promise<Room> {
  const parsed = parseInvite(invite);
  if (parsed.kind === "public") throw notSupported();
  return Room.join(parsed.supernode, parsed.roomKey, options);
}

/** 接続せずに、招待の中身を調べる。 */
export function describeInvite(invite: string): {
  kind: "private" | "public";
  supernode: string;
  /** 見知らぬ相手に、自分の IP アドレスが見えるか。 */
  exposesIpToStrangers: boolean;
} {
  const { kind, supernode } = parseInvite(invite);
  return { kind, supernode, exposesIpToStrangers: kind === "public" };
}

function notSupported(): VeinError {
  return new VeinError("not-supported", "public room は、まだ使えない");
}

interface Entry {
  member: Member;
  announced: boolean;
  /** 名前が分かる前に届いたもの。 */
  waiting: (() => void)[];
  timer: ReturnType<typeof setTimeout> | undefined;
}

export class Room {
  readonly #types: Map<string, TypeDefinition>;
  readonly #entries = new Map<string, Entry>();
  readonly #blocked = new Set<string>();
  readonly #handlers = new Map<string, Set<(value: never) => void>>();
  #delivery!: Delivery;
  #mesh!: Mesh;
  #ticker: ReturnType<typeof setInterval> | undefined;
  #left = false;

  /** アプリは createRoom か joinRoom を使う。 */
  static async join(supernode: string, roomKey: Bytes, options: JoinOptions): Promise<Room> {
    const room = new Room(options);
    await room.#start(supernode, roomKey, options);
    return room;
  }

  private constructor({ types = {} }: JoinOptions) {
    for (const name of Object.keys(types)) {
      if (!isTypeName(name) || name.startsWith("vein.")) {
        throw new VeinError("invalid-data", `使えない種類名: ${name}`);
      }
    }
    this.#types = new Map(Object.entries({ ...types, ...STANDARD_TYPES }));
  }

  get nodeId(): string {
    return this.#mesh.nodeId;
  }

  /** 自分以外の参加者。 */
  get members(): Member[] {
    return [...this.#entries.values()].filter((e) => e.announced).map((e) => e.member);
  }

  /** 戻り値を呼ぶと、受け取るのをやめる。 */
  on<K extends keyof RoomEvents>(event: K, handler: (value: RoomEvents[K]) => void): () => void {
    const handlers = this.#handlers.get(event) ?? new Set();
    this.#handlers.set(event, handlers);
    handlers.add(handler);
    return () => void handlers.delete(handler);
  }

  /** 確実に、順番どおりに届ける。to を付けると 1 人だけに送り、相手が受け取るまで待つ。 */
  async send(type: string, data: unknown, { to }: { to?: string } = {}): Promise<void> {
    const content = this.#encode(type, data);
    await (to === undefined ? this.#delivery.send(content) : this.#delivery.sendTo(to, content));
  }

  /** 位置やカーソルのように、最新の値だけが届けばよいものを送る。毎秒 10 回までに間引く。 */
  publish(type: string, data: unknown): void {
    this.#delivery.publish(this.#encode(type, data));
  }

  /** この人から届くものを、アプリに渡さない。相手には分からない。 */
  block(nodeId: string): void {
    this.#blocked.add(nodeId);
  }

  unblock(nodeId: string): void {
    this.#blocked.delete(nodeId);
  }

  leave(): void {
    if (this.#left) return;
    this.#stop();
    this.#mesh.leave();
  }

  /** 診断用。相手ごとの経路。 */
  async stats(): Promise<{ nodeId: string; path: string | undefined }[]> {
    const ids = this.#mesh.members;
    return Promise.all(ids.map(async (nodeId) => ({ nodeId, path: await this.#mesh.path(nodeId) })));
  }

  async #start(supernode: string, roomKey: Bytes, { profile, relayOnly }: JoinOptions): Promise<void> {
    const name = normalizeName(profile.name);
    if (name === null) throw new VeinError("invalid-data", "名前は 1〜64 文字で、制御文字などを含まない");
    if (!isTypeName(profile.app)) throw new VeinError("invalid-data", "アプリの名前が正しくない");
    const me = await createIdentity();
    const keys = await openPrivateRoom(roomKey);
    const delivery = new Delivery({
      me,
      roomId: keys.roomId,
      events: {
        onMessage: (from, content, direct) => this.#receive("message", from, content, { direct }),
        onValue: (from, content) => this.#receive("value", from, content, {}),
        onProfile: (from, content) => this.#receiveProfile(from, content),
        onGap: (from, count) => this.#whenKnown(from, (member) => this.#emit("gap", { from: member, count })),
        onMisbehavior: (neighbor) => {
          this.#mesh.drop(neighbor);
          this.#emit("security-error", { nodeId: neighbor, detail: "不正なデータを繰り返し送ってきた" });
        },
      },
    });
    this.#delivery = delivery;
    const types = [...this.#types.keys()].slice(0, MAX_LISTED_TYPES);
    await delivery.setProfile({
      type: "vein.profile",
      typeVersion: 1,
      format: Format.Json,
      body: utf8(JSON.stringify({ name, app: profile.app, types })),
    });
    this.#mesh = await Mesh.join({
      supernode,
      identity: me,
      room: keys,
      relayOnly: relayOnly ?? false,
      onMemberJoin: (peer, older) => {
        delivery.addMember(peer, older);
        const { nodeId } = peer;
        this.#entries.set(nodeId, {
          member: { nodeId, name: "", app: "", types: [] },
          announced: false,
          waiting: [],
          timer: setTimeout(() => this.#announce(nodeId), PROFILE_WAIT),
        });
      },
      onMemberLeave: (nodeId) => {
        delivery.removeMember(nodeId);
        const entry = this.#entries.get(nodeId);
        this.#entries.delete(nodeId);
        clearTimeout(entry?.timer);
        if (entry?.announced) this.#emit("member-leave", entry.member);
      },
      onLinkOpen: (nodeId, link) => delivery.linkOpened(nodeId, link),
      onLinkLost: (nodeId) => delivery.linkLost(nodeId),
      onData: (from, _channel, data) => {
        void delivery.receive(from, typeof data === "string" ? data : new Uint8Array(data));
      },
      onReconnecting: () => this.#emit("reconnecting", undefined),
      onReconnected: () => this.#emit("reconnected", undefined),
      onSecurityError: (detail, nodeId) => this.#emit("security-error", { nodeId, detail }),
      onClosed: (reason) => {
        this.#stop();
        this.#emit("closed", { reason });
      },
    });
    this.#ticker = setInterval(() => delivery.tick(), TICK);
  }

  #stop(): void {
    this.#left = true;
    clearInterval(this.#ticker);
    for (const [nodeId, entry] of this.#entries) {
      clearTimeout(entry.timer);
      this.#delivery.removeMember(nodeId); // 待っている送信を、失敗として終わらせる。
    }
    this.#entries.clear();
  }

  #encode(type: string, data: unknown): Content {
    if (this.#left) throw new VeinError("left", "ルームを離れた後");
    const definition = this.#types.get(type);
    if (!definition) throw new VeinError("invalid-data", `定義していない種類: ${type}`);
    const binary = data instanceof Uint8Array;
    // 相手に届くのは JSON を通した後の値なので、それを確かめる。
    const json = binary ? undefined : JSON.stringify(data);
    if (!binary && json === undefined) throw new VeinError("invalid-data", "JSON にできない");
    if (!definition.check(binary ? data : JSON.parse(json!), definition.version)) {
      throw new VeinError("invalid-data", `${type} の中身が正しくない`);
    }
    return {
      type,
      typeVersion: definition.version,
      format: binary ? Format.Binary : Format.Json,
      body: binary ? new Uint8Array(data) : utf8(json!),
    };
  }

  #receive(event: "message" | "value", from: string, content: Content, extra: { direct?: boolean }): void {
    this.#whenKnown(from, (member) => {
      const { type, typeVersion: version } = content;
      const definition = this.#types.get(type);
      if (!definition) return this.#emit("unknown", { from: member, type, version });
      const data = decode(content);
      let valid = false;
      try {
        valid = data !== undefined && definition.check(data, version);
      } catch {
        // 検査の関数が想定しない形も、正しくないとみなす。
      }
      if (valid) this.#emit(event, { from: member, type, version, data, ...extra } as RoomEvents[typeof event] & never);
    });
  }

  #receiveProfile(nodeId: string, content: Content): void {
    const entry = this.#entries.get(nodeId);
    const data = decode(content) as Record<string, unknown> | null | undefined;
    if (!entry || typeof data !== "object" || data === null) return;
    const { name, app, types } = data;
    if (typeof name !== "string" || normalizeName(name) !== name) return;
    if (typeof app !== "string" || !isTypeName(app)) return;
    if (!Array.isArray(types) || types.length > MAX_LISTED_TYPES) return;
    if (!types.every((t) => typeof t === "string" && isTypeName(t))) return;
    Object.assign(entry.member, { name, app, types });
    this.#announce(nodeId);
  }

  #announce(nodeId: string): void {
    const entry = this.#entries.get(nodeId);
    if (!entry || entry.announced) return;
    clearTimeout(entry.timer);
    entry.announced = true;
    this.#emit("member-join", entry.member);
    for (const task of entry.waiting.splice(0)) task();
  }

  /** 参加を知らせる前に、その人のメッセージを渡さない。 */
  #whenKnown(nodeId: string, task: (member: Member) => void): void {
    const entry = this.#entries.get(nodeId);
    if (!entry) return;
    const run = () => {
      if (!this.#blocked.has(nodeId)) task(entry.member);
    };
    if (entry.announced) return run();
    entry.waiting.push(run);
    if (entry.waiting.length >= MAX_WAITING) this.#announce(nodeId);
  }

  #emit<K extends keyof RoomEvents>(event: K, value: RoomEvents[K]): void {
    for (const handler of [...(this.#handlers.get(event) ?? [])]) {
      try {
        handler(value as never);
      } catch (error) {
        // アプリの誤りで、ほかの人への配送を止めない。
        console.error(`vein: ${event} の処理中のエラー`, error);
      }
    }
  }
}

/** 正しい JSON でなければ undefined。 */
function decode({ format, body }: Content): unknown {
  if (format === Format.Binary) return body;
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return undefined;
  }
}
