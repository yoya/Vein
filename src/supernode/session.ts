// ノードとの 1 本の接続。届いた順に 1 つずつ処理し、送りすぎを数える。設計は docs/DESIGN.md の 3 章。

import { randomBytes } from "node:crypto";
import { CHALLENGE_SIZE } from "../protocol/messages.ts";
import type { ErrorReason, ServerMessage } from "../protocol/messages.ts";
import { Buckets } from "./buckets.ts";
import { limitKey } from "./client-ip.ts";
import type { Participant, Room } from "./hub.ts";

/** 1 本の接続から、毎秒に受け取るメッセージの数。 */
export const MESSAGE_RATE = 50;
const MESSAGE_BURST = 400;

/** 通信の手段。 */
export interface Connection {
  /** 相手の IP アドレス。上限は、IPv6 なら /64 ごとに数える。 */
  ip: string;
  send(text: string): void;
  close(): void;
}

export class Session {
  readonly connection: Connection;
  /** 記録の中で見分けるための番号。 */
  readonly number: number;
  /** 入ろうとしたルームの種類。 */
  asked: "public" | "private" | undefined;
  /** こちらから切った理由か、退出。相手から切れたら undefined。 */
  endedBy: string | undefined;
  /** 上限を数える単位。 */
  readonly limitKey: string;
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

  constructor(connection: Connection, number: number, now: number, onMessage: (text: string) => Promise<void>, onClose: () => void) {
    this.connection = connection;
    this.number = number;
    this.limitKey = limitKey(connection.ip);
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
        this.close("internal-error");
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

  /** detail は記録にだけ残す。相手には、上限の数を教えない。 */
  fail(reason: ErrorReason, detail?: string): void {
    this.send({ type: "error", reason });
    this.close(detail ? `${reason} ${detail}` : reason);
  }

  /** こちらから閉じるときも、相手から切れたときも呼ぶ。 */
  close(endedBy?: string): void {
    if (this.closed) return;
    this.endedBy = endedBy;
    this.closed = true;
    this.connection.close();
    this.#onClose();
  }
}
