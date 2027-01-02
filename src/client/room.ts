// アプリ向けの API。設計は docs/DESIGN.md の 9 章。

import type { Bytes } from "../protocol/bytes.ts";
import { fromBase64Url, toBase64Url, utf8 } from "../protocol/bytes.ts";
import { Format, isTypeName, readJson, toJson } from "../protocol/envelope.ts";
import type { Content, Envelope } from "../protocol/envelope.ts";
import { VeinError } from "../protocol/errors.ts";
import { CHUNK_SIZE, MAX_FILE_NAME, MAX_FILE_SIZE, fileId, hashChunk, isMime, readManifest } from "../protocol/file.ts";
import type { Manifest } from "../protocol/file.ts";
import { readIcon } from "../protocol/icon.ts";
import { createIdentity } from "../protocol/identity.ts";
import type { Identity } from "../protocol/identity.ts";
import { formatInvite, parseInvite } from "../protocol/invite.ts";
import type { Invite } from "../protocol/invite.ts";
import { isPersonKey, provePerson, readPerson } from "../protocol/person.ts";
import { createRoomKey, normalizeName, normalizeRoomName, openPrivateRoom, publicRoomId } from "../protocol/room.ts";
import { Delivery, MAX_NEAR } from "./delivery.ts";
import { Files } from "./files.ts";
import { Mesh } from "./mesh.ts";
import type { MeshEvents } from "./mesh.ts";
import { makeIcon, makePreview } from "./preview.ts";
import { MAX_LISTED_TYPES, MAX_ROOM_NAME_COUNT, readProfile } from "./profile.ts";
import type { Introduction, RoomName } from "./profile.ts";
import { RelayVoice } from "./relay-voice.ts";
import type { JoinOptions, Member, Mic, RoomEvents, SendFileOptions, TypeDefinition } from "./room-types.ts";
import { Voice } from "./voice.ts";

const TICK = 500;
/** 紹介が届くのを待つ時間。過ぎたら、名前なしで知らせる。まだ誰とも繋がっていなければ、繋がるまで待つ。 */
const PROFILE_WAIT = 5000;
const MAX_PROFILE_WAIT = 20_000;
const MAX_WAITING = 1000;
/** ほかの人が決めたルーム名を、自分の紹介にも載せるまでの時間。全員が一斉に送らないよう、ばらつかせる。 */
const ROOM_NAME_DELAY = 1000;
const MAX_TEXT_BYTES = 8 * 1024;
/** 作り直さずに使い回すアイコンの数。 */
const MAX_ICONS = 300;
const FILE_TYPE = "vein.file";
/** 自分が前に送ったファイルを消す。中身は {seq}。 */
const REMOVE_TYPE = "vein.remove";
/** SVG はスクリプトを含められるので、画像として扱わない。 */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

const STANDARD_TYPES: Record<string, TypeDefinition> = {
  "vein.text": {
    version: 1,
    check: (data) => {
      const value = (data as { text?: unknown } | null)?.text;
      return typeof value === "string" && value.length > 0 && utf8(value).length <= MAX_TEXT_BYTES;
    },
  },
};

/**
 * public room は、roomName でほかのルームと見分ける。同じ名前のルームがすでにあれば、それに入る。
 * list を true にすると、listRooms で誰にでも見える。見知らぬ人が入り、IP アドレスが互いに見える。
 */
export async function createRoom(
  options: JoinOptions & { supernode: string; kind?: "private" | "public"; list?: boolean },
): Promise<{ room: Room; invite: string }> {
  const { supernode, kind = "private", roomName = "", list } = options;
  const invite: Invite = kind === "public" ? { kind, supernode, roomName } : { kind, supernode, roomKey: createRoomKey() };
  const text = formatInvite(invite);
  return { room: await Room.join(parseInvite(text), options, list), invite: text };
}

/** invite は、招待 URL の全体か、#vein=… の部分。 */
export async function joinRoom(invite: string, options: JoinOptions): Promise<Room> {
  return Room.join(parseInvite(invite), options);
}

