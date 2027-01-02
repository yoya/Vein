// 参加の受付と仲介。設計は docs/DESIGN.md の 3 章。
// 通信の手段には触れず、文字列のやりとりだけを扱う。

import { createHash, timingSafeEqual } from "node:crypto";
import { BlockList, isIP } from "node:net";
import { fromBase64Url } from "../protocol/bytes.ts";
import { readPeer } from "../protocol/identity.ts";
import {
  JOIN_LABEL,
  MAX_LISTED_ROOMS,
  PROTOCOL_VERSION,
  joinParts,
  parseClientMessage,
} from "../protocol/messages.ts";
import type { JoinMessage, ListedRoom, Member, TurnAccess } from "../protocol/messages.ts";
import { publicRoomId } from "../protocol/room.ts";
import { Buckets } from "./buckets.ts";
import { maskIp } from "./client-ip.ts";
import { MESSAGE_RATE, Session } from "./session.ts";
import type { Connection } from "./session.ts";
import { Topology } from "./topology.ts";
import type { Rates, TurnCredentials } from "./turn.ts";

const SECOND = 1000;
const JOIN_DEADLINE = 10 * SECOND;
const ALIVE_INTERVAL = 20 * SECOND;
const ALIVE_DEADLINE = 3 * ALIVE_INTERVAL;
/** 待っている人がいるときに、続けて話せる時間。 */
const TALK_LIMIT = 5 * 60 * SECOND;
/** 退出させられた人の回線から、同じルームに入れない時間。無関係な人も同じ IP を使うことがあるので、期限を付ける。 */
const BAN_TIME = 60 * 60 * SECOND;

export interface HubLimits {
  roomMembers: number;
  /** 全員が直接繋がる最大の人数。超えたら、参加者同士で次へ渡して届ける。 */
  directMembers: number;
  /** ピアリレーのルームで、同時に話せる人数。 */
  speakers: number;
  nodes: number;
  /** 切断されたノードを、参加中として扱い続ける時間。 */
  rejoinGrace: number;
  /** 1 つの IP からの上限。null なら制限しない（手元用。全ノードが同じ IP になるため）。 */
  perIp: { connections: number; joinsPerMinute: number } | null;
  /** null なら、public room を使わせない。 */
  publicRooms: PublicRoomLimits | null;
}

export interface PublicRoomLimits {
  roomMembers: number;
  /** 一覧を使えるか。 */
  list: boolean;
  /** 1 つの IP からの上限。perIp が null なら使わない。listed は、一覧に載せられる数。 */
  perIp: { connections: number; joinsPerMinute: number; listed: number };
  relay: Rates;
  /** 誰もいなくても一覧に出すルーム。作成者はいない。 */
  standing?: { id: string; name: string };
}

/** 誰も作らなくても、一覧に出すルームの名前。 */
export const STANDING_ROOM = "みんなの広場";

export const PUBLIC_ROOM_LIMITS: PublicRoomLimits = {
  roomMembers: 50,
  list: true,
  perIp: { connections: 20, joinsPerMinute: 30, listed: 3 },
  relay: { nodeRate: 1_000_000 / 8, roomRate: 10_000_000 / 8 },
};

export const DEFAULT_HUB_LIMITS: HubLimits = {
  roomMembers: 100,
  directMembers: 10,
  speakers: 4,
  nodes: 300,
  rejoinGrace: 60 * SECOND,
  perIp: { connections: 20, joinsPerMinute: 30 },
  publicRooms: null,
};

/** 記録の上限。大量に接続されても、記録でディスクを埋めさせない。 */
const LOG_RATE = 5;
const LOG_BURST = 500;
const COUNT_INTERVAL = 10 * 60 * SECOND;

/** 運用者が、動かしたまま変えられる決まり。 */
export interface Moderation {
  /** 閉鎖した public room の roomId。 */
  closedRooms: ReadonlySet<string>;
  /** 一覧から外す public room の roomId。 */
  hiddenRooms: ReadonlySet<string>;
  deniedIps: BlockList;
  /** IP ごとの上限を当てはめない IP アドレス。人数や中継量の上限は、ほかの人と同じ。 */
  unlimitedIps: BlockList;
}

