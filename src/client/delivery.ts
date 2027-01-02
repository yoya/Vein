// 署名付きの封筒を、ルームの全員か 1 人に届ける。設計は docs/DESIGN.md の 7 章。
// WebRTC には触れず、Link だけを使う。時計も外から渡せるので、多数のノードを仮想の回線で試せる。

import type { Bytes } from "../protocol/bytes.ts";
import { fromBase64Url } from "../protocol/bytes.ts";
import {
  Kind,
  MAX_ENVELOPE_SIZE,
  MAX_HOPS,
  readEnvelope,
  seal,
  sealedSize,
  verifyEnvelope,
  withHops,
} from "../protocol/envelope.ts";
import type { Content, Envelope } from "../protocol/envelope.ts";
import { VeinError } from "../protocol/errors.ts";
import { readPeer } from "../protocol/identity.ts";
import type { Identity, Peer } from "../protocol/identity.ts";
import { formatControl, parseControl } from "./control.ts";
import type { FileControl, Have, Numbers, Past } from "./control.ts";
import { History, MAX_PAST_AGE } from "./history.ts";
import { isNext } from "./next.ts";
import { Stream } from "./stream.ts";

const SECOND = 1000;
const KEEP_TIME = 120 * SECOND;
const KEEP_BYTES = 8 * 1024 * 1024;
const MAX_DIRECT_BYTES = 8 * 1024 * 1024;
const HAVE_INTERVAL = 2 * SECOND;
/** 届いたばかりのものは、別の経路からも相手に向かっている途中のことが多い。 */
const REPAIR_AGE = 1 * SECOND;
/** 変化がなければ送られてこないので、これだけ何も来なければ、今も同じ状態とみなす。 */
const HAVE_FRESH = HAVE_INTERVAL + 1 * SECOND;
const VALUE_INTERVAL = SECOND / 10;
const MAX_VALUE_TYPES = 64;
const MAX_VIOLATIONS = 20;
/** ほかの人のために、すぐに渡す量の上限（毎秒のバイト数）。超えた分のうち、メッセージは受信状況の交換で後から届く。 */
const FORWARD_RATE = 500_000;
/** 近くにいるとみなせる人数。 */
export const MAX_NEAR = 8;
/** 過去の分を聞く人数。1 人が隠しても、ほかの人から届く。 */
const PAST_SOURCES = 3;
const PAST_TIMEOUT = 10 * SECOND;
/** 全員の始点が決まるのを待つ時間。決まれば、過去の分と、これから届く分を取り違えない。 */
const PAST_WAIT = 3 * SECOND;
/** 失われた分を過去の分で補うために、聞き直す間隔。 */
const PAST_RETRY = 30 * SECOND;
/** 1 つの接続で渡す回数。いっぱいの履歴でも足りる。繰り返し頼んで、負担をかけるのを防ぐ。 */
const MAX_PAST_PAGES = 600;

export interface Link {
  /** 送れなければ false。後で送り直す。 */
  send(channel: "ctl" | "msg" | "rt", data: string | Bytes): boolean;
}

export interface DeliveryEvents {
  onMessage(from: string, envelope: Envelope, direct: boolean): void;
  /** 参加する前か、離れている間に送られたもの。もういない人の分もある。at は、渡した人が受け取ったという時刻。 */
  onPast(from: string, profile: Content | undefined, envelope: Envelope, at: number): void;
  onValue(from: string, content: Content): void;
  onProfile(from: string, content: Content): void;
  /** 補えなかったメッセージがある。 */
  onGap(from: string, count: number, direct: boolean): void;
  onFileControl(from: string, control: FileControl): void;
  onMic(from: string, on: boolean): void;
  /** この人と、直接の接続が要る。使っている間は、繰り返し呼ぶ。 */
  onNeedLink(nodeId: string): void;
  /** 不正なデータを繰り返し送ってくる隣。 */
  onMisbehavior(neighbor: string): void;
}

