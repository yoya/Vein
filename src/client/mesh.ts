// ルームへの参加と、全員との接続。設計は docs/DESIGN.md の 3 章。
// スーパーノードの言い分は信じず、参加者と接続の準備のメッセージを、必ず自分で確かめる。

import { fromBase64Url, toBase64Url } from "../protocol/bytes.ts";
import type { Bytes } from "../protocol/bytes.ts";
import { VeinError } from "../protocol/errors.ts";
import type { ErrorCode } from "../protocol/errors.ts";
import { readPeer } from "../protocol/identity.ts";
import type { Identity, Peer } from "../protocol/identity.ts";
import {
  JOIN_LABEL,
  PROTOCOL_VERSION,
  SIGNAL_LABEL,
  joinParts,
  parseServerMessage,
  signalParts,
} from "../protocol/messages.ts";
import type { Assignment, ClientMessage, Member, TurnAccess } from "../protocol/messages.ts";
import type { PrivateRoom, PublicRoom } from "../protocol/room.ts";
import { SharedClock } from "./clock.ts";
import { PeerLink } from "./peer-link.ts";
import type { ChannelName } from "./peer-link.ts";
import { parseSignal } from "./signals.ts";
import type { Signal } from "./signals.ts";

const SECOND = 1000;
const JOIN_TIMEOUT = 10 * SECOND;
/** スーパーノードは 20 秒ごとに alive を送る。 */
const SILENCE_LIMIT = 45 * SECOND;
const STALE_ON_RETURN = 25 * SECOND;
const TURN_REFRESH = 30 * 60 * SECOND;
/**
 * 中継の上限のうち、ファイルに使う割合。上限いっぱいまで送ると、最新の値や音声まで捨てられる。
 */
const BULK_SHARE = 0.6;
const FIRST_REJOIN_DELAY = 1 * SECOND;
const FIRST_LINK_DELAY = 0.5 * SECOND;
const MAX_DELAY = 30 * SECOND;
/** 相手が offer を出すのを待つ時間。過ぎたら、やり直しを頼む。 */
const OFFER_WAIT = 10 * SECOND;
/** 進行中の接続を、頼まれてもやり直さずに待つ時間。 */
const RETRY_GUARD = 3 * SECOND;
/** 割り当て以外の接続を、最後に使ってから残しておく時間。 */
const SPARE_TIME = 60 * SECOND;
/** 相手には割り当てが届いていて、自分にはまだのとき、届くのを待つ時間。 */
const ASSIGN_WAIT = 8 * SECOND;
/** 相手の都合で繋ぐ、割り当て以外の接続の上限。 */
const MAX_SPARE = 16;
/** 割り当てが変わってから、要らなくなった接続を切るまで。相手の側も、新しい接続ができるのを待つ。 */
const SWITCH_WAIT = 3 * SECOND;
const SWITCH_LIMIT = 15 * SECOND;
/** スーパーノードが再起動したときなどに、繋がっていない人が戻るのを待つ時間。 */
const RETURN_WAIT = 15 * SECOND;
/** 全員直接のルームの人数を超えているのに「全員と繋がる」と言われたら、名簿がまだそろっていない。 */
const MAX_DIRECT_MEMBERS = 10;

export interface MeshEvents {
  /** older は、自分より先にいたか、自分が切れている間に来た人。 */
  onMemberJoin?(peer: Peer, older: boolean): void;
  onMemberLeave?(nodeId: string): void;
  onLinkOpen?(nodeId: string, link: PeerLink): void;
  onLinkLost?(nodeId: string): void;
  /**
   * 届け方が変わった。relaying は、参加者同士で次へ渡して届けるルームか。forward は、自分が渡す役か。
   * 最初は、どちらも false。
   */
  onMode?(mode: Mode): void;
  /** ピアリレーのルームで話してよい人と、順番を待つ人。 */
  onSpeakers?(speakers: string[], waiting: string[], limit: number): void;
  /** 待っている人がいるので、自分の話す時間が終わった。 */
  onMicExpired?(): void;
  /** bulk を、また送れるようになった。 */
  onBulkReady?(nodeId: string): void;
  onData?(from: string, channel: ChannelName, data: string | ArrayBuffer): void;
  /** スーパーノードとの接続が切れた。ノード間の接続は続く。 */
  onReconnecting?(): void;
  onReconnected?(): void;
  /** すり替えや、なりすましの疑い。その接続は使わない。 */
  onSecurityError?(detail: string, nodeId: string): void;
  /** 戻れない理由で終わった。leave() では呼ばない。 */
  onClosed?(reason: ErrorCode): void;
  /** public room の作成者が決まったか、替わった。 */
  onOwner?(nodeId: string): void;
}

