// ピアリレーのルームの音声の、ページの側。音の処理は voice-worklet.ts、通信は voice-worker.ts が行う。

import type { Bytes } from "../protocol/bytes.ts";
import type { Identity, Peer } from "../protocol/identity.ts";

export const SAMPLE_RATE = 48_000;
/** 1 回に送る長さ（ミリ秒）と、標本の数。 */
export const FRAME = 40;
export const FRAME_SIZE = (SAMPLE_RATE * FRAME) / 1000;

export type ToWorker =
  | { type: "start"; privateKey: CryptoKey; publicKey: Bytes; roomId: string }
  | { type: "peer"; nodeId: string; publicKey: Bytes }
  | { type: "gone"; nodeId: string }
  | { type: "link"; nodeId: string; channel: RTCDataChannel }
  | { type: "unlink"; nodeId: string }
  /** 話してよい人と、受け取ったものを次へ渡すか。peers は、渡す相手。 */
  | { type: "role"; speakers: string[]; forward: boolean; peers: string[] }
  /** この人の声を復号して、port に渡す。 */
  | { type: "listen"; nodeId: string; port: MessagePort }
  | { type: "unlisten"; nodeId: string }
  /** port から届く音を送る。 */
  | { type: "talk"; port: MessagePort }
  | { type: "hush" };

export type FromWorker = { type: "violation"; nodeId: string };

export class RelayVoice {
  readonly #worker: Worker;
  readonly #me: string;
  readonly #voices = new Map<string, MediaStreamAudioDestinationNode>();
  #context: AudioContext | undefined;
  #ready: Promise<void> | undefined;
  #track: MediaStreamTrack | null = null;
  #microphone: { source: MediaStreamAudioSourceNode; capture: AudioWorkletNode } | undefined;

  /** 声を符号化し、復号できるブラウザか。できなくても、次へ渡すことはできる。 */
  static readonly supported = typeof AudioEncoder === "function" && typeof AudioDecoder === "function";

  constructor(me: Identity, roomId: string, onViolation: (nodeId: string) => void) {
    this.#me = me.nodeId;
    this.#worker = new Worker(new URL("./voice-worker.ts", import.meta.url), { type: "module" });
    this.#worker.onmessage = ({ data }: { data: FromWorker }) => onViolation(data.nodeId);
    this.#worker.onerror = (event) => console.error("vein: 音声の処理を始められない", event.message);
    this.#post({ type: "start", privateKey: me.privateKey, publicKey: me.publicKey, roomId });
  }

  addPeer({ nodeId, publicKey }: Peer): void {
    this.#post({ type: "peer", nodeId, publicKey });
  }

  removePeer(nodeId: string): void {
    this.#post({ type: "gone", nodeId });
  }

  /** channel は、作ってすぐに渡さなければ、Worker に移せない。 */
  linkOpened(nodeId: string, channel: RTCDataChannel): void {
    try {
      this.#post({ type: "link", nodeId, channel }, [channel]);
    } catch {
      channel.close(); // 移せないブラウザ。文字などは、ほかの通り道で届く。
    }
  }

  linkLost(nodeId: string): void {
    this.#post({ type: "unlink", nodeId });
  }

  setRole(speakers: string[], forward: boolean, peers: string[]): void {
    this.#post({ type: "role", speakers, forward, peers });
    if (!RelayVoice.supported) return;
    for (const nodeId of this.#voices.keys()) if (!speakers.includes(nodeId)) this.#unlisten(nodeId);
    for (const nodeId of speakers) if (nodeId !== this.#me && !this.#voices.has(nodeId)) this.#listen(nodeId);
  }

  stream(nodeId: string): MediaStream | undefined {
    return this.#voices.get(nodeId)?.stream;
  }

  /** この音声を送る。null なら止める。 */
  talk(track: MediaStreamTrack | null): void {
    if (track === this.#track) return;
    this.#track = track;
    this.#post({ type: "hush" });
    this.#microphone?.source.disconnect();
    this.#microphone?.capture.disconnect();
    this.#microphone = undefined;
    if (!track) return;
    this.#whenReady((context) => {
      if (this.#track !== track) return;
      const { port1, port2 } = new MessageChannel();
      const source = context.createMediaStreamSource(new MediaStream([track]));
      const capture = node(context, "vein-capture", port1, { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
      source.connect(capture);
      this.#microphone = { source, capture };
      this.#post({ type: "talk", port: port2 }, [port2]);
    });
  }

  close(): void {
    this.#track = null;
    this.#worker.terminate();
    for (const event of GESTURES) document.removeEventListener(event, this.#resume);
    void this.#context?.close();
  }

  #listen(nodeId: string): void {
    const voice = this.#open().createMediaStreamDestination();
    this.#voices.set(nodeId, voice);
    this.#whenReady((context) => {
      if (this.#voices.get(nodeId) !== voice) return;
      const { port1, port2 } = new MessageChannel();
      node(context, "vein-player", port1, { numberOfInputs: 0, outputChannelCount: [1] }).connect(voice);
      this.#post({ type: "listen", nodeId, port: port2 }, [port2]);
    });
  }

  #unlisten(nodeId: string): void {
    for (const track of this.#voices.get(nodeId)!.stream.getTracks()) track.stop();
    this.#voices.delete(nodeId);
    this.#post({ type: "unlisten", nodeId });
  }

  #whenReady(task: (context: AudioContext) => void): void {
    const context = this.#open();
    this.#ready!
      .then(() => {
        if (context.state !== "closed") task(context);
      })
      .catch((error) => console.error("vein: 音声の処理を始められない", error));
  }

  #open(): AudioContext {
    if (!this.#context) {
      this.#context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "interactive" });
      this.#ready = this.#context.audioWorklet.addModule(new URL("./voice-worklet.ts", import.meta.url));
      // ブラウザは、利用者が画面に触れるまで音を出させないことがある。iPhone では、電話などの後にも止まる。
      for (const event of GESTURES) document.addEventListener(event, this.#resume);
    }
    this.#resume();
    return this.#context;
  }

  readonly #resume = (): void => {
    if (this.#context && this.#context.state !== "running") this.#context.resume().catch(() => {});
  };

  #post(message: ToWorker, transfer: Transferable[] = []): void {
    this.#worker.postMessage(message, transfer);
  }
}

const GESTURES = ["click", "touchend", "keydown"] as const;

function node(context: AudioContext, name: string, port: MessagePort, options: AudioWorkletNodeOptions): AudioWorkletNode {
  // processorOptions の中の port は移せないので、作った後に渡す。
  const created = new AudioWorkletNode(context, name, { ...options, processorOptions: { size: FRAME_SIZE } });
  created.port.postMessage(port, [port]);
  return created;
}
