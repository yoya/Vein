// 全員が直接繋がるルームの音声。設計は docs/DESIGN.md の 8.1。
// 音声の通り道は、接続のときに 1 本用意しておく。マイクの入り切りでは、接続をやり直さない。

import { VeinError } from "../protocol/errors.ts";
import { formatControl } from "./control.ts";
import type { PeerLink } from "./peer-link.ts";

export interface VoiceEvents {
  /** 自分のマイクが入ったか、切れた。 */
  onMic(on: boolean): void;
  /** 誰かの声が届くようになったか、届かなくなった。 */
  onChange(): void;
  /** すべての相手に送る音声を差し替える。 */
  setTrack(track: MediaStreamTrack | null): void;
}

interface Line {
  link: PeerLink;
  /** 自分のマイクについて、相手に最後に伝えたこと。 */
  told: boolean;
  /** 相手がマイクを入れているか。 */
  on: boolean;
  stream: MediaStream | undefined;
}

export class Voice {
  readonly #events: VoiceEvents;
  readonly #lines = new Map<string, Line>();
  #track: MediaStreamTrack | undefined;
  /** Vein が開いたマイクなら、止めるのも Vein。 */
  #owned = false;
  /** 許可を待つ間に止められたことを知るため、頼むか止めるたびに増やす。 */
  #turn = 0;

  constructor(events: VoiceEvents) {
    this.#events = events;
  }

  get on(): boolean {
    return this.#track !== undefined;
  }

  /** track を渡さなければ、利用者に許可を求めてマイクを開く。 */
  async request(track?: MediaStreamTrack): Promise<void> {
    if (!track && this.on) return;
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
    this.#events.setTrack(opened);
    this.#tell();
    this.#events.onMic(true);
  }

  release(): void {
    this.#turn++;
    if (!this.#close()) return;
    this.#events.setTrack(null);
    this.#tell();
    this.#events.onMic(false);
  }

  /** ルームを離れるとき。接続は、別に閉じる。 */
  stop(): void {
    this.#turn++;
    this.#close();
    this.#lines.clear();
  }

  linkOpened(nodeId: string, link: PeerLink): void {
    const stream = link.incoming && new MediaStream([link.incoming]);
    this.#lines.set(nodeId, { link, told: false, on: false, stream });
    this.#tell();
  }

  linkLost(nodeId: string): void {
    const line = this.#lines.get(nodeId);
    this.#lines.delete(nodeId);
    if (line?.on) this.#events.onChange();
  }

  receive(nodeId: string, on: boolean): void {
    const line = this.#lines.get(nodeId);
    if (!line || line.on === on) return;
    line.on = on;
    this.#events.onChange();
  }

  /** マイクを入れている相手の音声。 */
  stream(nodeId: string): MediaStream | undefined {
    const line = this.#lines.get(nodeId);
    return line?.on ? line.stream : undefined;
  }

  tick(): void {
    this.#tell();
  }

  /** 送信待ちが多くて送れなければ、次の tick でまた送る。 */
  #tell(): void {
    for (const line of this.#lines.values()) {
      if (line.told !== this.on && line.link.send("ctl", formatControl({ type: "mic", on: this.on }))) line.told = this.on;
    }
  }

  #close(): boolean {
    const track = this.#track;
    this.#track = undefined;
    if (this.#owned) track?.stop();
    return track !== undefined;
  }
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
