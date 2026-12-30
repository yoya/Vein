// 音の出入り口。AudioWorklet として、音声専用のスレッドで動く。設計は docs/DESIGN.md の 8.2。

export {}; // ほかのファイルの名前と混ざらないよう、モジュールにする。

declare const currentFrame: number;
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: unknown): void;

/** 鳴らすまでに見込む余裕。 */
const MARGIN = 0.005 * sampleRate;
/** 遅れを見積もるために、覚えておく長さ。 */
const WINDOW = 5 * sampleRate;
/** これだけ間が空いたら、話し始めとみなして、遅れを見積もり直す。 */
const PAUSE = 0.5 * sampleRate;

interface Setup {
  processorOptions: { size: number };
}

/** マイクの音を、1 回分ずつ区切って渡す。 */
class Capture extends AudioWorkletProcessor {
  #out: MessagePort | undefined;
  readonly #size: number;
  #pcm: Float32Array<ArrayBuffer>;
  #filled = 0;

  constructor({ processorOptions: { size } }: Setup) {
    super();
    this.port.onmessage = ({ data }) => (this.#out = data);
    this.#size = size;
    this.#pcm = new Float32Array(size);
  }

  process([input]: Float32Array[][]): boolean {
    for (const sample of input?.[0] ?? []) {
      this.#pcm[this.#filled++] = sample;
      if (this.#filled < this.#size) continue;
      this.#out?.postMessage(this.#pcm, [this.#pcm.buffer]);
      this.#pcm = new Float32Array(this.#size);
      this.#filled = 0;
    }
    return true;
  }
}

/** 届く間隔の揺らぎを吸収して鳴らす。最近届いた分の 98% が間に合うところまで、鳴らす時刻を遅らせる。 */
class Player extends AudioWorkletProcessor {
  readonly #size: number;
  readonly #frames = new Map<number, Float32Array>();
  #arrivals: number[] = [];
  #offset: number | undefined;
  #loweredAt = 0;
  #heardAt = 0;
  #stopped = false;

  constructor({ processorOptions: { size } }: Setup) {
    super();
    this.#size = size;
    this.port.onmessage = ({ data: port }: { data: MessagePort }) => {
      port.onmessage = ({ data }) => {
        if (data === "stop") this.#stopped = true;
        else this.#receive(data);
      };
    };
  }

  #receive({ seq, pcm }: { seq: number; pcm: Float32Array }): void {
    if (currentFrame - this.#heardAt > PAUSE) {
      this.#arrivals = [];
      this.#offset = undefined;
      this.#frames.clear();
    }
    this.#heardAt = currentFrame;
    this.#arrivals.push(currentFrame - seq * this.#size);
    if (this.#arrivals.length > WINDOW / this.#size) this.#arrivals.shift();
    const sorted = [...this.#arrivals].sort((a, b) => a - b);
    const want = sorted[Math.floor((sorted.length - 1) * 0.98)]! + MARGIN;
    if (this.#offset === undefined || want > this.#offset) this.#offset = want;
    // 減らすと音が飛ぶので、2 秒に 1 度までにする。
    else if (want < this.#offset - MARGIN && currentFrame > this.#loweredAt + 2 * sampleRate) {
      this.#offset = want;
      this.#loweredAt = currentFrame;
    }
    this.#frames.set(seq, pcm);
  }

  process(_: unknown, [output]: Float32Array[][]): boolean {
    if (this.#offset === undefined) return !this.#stopped;
    const out = output![0]!;
    for (let i = 0; i < out.length; i++) {
      const at = currentFrame + i - this.#offset;
      out[i] = this.#frames.get(Math.floor(at / this.#size))?.[at % this.#size] ?? 0;
    }
    for (const seq of this.#frames.keys()) {
      if ((seq + 1) * this.#size + this.#offset < currentFrame) this.#frames.delete(seq);
    }
    return !this.#stopped;
  }
}

registerProcessor("vein-capture", Capture);
registerProcessor("vein-player", Player);
