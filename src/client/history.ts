// 後から来た人に渡すための、過去のメッセージ。設計は docs/DESIGN.md の 7.7。
// 署名の付いた封筒のまま持つので、受け取った人は、本人が書いたことを確かめられる。

import type { Bytes } from "../protocol/bytes.ts";
import { toBase64Url } from "../protocol/bytes.ts";
import type { Past, PastWant, Ranges } from "./control.ts";

export const MAX_PAST = 1000;
export const MAX_PAST_AGE = 30 * 24 * 60 * 60 * 1000;
/** 1 人が埋められる量。1 人が送りすぎても、ほかの人の分は残る。 */
const MAX_PER_AUTHOR = MAX_PAST / 2;
/** 1 回に渡す文字数。大きいと、同じ通り道の受信状況の交換を待たせる。 */
const PAGE_SIZE = 40 * 1024;

export interface Author {
  publicKey: Bytes;
  /** 名前などの紹介。 */
  profile: Bytes | undefined;
}

interface Kept {
  author: Author;
  items: Map<number, { bytes: Bytes; at: number }>;
  /** ここまでの連番は、捨てたので、もう受け取らない。 */
  dropped: number;
  /** それより後で、本人が消したもの。もう受け取らず、渡さない。 */
  removed: Set<number>;
}

export class History {
  readonly #kept = new Map<string, Kept>();
  #count = 0;

  author(nodeId: string): Author | undefined {
    return this.#kept.get(nodeId)?.author;
  }

  has(nodeId: string, seq: number): boolean {
    const kept = this.#kept.get(nodeId);
    return kept !== undefined && (seq <= kept.dropped || kept.items.has(seq) || kept.removed.has(seq));
  }

  /** 初めてのものなら true。 */
  add(nodeId: string, publicKey: Bytes, seq: number, bytes: Bytes, at: number): boolean {
    if (this.has(nodeId, seq)) return false;
    let kept = this.#kept.get(nodeId);
    if (!kept) this.#kept.set(nodeId, (kept = { author: { publicKey, profile: undefined }, items: new Map(), dropped: 0, removed: new Set() }));
    kept.items.set(seq, { bytes, at });
    this.#count++;
    if (kept.items.size > MAX_PER_AUTHOR) this.#drop(kept);
    else if (this.#count > MAX_PAST) this.#drop(this.#oldest()!.kept);
    return true;
  }

  /** 本人が消した。まだ受け取っていなくても、これから受け取らない。 */
  remove(nodeId: string, seq: number): void {
    const kept = this.#kept.get(nodeId);
    if (!kept || seq <= kept.dropped) return;
    if (kept.items.delete(seq)) this.#count--;
    kept.removed.add(seq);
  }

  setProfile(nodeId: string, profile: Bytes): void {
    const author = this.author(nodeId);
    if (author) author.profile = profile;
  }

  expire(now: number): void {
    for (let oldest = this.#oldest(); oldest && oldest.at + MAX_PAST_AGE <= now; oldest = this.#oldest()) {
      this.#drop(oldest.kept);
    }
  }

  /** 持っていないものを頼む。いっぱいなら、今あるものより新しいものだけでよい。 */
  want(now: number): PastWant {
    const have: Map<string, Ranges> = new Map();
    for (const [nodeId, { items, dropped, removed }] of this.#kept) {
      const ranges: Ranges = dropped > 0 ? [1, dropped] : [];
      for (const seq of [...items.keys(), ...removed].sort((a, b) => a - b)) {
        if (ranges.length > 0 && seq === ranges.at(-1)! + 1) ranges[ranges.length - 1] = seq;
        else ranges.push(seq, seq);
      }
      have.set(nodeId, ranges);
    }
    const within = this.#count < MAX_PAST ? MAX_PAST_AGE : Math.max(0, now - this.#oldest()!.at);
    return { type: "past-want", have, within };
  }

  /** 頼まれたもののうち、古いものから 1 回分。profile は、今いる人の紹介を返す。 */
  page({ have, within }: PastWant, now: number, profile: (nodeId: string) => Bytes | undefined): Past {
    const missing: { nodeId: string; author: Author; bytes: Bytes; at: number }[] = [];
    for (const [nodeId, { author, items }] of this.#kept) {
      const ranges = have.get(nodeId) ?? [];
      for (const [seq, { bytes, at }] of items) {
        if (at + within > now && !includes(ranges, seq)) missing.push({ nodeId, author, bytes, at });
      }
    }
    missing.sort((a, b) => a.at - b.at);
    const past: Past = { type: "past", authors: new Map(), items: [], more: false };
    let size = 0;
    for (const { nodeId, author, bytes, at } of missing) {
      const item: [string, number] = [toBase64Url(bytes), Math.max(0, Math.round(now - at))];
      const intro = profile(nodeId) ?? author.profile;
      const known = past.authors.has(nodeId);
      const about = { key: toBase64Url(author.publicKey), ...(intro && { profile: toBase64Url(intro) }) };
      size += item[0].length + (known ? 0 : about.key.length + (about.profile?.length ?? 0)) + 50;
      if (size > PAGE_SIZE && past.items.length > 0) {
        past.more = true;
        break;
      }
      if (!known) past.authors.set(nodeId, about);
      past.items.push(item);
    }
    return past;
  }

  #oldest(): { kept: Kept; at: number } | undefined {
    let oldest: { kept: Kept; at: number } | undefined;
    for (const kept of this.#kept.values()) {
      for (const { at } of kept.items.values()) if (!oldest || at < oldest.at) oldest = { kept, at };
    }
    return oldest;
  }

  /** その人の、一番前のものを捨てる。 */
  #drop(kept: Kept): void {
    const seq = Math.min(...kept.items.keys());
    kept.items.delete(seq);
    kept.dropped = Math.max(kept.dropped, seq);
    for (const old of kept.removed) if (old <= kept.dropped) kept.removed.delete(old);
    this.#count--;
  }
}

function includes(ranges: Ranges, seq: number): boolean {
  for (let i = 0; i < ranges.length; i += 2) if (seq >= ranges[i]! && seq <= ranges[i + 1]!) return true;
  return false;
}
