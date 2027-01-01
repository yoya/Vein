// 相手 1 人との、1 回の WebRTC 接続。設計は docs/DESIGN.md の 5 章。
// 切れたら作り直す。使い回しはしない。

import { toBase64Url, utf8 } from "../protocol/bytes.ts";
import type { Bytes } from "../protocol/bytes.ts";
import type { TurnAccess } from "../protocol/messages.ts";
import type { Signal } from "./signals.ts";

const CONNECT_TIMEOUT = 20_000;
/** 生きているかを確かめて、返事を待つ時間。中継の混雑で遅れることもあるので、短くしすぎない。 */
const PROBE_TIMEOUT = 4_000;
const PING = "ping";
const PONG = "pong";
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

/** ピアリレーの音声だけの通り道。Worker に渡して使う。 */
const VOICE_CHANNEL = { negotiated: true, id: 4, ordered: false, maxRetransmits: 0 } satisfies RTCDataChannelInit;

export type ChannelName = keyof typeof CHANNELS;

export interface LinkOptions {
  n: number;
  turn: TurnAccess;
  relayOnly: boolean;
  /** 相手に送る音声。 */
  mic: MediaStreamTrack | null;
  /** 中継で bulk を送ってよければ、その量を使う。 */
  allowRelayed(size: number): boolean;
  send(signal: Signal): void;
  onOpen(): void;
  /** bulk を送れない状態が終わった。 */
  onBulkReady(): void;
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
  /** 中継を通っているか。分かるまでは、通っているとみなす。 */
  relayed = true;
  readonly #options: LinkOptions;
  readonly #pc: RTCPeerConnection;
  readonly #channels = new Map<ChannelName, RTCDataChannel>();
  readonly #timer: ReturnType<typeof setTimeout>;
  #probe: ReturnType<typeof setTimeout> | undefined;
  #mic: MediaStreamTrack | null;
  /** 相手が音声に対応していない版なら、ないまま。 */
  #audio: RTCRtpTransceiver | undefined;
  #offer: string | undefined;
  #described = false;
  #candidates: Signal[] = [];
  #early: [ChannelName, string | ArrayBuffer][] = [];
  #queue: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(options: LinkOptions) {
    this.n = options.n;
    this.#options = options;
    this.#mic = options.mic;
    const { urls, username, password } = options.turn;
    this.#pc = new RTCPeerConnection({
      // 音声とデータで経路を分けると、中継の割り当てが倍になる。
      bundlePolicy: "max-bundle",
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
        if (name === "ctl" && (data === PING || data === PONG)) return this.#receiveProbe(data);
        if (this.open) options.onData(name, data);
        else this.#early.push([name, data]);
      };
      if (name === "bulk") {
        channel.bufferedAmountLowThreshold = MAX_BUFFERED.bulk / 2;
        channel.onbufferedamountlow = () => options.onBulkReady();
      }
      this.#channels.set(name, channel);
    }
    this.#timer = setTimeout(() => this.#lost(), CONNECT_TIMEOUT);
  }

  /** offer を出す側だけが呼ぶ。 */
  start(): void {
    this.#run(async () => {
      this.#useAudio(this.#pc.addTransceiver("audio", { direction: "sendrecv" }));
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
        const audio = this.#pc.getTransceivers().find((t) => t.receiver.track.kind === "audio");
        if (audio) {
          audio.direction = "sendrecv";
          this.#useAudio(audio);
        }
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

  /** 相手の音声。マイクが切れている間は、何も届かない。 */
  get incoming(): MediaStreamTrack | undefined {
    return this.#audio?.receiver.track;
  }

  setMic(track: MediaStreamTrack | null): void {
    if (track === this.#mic) return;
    this.#mic = track;
    this.#sendMic();
  }

  #sendMic(): void {
    // 閉じる途中の接続では失敗する。
    this.#audio?.sender.replaceTrack(this.#mic).catch(() => {});
  }

  /** ピアリレーの音声の通り道を作る。繋がった後でも、接続をやり直さずに足せる。 */
  openVoice(): RTCDataChannel {
    return this.#pc.createDataChannel("voice", VOICE_CHANNEL);
  }

  /** 切れているか、送信待ちが多ければ false。 */
  send(channel: ChannelName, data: string | Bytes): boolean {
    const target = this.#channels.get(channel)!;
    if (!this.open || target.readyState !== "open" || target.bufferedAmount > MAX_BUFFERED[channel]) return false;
    if (channel === "bulk" && this.relayed && !this.#options.allowRelayed(data.length)) {
      // 一斉に起きると、いつも同じ相手が先になる。
      setTimeout(() => this.#options.onBulkReady(), 30 + Math.random() * 40);
      return false;
    }
    // 型の上で string と Bytes が別の呼び方になっているため、分けて呼ぶ。
    if (typeof data === "string") target.send(data);
    else target.send(data);
    return true;
  }

  /**
   * 相手に届くかを確かめる。返事がなければ、切れたものとして扱う。
   * ブラウザが切断に気付くまで、数十秒かかることがあるため。
   */
  probe(): void {
    if (!this.open || this.#probe !== undefined) return;
    this.#probe = setTimeout(() => this.#lost(), PROBE_TIMEOUT);
    this.send("ctl", PING);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.open = false;
    clearTimeout(this.#timer);
    clearTimeout(this.#probe);
    this.#pc.close();
  }

  /** 経路は、繋がった後にも変わりうる。 */
  async checkPath(): Promise<void> {
    const path = await this.path();
    if (path) this.relayed = path.includes("relay");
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

  #useAudio(audio: RTCRtpTransceiver): void {
    this.#audio = audio;
    // マイクが入ったと知らされるまでは、届いても鳴らさない。
    audio.receiver.track.enabled = false;
    this.#sendMic();
  }

  #receiveProbe(data: string): void {
    if (data === PING) {
      this.send("ctl", PONG);
      return;
    }
    clearTimeout(this.#probe);
    this.#probe = undefined;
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
    void this.checkPath();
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
