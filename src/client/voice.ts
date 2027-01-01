// ルームの音声。設計は docs/DESIGN.md の 8 章。
// 全員が直接繋がるルームでは、WebRTC の音声の通り道を使う。接続のときに 1 本用意し、マイクの入り切りでは接続をやり直さない。
// ピアリレーのルームでは、発言の枠を得てから、relay-voice.ts で送る。
// 近くの人にだけ話すときは、どちらのルームでも、直接の接続にある WebRTC の音声の通り道を使う。枠は要らない。

import { VeinError } from "../protocol/errors.ts";
import type { Peer } from "../protocol/identity.ts";
import { formatControl } from "./control.ts";
import type { Mode } from "./mesh.ts";
import type { PeerLink } from "./peer-link.ts";
import { RelayVoice } from "./relay-voice.ts";

export interface MicState {
  /** 声を送っているか。 */
  on: boolean;
  /** 話す順番。1 なら次。待っていなければ 0。 */
  waiting: number;
  /** 話している人がいっぱいで、今頼むと待つことになるか。 */
  full: boolean;
}

export interface VoiceEvents {
  onMic(state: MicState): void;
  /** 誰かの声が届くようになったか、届かなくなった。 */
  onChange(): void;
  /** WebRTC の通り道で送る音声を差し替える。to を省くと、直接繋がっているすべての相手に送る。 */
  setTrack(track: MediaStreamTrack | null, to?: ReadonlySet<string>): void;
  /** 話したいか、やめたかを、スーパーノードに伝える。 */
  requestMic(on: boolean): void;
  openRelay(): RelayVoice;
}

interface Line {
  link: PeerLink;
  /** 自分のマイクについて、相手に最後に伝えたこと。 */
  told: boolean;
  /** 相手がマイクを入れているか。 */
  on: boolean;
  stream: MediaStream | undefined;
  /** ピアリレーの音声の通り道を作ったか。 */
  relayed: boolean;
}

export class Voice {
  readonly #me: string;
  readonly #events: VoiceEvents;
  readonly #lines = new Map<string, Line>();
  readonly #peers = new Map<string, Peer>();
  #mode: Mode = { relaying: false, forward: false, peers: [] };
  #speakers: string[] = [];
  #waiting: string[] = [];
  #limit = Infinity;
  /** 一度ピアリレーになったら、少人数に戻っても残しておく。 */
  #relay: RelayVoice | undefined;
  #track: MediaStreamTrack | undefined;
  /** 近くの人にだけ話すか。 */
  #nearOnly = false;
  #near: ReadonlySet<string> = new Set();
  /** Vein が開いたマイクなら、止めるのも Vein。 */
  #owned = false;
  /** 許可を待つ間に止められたことを知るため、頼むか止めるたびに増やす。 */
  #turn = 0;
  #state: MicState = { on: false, waiting: 0, full: false };
  /** 順番が来るか、やめるのを待っている人。 */
  #settled: (() => void)[] = [];

  constructor(me: string, events: VoiceEvents) {
    this.#me = me;
    this.#events = events;
  }

  get state(): MicState {
    return this.#state;
  }