export interface HubOptions {
  turn: { issue(room: string, node: string, rates?: Rates): TurnCredentials; revoke(room: string, node: string): void };
  turnUrls: string[];
  /** ノードから見た、このスーパーノードの URL。 */
  servers: string[];
  limits?: Partial<HubLimits>;
  now?: () => number;
  /** 参加・離脱・断った理由を、1 行ずつ渡す。ルーム名・roomId・nodeId・IP アドレスの全体は含まない。 */
  log?: (line: string) => void;
}

export interface Participant {
  member: Member;
  /** 上限と締め出しに使う IP。 */
  ip: string;
  session: Session | undefined;
  /** 切断された時刻。接続中は undefined。 */
  lostAt: number | undefined;
}

export interface Room {
  id: string;
  /** 記録の中で見分けるための番号。起動し直すと 1 に戻る。 */
  number: number;
  /** private room だけ。 */
  admissionHash: Buffer | undefined;
  /** 一覧に載せる名前と、載せた人の IP。 */
  listed: { name: string; ip: string } | undefined;
  /** public room だけ。いつもあるルームにはいない。退出させられる人と、その人が指名した、引き継ぐ人。 */
  owner: string | undefined;
  heir: string | undefined;
  /** 退出させた人。そのとき切れていた人にも、戻ったときに伝える。伝えないと、直接の接続が残る。 */
  kicked: Set<string>;
  /** 入った順。 */
  participants: Map<string, Participant>;
  topology: Topology;
  /** 話したい人。早い順で、前から speakers 人が話せる。since は、話せるようになった時刻。 */
  mics: { nodeId: string; since: number | undefined }[];
}

export class Hub {
  readonly #options: HubOptions;
  readonly #limits: HubLimits;
  readonly #now: () => number;
  readonly #rooms = new Map<string, Room>();
  readonly #sessions = new Set<Session>();
  readonly #joins = new Buckets();
  readonly #publicJoins = new Buckets();
  /** 退出させられた人の、ルームと IP。値は期限。 */
  readonly #bans = new Map<string, number>();
  #sessionCount = 0;
  #roomNumber = 0;
  readonly #logLevel = new Buckets();
  #unlogged = 0;
  #countedAt: number;
  #lastCount = "";
  #moderation: Moderation = { closedRooms: new Set(), hiddenRooms: new Set(), deniedIps: new BlockList(), unlimitedIps: new BlockList() };

  constructor(options: HubOptions) {
    this.#options = options;
    this.#limits = { ...DEFAULT_HUB_LIMITS, ...options.limits };
    this.#now = options.now ?? Date.now;
    this.#countedAt = this.#now();
  }

  #log(line: string): void {
    const { log } = this.#options;
    if (!log) return;
    if (!this.#logLevel.take("", 1, LOG_RATE, this.#now(), LOG_BURST)) {
      this.#unlogged++;
      return;
    }
    if (this.#unlogged > 0) log(`skipped lines=${this.#unlogged}`);
    this.#unlogged = 0;
    log(line);
  }