/** 接続せずに、招待の中身を調べる。 */
export function describeInvite(invite: string): {
  kind: "private" | "public";
  supernode: string;
  /** public room だけ。private room の名前は、入るまで分からない。 */
  roomName: string | undefined;
  /** 見知らぬ相手に、自分の IP アドレスが見えるか。 */
  exposesIpToStrangers: boolean;
} {
  const parsed = parseInvite(invite);
  const { kind, supernode } = parsed;
  return { kind, supernode, roomName: parsed.kind === "public" ? parsed.roomName : undefined, exposesIpToStrangers: kind === "public" };
}

/** 受け取ったものに付ける、中身以外の情報。 */
interface Arrival {
  at: Date;
  past: boolean;
}

interface Entry {
  member: Member;
  announced: boolean;
  /** 名前が分かる前に届いたもの。 */
  waiting: (() => void)[];
  timer: ReturnType<typeof setTimeout> | undefined;
  /** 最後に届いた紹介。 */
  latest?: Introduction;
}

export class Room {
  readonly kind: "private" | "public";
  readonly #types: Map<string, TypeDefinition>;
  readonly #entries = new Map<string, Entry>();
  readonly #blocked = new Set<string>();
  readonly #handlers = new Map<string, Set<(value: never) => void>>();
  #delivery!: Delivery;
  #files!: Files;
  #mesh!: Mesh;
  #ticker: ReturnType<typeof setInterval> | undefined;
  #left = false;
  #voice!: Voice;
  #myName = "";
  #myIcon: Bytes | undefined;
  /** #myIcon を Blob にしたもの。 */
  #myPicture: Blob | undefined;
  /** 届いたアイコン。同じものには、同じ Blob を渡す。 */
  readonly #icons = new Map<string, Blob>();
  #roomId = "";
  #person: string | undefined;
  #roomName: RoomName | undefined;
  #roomNameTimer: ReturnType<typeof setTimeout> | undefined;
  /** 今の自分の名前とアイコンとルーム名で、紹介を作り直す。 */
  #introduce!: () => Promise<void>;
  /** アプリに渡した音声。 */
  #heard = new Map<string, MediaStream>();
  /** 自分が送ったか、集め始めたファイル。消すときに使う。値は、中身を集めるときの番号。 */
  readonly #sentFiles = new Map<string, string>();
  readonly #fetchedFiles = new Map<string, string>();
  readonly #removedFiles = new Set<string>();

  /** アプリは createRoom か joinRoom を使う。 */
  static async join(invite: Invite, options: JoinOptions, list = false): Promise<Room> {
    const room = new Room(invite.kind, options);
    await room.#start(invite, options, list);
    return room;
  }