  /** track を渡さなければ、利用者に許可を求めてマイクを開く。順番が来て話し始めるまで待つ。 */
  async request(track?: MediaStreamTrack, nearOnly = false): Promise<void> {
    if (track || !this.#track) await this.#open(track, nearOnly);
    else if (nearOnly !== this.#nearOnly) {
      if (!nearOnly) this.#checkRelay();
      this.#start(nearOnly);
    }
    if (this.#track && !this.#state.on) await new Promise<void>((resolve) => this.#settled.push(resolve));
  }

  /** 全員に話すには、ピアリレーの声を送れるブラウザが要る。 */
  #checkRelay(): void {
    if (this.#mode.relaying && !RelayVoice.supported) throw notSupported();
  }

  async #open(track: MediaStreamTrack | undefined, nearOnly: boolean): Promise<void> {
    if (!nearOnly) this.#checkRelay();
    const turn = ++this.#turn;
    const opened = track ?? (await openMicrophone());
    if (turn !== this.#turn) {
      if (!track) opened.stop();
      return;
    }
    if (opened.kind !== "audio" || opened.readyState !== "live") {
      throw new VeinError("invalid-data", "使える音声ではない");
    }
    this.#close();
    this.#track = opened;
    this.#owned = !track;
    // 抜かれたか、許可を取り消された。
    opened.addEventListener("ended", () => {
      if (this.#track === opened) this.release();
    });
    this.#start(nearOnly);
  }

  #start(nearOnly: boolean): void {
    this.#nearOnly = nearOnly;
    this.#events.requestMic(!nearOnly);
    this.#update();
  }

  release(): void {
    this.#turn++;
    if (!this.#close()) return;
    this.#events.requestMic(false);
    this.#update();
  }

  /** ルームを離れるとき。接続は、別に閉じる。 */
  stop(): void {
    this.#turn++;
    this.#close();
    this.#state = { on: false, waiting: 0, full: false };
    this.#lines.clear();
    this.#relay?.close();
    for (const resolve of this.#settled.splice(0)) resolve();
  }

  setMode(mode: Mode): void {
    const changed = mode.relaying !== this.#mode.relaying;
    this.#mode = mode;
    if (mode.relaying && !this.#relay) {
      this.#relay = this.#events.openRelay();
      for (const peer of this.#peers.values()) this.#relay.addPeer(peer);
    }
    if (changed) this.#speakers = this.#waiting = []; // 続けて、スーパーノードから届く。
    if (mode.relaying) for (const [nodeId, line] of this.#lines) this.#openRelayLine(nodeId, line);
    this.#relay?.setRole(this.#speakers, mode.forward, mode.peers);
    if (mode.relaying && this.#track && !this.#nearOnly && !RelayVoice.supported) return this.release();
    this.#update();
    if (changed) this.#events.onChange();
  }

  setSpeakers(speakers: string[], waiting: string[], limit: number): void {
    if (!this.#mode.relaying) return;
    this.#speakers = speakers;
    this.#waiting = waiting;
    this.#limit = limit;
    this.#relay!.setRole(speakers, this.#mode.forward, this.#mode.peers);
    this.#update();
    this.#events.onChange();
  }

  setNear(nodeIds: string[]): void {
    this.#near = new Set(nodeIds);
    this.#update();
    this.#events.onChange();
  }

  addPeer(peer: Peer): void {
    this.#peers.set(peer.nodeId, peer);
    this.#relay?.addPeer(peer);
  }

  removePeer(nodeId: string): void {
    this.#peers.delete(nodeId);
    this.#relay?.removePeer(nodeId);
  }

  linkOpened(nodeId: string, link: PeerLink): void {
    const stream = link.incoming && new MediaStream([link.incoming]);
    const line: Line = { link, told: false, on: false, stream, relayed: false };
    this.#lines.set(nodeId, line);
    if (this.#mode.relaying) this.#openRelayLine(nodeId, line);
    this.#tell();
  }

  linkLost(nodeId: string): void {
    const line = this.#lines.get(nodeId);
    this.#lines.delete(nodeId);
    if (line?.relayed) this.#relay!.linkLost(nodeId);
    if (line?.on) this.#events.onChange();
  }

  receive(nodeId: string, on: boolean): void {
    const line = this.#lines.get(nodeId);
    if (!line || line.on === on) return;
    line.on = on;
    this.#events.onChange();
  }

  /**
   * マイクを入れている相手の音声。
   * ピアリレーのルームで直接届く声は、自分も近くの人に選んだ相手の分だけを鳴らす。枠を通さずに、全員へ話しかけるのを防ぐ。
   */
  stream(nodeId: string): MediaStream | undefined {
    const { relaying } = this.#mode;
    const relayed = relaying ? this.#relay!.stream(nodeId) : undefined;
    const line = this.#lines.get(nodeId);
    return relayed ?? (line?.on && (!relaying || this.#near.has(nodeId)) ? line.stream : undefined);
  }

  tick(): void {
    this.#tell();
  }

  #openRelayLine(nodeId: string, line: Line): void {
    if (line.relayed) return;
    line.relayed = true;
    this.#relay!.linkOpened(nodeId, line.link.openVoice());
  }

  /** 今の状態に合わせて、声の送り方を選ぶ。 */
  #update(): void {
    const { relaying } = this.#mode;
    const track = this.#track ?? null;
    const near = this.#nearOnly;
    const on = track !== null && (near || !relaying || this.#speakers.includes(this.#me));
    const waiting = track && !near ? this.#waiting.indexOf(this.#me) + 1 : 0;
    const full = relaying && this.#speakers.length >= this.#limit;
    if (near) this.#events.setTrack(track, this.#near);
    else this.#events.setTrack(relaying ? null : track);
    this.#relay?.talk(relaying && on && !near ? track : null);
    // 枠があるかどうかは、まだスーパーノードから届いていない。
    if (track && !on && waiting === 0) return;
    const before = this.#state;
    this.#state = { on, waiting, full };
    this.#tell();
    if (on || !track) for (const resolve of this.#settled.splice(0)) resolve();
    if (on !== before.on || waiting !== before.waiting || full !== before.full) this.#events.onMic(this.#state);
  }

  /** 送信待ちが多くて送れなければ、次の tick でまた送る。 */
  #tell(): void {
    for (const [nodeId, line] of this.#lines) {
      const on = this.#state.on && (this.#nearOnly ? this.#near.has(nodeId) : !this.#mode.relaying);
      if (line.told !== on && line.link.send("ctl", formatControl({ type: "mic", on }))) line.told = on;
    }
  }

  #close(): boolean {
    const track = this.#track;
    this.#track = undefined;
    if (this.#owned) track?.stop();
    return track !== undefined;
  }
}

function notSupported(): VeinError {
  return new VeinError("mic-unavailable", "このブラウザでは、人数の多いルームで話せない");
}

async function openMicrophone(): Promise<MediaStreamTrack> {
  try {
    // 安全でない（HTTPS でも localhost でもない）ページでは、mediaDevices がない。
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    return stream.getAudioTracks()[0]!;
  } catch (error) {
    if ((error as Error).name === "NotAllowedError") throw new VeinError("mic-denied", "マイクの使用が許可されていない");
    throw new VeinError("mic-unavailable", `マイクを使えない: ${error}`);
  }
}