  #describe(room: Room): string {
    return `room=${room.number} ${room.admissionHash ? "private" : "public"} members=${room.participants.size}`;
  }

  get roomCount(): number {
    return this.#rooms.size;
  }

  /** 決まりを替える。当てはまる人とルームは、すぐに切る。 */
  moderate(moderation: Moderation): void {
    this.#moderation = moderation;
    for (const session of this.#sessions) {
      if (!this.#isDenied(session)) continue;
      const { room, participant } = session;
      session.fail("banned");
      if (room && participant) this.#remove(room, participant);
    }
    for (const id of moderation.closedRooms) {
      const room = this.#rooms.get(id);
      if (!room || room.admissionHash) continue;
      const participants = [...room.participants.values()];
      for (const p of participants) p.session?.fail("closed");
      for (const p of participants) this.#remove(room, p);
    }
  }

  #isDenied(session: Session): boolean {
    return isIn(this.#moderation.deniedIps, session);
  }

  /** この接続に当てはめる、IP ごとの上限。 */
  #perIp(session: Session): HubLimits["perIp"] {
    return isIn(this.#moderation.unlimitedIps, session) ? null : this.#limits.perIp;
  }

  open(connection: Connection): Session {
    const session = new Session(connection, ++this.#sessionCount, this.#now(), (text) => this.#handle(session, text), () => this.#closed(session));
    if (this.#isDenied(session)) {
      session.fail("banned");
      return session;
    }
    const perIp = this.#perIp(session);
    const sameIp = perIp ? this.#sessionCountFor(session.limitKey, false) : 0;
    if (perIp && sameIp >= perIp.connections) {
      session.fail("rate-limited", `connections=${sameIp}/${perIp.connections}`);
      return session;
    }
    this.#sessions.add(session);
    session.send({ type: "hello", version: PROTOCOL_VERSION, challenge: session.challenge });
    return session;
  }

  /** 定期的に呼ぶ。期限の過ぎたものを片付け、生きているかを確かめる。 */
  sweep(): void {
    const now = this.#now();
    this.#sweepSessions(now);
    this.#sweepParticipants(now);
    this.#rotateSpeakers(now);
    if (this.#countedAt + COUNT_INTERVAL <= now) {
      this.#countedAt = now;
      const count = `count connections=${this.#sessions.size} rooms=${this.#rooms.size} nodes=${this.#nodeCount()}`;
      if (count !== this.#lastCount) this.#log(count);
      this.#lastCount = count;
    }
    this.#joins.sweep(now);
    this.#publicJoins.sweep(now);
    for (const [key, until] of this.#bans) if (until <= now) this.#bans.delete(key);
  }

  /** 返事のない接続を切り、ほかには生きているかを尋ねる。 */
  #sweepSessions(now: number): void {
    for (const session of this.#sessions) {
      const deadline = session.participant ? ALIVE_DEADLINE : JOIN_DEADLINE;
      const since = session.participant ? session.heardAt : session.openedAt;
      if (since + deadline <= now) session.close("timeout");
      else if (session.participant && session.askedAt + ALIVE_INTERVAL <= now) {
        session.askedAt = now;
        session.send({ type: "alive" });
      }
    }
  }

  /** 切れたまま戻らない人を、去ったとみなす。 */
  #sweepParticipants(now: number): void {
    for (const room of this.#rooms.values()) {
      for (const p of room.participants.values()) {
        if (p.lostAt === undefined || p.lostAt + this.#limits.rejoinGrace > now) continue;
        this.#remove(room, p);
        this.#log(`expire ${this.#describe(room)} ip=${maskIp(p.ip)}`);
      }
    }
  }

  /** 待っている人がいれば、一番長く話している人と替える。 */
  #rotateSpeakers(now: number): void {
    for (const room of this.#rooms.values()) {
      if (room.topology.direct || room.mics.length <= this.#limits.speakers) continue;
      const talking = room.mics.slice(0, this.#limits.speakers);
      const longest = talking.reduce((a, b) => (b.since! < a.since! ? b : a));
      if (longest.since! + TALK_LIMIT > now) continue;
      room.participants.get(longest.nodeId)?.session?.send({ type: "mic-expired" });
      this.#releaseMic(room, longest.nodeId);
    }
  }

  async #handle(session: Session, text: string): Promise<void> {
    session.heardAt = this.#now();
    if (!session.allow(this.#now())) return session.fail("rate-limited", `messages>${MESSAGE_RATE}/s`);
    const message = parseClientMessage(text);
    if (!message) return session.fail("bad-request");
    if (message.type === "join") return this.#join(session, message);
    if (message.type === "list") return session.send({ type: "list", ...this.#list() });

    const { room, participant } = session;
    if (!room || !participant) return session.fail("bad-request");
    const { nodeId } = participant.member;
    switch (message.type) {
      case "signal": {
        const { body, signature } = message;
        room.participants.get(message.to)?.session?.send({ type: "signal", from: nodeId, body, signature });
        return;
      }
      case "clock":
        return session.send({ type: "clock", now: this.#now() });
      case "turn-credentials":
        return session.send({ type: "turn-credentials", turn: this.#turnAccess(room, nodeId) });
      case "mic-request":
        if (room.mics.some((m) => m.nodeId === nodeId)) return this.#sendSpeakers(room, [participant]);
        room.mics.push({ nodeId, since: undefined });
        return this.#sendSpeakers(room);
      case "mic-release":
        return this.#releaseMic(room, nodeId);
      case "kick": {
        // 引き継ぎとすれ違うことがあるので、作成者でなくても切らずに無視する。
        const target = room.participants.get(message.nodeId);
        if (room.owner !== nodeId || !target || target === participant) return;
        // 手元用では、全員が同じ IP になるので、締め出さない。
        if (this.#limits.perIp) this.#bans.set(`${room.id}/${target.ip}`, this.#now() + BAN_TIME);
        target.session?.fail("banned");
        room.kicked.add(message.nodeId);
        return this.#remove(room, target);
      }
      case "owner":
        if (room.owner === nodeId && message.nodeId !== nodeId && room.participants.has(message.nodeId)) room.heir = message.nodeId;
        return;
      case "leave":
        this.#remove(room, participant);
        return session.close("leave");
      case "alive":
        return;
    }
  }

  /** 入ろうとした人を確かめる。 */
  async #join(session: Session, message: JoinMessage): Promise<void> {
    if (message.version !== PROTOCOL_VERSION) return session.fail("version");
    if (session.participant || !this.#options.servers.includes(message.server)) {
      return session.fail("bad-request");
    }
    session.asked = message.public ? "public" : "private";
    const perIp = this.#perIp(session);
    const ip = session.limitKey;
    if (perIp && !this.#joins.take(ip, 1, perIp.joinsPerMinute / 60, this.#now(), perIp.joinsPerMinute)) {
      return session.fail("rate-limited", `joins>${perIp.joinsPerMinute}/min`);
    }
    const { publicRooms } = this.#limits;
    const { roomId, publicKey, signature } = message;
    if (message.public) {
      if (!publicRooms) return session.fail("public-off");
      const { joinsPerMinute } = publicRooms.perIp;
      if (perIp && !this.#publicJoins.take(ip, 1, joinsPerMinute / 60, this.#now(), joinsPerMinute)) {
        return session.fail("rate-limited", `public-joins>${joinsPerMinute}/min`);
      }
      if (this.#moderation.closedRooms.has(roomId)) return session.fail("closed");
      const { list } = message.public;
      if (list !== undefined && (await publicRoomId(list)) !== roomId) return session.fail("bad-request");
    } else if (roomId === publicRooms?.standing?.id) {
      // private room が同じ番号を先に取ると、誰も入れなくなる。
      return session.fail("denied");
    }
    const peer = await readPeer(fromBase64Url(publicKey)!);
    const parts = joinParts(session.challenge, roomId, message.server);
    if (!peer || !(await peer.verify(fromBase64Url(signature)!, JOIN_LABEL, ...parts))) {
      return session.fail("denied");
    }
    if (!session.closed) this.#enter(session, message, peer.nodeId);
  }

  /** 確かめ終えた人を、ルームに入れる。確かめた状態が途中で変わらないよう、ここでは何も待たない。 */
  #enter(session: Session, message: JoinMessage, nodeId: string): void {
    const { roomId, publicKey, proof } = message;
    if (message.public && this.#moderation.closedRooms.has(roomId)) return session.fail("closed");
    const admissionHash = message.admission === undefined ? undefined : createHash("sha256").update(message.admission).digest();
    const known = this.#rooms.get(roomId);
    if (known && !isSame(known.admissionHash, admissionHash)) return session.fail("denied");

    const before = known?.participants.get(nodeId);
    const forward = message.forward ?? true;
    if (!before && !this.#hasSpace(session, message, known, forward)) return;
    const ip = session.limitKey;
    const participant: Participant = before ??
      { member: { nodeId, publicKey, ...(proof !== undefined && { proof }) }, ip, session: undefined, lostAt: undefined };
    const room = known ?? this.#openRoom(session, message, nodeId, admissionHash);
    const previous = participant.session;
    participant.session = session;
    participant.ip = ip;
    participant.lostAt = undefined;
    room.participants.set(nodeId, participant);
    session.room = room;
    session.participant = participant;
    previous?.fail("replaced");
    this.#log(`${before ? "rejoin" : "join"} c${session.number} ${this.#describe(room)} ip=${maskIp(session.connection.ip)}`);
    this.#welcome(room, participant, session, forward, !before);
  }

  /** 新しい人が入れるか。入れなければ、理由を伝えて切る。 */
  #hasSpace(session: Session, message: JoinMessage, room: Room | undefined, forward: boolean): boolean {
    const { publicRooms, nodes, roomMembers } = this.#limits;
    const ip = session.limitKey;
    if ((this.#bans.get(`${message.roomId}/${ip}`) ?? 0) > this.#now()) {
      session.fail("banned");
      return false;
    }
    if (message.public && this.#perIp(session)) {
      const { connections } = publicRooms!.perIp;
      const mine = this.#sessionCountFor(ip, true);
      if (mine >= connections) {
        session.fail("rate-limited", `public-connections=${mine}/${connections}`);
        return false;
      }
    }
    const members = room?.participants.size ?? 0;
    const limit = message.public ? publicRooms!.roomMembers : roomMembers;
    const nodeCount = this.#nodeCount();
    const reachable = room?.topology.canAdd(forward) ?? true;
    if (reachable && members < limit && nodeCount < nodes) return true;
    session.fail("room-full", `members=${members}/${limit} nodes=${nodeCount}/${nodes}${reachable ? "" : " unreachable"}`);
    return false;
  }

  #openRoom(session: Session, message: JoinMessage, nodeId: string, admissionHash: Buffer | undefined): Room {
    const id = message.roomId;
    const ip = session.limitKey;
    const { publicRooms, directMembers } = this.#limits;
    const name = message.public?.list;
    const isStanding = id === publicRooms?.standing?.id;
    const canList = !isStanding && publicRooms?.list && (!this.#perIp(session) || this.#canList(ip));
    const room: Room = {
      id,
      number: ++this.#roomNumber,
      admissionHash,
      listed: name !== undefined && canList ? { name, ip } : undefined,
      owner: message.public && !isStanding ? nodeId : undefined,
      heir: undefined,
      kicked: new Set(),
      participants: new Map(),
      topology: new Topology(directMembers),
      mics: [],
    };
    this.#rooms.set(id, room);
    return room;
  }

  /** 入った人に今の様子を、ほかの人に入ったことを伝える。 */
  #welcome(room: Room, participant: Participant, session: Session, forward: boolean, isNew: boolean): void {
    const { nodeId } = participant.member;
    const wasDirect = room.topology.direct;
    const changed = room.topology.set(nodeId, forward);
    const others = [...room.participants.values()].filter((p) => p !== participant);
    const isListed = (room.listed !== undefined || room.id === this.#limits.publicRooms?.standing?.id) && !this.#moderation.hiddenRooms.has(room.id);
    session.send({
      type: "welcome",
      members: others.map((p) => p.member),
      turn: this.#turnAccess(room, nodeId),
      topology: room.topology.get(nodeId),
      ...(!room.admissionHash && { listed: isListed }),
      ...(room.owner !== undefined && { owner: room.owner }),
      now: this.#now(),
    });
    for (const id of room.kicked) session.send({ type: "member-leave", nodeId: id });
    if (isNew) {
      for (const p of others) p.session?.send({ type: "member-join", member: participant.member });
    }
    changed.delete(nodeId);
    this.#sendTopology(room, changed);
    // 切り替わった人と戻った人は、前の一覧を持っていることがあるので、空でも送る。
    if (room.mics.length > 0 || wasDirect || !isNew) this.#sendSpeakers(room, wasDirect ? undefined : [participant]);
  }

  #releaseMic(room: Room, nodeId: string): void {
    const index = room.mics.findIndex((m) => m.nodeId === nodeId);
    if (index < 0) return;
    room.mics.splice(index, 1);
    this.#sendSpeakers(room);
  }

  /** 全員直接のルームでは、だれでも話せるので知らせない。 */
  #sendSpeakers(room: Room, to: Iterable<Participant> = room.participants.values()): void {
    if (room.topology.direct) return;
    const now = this.#now();
    const limit = this.#limits.speakers;
    const talking = room.mics.slice(0, limit);
    for (const mic of talking) mic.since ??= now;
    const waiting = room.mics.slice(limit).map((m) => m.nodeId);
    for (const p of to) p.session?.send({ type: "speakers", speakers: talking.map((m) => m.nodeId), waiting, limit });
  }

  /** 参加と離脱を知らせた後に送る。知らない人が、割り当てに入らないようにするため。 */
  #sendTopology(room: Room, nodeIds: Iterable<string>): void {
    for (const id of nodeIds) {
      room.participants.get(id)?.session?.send({ type: "topology", ...room.topology.get(id) });
    }
  }

  #turnAccess(room: Room, node: string): TurnAccess {
    const rates = room.admissionHash ? undefined : this.#limits.publicRooms?.relay;
    return { urls: this.#options.turnUrls, ...this.#options.turn.issue(room.id, node, rates) };
  }

  /** いつもあるルームを先頭に、残りは人数の多い順。 */
  #list(): { open: boolean; rooms: ListedRoom[] } {
    const rooms: ListedRoom[] = [];
    for (const { id, listed, participants } of this.#rooms.values()) {
      if (listed && !this.#moderation.hiddenRooms.has(id)) rooms.push({ name: listed.name, members: participants.size });
    }
    rooms.sort((a, b) => b.members - a.members);
    const { closedRooms, hiddenRooms } = this.#moderation;
    const standing = this.#limits.publicRooms?.standing;
    if (standing && !closedRooms.has(standing.id) && !hiddenRooms.has(standing.id)) {
      rooms.unshift({ name: standing.name, members: this.#rooms.get(standing.id)?.participants.size ?? 0 });
    }
    return { open: this.#limits.publicRooms !== null, rooms: rooms.slice(0, MAX_LISTED_ROOMS) };
  }

  #canList(ip: string): boolean {
    let mine = 0;
    for (const room of this.#rooms.values()) if (room.listed?.ip === ip) mine++;
    return mine < this.#limits.publicRooms!.perIp.listed;
  }

  #sessionCountFor(ip: string, publicOnly: boolean): number {
    let count = 0;
    for (const session of this.#sessions) {
      if (session.limitKey !== ip) continue;
      if (publicOnly && (!session.room || session.room.admissionHash)) continue;
      count++;
    }
    return count;
  }

  #nodeCount(): number {
    let count = 0;
    for (const room of this.#rooms.values()) count += room.participants.size;
    return count;
  }

  #remove(room: Room, participant: Participant): void {
    const { nodeId } = participant.member;
    if (!room.participants.delete(nodeId)) return;
    this.#options.turn.revoke(room.id, nodeId);
    for (const p of room.participants.values()) p.session?.send({ type: "member-leave", nodeId });
    this.#sendTopology(room, room.topology.remove(nodeId));
    this.#releaseMic(room, nodeId);
    if (room.participants.size === 0) this.#rooms.delete(room.id);
    if (room.heir === nodeId) room.heir = undefined;
    if (room.owner !== nodeId || room.participants.size === 0) return;
    // 指名された人、いなければ一番長くいる人が引き継ぐ。切れている人は後回しにする。
    const rest = [...room.participants.values()];
    room.owner = room.heir ?? (rest.find((p) => p.session) ?? rest[0]!).member.nodeId;
    room.heir = undefined;
    for (const p of rest) p.session?.send({ type: "owner", nodeId: room.owner });
  }

  #closed(session: Session): void {
    this.#sessions.delete(session);
    const { participant, room, number, endedBy } = session;
    const who = `c${number}`;
    const ip = `ip=${maskIp(session.connection.ip)}`;
    const seconds = `after=${Math.round((this.#now() - session.openedAt) / SECOND)}s`;
    if (room) this.#log(`close ${who} ${endedBy ?? "lost"} ${this.#describe(room)} ${seconds} ${ip}`);
    // 一覧を見ただけの接続は、何度も来るので残さない。
    else if (endedBy) this.#log(`refuse ${who} ${endedBy} ${session.asked ?? "before-join"} ${ip}`);
    // 同じノードが別の接続で入り直していたら、何もしない。
    if (participant?.session !== session) return;
    participant.session = undefined;
    participant.lostAt = this.#now();
    this.#releaseMic(session.room!, participant.member.nodeId);
  }
}

function isIn(ips: BlockList, { connection: { ip } }: Session): boolean {
  const version = isIP(ip);
  return version !== 0 && ips.check(ip, version === 6 ? "ipv6" : "ipv4");
}

/** private room どうしで資格が同じか、どちらも public room か。 */
function isSame(a: Buffer | undefined, b: Buffer | undefined): boolean {
  return a && b ? timingSafeEqual(a, b) : a === b;
}
