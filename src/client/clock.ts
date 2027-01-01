// スーパーノードの時計に合わせた、ルームで共通の時刻。設計は docs/DESIGN.md の 7.9。
// 端末の時計はずれていることがあるので、往復の時間を測って、相手の時刻を見積もる。

const SAMPLES = 5;
const REFRESH = 5 * 60 * 1000;

export class SharedClock {
  readonly #ask: () => void;
  readonly #local: () => number;
  /** 共通の時刻から、端末の中の時刻を引いたもの。 */
  #offset: number | undefined;
  #best = { rtt: Infinity, offset: 0 };
  #left = 0;
  #askedAt: number | undefined;
  #doneAt = 0;

  /** ask は、時刻を尋ねる。local は、利用者が時計を直しても跳ばない時刻。 */
  constructor(ask: () => void, local: () => number = () => performance.now()) {
    this.#ask = ask;
    this.#local = local;
  }

  /** 共通の時刻（ミリ秒）。スーパーノードが古くて分からなければ、端末の時計。 */
  now(): number {
    return this.#offset === undefined ? Date.now() : this.#local() + this.#offset;
  }

  /** 入ったか、戻ったとき。remote は、スーパーノードが知らせた時刻。古い版では undefined で、尋ねると切られる。 */
  start(remote: number | undefined): void {
    this.#askedAt = undefined;
    this.#left = 0;
    if (remote === undefined) return;
    this.#offset ??= remote - this.#local();
    this.#measure();
  }

  /** ときどき呼ぶ。端末の時計の進み方の違いを直す。 */
  tick(): void {
    if (this.#offset !== undefined && this.#left === 0 && this.#local() - this.#doneAt > REFRESH) this.#measure();
  }

  /** 返事が届いた。at は、届いた瞬間の端末の中の時刻。 */
  receive(remote: number, at: number): void {
    if (this.#askedAt === undefined) return;
    const rtt = at - this.#askedAt;
    this.#askedAt = undefined;
    // 往復が短いほど、見積もりの誤差も小さい。
    if (rtt < this.#best.rtt) this.#best = { rtt, offset: remote + rtt / 2 - at };
    if (--this.#left > 0) return this.#next();
    this.#offset = this.#best.offset;
    this.#doneAt = at;
  }

  #measure(): void {
    this.#best = { rtt: Infinity, offset: 0 };
    this.#left = SAMPLES;
    this.#next();
  }

  #next(): void {
    this.#askedAt = this.#local();
    this.#ask();
  }
}
