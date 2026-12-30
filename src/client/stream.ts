// 1 人の送信者から届くものを、連番の順にそろえる。

const SECOND = 1000;
/** 抜けた分が補われるのを待つ時間。 */
const GAP_WAIT = 10 * SECOND;
/** 始点を、送信者本人から聞けるのを待つ時間。 */
const START_WAIT = 1 * SECOND;
const MAX_PENDING_BYTES = 2 * 1024 * 1024;

interface Item {
  body: Uint8Array;
}

export class Stream<T extends Item> {
  /** ここまでの連番は、渡し終えたか、受け取らないと決めた。始点が決まるまでは undefined。 */
  upTo: number | undefined;
  readonly #pending = new Map<number, T>();
  #pendingBytes = 0;
  #delivered = false;
  #claim: number | undefined;
  #waitingSince: number | undefined;

  /** start は、最初から始点が分かっているときに渡す。resumed なら、前に渡した続きなので、始点を変えない。 */
  constructor(start?: number, resumed = false) {
    this.upTo = start;
    this.#delivered = resumed;
  }

  has(seq: number): boolean {
    return (this.upTo !== undefined && seq <= this.upTo) || this.#pending.has(seq);
  }

  /** 送信者本人が言う始点。まだ何も渡していなければ従う。 */
  anchor(start: number, now: number): T[] {
    if (this.#delivered) return [];
    this.upTo = start;
    for (const seq of this.#pending.keys()) if (seq <= start) this.#take(seq);
    this.#waitingSince = undefined;
    return this.#drain(now);
  }

  /**
   * 送信者以外が言う始点。本人から聞けないときだけ使う。
   * 大きな嘘を信じるとデータを失うので、最小の値を採る。小さな嘘で起きるのは、余計な待ちだけ。
   */
  claim(start: number, now: number): void {
    if (this.upTo !== undefined) return;
    this.#claim = Math.min(this.#claim ?? start, start);
    this.#waitingSince ??= now;
  }

  /** 続けて渡せるものを返す。ためておける量を超えたら null。 */
  push(seq: number, item: T, now: number): T[] | null {
    if (seq !== (this.upTo ?? -1) + 1 && this.#pendingBytes + item.body.length > MAX_PENDING_BYTES) return null;
    this.#pending.set(seq, item);
    this.#pendingBytes += item.body.length;
    return this.#drain(now);
  }

  /** 待つ時間を過ぎていれば先に進める。missed は、補えなかった数。 */
  tick(now: number): { missed: number; ready: T[] } {
    const nothing = { missed: 0, ready: [] };
    if (this.#waitingSince === undefined) return nothing;
    const limit = this.upTo === undefined ? START_WAIT : GAP_WAIT;
    if (this.#waitingSince + limit > now) return nothing;
    const first = Math.min(...this.#pending.keys()) - 1; // 空なら Infinity。
    let missed = 0;
    if (this.upTo === undefined) this.upTo = Math.min(this.#claim ?? Infinity, first);
    else {
      missed = first - this.upTo;
      this.upTo = first;
    }
    this.#waitingSince = undefined;
    return { missed, ready: this.#drain(now) };
  }

  #take(seq: number): T | undefined {
    const item = this.#pending.get(seq);
    if (item) {
      this.#pending.delete(seq);
      this.#pendingBytes -= item.body.length;
    }
    return item;
  }

  #drain(now: number): T[] {
    const ready: T[] = [];
    if (this.upTo !== undefined) {
      for (let item = this.#take(this.upTo + 1); item; item = this.#take(this.upTo + 1)) {
        this.upTo++;
        ready.push(item);
      }
      if (ready.length > 0) {
        this.#delivered = true;
        this.#waitingSince = undefined;
      }
    }
    if (this.#pending.size > 0) this.#waitingSince ??= now;
    else if (this.upTo !== undefined) this.#waitingSince = undefined;
    return ready;
  }
}
