// 参加の受付と仲介。設計は docs/DESIGN.md の 3 章。
// 通信の手段には触れず、文字列のやりとりだけを扱う。

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { fromBase64Url } from "../protocol/bytes.ts";
import { readPeer } from "../protocol/identity.ts";
import {
  CHALLENGE_SIZE,
  JOIN_LABEL,
  PROTOCOL_VERSION,
  joinParts,
  parseClientMessage,
} from "../protocol/messages.ts";
import type { ErrorReason, JoinMessage, Member, ServerMessage, TurnAccess } from "../protocol/messages.ts";
import { Buckets } from "./buckets.ts";
import type { TurnCredentials } from "./turn.ts";

const SECOND = 1000;
const JOIN_DEADLINE = 10 * SECOND;
const ALIVE_INTERVAL = 20 * SECOND;
const ALIVE_DEADLINE = 3 * ALIVE_INTERVAL;
const MESSAGE_RATE = 50;
const MESSAGE_BURST = 400;

export interface HubLimits {
  roomMembers: number;
  nodes: number;
  /** 切断されたノードを、参加中として扱い続ける時間。 */
  rejoinGrace: number;
  /** 1 つの IP からの上限。null なら制限しない（手元用。全ノードが同じ IP になるため）。 */
  perIp: { connections: number; joinsPerMinute: number } | null;
}

export const DEFAULT_HUB_LIMITS: HubLimits = {
  // ピアリレーができるまでは、全員が直接繋がれる人数にとどめる。
  roomMembers: 10,
  nodes: 300,
  rejoinGrace: 60 * SECOND,
  perIp: { connections: 20, joinsPerMinute: 30 },
};

export interface HubOptions {
  turn: { issue(room: string, node: string): TurnCredentials; revoke(room: string, node: string): void };
  turnUrls: string[];
  /** ノードから見た、このスーパーノードの URL。 */
  servers: string[];
  limits?: Partial<HubLimits>;
  now?: () => number;
}

/** ノードとの 1 本の接続。 */
export interface Connection {
  ip: string;
  send(text: string): void;
  close(): void;
}

interface Participant {
  member: Member;
  session: Session | undefined;
  /** 切断された時刻。接続中は undefined。 */
  lostAt: number | undefined;
}

interface Room {
  id: string;
  admissionHash: Buffer;
  participants: Map<string, Participant>;
}

export class Hub {
  readonly #options: HubOptions;
  readonly #limits: HubLimits;
  readonly #now: () => number;
  readonly #rooms = new Map<string, Room>();
  readonly #sessions = new Set<Session>();
  readonly #joins = new Buckets();

  constructor(options: HubOptions) {
    this.#options = options;
    this.#limits = { ...DEFAULT_HUB_LIMITS, ...options.limits };
    this.#now = options.now ?? Date.now;
  }

  get roomCount(): number {
    return this.#rooms.size;
  }

