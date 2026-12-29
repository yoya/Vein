// 相手 1 人との、1 回の WebRTC 接続。設計は docs/DESIGN.md の 5 章。
// 切れたら作り直す。使い回しはしない。

import { toBase64Url, utf8 } from "../protocol/bytes.ts";
import type { Bytes } from "../protocol/bytes.ts";
import type { TurnAccess } from "../protocol/messages.ts";
import type { Signal } from "./signals.ts";

const CONNECT_TIMEOUT = 20_000;
/** 送信待ちの上限。超えて送ると、ブラウザが通り道を閉じることがある。 */
const MAX_BUFFERED: Record<ChannelName, number> = {
  ctl: 1024 * 1024,
  msg: 1024 * 1024,
  bulk: 256 * 1024,
  // 最新の値は、たまるほど古くなる。
  rt: 64 * 1024,
};

const CHANNELS = {
  ctl: { negotiated: true, id: 0 },
  msg: { negotiated: true, id: 1 },
  bulk: { negotiated: true, id: 2 },
  rt: { negotiated: true, id: 3, ordered: false, maxRetransmits: 0 },
} satisfies Record<string, RTCDataChannelInit>;

export type ChannelName = keyof typeof CHANNELS;

export interface LinkOptions {
  n: number;
  turn: TurnAccess;
  relayOnly: boolean;
  send(signal: Signal): void;
  onOpen(): void;
  onData(channel: ChannelName, data: string | ArrayBuffer): void;
  /** 切れたか、繋がらなかった。1 回だけ呼ぶ。close() では呼ばない。 */
  onLost(): void;
  onSecurityError(detail: string): void;
}

export class PeerLink {
  readonly n: number;
  open = false;
  /** 一度でも開いたか。閉じた後も残る。 */
  wasOpen = false;
  readonly #options: LinkOptions;
  readonly #pc: RTCPeerConnection;
  readonly #channels = new Map<ChannelName, RTCDataChannel>();
  readonly #timer: ReturnType<typeof setTimeout>;
  #offer: string | undefined;
  #described = false;
  #candidates: Signal[] = [];
  #early: [ChannelName, string | ArrayBuffer][] = [];
  #queue: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(options: LinkOptions) {
    this.n = options.n;
    this.#options = options;
    const { urls, username, password } = options.turn;
    this.#pc = new RTCPeerConnection({
      iceTransportPolicy: options.relayOnly ? "relay" : "all",
      iceServers: [{ urls, username, credential: password }],
    });
    this.#pc.onconnectionstatechange = () => {
      if (this.#pc.connectionState === "failed") this.#lost();
    };
    this.#pc.onicecandidate = ({ candidate }) => {
      if (!candidate?.candidate) return;
      const { candidate: text, sdpMid: mid, sdpMLineIndex: line } = candidate;
      const signal: Signal = { n: this.n, kind: "candidate", candidate: text, mid, line };
      // offer や answer より先に届くと、相手が使えない。
      if (this.#described) options.send(signal);
      else this.#candidates.push(signal);
    };
    for (const [name, init] of Object.entries(CHANNELS) as [ChannelName, RTCDataChannelInit][]) {
      const channel = this.#pc.createDataChannel(name, init);
      channel.binaryType = "arraybuffer";
      channel.onopen = () => this.#checkOpen();
      channel.onclose = () => this.#lost();
      channel.onmessage = ({ data }) => {
        if (this.#closed) return;
        if (this.open) options.onData(name, data);
        else this.#early.push([name, data]);
      };
      this.#channels.set(name, channel);
    }
    this.#timer = setTimeout(() => this.#lost(), CONNECT_TIMEOUT);
  }

  /** offer を出す側だけが呼ぶ。 */
  start(): void {
    this.#run(async () => {
      await this.#pc.setLocalDescription();
      this.#offer = this.#pc.localDescription!.sdp;
      this.#describe({ n: this.n, kind: "offer", sdp: this.#offer });
    });
  }

  /** 署名を確かめたものだけを渡す。 */
  receive(signal: Signal): void {
    this.#run(async () => {
      if (signal.kind === "offer") {
        await this.#pc.setRemoteDescription({ type: "offer", sdp: signal.sdp });
        await this.#pc.setLocalDescription();
        const { sdp } = this.#pc.localDescription!;
        this.#describe({ n: this.n, kind: "answer", sdp, offer: await hash(signal.sdp) });
      } else if (signal.kind === "answer") {
        if (this.#offer === undefined || signal.offer !== (await hash(this.#offer))) {
          this.#options.onSecurityError("answer が、送った offer に対するものではない");
          return this.#lost();
        }
        await this.#pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
      } else if (signal.kind === "candidate") {
        const { candidate, mid: sdpMid, line: sdpMLineIndex } = signal;
        // 使えない候補が 1 つあっても、ほかの候補で繋がりうる。
        await this.#pc.addIceCandidate({ candidate, sdpMid, sdpMLineIndex }).catch(() => {});
      }
    });
  }

  /** 切れているか、送信待ちが多ければ false。 */
  send(channel: ChannelName, data: string | Bytes): boolean {
    const target = this.#channels.get(channel)!;
    if (!this.open || target.readyState !== "open" || target.bufferedAmount > MAX_BUFFERED[channel]) return false;
    // 型の上で string と Bytes が別の呼び方になっているため、分けて呼ぶ。
    if (typeof data === "string") target.send(data);
    else target.send(data);
    return true;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.open = false;
    clearTimeout(this.#timer);
    this.#pc.close();
  }

  /** 選ばれた経路。診断用。 */
  async path(): Promise<string | undefined> {
    const stats = new Map<string, Record<string, unknown>>();
    (await this.#pc.getStats()).forEach((value, key) => stats.set(key, value));
    const all = [...stats.values()];
    const transport = all.find((s) => s.type === "transport");
    const pair =
      stats.get(transport?.selectedCandidatePairId as string) ??
      all.find((s) => s.type === "candidate-pair" && s.nominated && s.state === "succeeded");
    const type = (id: unknown) => stats.get(id as string)?.candidateType;
    return pair && `${type(pair.localCandidateId)} - ${type(pair.remoteCandidateId)}`;
  }

  #describe(signal: Signal): void {
    if (this.#closed) return;
    this.#options.send(signal);
    this.#described = true;
    for (const candidate of this.#candidates.splice(0)) this.#options.send(candidate);
  }

  #checkOpen(): void {
    if (this.#closed || this.open) return;
    if ([...this.#channels.values()].some((c) => c.readyState !== "open")) return;
    this.open = true;
    this.wasOpen = true;
    clearTimeout(this.#timer);
    this.#options.onOpen();
    for (const [name, data] of this.#early.splice(0)) this.#options.onData(name, data);
  }

  /** 届いた順に、1 つずつ処理する。 */
  #run(task: () => Promise<void>): void {
    this.#queue = this.#queue.then(async () => {
      if (this.#closed) return;
      try {
        await task();
      } catch {
        this.#lost(); // 相手の SDP が使えないなど。閉じた後の失敗なら何もしない。
      }
    });
  }

  #lost(): void {
    if (this.#closed) return;
    this.close();
    this.#options.onLost();
  }
}

async function hash(sdp: string): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(sdp))));
}