export interface DeliveryOptions {
  me: Identity;
  roomId: string;
  events: DeliveryEvents;
  /** 受け取ったものを、次へ渡すか。 */
  relay?: boolean;
  now?: () => number;
  setTimer?: (task: () => void, delay: number) => void;
}

/** 送り直しや、次へ渡すために持っておく封筒。bytes は、次へ渡せる段数にしてある。 */
interface Held {
  sender: string;
  seq: number;
  bytes: Bytes;
  at: number;
}

interface Received extends Envelope {
  bytes: Bytes;
}

interface Outgoing extends Held {
  resolve(): void;
  reject(error: Error): void;
}

interface Member {
  peer: Peer;
  messages: Stream<Received>;
  direct: Stream<Received>;
  /** 種類ごとの、最後に受け取った連番。 */
  values: Map<string, number>;
  profile: Held | undefined;
  /** この人が参加した時点の、送信者ごとの番号。 */
  start: Numbers;
  outbox: Map<number, Outgoing>;
  outboxBytes: number;
}

/** 送るのを待っている、種類ごとの最新の値。 */
interface Values {
  waiting: Map<string, Content>;
  at: number;
  timer: boolean;
  /** 近くの人だけに送る。 */
  near: boolean;
}

interface Neighbor {
  link: Link;
  /** この接続で送ったか、相手から受け取ったもの。 */
  sent: WeakSet<Held>;
  have: Have | undefined;
  haveAt: number;
  lastHave: string;
  lastHaveAt: number;
  lastAck: number;
  violations: number;
  /** 渡した過去の分の回数。 */
  pastPages: number;
}

export class Delivery {
  /** 受け取ったものを、次へ渡すか。 */
  relay: boolean;
  /** 次へ渡す相手。 */
  relayPeers: string[] = [];
  readonly #me: Identity;
  readonly #roomId: string;
  readonly #events: DeliveryEvents;
  readonly #now: () => number;
  readonly #setTimer: (task: () => void, delay: number) => void;
  readonly #members = new Map<string, Member>();
  readonly #neighbors = new Map<string, Neighbor>();
  readonly #held = new Map<string, { bytes: number; items: Map<number, Held> }>();
  #heldBytes = 0;
  #sent = 0;
  #profileSeq = 0;
  #valueSeq = 0;
  #profile: Held | undefined;
  /** 宛先ごとの番号。相手が去っても消さない。同じ番号を使い直すと、相手に捨てられる。 */
  readonly #directSeq = new Map<string, number>();
  readonly #directDone = new Map<string, number>();
  /** 去った人から、どこまで受け取ったか。画面を閉じていた人などは、同じ nodeId で続きの番号から戻る。 */
  readonly #departed = new Map<string, { messages: number | undefined; direct: number | undefined }>();
  readonly #history = new History();
  /** 過去の分を、これから聞く相手。 */
  #pastSources: string[] = [];
  #pastLeft = PAST_SOURCES;
  #pastFrom = -Infinity;
  #asking: { nodeId: string; at: number; reading: boolean } | undefined;
  readonly #everyone: Values = { waiting: new Map(), at: -Infinity, timer: false, near: false };
  readonly #nearby: Values = { waiting: new Map(), at: -Infinity, timer: false, near: true };
  #near: string[] = [];
  #forwarded = { amount: FORWARD_RATE, at: 0 };
  #sealing: Promise<unknown> = Promise.resolve();

  constructor(options: DeliveryOptions) {
    this.#me = options.me;
    this.#roomId = options.roomId;
    this.#events = options.events;
    this.relay = options.relay ?? false;
    this.#now = options.now ?? Date.now;
    this.#setTimer = options.setTimer ?? ((task, delay) => void setTimeout(task, delay));
  }

  // ---- 参加者と隣 ----

