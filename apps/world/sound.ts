// 音を、鳴っている方向と距離から聞こえるようにする。近くの人の声と、ミュージックボックスに使う。

import type { Room } from "../../src/client/index.ts";
import { isMine } from "../common/people.ts";
import { SOUNDS, isQuiet, outer } from "../common/ui.ts";

/** 声が届く距離。 */
export const HEARING = 20;

/** 聞く人の場所と、カメラの向き。 */
export interface Ear {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

interface Voice {
  source: MediaStreamAudioSourceNode;
  panner: PannerNode;
  meter: AnalyserNode;
  element: HTMLAudioElement;
}

export class Sound {
  readonly #audio = new AudioContext();
  /** 人の声をまとめて出す所。 */
  readonly #speaker = new GainNode(this.#audio);
  readonly #ear: () => Ear;
  readonly #voices = new Map<string, Voice>();
  readonly #wave = new Float32Array(512);

  constructor(room: Room, ear: () => Ear) {
    this.#ear = ear;
    this.#speaker.connect(this.#audio.destination);
    const setQuiet = () => (this.#speaker.gain.value = isQuiet("voice") ? 0 : 1);
    setQuiet();
    outer().addEventListener(SOUNDS, setQuiet);
    // ブラウザは、利用者が触れるまで音を出させない。iPhone では、電話などの後にも止まる。
    for (const event of ["click", "touchend", "keydown"]) document.addEventListener(event, () => this.#audio.resume().catch(() => {}));
    // 自分の別の画面や端末から話した声は、返さない。
    room.on("audio", ({ from, stream }) => isMine(room, from) || this.#hear(from.nodeId, stream));
    room.on("speakers", (speakers) => {
      for (const nodeId of this.#voices.keys()) if (!speakers.some((s) => s.nodeId === nodeId)) this.#hush(nodeId);
    });
  }

  /** 曲などを、置いた所から鳴らす。full までは小さくならず、limit で聞こえなくなる。 */
  place(element: HTMLAudioElement, full: number, limit: number): PannerNode {
    const panner = this.#openPanner(full, limit, this.#audio.destination);
    this.#audio.createMediaElementSource(element).connect(panner);
    return panner;
  }

  /** 音の出る所を、自分から見た向きに置く。 */
  aim({ positionX, positionY, positionZ }: PannerNode, { x, y, z }: { x: number; y: number; z: number }): void {
    const ear = this.#ear();
    const [dx, dz] = [x - ear.x, z - ear.z];
    const [c, s] = [Math.cos(ear.yaw), Math.sin(ear.yaw)];
    for (const [param, value] of [[positionX, dx * c - dz * s], [positionY, y - ear.y], [positionZ, dx * s + dz * c]] as const) {
      param.setTargetAtTime(value, this.#audio.currentTime, 0.05); // 急に動かすと、雑音になる。
    }
  }

  /** 声を、話す人のいる所から聞こえるようにし、大きさ（0〜1）を返す。話していなければ undefined。呼ばれない人（別のアプリから話す人）の声は、すぐ前から聞こえる。 */
  aimVoice(nodeId: string, at: { x: number; y: number; z: number }): number | undefined {
    const voice = this.#voices.get(nodeId);
    if (!voice) return undefined;
    this.aim(voice.panner, at);
    voice.meter.getFloatTimeDomainData(this.#wave);
    return Math.min(1, Math.sqrt(this.#wave.reduce((sum, v) => sum + v * v, 0) / this.#wave.length) * 8);
  }

  /** 聞く側を原点に固定し、相手を自分から見た位置に置く。AudioListener の位置は、使えないブラウザがあるため。 */
  #openPanner(refDistance: number, maxDistance: number, to: AudioNode): PannerNode {
    const panner = new PannerNode(this.#audio, { panningModel: "HRTF", distanceModel: "linear", refDistance, maxDistance, positionZ: -1 });
    panner.connect(to);
    return panner;
  }

  #hear(nodeId: string, stream: MediaStream): void {
    this.#hush(nodeId);
    const panner = this.#openPanner(2, HEARING, this.#speaker);
    const meter = new AnalyserNode(this.#audio, { fftSize: this.#wave.length });
    const source = this.#audio.createMediaStreamSource(stream);
    source.connect(panner);
    source.connect(meter);
    // Chrome は、audio 要素にも繋がないと、相手の音声を AudioContext に流さない。
    this.#voices.set(nodeId, { source, panner, meter, element: Object.assign(new Audio(), { srcObject: stream, muted: true }) });
  }

  #hush(nodeId: string): void {
    const voice = this.#voices.get(nodeId);
    voice?.source.disconnect();
    voice?.panner.disconnect();
    this.#voices.delete(nodeId);
  }
}