  private constructor(kind: "private" | "public", { types = {} }: JoinOptions) {
    this.kind = kind;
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

  /** 自分の Member.person。鍵を渡していないか、ブラウザが古くて使えなければ undefined。 */
  get person(): string | undefined {
    return this.#person;
  }

  /**
   * 本人の鍵 personKey を使う人の、このルームでの Member.person。ブラウザが古くて使えなければ undefined。
   * 鍵を新しくしたときに、前の鍵のまま参加している自分の端末を見つけるために使う。
   */
  async personOf(personKey: string): Promise<string | undefined> {
    if (!isPersonKey(personKey)) throw new VeinError("invalid-data", "本人の鍵が正しくない");
    return (await provePerson(personKey, this.#roomId, this.nodeId).catch(() => undefined))?.key;
  }

  /**
   * ルームで共通の時刻（1970 年からのミリ秒）。スーパーノードの時計に合わせるので、端末の時計がずれていてもそろう。
   * 曲や動きを、全員で同時に進めるときに使う。入った直後の 1 秒ほどは、少しずれることがある。
   */
  now(): number {
    return this.#mesh.clock.now();
  }

  /** 誰にでも見える一覧に載っているか。 */
  get listed(): boolean {
    return this.#mesh.listed;
  }

  /** public room の作成者の nodeId。private room と、いつもあるルームにはいない。入った直後は、まだ undefined のことがある。 */
  get owner(): string | undefined {
    return this.#mesh.owner;
  }

  /**
   * 退出させる。public room の作成者だけが使える。
   * 相手には closed（banned）で伝わり、同じ IP アドレスからは 1 時間入れない。回線を変えた人は防げない。
   */
  kick(nodeId: string): void {
    this.#manage("kick", nodeId);
  }

  /** 自分が抜けたときに、作成者を引き継ぐ人を決める。決めなければ、一番長くいる人になる。 */
  setHeir(nodeId: string): void {
    this.#manage("owner", nodeId);
  }

  #checkJoined(): void {
    if (this.#left) throw new VeinError("left", "ルームを離れた後");
  }

  #manage(type: "kick" | "owner", nodeId: string): void {
    this.#checkJoined();
    if (this.owner !== this.nodeId) throw new VeinError("not-owner", "public room の作成者ではない");
    if (!this.#entries.has(nodeId)) throw new VeinError("not-member", "ルームにいない人");
    this.#mesh.manage(type, nodeId);
  }

  /** 自分以外の参加者。 */
  get members(): Member[] {
    const members: Member[] = [];
    for (const entry of this.#entries.values()) if (entry.announced) members.push(entry.member);
    return members;
  }

  /** 入ったとき、ほかに誰もいなかったか。ルームを作ったときと、全員が抜けたルームに招待で入ったとき。 */
  get isFirst(): boolean {
    return this.#mesh.isFirst;
  }

  /** 戻り値を呼ぶと、受け取るのをやめる。 */
  on<K extends keyof RoomEvents>(event: K, handler: (value: RoomEvents[K]) => void): () => void {
    const handlers = this.#handlers.get(event) ?? new Set();
    this.#handlers.set(event, handlers);
    handlers.add(handler);
    return () => void handlers.delete(handler);
  }

  /** 自分の名前。 */
  get myName(): string {
    return this.#myName;
  }

  /** 自分の名前を変える。ほかの人には member-rename で伝わる。 */
  async setName(name: string): Promise<void> {
    this.#checkJoined();
    this.#myName = checkName(name);
    await this.#introduce();
  }

  /** 自分のアイコン。縮めた後のもの。付けていなければ undefined。 */
  get icon(): Blob | undefined {
    return this.#myPicture;
  }

  /** 自分のアイコンを変える。undefined なら外す。ほかの人には member-icon で伝わる。 */
  async setIcon(image: Blob | undefined): Promise<void> {
    const icon = await checkIcon(image);
    this.#checkJoined();
    this.#myIcon = icon;
    this.#myPicture = icon && toJpeg(icon);
    await this.#introduce();
  }

  /** 画面に出すルーム名。まだなければ undefined。public room では、作ったときの名前。 */
  get roomName(): string | undefined {
    return this.#roomName?.name;
  }

  /** private room の名前を変える。参加者なら誰でも変えられる。全員に room-rename で伝わる。 */
  async setRoomName(name: string): Promise<void> {
    this.#checkJoined();
    if (this.kind === "public") throw new VeinError("not-supported", "public room の名前は変えられない");
    const next = normalizeRoomName(name);
    if (next === this.roomName) return;
    this.#updateRoomName({ name: next, n: Math.min((this.#roomName?.n ?? 0) + 1, MAX_ROOM_NAME_COUNT) });
    await this.#introduce();
  }

  /** 確実に、順番どおりに届ける。to を付けると 1 人だけに送り、相手が受け取るまで待つ。 */
  async send(type: string, data: unknown, { to }: { to?: string } = {}): Promise<void> {
    const content = this.#encode(type, data);
    await (to === undefined ? this.#delivery.send(content) : this.#delivery.sendTo(to, content));
  }

  /**
   * 位置やカーソルのように、最新の値だけが届けばよいものを送る。毎秒 10 回までに間引く。
   * scope を near にすると、setNear で選んだ人だけに送る。全員への分とは別に、毎秒 10 回まで送れる。
   */
  publish(type: string, data: unknown, { scope = "all" }: { scope?: "all" | "near" } = {}): void {
    this.#delivery.publish(this.#encode(type, data), scope === "near");
  }

  /** 近くにいる人を選ぶ。8 人まで。次に呼ぶまで、その人たちと直接繋がり続ける。 */
  setNear(nodeIds: string[]): void {
    this.#checkJoined();
    const near = [...new Set(nodeIds)];
    if (near.length > MAX_NEAR) throw new VeinError("invalid-data", `近くの人は ${MAX_NEAR} 人まで`);
    if (!near.every((id) => this.#entries.has(id))) throw new VeinError("not-member", "ルームにいない人");
    this.#delivery.setNear(near);
    this.#voice.setNear(near);
  }

  /** ファイルか画像を送る。20 MB まで。知らせ終わったら、removeFile に使う ID を返す。中身は、相手が受け取り始めてから送る。 */
  async sendFile(file: Blob, { to, name, onProgress }: SendFileOptions = {}): Promise<string> {
    this.#checkJoined();
    if (file.size > MAX_FILE_SIZE) {
      throw new VeinError("too-large", `ファイルが大きすぎる（${file.size} バイト、上限 ${MAX_FILE_SIZE} バイト）`);
    }
    if (file.size === 0) throw new VeinError("invalid-data", "空のファイルは送れない");
    const shown = normalizeName(name ?? (file as Partial<File>).name ?? "", MAX_FILE_NAME);
    if (shown === null) {
      throw new VeinError("invalid-data", `ファイル名は 1〜${MAX_FILE_NAME} 文字で、制御文字などを含まない`);
    }
    if (to !== undefined && !this.#entries.has(to)) throw new VeinError("not-member", "宛先がルームにいない");
    const chunks: Bytes[] = [];
    for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
      chunks.push(new Uint8Array(await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer()));
    }
    const preview = IMAGE_TYPES.has(file.type) ? await makePreview(file) : undefined;
    const manifest: Manifest = {
      name: shown,
      mime: isMime(file.type) ? file.type : "application/octet-stream",
      size: file.size,
      chunks: await Promise.all(chunks.map(hashChunk)),
      salt: toBase64Url(crypto.getRandomValues(new Uint8Array(16))),
      ...(preview && { preview: toBase64Url(preview) }),
    };
    const content = toJson(FILE_TYPE, manifest);
    const hash = await fileId(content.body);
    this.#checkJoined();
    this.#files.share(hash, chunks, (nodeId, ratio) => this.#guard("onProgress", () => onProgress?.({ nodeId, ratio })), file);
    const seq = await (to === undefined ? this.#delivery.send(content) : this.#delivery.sendTo(to, content));
    const id = publicId(this.nodeId, seq, to);
    this.#sentFiles.set(id, hash);
    return id;
  }

  /**
   * 自分が送ったファイルを消す。相手には file-remove で伝わり、後から来た人にも届かなくなる。
   * 相手が保存したものは消せない。入り直す前に送ったものも消せない。
   */
  async removeFile(id: string): Promise<void> {
    this.#checkJoined();
    const hash = this.#sentFiles.get(id);
    if (hash === undefined) throw new VeinError("invalid-data", "自分が送ったファイルではないか、もう消した");
    this.#sentFiles.delete(id);
    this.#files.remove(hash);
    const [, seq, to] = id.split("/");
    const content = toJson(REMOVE_TYPE, { seq: Number(seq) });
    if (to) return void (await this.#delivery.sendTo(to, content));
    await this.#delivery.send(content);
    this.#delivery.forget(this.nodeId, Number(seq));
  }

  get mic(): Mic {
    const voice = this.#voice;
    return {
      get on() {
        return voice.state.on;
      },
      get waiting() {
        return voice.state.waiting;
      },
      get full() {
        return voice.state.full;
      },
      request: async ({ track, scope = "all" } = {}) => {
        this.#checkJoined();
        await voice.request(track, scope === "near");
        this.#checkJoined();
      },
      release: () => voice.release(),
    };
  }

  /** この人から届くものを、アプリに渡さない。相手には分からない。 */
  block(nodeId: string): void {
    this.#blocked.add(nodeId);
    this.#updateSpeakers();
  }

  unblock(nodeId: string): void {
    this.#blocked.delete(nodeId);
    this.#updateSpeakers();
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

  async #start(invite: Invite, { profile, person, roomName, relayOnly, forward }: JoinOptions, list: boolean): Promise<void> {
    this.#myName = checkName(profile.name);
    this.#myIcon = await checkIcon(profile.icon);
    this.#myPicture = this.#myIcon && toJpeg(this.#myIcon);
    // 誰かが setRoomName で付けた名前には、必ず負ける。
    if (invite.kind === "public") this.#roomName = { name: invite.roomName, n: 0 };
    else if (roomName !== undefined) this.#roomName = { name: normalizeRoomName(roomName), n: 0 };
    if (!isTypeName(profile.app)) throw new VeinError("invalid-data", "アプリの名前が正しくない");
    if (person !== undefined && !isPersonKey(person)) throw new VeinError("invalid-data", "本人の鍵が正しくない");
    const me = await createIdentity();
    const keys = invite.kind === "public" ? { roomId: await publicRoomId(invite.roomName) } : await openPrivateRoom(invite.roomKey);
    this.#roomId = keys.roomId;
    // Ed25519 を使えない古いブラウザでは、証明なしで入る。
    const proof = person === undefined ? undefined : await provePerson(person, keys.roomId, me.nodeId).catch(() => undefined);
    this.#person = proof?.key;
    this.#delivery = this.#createDelivery(me);
    this.#files = this.#createFiles();
    this.#voice = this.#createVoice(me);
    const types = [FILE_TYPE, REMOVE_TYPE, ...this.#types.keys()].slice(0, MAX_LISTED_TYPES);
    this.#introduce = () =>
      this.#delivery.setProfile(toJson("vein.profile", {
        name: this.#myName,
        app: profile.app,
        types,
        person: proof,
        icon: this.#myIcon && toBase64Url(this.#myIcon),
        ...(invite.kind === "private" && { room: this.#roomName }),
      }));
    await this.#introduce();
    this.#mesh = await Mesh.join({
      supernode: invite.supernode,
      identity: me,
      room: keys,
      publicName: invite.kind === "public" ? invite.roomName : undefined,
      list,
      relayOnly: relayOnly ?? false,
      forward: forward ?? !isMobile(),
      ...this.#meshEvents(),
    });
    this.#ticker = setInterval(() => {
      this.#delivery.tick();
      this.#files.tick();
      this.#voice.tick();
    }, TICK);
  }

  #createDelivery(me: Identity): Delivery {
    return new Delivery({
      me,
      roomId: this.#roomId,
      events: {
        onMessage: (from, envelope, direct) => this.#receiveMessage(from, envelope, direct),
        onValue: (from, content) => {
          const arrival = { at: new Date(), past: false };
          this.#whenKnown(from, (member) => this.#show("value", member, content, arrival));
        },
        onPast: (from, profile, envelope, at) => this.#receivePast(from, profile, envelope, { at: new Date(at), past: true }),
        onProfile: (from, content) => this.#receiveProfile(from, content),
        onGap: (from, count) => this.#whenKnown(from, (member) => this.#emit("gap", { from: member, count })),
        onMic: (from, on) => this.#voice.receive(from, on),
        onFileControl: (from, control) => {
          if (control.type === "want") this.#mesh.need(from);
          this.#files.receive(from, control);
        },
        onNeedLink: (nodeId) => this.#mesh?.need(nodeId),
        onMisbehavior: (neighbor) => {
          this.#mesh.drop(neighbor);
          this.#emit("security-error", { nodeId: neighbor, detail: "不正なデータを繰り返し送ってきた" });
        },
      },
    });
  }

  #createFiles(): Files {
    /** まだ直接繋がっていない参加者。 */
    const unlinked = () => [...this.#entries.keys()].filter((id) => !this.#mesh.isOpen(id));
    return new Files({
      isMember: (nodeId) => this.#entries.has(nodeId),
      onViolation: (neighbor) => this.#delivery.countViolation(neighbor),
      hasOthers: () => unlinked().length > 0,
      onStuck: (sender) => {
        const others = unlinked();
        const next = others.includes(sender) ? sender : others[Math.floor(Math.random() * others.length)];
        if (next) this.#mesh.need(next);
      },
    });
  }

  #createVoice(me: Identity): Voice {
    return new Voice(me.nodeId, {
      onMic: (state) => this.#emit("mic", state),
      onChange: () => this.#updateSpeakers(),
      setTrack: (track, to) => this.#mesh?.setMic(track, to),
      requestMic: (on) => this.#mesh.requestMic(on),
      openRelay: () => new RelayVoice(me, this.#roomId, (neighbor) => this.#delivery.countViolation(neighbor)),
    });
  }

  /** 参加者と接続の変化を、配送・ファイル・音声に伝える。 */
  #meshEvents(): MeshEvents {
    const [delivery, files, voice] = [this.#delivery, this.#files, this.#voice];
    return {
      onMode: (mode) => {
        delivery.relay = mode.forward;
        delivery.relayPeers = mode.peers;
        voice.setMode(mode);
      },
      onSpeakers: (speakers, waiting, limit) => voice.setSpeakers(speakers, waiting, limit),
      onMicExpired: () => voice.release(),
      onMemberJoin: (peer, older) => {
        delivery.addMember(peer, older);
        voice.addPeer(peer);
        const { nodeId } = peer;
        this.#entries.set(nodeId, { member: unnamed(nodeId), announced: false, waiting: [], timer: undefined });
        this.#waitForProfile(nodeId, Date.now() + MAX_PROFILE_WAIT);
      },
      onMemberLeave: (nodeId) => {
        delivery.removeMember(nodeId);
        voice.removePeer(nodeId);
        const entry = this.#entries.get(nodeId);
        this.#entries.delete(nodeId);
        clearTimeout(entry?.timer);
        if (entry?.announced) this.#emit("member-leave", entry.member);
      },
      onLinkOpen: (nodeId, link) => {
        for (const part of [delivery, files, voice]) part.linkOpened(nodeId, link);
      },
      onLinkLost: (nodeId) => {
        for (const part of [delivery, files, voice]) part.linkLost(nodeId);
      },
      onBulkReady: (nodeId) => files.flush(nodeId),
      onData: (from, channel, data) => {
        if (channel === "bulk" && typeof data !== "string") {
          this.#mesh.need(from); // 集めている間は、割り当てにない接続も切らない。
          void files.receivePiece(from, new Uint8Array(data));
          return;
        }
        void delivery.receive(from, typeof data === "string" ? data : new Uint8Array(data));
      },
      onOwner: (nodeId) => this.#emit("owner-change", { nodeId }),
      onReconnecting: () => this.#emit("reconnecting", undefined),
      onReconnected: () => this.#emit("reconnected", undefined),
      onSecurityError: (detail, nodeId) => this.#emit("security-error", { nodeId, detail }),
      onClosed: (reason) => {
        this.#stop();
        this.#emit("closed", { reason });
      },
    };
  }

  #stop(): void {
    this.#left = true;
    clearInterval(this.#ticker);
    clearTimeout(this.#roomNameTimer);
    this.#files.stop();
    this.#voice.stop();
    this.#heard.clear();
    for (const [nodeId, entry] of this.#entries) {
      clearTimeout(entry.timer);
      this.#delivery.removeMember(nodeId); // 待っている送信を、失敗として終わらせる。
    }
    this.#entries.clear();
  }

  #encode(type: string, data: unknown): Content {
    this.#checkJoined();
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

  #receiveMessage(from: string, envelope: Envelope, direct: boolean): void {
    if (envelope.type === REMOVE_TYPE) return this.#receiveRemoval(from, envelope, direct);
    const extra = { at: new Date(), past: false, direct };
    const id = publicId(from, envelope.seq, direct ? this.nodeId : undefined);
    this.#whenKnown(from, (member) => this.#showMessage(id, member, envelope, extra));
  }

  /** ブロックした人の分も消す。消せるのは、その人が送ったものだけ。 */
  #receiveRemoval(from: string, envelope: Envelope, direct: boolean): void {
    const { seq } = (readJson(envelope) ?? {}) as { seq?: number };
    if (!Number.isInteger(seq) || seq! < 1 || seq! >= envelope.seq) return;
    if (!direct) this.#delivery.forget(from, seq!);
    const id = publicId(from, seq!, direct ? this.nodeId : undefined);
    if (this.#removedFiles.has(id)) return;
    this.#removedFiles.add(id);
    const hash = this.#fetchedFiles.get(id);
    this.#fetchedFiles.delete(id);
    // 同じ目録を、ほかの人が送り直していることがある。その人の分まで消さない。
    const others = [...this.#fetchedFiles.values(), ...this.#sentFiles.values()];
    if (hash !== undefined && !others.includes(hash)) this.#files.remove(hash);
    this.#emit("file-remove", { id });
  }

  #receivePast(nodeId: string, profile: Content | undefined, envelope: Envelope, arrival: Arrival): void {
    if (envelope.type === REMOVE_TYPE) return this.#receiveRemoval(nodeId, envelope, false);
    if (this.#blocked.has(nodeId)) return;
    const entry = this.#entries.get(nodeId);
    const known = profile && readProfile(profile);
    const member = entry?.announced ? entry.member : { ...unnamed(nodeId), ...(known && this.#shownProfile(known)) };
    this.#showMessage(publicId(nodeId, envelope.seq), member, envelope, { ...arrival, direct: false });
  }

  #showMessage(id: string, from: Member, content: Content, extra: Arrival & { direct: boolean }): void {
    if (content.type === FILE_TYPE) this.#showFile(id, from, content, extra);
    else this.#show("message", from, content, extra);
  }

  #show(event: "message" | "value", from: Member, content: Content, extra: Arrival & { direct?: boolean }): void {
    const { type, typeVersion: version } = content;
    const definition = this.#types.get(type);
    if (!definition) return this.#emit("unknown", { from, type, version });
    const data = readJson(content);
    let valid = false;
    try {
      valid = data !== undefined && definition.check(data, version);
    } catch {
      // 検査の関数が想定しない形も、正しくないとみなす。
    }
    if (valid) this.#emit(event, { from, type, version, data, ...extra } as RoomEvents[typeof event] & never);
  }

  #showFile(id: string, from: Member, content: Content, { at, past, direct }: Arrival & { direct: boolean }): void {
    const manifest = readManifest(readJson(content));
    if (!manifest || this.#removedFiles.has(id)) return;
    const { name, mime, size, preview } = manifest;
    const isImage = IMAGE_TYPES.has(mime);
    const fetch = async (onProgress?: (ratio: number) => void, onlySender?: boolean) => {
      const hash = await fileId(content.body);
      this.#checkJoined();
      if (this.#removedFiles.has(id)) throw new VeinError("file-removed", "送った人がファイルを消した");
      this.#fetchedFiles.set(id, hash);
      const report = (ratio: number) => this.#guard("onProgress", () => onProgress?.(ratio));
      const chunks = await this.#files.fetch(hash, manifest, from.nodeId, report, onlySender);
      return new Blob(chunks, { type: isImage ? mime : "application/octet-stream" });
    };
    let result: Promise<Blob> | undefined;
    this.#emit("file", {
      id,
      from,
      direct,
      name,
      mime,
      size,
      isImage,
      preview: preview === undefined ? undefined : toJpeg(fromBase64Url(preview)!),
      at,
      past,
      blob: ({ onProgress, onlySender } = {}) => {
        result ??= fetch(onProgress, onlySender);
        result.catch(() => (result = undefined)); // 失敗したら、もう一度試せる。
        return result;
      },
    });
  }

  async #receiveProfile(nodeId: string, content: Content): Promise<void> {
    const entry = this.#entries.get(nodeId);
    const profile = readProfile(content);
    if (!entry || !profile) return;
    entry.latest = profile;
    // 一度確かめたら、途中で別の人にはならない。
    if (profile.person !== undefined && !entry.member.person) {
      const person = await readPerson(profile.person, this.#roomId, nodeId);
      // 確かめている間に、次の紹介が届いたか、去った。
      if (entry.latest !== profile || this.#entries.get(nodeId) !== entry) return;
      if (person) entry.member.person = person;
    }
    if (this.kind === "private" && profile.room && this.#updateRoomName(profile.room)) {
      // 決めた人が去っても残るように、自分の紹介にも載せる。続けて変わっても、送るのは 1 回にする。
      clearTimeout(this.#roomNameTimer);
      this.#roomNameTimer = setTimeout(() => void this.#introduce(), ROOM_NAME_DELAY * (1 + Math.random() * 2));
    }
    const { name: oldName, icon: oldIcon } = entry.member;
    const { name, icon } = Object.assign(entry.member, this.#shownProfile(profile));
    if (!entry.announced) return this.#announce(nodeId);
    if (name !== oldName) this.#emit("member-rename", { member: entry.member, oldName });
    if (icon !== oldIcon) this.#emit("member-icon", entry.member);
  }

  /** 紹介のうち、アプリに見せるもの。 */
  #shownProfile({ name, app, types, icon }: Introduction): Omit<Member, "nodeId" | "person"> & { icon: Blob | undefined } {
    return { name, app, types, icon: this.#readIcon(icon) };
  }

  /** 紹介に載っているアイコン。ないか、正しくなければ undefined。 */
  #readIcon(icon: unknown): Blob | undefined {
    const bytes = readIcon(icon);
    if (!bytes) return undefined;
    const known = this.#icons.get(icon as string);
    if (known) return known;
    if (this.#icons.size >= MAX_ICONS) this.#icons.clear();
    const blob = toJpeg(bytes);
    this.#icons.set(icon as string, blob);
    return blob;
  }

  /** 今より新しければ、置き換えて true。同時に変えられても、全員が同じほうを選ぶ。 */
  #updateRoomName(next: RoomName): boolean {
    const now = this.#roomName;
    if (now && (next.n < now.n || (next.n === now.n && next.name <= now.name))) return false;
    this.#roomName = next;
    if (next.name !== now?.name) this.#emit("room-rename", { name: next.name });
    return true;
  }

  #waitForProfile(nodeId: string, end: number): void {
    this.#entries.get(nodeId)!.timer = setTimeout(() => {
      const linked = [...this.#entries.keys()].some((id) => this.#mesh?.isOpen(id));
      if (linked || Date.now() >= end) this.#announce(nodeId);
      else this.#waitForProfile(nodeId, end);
    }, PROFILE_WAIT);
  }

  #announce(nodeId: string): void {
    const entry = this.#entries.get(nodeId);
    if (!entry || entry.announced) return;
    clearTimeout(entry.timer);
    entry.announced = true;
    this.#emit("member-join", entry.member);
    for (const task of entry.waiting.splice(0)) task();
    this.#updateSpeakers();
  }

  /** 名前が分かっていて、ブロックしていない人の声だけを渡す。 */
  #updateSpeakers(): void {
    const before = this.#heard;
    const heard = new Map<string, MediaStream>();
    for (const { member, announced } of this.#entries.values()) {
      const stream = this.#voice.stream(member.nodeId);
      if (stream && announced && !this.#blocked.has(member.nodeId)) heard.set(member.nodeId, stream);
    }
    if (heard.size === before.size && [...heard].every(([id, stream]) => before.get(id) === stream)) return;
    this.#heard = heard;
    // アプリが持ち続けている音声も、鳴らないようにする。
    for (const [id, stream] of before) if (heard.get(id) !== stream) enable(stream, false);
    for (const stream of heard.values()) enable(stream, true);
    const speakers = [...heard.keys()].map((id) => this.#entries.get(id)!.member);
    for (const from of speakers) {
      const stream = heard.get(from.nodeId)!;
      if (before.get(from.nodeId) !== stream) this.#emit("audio", { from, stream });
    }
    this.#emit("speakers", speakers);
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
      this.#guard(event, () => handler(value as never));
    }
  }

  /** アプリの誤りで、ほかの人への配送を止めない。 */
  #guard(what: string, task: () => void): void {
    try {
      task();
    } catch (error) {
      console.error(`vein: ${what} の処理中のエラー`, error);
    }
  }
}

/** 誰が何番目に送ったか。1 人宛てなら、その相手も入れる。 */
function publicId(sender: string, seq: number, to?: string): string {
  return [sender, seq, ...(to === undefined ? [] : [to])].join("/");
}

/** 紹介が届く前の参加者。 */
function unnamed(nodeId: string): Member {
  return { nodeId, name: "", app: "", types: [] };
}

function checkName(name: string): string {
  const result = normalizeName(name);
  if (result === null) throw new VeinError("invalid-data", "名前は 1〜64 文字で、制御文字などを含まない");
  return result;
}

async function checkIcon(image: Blob | undefined): Promise<Bytes | undefined> {
  const icon = image && (await makeIcon(image));
  if (image && !icon) throw new VeinError("invalid-data", "アイコンを画像として読めない");
  return icon;
}

function toJpeg(bytes: Bytes): Blob {
  return new Blob([bytes], { type: "image/jpeg" });
}

/** 電池と通信量を、ほかの人のために使わせない。 */
function isMobile(): boolean {
  const { userAgent, maxTouchPoints } = navigator;
  // iPad は、Mac と名乗る。
  return /Android|iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

function enable(stream: MediaStream, enabled: boolean): void {
  for (const track of stream.getTracks()) track.enabled = enabled;
}