  /** older は、自分より先にいた人。どこから受け取り始めるかを、誰かに聞く必要がある。 */
  addMember(peer: Peer, older: boolean): void {
    if (this.#members.has(peer.nodeId) || peer.nodeId === this.#me.nodeId) return;
    const start: Numbers = new Map([[this.#me.nodeId, this.#sent]]);
    for (const [id, m] of this.#members) if (m.messages.upTo !== undefined) start.set(id, m.messages.upTo);
    const before = this.#departed.get(peer.nodeId);
    this.#departed.delete(peer.nodeId);
    const resume = (upTo: number | undefined, start?: number) =>
      upTo === undefined ? new Stream<Received>(start) : new Stream<Received>(upTo, true);
    if (before) this.#pastLeft = PAST_SOURCES; // 離れている間の分を、聞き直す。
    if (older || before) this.#pastSources.push(peer.nodeId);
    this.#members.set(peer.nodeId, {
      peer,
      messages: resume(before?.messages, older ? undefined : 0),
      direct: resume(before?.direct),
      values: new Map(),
      profile: undefined,
      start,
      outbox: new Map(),
      outboxBytes: 0,
    });
  }

  removeMember(nodeId: string): void {
    const member = this.#members.get(nodeId);
    if (!member) return;
    this.#members.delete(nodeId);
    this.#departed.set(nodeId, { messages: member.messages.upTo, direct: member.direct.upTo });
    if (member.profile) this.#history.setProfile(nodeId, member.profile.bytes);
    this.#pastSources = this.#pastSources.filter((id) => id !== nodeId);
    this.linkLost(nodeId);
    const held = this.#held.get(nodeId);
    if (held) this.#heldBytes -= held.bytes;
    this.#held.delete(nodeId);
    this.#directDone.set(nodeId, this.#directSeq.get(nodeId) ?? 0);
    for (const o of member.outbox.values()) o.reject(new VeinError("member-left", "届く前に宛先が去った"));
  }

  linkOpened(nodeId: string, link: Link): void {
    const member = this.#members.get(nodeId);
    if (!member) return;
    const neighbor: Neighbor = {
      link,
      sent: new WeakSet(),
      have: undefined,
      haveAt: -Infinity,
      lastHave: "",
      lastHaveAt: -Infinity,
      lastAck: -1,
      violations: 0,
      pastPages: 0,
    };
    if (this.#pastFrom === -Infinity) this.#pastFrom = this.#now() + PAST_WAIT;
    this.#neighbors.set(nodeId, neighbor);
    // 名前が分かるよう、ほかの何よりも先に送る。
    if (this.#profile) this.#sendHeld(neighbor, this.#profile);
    this.#sendHave(neighbor, { start: member.start, directStart: this.#directDone.get(nodeId) ?? 0 });
  }

  linkLost(nodeId: string): void {
    this.#neighbors.delete(nodeId);
    if (this.#asking?.nodeId === nodeId) {
      this.#asking = undefined;
      if (this.#members.has(nodeId)) this.#pastSources.push(nodeId); // 繋ぎ直したら、続きを聞く。
    }
  }

  // ---- 送る ----

  /** 全員に、確実に届ける。封をして、繋がっている相手に送り始めたら終わる。連番を返す。 */
  send(content: Content): Promise<number> {
    checkSize(content);
    return this.#inOrder(async () => {
      const seq = this.#sent + 1;
      const bytes = await seal(this.#me, this.#roomId, { ...content, kind: Kind.Message, maxHops: MAX_HOPS, seq });
      this.#sent = seq;
      const held = this.#hold(this.#me.nodeId, seq, bytes);
      this.#history.add(this.#me.nodeId, this.#me.publicKey, seq, bytes, this.#now());
      for (const neighbor of this.#neighbors.values()) this.#sendHeld(neighbor, held);
      return seq;
    });
  }

  /** 全員に送られたものを、本人が消した。後から来た人に渡さない。 */
  forget(sender: string, seq: number): void {
    this.#history.remove(sender, seq);
  }

  /** 1 人だけに、確実に届ける。相手が受け取ったら終わる。その人宛ての連番を返す。 */
  async sendTo(nodeId: string, content: Content): Promise<number> {
    checkSize(content);
    const arrived = await this.#inOrder(async () => {
      const member = this.#members.get(nodeId);
      if (!member) throw new VeinError("not-member", "宛先がルームにいない");
      const size = sealedSize(content);
      if (member.outboxBytes + size > MAX_DIRECT_BYTES) throw new VeinError("busy", "送信待ちが多すぎる");
      const seq = (this.#directSeq.get(nodeId) ?? 0) + 1;
      this.#directSeq.set(nodeId, seq);
      const bytes = await seal(this.#me, this.#roomId, { ...content, kind: Kind.Direct, maxHops: 1, seq }, nodeId);
      if (this.#members.get(nodeId) !== member) throw new VeinError("member-left", "届く前に宛先が去った");
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const outgoing: Outgoing = { sender: this.#me.nodeId, seq, bytes, at: this.#now(), resolve, reject };
      member.outbox.set(seq, outgoing);
      member.outboxBytes += size;
      const neighbor = this.#neighbors.get(nodeId);
      this.#events.onNeedLink(nodeId);
      if (neighbor) this.#sendHeld(neighbor, outgoing);
      // Promise をそのまま返すと、ここで届くまで待ってしまい、次の送信が止まる。
      return { promise, seq };
    });
    await arrived.promise;
    return arrived.seq;
  }

  /** 最新の値だけを届ける。送りすぎないよう、間隔より速い分は、種類ごとに最新のものだけを送る。 */
  publish(content: Content, near = false): void {
    checkSize(content);
    const values = near ? this.#nearby : this.#everyone;
    values.waiting.set(content.type, content);
    this.#flushValues(values);
  }

  /** 近くの人。直接の接続を保ち、publish の near で送る相手にする。 */
  setNear(nodeIds: string[]): void {
    this.#near = nodeIds;
    for (const id of nodeIds) this.#events.onNeedLink(id);
  }

  setProfile(content: Content): Promise<void> {
    checkSize(content);
    return this.#inOrder(async () => {
      const seq = ++this.#profileSeq;
      const bytes = await seal(this.#me, this.#roomId, { ...content, kind: Kind.Profile, maxHops: MAX_HOPS, seq });
      this.#profile = { sender: this.#me.nodeId, seq, bytes, at: this.#now() };
      for (const neighbor of this.#neighbors.values()) this.#sendHeld(neighbor, this.#profile);
    });
  }

  /** 0.5 秒ごとに呼ぶ。 */
  tick(): void {
    const now = this.#now();
    for (const [sender, { items }] of this.#held) {
      for (const held of items.values()) if (held.at + KEEP_TIME <= now) this.#drop(sender, held.seq);
    }
    for (const id of this.#near) this.#events.onNeedLink(id);
    for (const [nodeId, member] of this.#members) {
      if (member.outbox.size > 0) this.#events.onNeedLink(nodeId);
      for (const direct of [false, true]) {
        const { missed, ready } = (direct ? member.direct : member.messages).tick(now);
        if (missed > 0) {
          this.#events.onGap(nodeId, missed, direct);
          if (!direct) this.#askAgain();
        }
        this.#deliver(nodeId, ready, direct);
      }
    }
    for (const [nodeId, neighbor] of this.#neighbors) {
      if (neighbor.lastHaveAt + HAVE_INTERVAL <= now) this.#sendHave(neighbor);
      this.#sendAck(nodeId, neighbor);
      this.#repair(nodeId, neighbor, false);
    }
    this.#history.expire(now);
    if (this.#asking && !this.#asking.reading && this.#asking.at + PAST_TIMEOUT <= now) this.#asking = undefined;
    this.#askPast();
  }

  // ---- 受け取る ----

  async receive(from: string, data: string | Bytes): Promise<void> {
    const neighbor = this.#neighbors.get(from);
    if (!neighbor) return;
    if (typeof data === "string") await this.#receiveControl(from, neighbor, data);
    else await this.#receiveEnvelope(from, neighbor, data);
  }

  /** ほかの処理が見つけた不正も、同じ数に加える。 */
  countViolation(from: string): void {
    const neighbor = this.#neighbors.get(from);
    if (neighbor) this.#violation(from, neighbor);
  }

  async #receiveEnvelope(from: string, neighbor: Neighbor, bytes: Bytes): Promise<void> {
    const envelope = readEnvelope(bytes);
    if (envelope === "malformed") return this.#violation(from, neighbor);
    if (envelope === "unknown" || envelope.kind === Kind.Audio) return;
    const { sender, kind, seq } = envelope;
    // 参加の知らせより先に届くことがあるので、誤りとは数えない。後で、受信状況の交換で届く。
    const member = this.#members.get(sender);
    if (!member) return;
    // 範囲が 1 段のものは、本人からしか届かない。
    if (envelope.maxHops === 1 && from !== sender) return this.#violation(from, neighbor);
    if (this.#isKnown(member, envelope)) {
      const held = this.#held.get(sender)?.items.get(seq);
      if (held && kind === Kind.Message) neighbor.sent.add(held);
      return;
    }
    const to = kind === Kind.Direct ? this.#me.nodeId : undefined;
    if (!(await verifyEnvelope(member.peer, this.#roomId, bytes, to))) return this.#violation(from, neighbor);
    // 確かめている間に、別の隣から同じものが届いたか、送信者が去ったかもしれない。
    if (this.#members.get(sender) !== member || this.#isKnown(member, envelope)) return;

    const now = this.#now();
    const next = withHops(bytes, Math.min(envelope.hops + 1, envelope.maxHops));
    const others = this.relay && envelope.hops < envelope.maxHops
      ? [...this.#neighbors]
          .filter(([id]) => id !== from && isNext(id, this.relayPeers, this.#neighbors.size) && this.#allowForward(next.length))
          .map(([, other]) => other)
      : [];
    switch (kind) {
      case Kind.Message: {
        const ready = member.messages.push(seq, { ...envelope, bytes }, now);
        if (!ready) return; // 多すぎるので捨てる。受け取ったと言わないので、後でまた届く。
        const held = this.#hold(sender, seq, next);
        neighbor.sent.add(held);
        for (const other of others) this.#sendHeld(other, held);
        return this.#deliver(sender, ready, false);
      }
      case Kind.Direct:
        this.#events.onNeedLink(sender);
        return this.#deliver(sender, member.direct.push(seq, { ...envelope, bytes }, now) ?? [], true);
      case Kind.Value:
        if (!member.values.has(envelope.type) && member.values.size >= MAX_VALUE_TYPES) return;
        member.values.set(envelope.type, seq);
        if (envelope.maxHops === 1) this.#events.onNeedLink(sender); // 近くにいるとみなされている。
        for (const other of others) other.link.send("rt", next);
        return this.#events.onValue(sender, envelope);
      case Kind.Profile: {
        const held = { sender, seq, bytes: next, at: now };
        member.profile = held;
        neighbor.sent.add(held);
        for (const other of others) this.#sendHeld(other, held);
        return this.#events.onProfile(sender, envelope);
      }
    }
  }

  #allowForward(size: number): boolean {
    const now = this.#now();
    const { amount, at } = this.#forwarded;
    const free = Math.min(FORWARD_RATE, amount + ((now - at) / SECOND) * FORWARD_RATE);
    this.#forwarded = { amount: free < size ? free : free - size, at: now };
    return free >= size;
  }

  #isKnown(member: Member, { kind, seq, type }: Envelope): boolean {
    switch (kind) {
      case Kind.Message:
        return member.messages.has(seq);
      case Kind.Direct:
        return member.direct.has(seq);
      case Kind.Value:
        return seq <= (member.values.get(type) ?? 0);
      default:
        return seq <= (member.profile?.seq ?? 0);
    }
  }

  async #receiveControl(from: string, neighbor: Neighbor, text: string): Promise<void> {
    const control = parseControl(text);
    if (control === "malformed") return this.#violation(from, neighbor);
    if (control === "unknown") return;
    switch (control.type) {
      case "have":
        return this.#receiveHave(from, neighbor, control);
      case "ack":
        return this.#receiveAck(from, control.direct);
      case "past":
        return this.#receivePast(from, neighbor, control);
      case "past-want": {
        if (++neighbor.pastPages > MAX_PAST_PAGES) return;
        const profile = (id: string) => (id === this.#me.nodeId ? this.#profile : this.#members.get(id)?.profile)?.bytes;
        neighbor.link.send("ctl", formatControl(this.#history.page(control, this.#now(), profile)));
        return;
      }
      case "mic":
        return this.#events.onMic(from, control.on);
      default:
        return this.#events.onFileControl(from, control);
    }
  }

  #receiveHave(from: string, neighbor: Neighbor, have: Have): void {
    const now = this.#now();
    const member = this.#members.get(from)!;
    const first = !neighbor.have;
    neighbor.have = have;
    neighbor.haveAt = now;
    for (const [sender, start] of have.start ?? []) {
      if (sender === from) this.#deliver(from, member.messages.anchor(start, now), false);
      else this.#members.get(sender)?.messages.claim(start, now);
    }
    // 自分の参加した時点の番号を知る人がいなければ、今の番号で代える。
    for (const [sender, upTo] of have.messages) {
      if (!have.start?.has(sender)) this.#members.get(sender)?.messages.claim(upTo, now);
    }
    if (have.directStart !== undefined) {
      this.#deliver(from, member.direct.anchor(have.directStart, now), true);
    }
    // 始点が決まったことをすぐ伝え、参加してから繋がるまでの間に送られた分を、待たずにもらう。
    if (first) this.#sendHave(neighbor);
    this.#repair(from, neighbor, first);
    this.#askPast();
  }

  /** upTo は、自分が送った 1 人宛てのものを、相手がどこまで受け取ったか。 */
  #receiveAck(from: string, upTo: number): void {
    const member = this.#members.get(from)!;
    const done = Math.min(upTo, this.#directSeq.get(from) ?? 0);
    this.#directDone.set(from, Math.max(done, this.#directDone.get(from) ?? 0));
    for (const [seq, outgoing] of member.outbox) {
      if (seq > done) continue;
      member.outbox.delete(seq);
      member.outboxBytes -= outgoing.bytes.length;
      outgoing.resolve();
    }
  }

  #deliver(from: string, ready: Received[], direct: boolean): void {
    for (const envelope of ready) {
      const member = this.#members.get(from);
      if (!member) return; // アプリが、1 つ前のものを受けてルームを離れた。
      // 参加の知らせより先に、過去の分として届いていることがある。
      if (!direct && !this.#history.add(from, member.peer.publicKey, envelope.seq, envelope.bytes, this.#now())) continue;
      this.#events.onMessage(from, envelope, direct);
    }
  }

  // ---- 過去の分 ----

  /** 1 人ずつ聞く。一度に全員に聞くと、同じものが重なって届く。 */
  #askPast(): void {
    if (this.#asking || this.#pastLeft === 0) return;
    const next = this.#pastSources.find((id) => this.#neighbors.has(id));
    if (next === undefined) return;
    const unsettled = [...this.#members.values()].some((m) => m.messages.upTo === undefined);
    if (unsettled && this.#now() < this.#pastFrom) return;
    this.#pastSources = this.#pastSources.filter((id) => id !== next);
    this.#sendPastWant(next);
  }

  #sendPastWant(nodeId: string): void {
    this.#asking = { nodeId, at: this.#now(), reading: false };
    this.#neighbors.get(nodeId)?.link.send("ctl", formatControl(this.#history.want(this.#now())));
  }

  #askAgain(): void {
    if (this.#now() < this.#pastFrom + PAST_RETRY) return;
    this.#pastFrom = this.#now();
    this.#pastLeft = PAST_SOURCES;
    this.#pastSources = [...this.#neighbors.keys()];
  }

  async #receivePast(from: string, neighbor: Neighbor, past: Past): Promise<void> {
    const asking = this.#asking;
    // 頼んでいないか、待つのをやめた後に届いたもの。
    if (asking?.nodeId !== from || asking.reading) return;
    asking.reading = true;
    const added = await this.#readPast(past);
    if (added === null) this.#violation(from, neighbor);
    if (this.#asking !== asking) return;
    this.#asking = undefined;
    // 新しいものが何もなければ、続けても終わらない。
    if (past.more && added) return this.#sendPastWant(from);
    if (added !== null) this.#pastLeft--;
    this.#askPast();
  }

  /** 加えた数を返す。偽物が混ざっていれば null。 */
  async #readPast({ authors, items }: Past): Promise<number | null> {
    const peers = new Map<string, { peer: Peer; profile: Content | undefined; bytes: Bytes | undefined }>();
    for (const [nodeId, { key, profile }] of authors) {
      const publicKey = fromBase64Url(key);
      const peer = publicKey && (await readPeer(publicKey));
      if (peer?.nodeId !== nodeId) return null;
      const bytes = profile === undefined ? undefined : fromBase64Url(profile);
      if (bytes === null) return null;
      const intro = bytes && readEnvelope(bytes);
      if (intro !== undefined) {
        if (typeof intro === "string" || intro.kind !== Kind.Profile || intro.sender !== nodeId) return null;
        if (!(await verifyEnvelope(peer, this.#roomId, bytes!))) return null;
      }
      peers.set(nodeId, { peer, profile: intro, bytes });
    }
    let added = 0;
    for (const [text, age] of items) {
      const bytes = fromBase64Url(text);
      const envelope = bytes && readEnvelope(bytes);
      // 1 人宛てのものなどを、過去の分として見せようとしている。
      if (!envelope || typeof envelope === "string" || envelope.kind !== Kind.Message) return null;
      const { sender, seq } = envelope;
      const author = peers.get(sender);
      if (!author) return null;
      if (sender === this.#me.nodeId || age >= MAX_PAST_AGE || this.#history.has(sender, seq)) continue;
      if (!(await verifyEnvelope(author.peer, this.#roomId, bytes!))) return null;
      // これから届く分は、順番どおりに渡すほうに任せる。
      const member = this.#members.get(sender);
      if (member && (member.messages.upTo === undefined || seq > member.messages.upTo)) continue;
      const at = this.#now() - age;
      if (!this.#history.add(sender, author.peer.publicKey, seq, bytes!, at)) continue;
      if (author.bytes) this.#history.setProfile(sender, author.bytes);
      added++;
      this.#events.onPast(sender, author.profile, envelope, at);
    }
    return added;
  }

  #violation(from: string, neighbor: Neighbor): void {
    if (++neighbor.violations === MAX_VIOLATIONS) this.#events.onMisbehavior(from);
  }

  // ---- 隣との受信状況の交換 ----

  #sendHave(neighbor: Neighbor, first?: { start: Numbers; directStart: number }): void {
    const messages: Numbers = new Map();
    const profiles: Numbers = new Map();
    for (const [id, m] of this.#members) {
      if (m.messages.upTo !== undefined) messages.set(id, m.messages.upTo);
      if (m.profile) profiles.set(id, m.profile.seq);
    }
    const text = formatControl({ type: "have", messages, profiles, ...first });
    neighbor.lastHaveAt = this.#now();
    if (text !== neighbor.lastHave && neighbor.link.send("ctl", text)) neighbor.lastHave = text;
  }

  #sendAck(nodeId: string, neighbor: Neighbor): void {
    const direct = this.#members.get(nodeId)?.direct.upTo;
    if (direct === undefined || direct === neighbor.lastAck) return;
    if (neighbor.link.send("ctl", formatControl({ type: "ack", direct }))) neighbor.lastAck = direct;
  }

  /** 隣に足りないものを送る。 */
  #repair(nodeId: string, neighbor: Neighbor, all: boolean): void {
    for (const outgoing of this.#members.get(nodeId)?.outbox.values() ?? []) {
      if (!this.#sendHeld(neighbor, outgoing)) return;
    }
    const { have } = neighbor;
    if (!have) return;
    // 相手の申告の時点で、十分前から自分が持っていたものだけを、足りないとみなす。
    const settled = Math.max(neighbor.haveAt, this.#now() - HAVE_FRESH) - REPAIR_AGE;
    // 自分のものは、送ったかどうかを自分が知っているので、待つ必要がない。
    const isDue = (held: Held) => all || held.sender === this.#me.nodeId || held.at <= settled;
    const profiles = [this.#profile, ...[...this.#members.values()].map((m) => m.profile)];
    for (const held of profiles) {
      if (!held || held.sender === nodeId || held.seq <= (have.profiles.get(held.sender) ?? 0) || !isDue(held)) continue;
      if (!this.#sendHeld(neighbor, held)) return;
    }
    for (const [sender, { items }] of this.#held) {
      const upTo = have.messages.get(sender);
      if (sender === nodeId || upTo === undefined) continue;
      const missing = [...items.values()].filter((h) => h.seq > upTo && !neighbor.sent.has(h) && isDue(h));
      for (const held of missing.sort((a, b) => a.seq - b.seq)) if (!this.#sendHeld(neighbor, held)) return;
    }
  }

  #sendHeld(neighbor: Neighbor, held: Held): boolean {
    if (neighbor.sent.has(held)) return true;
    if (!neighbor.link.send("msg", held.bytes)) return false;
    neighbor.sent.add(held);
    return true;
  }

  #hold(sender: string, seq: number, bytes: Bytes): Held {
    const held: Held = { sender, seq, bytes, at: this.#now() };
    const own = this.#held.get(sender) ?? { bytes: 0, items: new Map() };
    this.#held.set(sender, own);
    own.items.set(seq, held);
    own.bytes += bytes.length;
    this.#heldBytes += bytes.length;
    while (this.#heldBytes > KEEP_BYTES) {
      // 一番多く使っている送信者の、古いものから捨てる。1 人が送りすぎても、ほかの人の分は残る。
      const [heaviest, { items }] = [...this.#held].reduce((a, b) => (b[1].bytes > a[1].bytes ? b : a));
      this.#drop(heaviest, items.keys().next().value!);
    }
    return held;
  }

  #drop(sender: string, seq: number): void {
    const own = this.#held.get(sender)!;
    const size = own.items.get(seq)!.bytes.length;
    own.items.delete(seq);
    own.bytes -= size;
    this.#heldBytes -= size;
    if (own.items.size === 0) this.#held.delete(sender);
  }

  // ---- 送信の順番 ----

  /** 封をするのは非同期なので、連番と送る順がずれないよう、1 つずつ行う。 */
  #inOrder<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#sealing.then(task);
    this.#sealing = result.catch(() => {});
    return result;
  }

  #flushValues(values: Values): void {
    if (values.timer || values.waiting.size === 0) return;
    const wait = values.at + VALUE_INTERVAL - this.#now();
    if (wait > 0) {
      values.timer = true;
      this.#setTimer(() => {
        values.timer = false;
        this.#flushValues(values);
      }, wait);
      return;
    }
    // 一番長く待っている種類から、1 通ずつ送る。
    const [type, content] = values.waiting.entries().next().value!;
    values.waiting.delete(type);
    values.at = this.#now();
    void this.#inOrder(async () => {
      const seq = ++this.#valueSeq;
      const maxHops = values.near ? 1 : MAX_HOPS;
      const bytes = await seal(this.#me, this.#roomId, { ...content, kind: Kind.Value, maxHops, seq });
      const to = values.near ? this.#near.map((id) => this.#neighbors.get(id)) : this.#neighbors.values();
      for (const neighbor of to) neighbor?.link.send("rt", bytes);
    });
    this.#flushValues(values);
  }
}

function checkSize(content: Content): void {
  const size = sealedSize(content);
  if (size > MAX_ENVELOPE_SIZE) {
    throw new VeinError("too-large", `1 通に収まらない（${size} バイト、上限 ${MAX_ENVELOPE_SIZE} バイト）`);
  }
}