export interface Mode {
  relaying: boolean;
  forward: boolean;
  /** 割り当てられた相手。 */
  peers: string[];
}

export interface MeshOptions extends MeshEvents {
  supernode: string;
  identity: Identity;
  room: PrivateRoom | PublicRoom;
  /** public room の名前。 */
  publicName?: string | undefined;
  /** 一覧に載せるか。最初に入った人の分だけが効く。 */
  list?: boolean;
  /** 直接の経路を使わない。試験用。 */
  relayOnly?: boolean;
  /** 次へ渡す役を引き受けるか。省けば引き受ける。 */
  forward?: boolean;
}

interface Remote {
  peer: Peer;
  /** 両側が同時に offer を出さないよう、nodeId の小さい側だけが出す。 */
  offers: boolean;
  /** 不正なデータを送ってきたので、もう繋がない。 */
  dropped: boolean;
  /** スーパーノードの名簿に載っているか。 */
  listed: boolean;
  link: PeerLink | undefined;
  startedAt: number;
  delay: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** 割り当てにかかわらず、この時刻までは接続を残す。 */
  neededUntil: number;
  /** neededUntil が、自分か相手の都合によるものか。違えば、割り当てが届くのを待っているだけ。 */
  extra: boolean;
}

export class Mesh {
  readonly nodeId: string;
  /** 入ったとき、ほかに誰もいなかったか。 */
  isFirst = false;
  readonly clock = new SharedClock(() => this.#post({ type: "clock" }));
  readonly #me: Identity;
  readonly #room: PrivateRoom | PublicRoom;
  /** この public room が、一覧に載っているか。入るまでは、載せたいか。スーパーノードが再起動しても、同じに戻る。 */
  listed: boolean;
  /** public room の作成者。 */
  owner: string | undefined;
  readonly #options: MeshOptions;
  readonly #remotes = new Map<string, Remote>();
  /** 相手ごとの最後の接続番号。古い offer の使い回しを防ぐため、相手が去っても消さない。 */
  readonly #numbers = new Map<string, number>();
  readonly #first = Promise.withResolvers<void>();
  readonly #watch: ReturnType<typeof setInterval>;
  #state: "joining" | "joined" | "reconnecting" | "closed" = "joining";
  #socket: WebSocket | undefined;
  #turn: TurnAccess | undefined;
  #turnAt = 0;
  #mic: MediaStreamTrack | null = null;
  #micTo: ReadonlySet<string> | undefined;
  #bulk = { amount: 0, at: 0 };
  #heardAt = 0;
  #rejoinDelay = FIRST_REJOIN_DELAY;
  #rejoinTimer: ReturnType<typeof setTimeout> | undefined;
  #topology: Assignment = { all: true, peers: [], forward: false };
  #topologyAt = 0;
  #mode: Mode = { relaying: false, forward: false, peers: [] };
  #wantsMic = false;
  #inbox: Promise<void> = Promise.resolve();
  #outbox: Promise<void> = Promise.resolve();

  /** 参加できるまで待つ。できなければ VeinError。 */
  static async join(options: MeshOptions): Promise<Mesh> {
    const mesh = new Mesh(options);
    mesh.#connect();
    await mesh.#first.promise;
    return mesh;
  }

  private constructor(options: MeshOptions) {
    this.#options = options;
    this.#me = options.identity;
    this.#room = options.room;
    this.listed = options.list ?? false;
    this.nodeId = options.identity.nodeId;
    this.#watch = setInterval(() => this.#check(), 5 * SECOND);
    document.addEventListener("visibilitychange", this.#onReturn);
    window.addEventListener("online", this.#onReturn);
    window.addEventListener("pagehide", this.#onPageHide);
  }

  get members(): string[] {
    return [...this.#remotes.keys()];
  }

  isOpen(nodeId: string): boolean {
    return this.#remotes.get(nodeId)?.link?.open ?? false;
  }

  /** 送れなければ false。 */
  send(nodeId: string, channel: ChannelName, data: string | Bytes): boolean {
    return this.#remotes.get(nodeId)?.link?.send(channel, data) ?? false;
  }

  /** しばらくの間、割り当てにかかわらず、直接繋がるようにする。使うたびに呼ぶ。 */
  need(nodeId: string): void {
    const remote = this.#remotes.get(nodeId);
    if (!remote) return;
    const wanted = this.#wants(nodeId, remote);
    remote.neededUntil = Date.now() + SPARE_TIME;
    remote.extra = true;
    if (!wanted && !remote.link) this.#askLink(nodeId, remote);
  }

  /** 直接の相手に送る音声。後から繋がる相手にも送る。to があれば、その人だけに送る。 */
  setMic(track: MediaStreamTrack | null, to?: ReadonlySet<string>): void {
    this.#mic = track;
    this.#micTo = to;
    for (const [nodeId, { link }] of this.#remotes) link?.setMic(this.#micFor(nodeId));
  }

  #micFor(nodeId: string): MediaStreamTrack | null {
    return !this.#micTo || this.#micTo.has(nodeId) ? this.#mic : null;
  }

  /** 話したいか、やめたかを、スーパーノードに伝える。 */
  requestMic(on: boolean): void {
    this.#wantsMic = on;
    if (this.#state === "joined") this.#post({ type: on ? "mic-request" : "mic-release" });
  }

  /** 選ばれた経路。診断用。 */
  async path(nodeId: string): Promise<string | undefined> {
    return this.#remotes.get(nodeId)?.link?.path();
  }

  /** この相手とは、もう繋がない。 */
  drop(nodeId: string): void {
    const remote = this.#remotes.get(nodeId);
    if (!remote) return;
    remote.dropped = true;
    clearTimeout(remote.timer);
    const wasOpen = remote.link?.open;
    remote.link?.close();
    remote.link = undefined;
    if (wasOpen) this.#options.onLinkLost?.(nodeId);
  }

  /** 退出させるか、引き継ぐ人にする。作成者でなければ、スーパーノードが無視する。 */
  manage(type: "kick" | "owner", nodeId: string): void {
    this.#post({ type, nodeId });
  }

  #setOwner(nodeId: string): void {
    if (nodeId === this.owner) return;
    this.owner = nodeId;
    this.#options.onOwner?.(nodeId);
  }

  leave(): void {
    if (this.#state === "closed") return;
    this.#post({ type: "leave" });
    this.#shutDown();
  }

  // ---- スーパーノードとの接続 ----

  #connect(): void {
    clearTimeout(this.#rejoinTimer);
    const socket = new WebSocket(this.#options.supernode);
    this.#socket = socket;
    this.#heardAt = Date.now();
    // 届いた順に、1 つずつ処理する。切断も、それまでに届いた理由を読んでから扱う。
    const enqueue = (task: () => Promise<void> | void) => {
      this.#inbox = this.#inbox.then(async () => {
        if (this.#socket !== socket) return;
        try {
          await task();
        } catch (error) {
          console.error("vein: 処理中のエラー", error);
          this.#dropped(socket);
        }
      });
    };
    socket.onmessage = ({ data }) => {
      this.#heardAt = Date.now();
      const at = performance.now(); // 前の処理を待つ時間を、時刻の見積もりに入れない。
      enqueue(() => this.#receive(data, at));
    };
    socket.onclose = () => enqueue(() => this.#dropped(socket));
    setTimeout(() => {
      if (this.#socket === socket && this.#state !== "joined") this.#dropped(socket);
    }, JOIN_TIMEOUT);
  }

  /** 閉じるのを待たずに、切れたものとして扱う。回線が消えたときは、閉じ終わるまで長くかかる。 */
  #dropped(socket: WebSocket): void {
    if (this.#socket !== socket || this.#state === "closed") return;
    this.#socket = undefined;
    socket.close();
    if (this.#state === "joining") return this.#fail("unreachable");
    if (this.#state === "joined") {
      this.#state = "reconnecting";
      this.#options.onReconnecting?.();
    }
    // 一斉の再接続を避けるため、乱数を加える。
    this.#rejoinTimer = setTimeout(() => this.#connect(), this.#rejoinDelay * (0.5 + Math.random() / 2));
    this.#rejoinDelay = Math.min(MAX_DELAY, this.#rejoinDelay * 2);
  }

  async #receive(data: unknown, at: number): Promise<void> {
    const message = typeof data === "string" ? parseServerMessage(data) : null;
    if (!message) return; // 新しい版が足した種類かもしれないので、切らずに読み飛ばす。
    switch (message.type) {
      case "hello": {
        if (message.version !== PROTOCOL_VERSION) return this.#fail("version");
        const room = this.#room;
        const { roomId } = room;
        const server = this.#options.supernode;
        const parts = joinParts(message.challenge, roomId, server);
        return this.#post({
          type: "join",
          version: PROTOCOL_VERSION,
          roomId,
          ...(room.admission
            ? { admission: toBase64Url(room.admission), proof: toBase64Url(await room.proveMember(this.#me.publicKey)) }
            : { public: this.listed ? { list: this.#options.publicName } : {} }),
          publicKey: toBase64Url(this.#me.publicKey),
          server,
          signature: toBase64Url(await this.#me.sign(JOIN_LABEL, ...parts)),
          forward: this.#options.forward ?? true,
        });
      }
      case "welcome":
        this.listed = message.listed ?? false;
        await this.#welcome(message.members, message.turn, message.topology);
        if (message.owner !== undefined) this.#setOwner(message.owner);
        return this.clock.start(message.now);
      case "clock":
        return this.clock.receive(message.now, at);
      case "owner":
        return this.#setOwner(message.nodeId);
      case "topology":
        return this.#setTopology(message);
      case "speakers":
        return this.#options.onSpeakers?.(message.speakers, message.waiting, message.limit);
      case "mic-expired":
        return this.#options.onMicExpired?.();
      case "member-join":
        return this.#addMember(message.member, false);
      case "member-leave":
        return this.#removeMember(message.nodeId);
      case "signal":
        return this.#receiveSignal(message.from, message.body, message.signature);
      case "turn-credentials":
        this.#turn = message.turn;
        this.#turnAt = Date.now();
        return;
      case "alive":
        return this.#post({ type: "alive" });
      case "error":
        // 再接続の途中の「回数が多すぎる」は、待てば直る。切断として扱われ、間隔を延ばして試す。
        if (message.reason === "rate-limited" && this.#state !== "joining") return;
        return this.#fail(message.reason);
    }
  }

  async #welcome(members: Member[], turn: TurnAccess, topology: Assignment): Promise<void> {
    if (this.#state === "joined") return;
    const again = this.#state === "reconnecting";
    this.#state = "joined";
    this.#turn = turn;
    this.#turnAt = Date.now();
    this.#rejoinDelay = FIRST_REJOIN_DELAY;
    if (!again) this.isFirst = members.length === 0;
    if (again) this.#options.onReconnected?.();
    else this.#first.resolve();

    const listed = new Set(members.map((m) => m.nodeId));
    for (const [nodeId, remote] of this.#remotes) {
      remote.listed = listed.has(nodeId);
      // スーパーノードが再起動すると、名簿は空から始まる。繋がっている相手は、去ったとはみなさない。
      if (remote.listed || remote.link?.open) continue;
      if (this.#topology.all) this.#removeMember(nodeId);
      // 直接繋がっていない人は、まだいるのかどうかが分からない。
      else setTimeout(() => {
        if (this.#remotes.get(nodeId) === remote && !remote.listed && !remote.link?.open) this.#removeMember(nodeId);
      }, RETURN_WAIT);
    }
    for (const member of members) await this.#addMember(member, true);
    this.#setTopology(topology);
    if (this.#wantsMic) this.requestMic(true); // 切れたときに、枠は空けられている。
    if (again) this.#probeAll();
  }

  async #addMember(member: Member, older: boolean): Promise<void> {
    const { nodeId } = member;
    const known = this.#remotes.get(nodeId);
    if (known) {
      known.listed = true;
      if (!known.link?.open && this.#wants(nodeId, known)) this.#askLink(nodeId, known);
      return;
    }
    if (nodeId === this.nodeId) return;
    const publicKey = fromBase64Url(member.publicKey)!;
    const peer = await readPeer(publicKey);
    const proof = member.proof === undefined ? undefined : fromBase64Url(member.proof)!;
    const allowed = !this.#room.admission || (proof !== undefined && (await this.#room.verifyMember(publicKey, proof)));
    if (peer?.nodeId !== nodeId || !allowed) {
      this.#options.onSecurityError?.("ルーム鍵を知らない参加者", nodeId);
      return;
    }
    if (this.#state === "closed") return;
    const remote: Remote = {
      peer,
      offers: this.nodeId < nodeId,
      dropped: false,
      listed: true,
      link: undefined,
      startedAt: 0,
      delay: FIRST_LINK_DELAY,
      timer: undefined,
      neededUntil: 0,
      extra: false,
    };
    this.#remotes.set(nodeId, remote);
    this.#options.onMemberJoin?.(peer, older);
    this.#updateMode();
    if (!this.#wants(nodeId, remote)) return;
    // 前に繋がっていた人が戻った。相手は切れたことに気付いていないかもしれないので、待たずに頼む。
    if (remote.offers || (!older && this.#numbers.has(nodeId))) this.#askLink(nodeId, remote);
    else this.#schedule(nodeId, remote, OFFER_WAIT);
  }

  #removeMember(nodeId: string): void {
    const remote = this.#remotes.get(nodeId);
    if (!remote) return;
    this.#remotes.delete(nodeId);
    clearTimeout(remote.timer);
    const wasOpen = remote.link?.open;
    remote.link?.close();
    if (wasOpen) this.#options.onLinkLost?.(nodeId);
    this.#options.onMemberLeave?.(nodeId);
    this.#updateMode();
  }

  // ---- 誰と繋がるか ----

  #setTopology(topology: Assignment): void {
    this.#topology = topology;
    this.#topologyAt = Date.now();
    this.#updateMode();
    for (const [nodeId, remote] of this.#remotes) {
      if (remote.link || !remote.listed || !this.#wants(nodeId, remote)) continue;
      if (remote.offers) this.#askLink(nodeId, remote);
      else this.#schedule(nodeId, remote, OFFER_WAIT);
    }
    setTimeout(() => this.#trim(), SWITCH_WAIT);
  }

  #updateMode(): void {
    const { all, forward, peers } = this.#topology;
    // スーパーノードが再起動した直後は、割り当てが人数に合わない。それまでの届け方を続ける。
    if (all && this.#remotes.size >= MAX_DIRECT_MEMBERS) return;
    const mode = this.#mode;
    if (forward === mode.forward && !all === mode.relaying && peers.join() === mode.peers.join()) return;
    this.#mode = { relaying: !all, forward, peers };
    this.#options.onMode?.(this.#mode);
  }

  #wants(nodeId: string, remote: Remote): boolean {
    return this.#isAssigned(nodeId) || remote.neededUntil > Date.now();
  }

  #isAssigned(nodeId: string): boolean {
    return this.#topology.all || this.#topology.peers.includes(nodeId);
  }

  /** 要らなくなった接続を切る。新しい接続ができる前に切ると、その間に届かなくなる。 */
  #trim(): void {
    const age = Date.now() - this.#topologyAt;
    if (this.#topology.all || age < SWITCH_WAIT || this.#state !== "joined") return;
    const ready = this.#topology.peers.every((id) => this.isOpen(id));
    if (!ready && age < SWITCH_LIMIT) return;
    for (const [nodeId, remote] of this.#remotes) {
      const { link } = remote;
      if (!link || this.#wants(nodeId, remote)) continue;
      clearTimeout(remote.timer);
      remote.link = undefined;
      link.close();
      if (link.wasOpen) this.#options.onLinkLost?.(nodeId);
      if (!remote.listed) this.#removeMember(nodeId);
    }
  }

  /** 割り当ての相手が続けて止まると、スーパーノードが気付くまで孤立する。誰かと繋いで、受け取り元を 2 つに保つ。 */
  #heal(): void {
    const { all, peers } = this.#topology;
    if (all || this.#state !== "joined" || Date.now() - this.#topologyAt < SWITCH_LIMIT) return;
    const target = Math.min(2, peers.length);
    if (target === 0) return;
    let open = 0;
    for (const { link } of this.#remotes.values()) {
      if (link?.open) open++;
      if (open >= target) return;
    }
    const others = [...this.#remotes].filter(([, r]) => r.listed && !r.dropped && !r.link).map(([id]) => id);
    if (others.length > 0) this.need(others[Math.floor(Math.random() * others.length)]!);
  }

  /** 割り当てにない相手から、繋ぎたいと言われた。多すぎれば断る。 */
  #accept(nodeId: string, remote: Remote, extra = false): boolean {
    if (this.#wants(nodeId, remote)) return true;
    let spare = 0;
    for (const [id, { link }] of this.#remotes) {
      if (link && !this.#isAssigned(id)) spare++;
      if (spare >= MAX_SPARE) return false;
    }
    remote.neededUntil = Date.now() + (extra ? SPARE_TIME : ASSIGN_WAIT);
    remote.extra = extra;
    return true;
  }

  // ---- ノード間の接続 ----

  /** 繋がっていない相手との接続を始める。offer を出す側でなければ、相手に頼む。 */
  #askLink(nodeId: string, remote: Remote): void {
    clearTimeout(remote.timer);
    if (this.#state !== "joined" || remote.dropped || remote.link?.open) return; // 戻ったときに、#welcome から始める。
    if (remote.offers) {
      // 番号は時刻から作る。相手を一度忘れても、前より小さくならない。
      const n = Math.max((this.#numbers.get(nodeId) ?? 0) + 1, Date.now());
      this.#openLink(nodeId, remote, n).start();
    } else {
      this.#sendSignal(nodeId, { n: this.#numbers.get(nodeId) ?? 0, kind: "retry", extra: remote.extra && !this.#isAssigned(nodeId) });
      this.#schedule(nodeId, remote);
    }
  }

  #openLink(nodeId: string, remote: Remote, n: number): PeerLink {
    clearTimeout(remote.timer);
    const previous = remote.link;
    const wasOpen = previous?.open;
    previous?.close();
    this.#numbers.set(nodeId, n);
    const link = new PeerLink({
      n,
      turn: this.#turn!,
      relayOnly: this.#options.relayOnly ?? false,
      mic: this.#micFor(nodeId),
      send: (signal) =>
        this.#sendSignal(nodeId, signal.kind === "offer" ? { ...signal, extra: remote.extra && !this.#isAssigned(nodeId) } : signal),
      allowRelayed: (size) => this.#allowRelayed(size),
      onBulkReady: () => this.#options.onBulkReady?.(nodeId),
      onOpen: () => {
        remote.delay = FIRST_LINK_DELAY;
        this.#options.onLinkOpen?.(nodeId, link);
      },
      onData: (channel, data) => this.#options.onData?.(nodeId, channel, data),
      onLost: () => this.#linkLost(nodeId, remote, link),
      onSecurityError: (detail) => this.#options.onSecurityError?.(detail, nodeId),
    });
    remote.link = link;
    remote.startedAt = Date.now();
    if (wasOpen) this.#options.onLinkLost?.(nodeId);
    return link;
  }

  /** 上限はノードごとなので、中継を通るすべての接続で分け合う。 */
  #allowRelayed(size: number): boolean {
    const rate = this.#turn!.rate * BULK_SHARE;
    const now = Date.now();
    this.#bulk.amount = Math.min(rate, this.#bulk.amount + ((now - this.#bulk.at) / SECOND) * rate);
    this.#bulk.at = now;
    if (this.#bulk.amount < size) return false;
    this.#bulk.amount -= size;
    return true;
  }

  #linkLost(nodeId: string, remote: Remote, link: PeerLink): void {
    if (this.#remotes.get(nodeId) !== remote || remote.link !== link) return;
    remote.link = undefined;
    // 一度でも開いた接続なら、開いたときに間隔が最初の値に戻っている。
    if (link.wasOpen) this.#options.onLinkLost?.(nodeId);
    if (!remote.listed) return this.#removeMember(nodeId);
    if (this.#wants(nodeId, remote)) this.#schedule(nodeId, remote);
  }

  /** 間を置いて接続をやり直す。続けて失敗するほど、間隔を延ばす。 */
  #schedule(nodeId: string, remote: Remote, wait?: number): void {
    clearTimeout(remote.timer);
    remote.timer = setTimeout(() => {
      if (this.#remotes.get(nodeId) === remote && this.#wants(nodeId, remote)) this.#askLink(nodeId, remote);
    }, wait ?? remote.delay);
    if (wait === undefined) remote.delay = Math.min(MAX_DELAY, remote.delay * 2);
  }

  #sendSignal(to: string, signal: Signal): void {
    // 署名は非同期なので、順番が入れ替わらないように並べる。
    this.#outbox = this.#outbox.then(async () => {
      const body = JSON.stringify(signal);
      const parts = signalParts(this.#room.roomId, this.nodeId, to, body);
      const signature = toBase64Url(await this.#me.sign(SIGNAL_LABEL, ...parts));
      if (this.#state === "joined") this.#post({ type: "signal", to, body, signature });
    });
  }

  async #receiveSignal(from: string, body: string, signature: string): Promise<void> {
    const remote = this.#remotes.get(from);
    if (!remote) return;
    const parts = signalParts(this.#room.roomId, from, this.nodeId, body);
    if (!(await remote.peer.verify(fromBase64Url(signature)!, SIGNAL_LABEL, ...parts))) {
      this.#options.onSecurityError?.("接続の準備のメッセージが書き換えられている", from);
      return;
    }
    const signal = parseSignal(body);
    if (!signal || remote.dropped || this.#remotes.get(from) !== remote) return;
    const { link } = remote;

    if (signal.kind === "offer") {
      // 正しい署名でも、前に受け取った番号以下なら使い回し。
      if (remote.offers || signal.n <= (this.#numbers.get(from) ?? 0) || !this.#accept(from, remote, signal.extra)) return;
      this.#openLink(from, remote, signal.n).receive(signal);
    } else if (signal.kind === "retry") {
      if (!remote.offers || !this.#accept(from, remote, signal.extra)) return;
      if (link?.open) {
        // 相手の側だけが切れている。古い番号なら、使い回しか行き違い。
        if (signal.n === link.n) this.#askAgain(from, remote);
      } else if (Date.now() - remote.startedAt > RETRY_GUARD) {
        this.#askLink(from, remote);
      }
    } else if (link?.n === signal.n && (signal.kind === "candidate" || remote.offers)) {
      link.receive(signal);
    }
  }

  #askAgain(nodeId: string, remote: Remote): void {
    remote.link?.close();
    remote.link = undefined;
    this.#options.onLinkLost?.(nodeId);
    this.#askLink(nodeId, remote);
  }

  // ---- 後始末と見張り ----

  #check(): void {
    for (const { link } of this.#remotes.values()) if (link?.open) void link.checkPath();
    this.#trim();
    this.#heal();
    const socket = this.#socket;
    if (this.#state !== "joined" || !socket) return;
    if (Date.now() - this.#heardAt > SILENCE_LIMIT) return this.#dropped(socket);
    this.clock.tick();
    if (Date.now() - this.#turnAt > TURN_REFRESH) {
      this.#turnAt = Date.now(); // 返事を待つ間に、何度も頼まない。
      this.#post({ type: "turn-credentials" });
    }
  }

  /** 画面が開かれたか、回線が戻った。間隔を待たずに繋ぎ直す。 */
  readonly #onReturn = (): void => {
    if (document.visibilityState !== "visible") return;
    this.#probeAll();
    if (this.#state === "joined" && this.#socket && Date.now() - this.#heardAt > STALE_ON_RETURN) {
      this.#dropped(this.#socket);
    }
    if (this.#state === "reconnecting" && !this.#socket) {
      this.#rejoinDelay = FIRST_REJOIN_DELAY;
      this.#connect();
    }
  };

  /** 止まっている間に切れていないかを、すべての接続で確かめる。 */
  #probeAll(): void {
    for (const { link } of this.#remotes.values()) link?.probe();
  }

  readonly #onPageHide = (event: PageTransitionEvent): void => {
    // persisted なら、ブラウザの「戻る」で同じ状態に戻ることがある。
    if (!event.persisted) this.leave();
  };

  #post(message: ClientMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
  }

  #fail(reason: ErrorCode): void {
    const joining = this.#state === "joining";
    this.#shutDown();
    if (joining) this.#first.reject(new VeinError(reason, `ルームに参加できない: ${reason}`));
    else this.#options.onClosed?.(reason);
  }

  #shutDown(): void {
    this.#state = "closed";
    clearInterval(this.#watch);
    clearTimeout(this.#rejoinTimer);
    document.removeEventListener("visibilitychange", this.#onReturn);
    window.removeEventListener("online", this.#onReturn);
    window.removeEventListener("pagehide", this.#onPageHide);
    for (const remote of this.#remotes.values()) {
      clearTimeout(remote.timer);
      remote.link?.close();
    }
    this.#remotes.clear();
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close();
  }
}
