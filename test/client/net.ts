// 仮想の時計と回線。乱数の種が同じなら、遅れと欠落も同じになる。

import { Delivery } from "../../src/client/delivery.ts";
import type { DeliveryEvents } from "../../src/client/delivery.ts";
import { toBase64Url, utf8 } from "../../src/protocol/bytes.ts";
import type { Bytes } from "../../src/protocol/bytes.ts";
import { Format } from "../../src/protocol/envelope.ts";
import type { Content } from "../../src/protocol/envelope.ts";
import { createIdentity, readPeer } from "../../src/protocol/identity.ts";
import type { Peer } from "../../src/protocol/identity.ts";

export const text = (body: string, type = "test.text"): Content =>
  ({ type, typeVersion: 1, format: Format.Json, body: utf8(body) });

export function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

export interface Received { from: string; body: string; at: number; direct: boolean }

export interface Node {
  id: string;
  peer: Peer;
  delivery: Delivery;
  messages: Received[];
  values: Received[];
  profiles: Map<string, string>;
  /** 過去の分。name は、紹介の中身。 */
  past: (Received & { name: string | undefined })[];
  gaps: { from: string; count: number; direct: boolean }[];
  accused: string[];
  gone: boolean;
}

type Data = string | Bytes;
interface Cable { cut: boolean }

export class Net {
  now = 1_000_000;
  /** 送られた封筒の数とバイト数。 */
  envelopes = 0;
  controlBytes = 0;
  rtLoss = 0;
  /** 頼まれたら、割り当てにない相手とも繋ぐ。 */
  dials = false;
  /** join(true) の人は、繋がっている全員に次へ渡す。false なら、試験が relayPeers を決める。 */
  relayToAll = true;
  readonly nodes: Node[] = [];
  readonly random: () => number;
  /** 書き換えて返すと、改ざんになる。null なら捨てる。 */
  tamper: (from: Node, to: Node, data: Data) => Data | null = (_f, _t, data) => data;
  readonly #latency: () => number;
  readonly #queue: { at: number; order: number; run: () => void | Promise<void> }[] = [];
  readonly #cables = new Map<string, Cable>();
  readonly #signing = new Set<Promise<unknown>>();
  #order = 0;

  constructor(seed: number, latency = 30, jitter = 20) {
    this.random = random(seed);
    this.#latency = () => latency + this.random() * jitter;
  }

  after(delay: number, run: () => void | Promise<void>): void {
    const item = { at: this.now + delay, order: this.#order++, run };
    let [low, high] = [0, this.#queue.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      const other = this.#queue[mid]!;
      if (other.at < item.at || (other.at === item.at && other.order < item.order)) low = mid + 1;
      else high = mid;
    }
    this.#queue.splice(low, 0, item);
  }

  async run(duration: number): Promise<void> {
    const end = this.now + duration;
    for (let next = this.#queue[0]; next && next.at <= end; next = this.#queue[0]) {
      this.#queue.shift();
      this.now = next.at;
      await next.run();
      await this.settle();
    }
    this.now = end;
  }

  /** 仮想の時計が進まない間に、署名を終わらせる。 */
  async settle(): Promise<void> {
    while (this.#signing.size > 0) {
      await Promise.all(this.#signing);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  async create(relay: boolean): Promise<Node> {
    const identity = await createIdentity();
    const node = {
      id: identity.nodeId, peer: (await readPeer(identity.publicKey))!,
      messages: [], past: [], values: [], profiles: new Map(), gaps: [], accused: [], gone: false,
    } as unknown as Node;
    const read = (from: string, c: Content, direct: boolean) =>
      ({ from, body: new TextDecoder().decode(c.body), at: this.now, direct });
    const events: DeliveryEvents = {
      onMessage: (from, c, direct) => void node.messages.push(read(from, c, direct)),
      onPast: (from, profile, c, at) =>
        void node.past.push({ ...read(from, c, false), at, name: profile && new TextDecoder().decode(profile.body) }),
      onValue: (from, c) => void node.values.push(read(from, c, false)),
      onProfile: (from, c) => void node.profiles.set(from, read(from, c, false).body),
      onGap: (from, count, direct) => void node.gaps.push({ from, count, direct }),
      onFileControl: () => {},
      onMic: () => {},
      onNeedLink: (id) => {
        const other = this.nodes.find((n) => n.id === id);
        if (this.dials && other) this.after(200, () => this.link(node, other));
      },
      onMisbehavior: (neighbor) => void node.accused.push(neighbor),
    };
    const sign: typeof identity.sign = (...args) => {
      const result = identity.sign(...args);
      this.#signing.add(result);
      void result.finally(() => this.#signing.delete(result));
      return result;
    };
    node.delivery = new Delivery({
      me: { ...identity, sign }, roomId: ROOM, events, relay,
      now: () => this.now, setTimer: (task, delay) => this.after(delay, task),
    });
    const tick = () => {
      if (node.gone) return;
      node.delivery.tick();
      this.after(500, tick);
    };
    this.after(this.random() * 500, tick);
    return node;
  }

  /** ルームに加える。先にいた人には、後から来た人として知らせる。 */
  async join(relay = false): Promise<Node> {
    const node = await this.create(relay);
    for (const other of this.nodes) {
      node.delivery.addMember(other.peer, true);
      other.delivery.addMember(node.peer, false);
    }
    this.nodes.push(node);
    return node;
  }

  leave(node: Node): void {
    node.gone = true;
    this.nodes.splice(this.nodes.indexOf(node), 1);
    for (const other of this.nodes) {
      this.cut(node, other);
      other.delivery.removeMember(node.id);
    }
  }

  linked(a: Node, b: Node): boolean {
    return this.#cables.has(key(a, b));
  }

  neighbors(a: Node): Node[] {
    return this.nodes.filter((b) => this.linked(a, b));
  }

  link(a: Node, b: Node): void {
    if (a === b || this.linked(a, b)) return;
    const cable = { cut: false };
    if (this.relayToAll) for (const [n, o] of [[a, b], [b, a]] as const) n.delivery.relayPeers.push(o.id);
    this.#cables.set(key(a, b), cable);
    for (const [from, to] of [[a, b], [b, a]] as const) {
      const last = { ctl: 0, msg: 0 };
      from.delivery.linkOpened(to.id, {
        send: (channel, original) => {
          if (cable.cut) return false;
          const data = this.tamper(from, to, original);
          if (typeof original === "string") this.controlBytes += original.length;
          else this.envelopes++;
          if (data === null || (channel === "rt" && this.random() < this.rtLoss)) return true;
          let at = this.now + this.#latency();
          // rt 以外は、送った順に届く。
          if (channel !== "rt") at = last[channel] = Math.max(at, last[channel]);
          this.after(at - this.now, () => (cable.cut ? undefined : to.delivery.receive(from.id, data)));
          return true;
        },
      });
    }
  }

  /** 途中を流れているものは失われる。 */
  cut(a: Node, b: Node): void {
    const cable = this.#cables.get(key(a, b));
    if (!cable) return;
    cable.cut = true;
    this.#cables.delete(key(a, b));
    a.delivery.linkLost(b.id);
    b.delivery.linkLost(a.id);
  }
}

export const ROOM = toBase64Url(new Uint8Array(16).fill(9));
const key = (a: Node, b: Node) => [a.id, b.id].sort().join();