  open(connection: Connection): Session {
    const session = new Session(connection, this.#now(), (text) => this.#handle(session, text), () => this.#closed(session));
    const { perIp } = this.#limits;
    const sameIp = [...this.#sessions].filter((s) => s.connection.ip === connection.ip).length;
    if (perIp && sameIp >= perIp.connections) {
      session.fail("rate-limited");
      return session;
    }
    this.#sessions.add(session);
    session.send({ type: "hello", version: PROTOCOL_VERSION, challenge: session.challenge });
    return session;
  }

  /** 定期的に呼ぶ。期限の過ぎたものを片付け、生きているかを確かめる。 */
  sweep(): void {
    const now = this.#now();
    for (const session of this.#sessions) {
      const deadline = session.participant ? ALIVE_DEADLINE : JOIN_DEADLINE;
      const since = session.participant ? session.heardAt : session.openedAt;
      if (since + deadline <= now) session.close();
      else if (session.participant && session.askedAt + ALIVE_INTERVAL <= now) {
        session.askedAt = now;
        session.send({ type: "alive" });
      }
    }
    for (const room of this.#rooms.values()) {
      for (const p of room.participants.values()) {
        if (p.lostAt !== undefined && p.lostAt + this.#limits.rejoinGrace <= now) this.#remove(room, p);
      }
    }
    this.#joins.sweep(now);
  }

  async #handle(session: Session, text: string): Promise<void> {
    session.heardAt = this.#now();
    if (!session.allow(this.#now())) return session.fail("rate-limited");
    const message = parseClientMessage(text);
    if (!message) return session.fail("bad-request");
    if (message.type === "join") return this.#join(session, message);

    const { room, participant } = session;
    if (!room || !participant) return session.fail("bad-request");
    const { nodeId } = participant.member;
    switch (message.type) {
      case "signal": {
        const { body, signature } = message;
        room.participants.get(message.to)?.session?.send({ type: "signal", from: nodeId, body, signature });
        return;
      }
      case "turn-credentials":
        return session.send({ type: "turn-credentials", turn: this.#turnAccess(room.id, nodeId) });
      case "leave":
        this.#remove(room, participant);
        return session.close();
      case "alive":
        return;
    }
  }

  async #join(session: Session, message: JoinMessage): Promise<void> {
    if (message.version !== PROTOCOL_VERSION) return session.fail("version");
    if (session.participant || !this.#options.servers.includes(message.server)) {
      return session.fail("bad-request");
    }
    const { perIp } = this.#limits;
    const { ip } = session.connection;
    if (perIp && !this.#joins.take(ip, 1, perIp.joinsPerMinute / 60, this.#now(), perIp.joinsPerMinute)) {
      return session.fail("rate-limited");
    }

    const { roomId, publicKey, proof, signature } = message;
    const peer = await readPeer(fromBase64Url(publicKey)!);
    const parts = joinParts(session.challenge, roomId, message.server);
    if (!peer || !(await peer.verify(fromBase64Url(signature)!, JOIN_LABEL, ...parts))) {
      return session.fail("denied");
    }

    // ここから先は待たない。確かめた状態が、途中で変わらないようにする。
    if (session.closed) return;
    const admissionHash = createHash("sha256").update(message.admission).digest();
    let room = this.#rooms.get(roomId);
    if (room && !timingSafeEqual(room.admissionHash, admissionHash)) return session.fail("denied");

    const { nodeId } = peer;
    let participant = room?.participants.get(nodeId);
    const isNew = !participant;
    if (!participant) {
      if ((room?.participants.size ?? 0) >= this.#limits.roomMembers || this.#nodeCount() >= this.#limits.nodes) {
        return session.fail("room-full");
      }
      participant = { member: { nodeId, publicKey, proof }, session: undefined, lostAt: undefined };
    }
    if (!room) {
      room = { id: roomId, admissionHash, participants: new Map() };
      this.#rooms.set(roomId, room);
    }
    const previous = participant.session;
    participant.session = session;
    participant.lostAt = undefined;
    room.participants.set(nodeId, participant);
    session.room = room;
    session.participant = participant;
    previous?.fail("replaced");

    const others = [...room.participants.values()].filter((p) => p !== participant);
    session.send({
      type: "welcome",
      members: others.map((p) => p.member),
      turn: this.#turnAccess(roomId, nodeId),
    });
    if (isNew) {
      for (const p of others) p.session?.send({ type: "member-join", member: participant.member });
    }
  }

  #turnAccess(room: string, node: string): TurnAccess {
    return { urls: this.#options.turnUrls, ...this.#options.turn.issue(room, node) };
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
    if (room.participants.size === 0) this.#rooms.delete(room.id);
  }

  #closed(session: Session): void {
    this.#sessions.delete(session);
    const { participant } = session;
    // 同じノードが別の接続で入り直していたら、何もしない。
    if (participant?.session !== session) return;
    participant.session = undefined;
    participant.lostAt = this.#now();
  }
}

export class Session {
  readonly connection: Connection;
  readonly challenge = randomBytes(CHALLENGE_SIZE).toString("base64url");
  readonly openedAt: number;
  heardAt: number;
  askedAt: number;
  room: Room | undefined;
  participant: Participant | undefined;
  closed = false;
  readonly #bucket = new Buckets();
  readonly #onMessage: (text: string) => Promise<void>;
  readonly #onClose: () => void;
  #queue: Promise<void> = Promise.resolve();

  constructor(connection: Connection, now: number, onMessage: (text: string) => Promise<void>, onClose: () => void) {
    this.connection = connection;
    this.openedAt = this.heardAt = this.askedAt = now;
    this.#onMessage = onMessage;
    this.#onClose = onClose;
  }

  /** 届いた順に、1 つずつ処理する。 */
  receive(text: string): Promise<void> {
    this.#queue = this.#queue.then(async () => {
      if (this.closed) return;
      try {
        await this.#onMessage(text);
      } catch (error) {
        console.error("hub: 処理中のエラー", error);
        this.close();
      }
    });
    return this.#queue;
  }

  allow(now: number): boolean {
    return this.#bucket.take("", 1, MESSAGE_RATE, now, MESSAGE_BURST);
  }

  send(message: ServerMessage): void {
    if (!this.closed) this.connection.send(JSON.stringify(message));
  }

  fail(reason: ErrorReason): void {
    this.send({ type: "error", reason });
    this.close();
  }

  /** こちらから閉じるときも、相手から切れたときも呼ぶ。 */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.connection.close();
    this.#onClose();
  }
}
