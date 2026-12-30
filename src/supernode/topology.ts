// 誰と誰が繋がるかの割り当て。設計は docs/DESIGN.md の 7.2。
//
// 次へ渡す人を 1 つの輪に並べ、隣同士を必ず繋ぐ。輪は、どの 1 人が抜けても 1 本の線として残るので、分断されない。
// さらに、輪の上で離れた人とも無作為に繋ぎ、届くまでの段数を減らす。次へ渡さない人は、渡す人 2 人にぶら下げる。

import type { Assignment } from "../protocol/messages.ts";

/** 渡す人同士の接続の数。少ない人から、TARGET まで足す。 */
const TARGET = 5;
const MAX_LINKS = 6;
const LEAF_LINKS = 2;
/** 渡す人 1 人が受け持つ、渡さない人の数。 */
const MAX_LEAVES = 4;
/** 輪になる最小の人数。 */
const MIN_RING = 3;

export class Topology {
  /** 全員が直接繋がる最大の人数。境目で何度も切り替わらないよう、戻すのは 2 人少なくなってから。 */
  readonly #directMembers: number;
  readonly #random: () => number;
  /** 参加者と、次へ渡せるか。 */
  readonly #members = new Map<string, boolean>();
  #all = true;
  #ring: string[] = [];
  #links = new Map<string, Set<string>>();

  constructor(directMembers: number, random: () => number = Math.random) {
    this.#directMembers = directMembers;
    this.#random = random;
  }

  /** 加えても、全員に受け取り元を 2 つ用意できるか。 */
  canAdd(canForward: boolean): boolean {
    if (this.#members.size < this.#directMembers) return true;
    const forwarders = [...this.#members.values(), canForward].filter(Boolean).length;
    const leaves = this.#members.size + 1 - forwarders;
    return forwarders >= MIN_RING && leaves * LEAF_LINKS <= forwarders * MAX_LEAVES;
  }

  /** 割り当ての変わった人を返す。 */
  set(nodeId: string, canForward: boolean): Set<string> {
    if (this.#members.get(nodeId) === canForward) return new Set();
    this.#members.set(nodeId, canForward);
    return this.#update();
  }

  remove(nodeId: string): Set<string> {
    this.#members.delete(nodeId);
    return this.#update();
  }

  /** 全員が直接繋がっているか。 */
  get direct(): boolean {
    return this.#all;
  }

  get(nodeId: string): Assignment {
    if (this.#all) return { all: true, peers: [], forward: false };
    return { all: false, peers: [...(this.#links.get(nodeId) ?? [])], forward: this.#ring.includes(nodeId) };
  }

  #update(): Set<string> {
    const before = new Map([...this.#members.keys()].map((id) => [id, JSON.stringify(this.get(id))]));
    const count = this.#members.size;
    if (count > this.#directMembers) this.#all = false;
    else if (count <= Math.max(1, this.#directMembers - 2)) this.#all = true;
    if (this.#all) {
      this.#ring = [];
      this.#links.clear();
    } else this.#assign();
    return new Set([...before].filter(([id, text]) => JSON.stringify(this.get(id)) !== text).map(([id]) => id));
  }

  /** 今の接続をなるべく残して、割り当て直す。 */
  #assign(): void {
    const everyone = [...this.#members.keys()];
    const willing = everyone.filter((id) => this.#members.get(id));
    // 渡せる人が抜けて足りなくなったら、分断するよりは、全員に渡してもらう。
    const core = new Set(willing.length >= MIN_RING ? willing : everyone);
    this.#ring = this.#ring.filter((id) => core.has(id));
    for (const id of core) {
      if (!this.#ring.includes(id)) this.#ring.splice(Math.floor(this.#random() * (this.#ring.length + 1)), 0, id);
    }

    const old = this.#links;
    const links = new Map(everyone.map((id) => [id, new Set<string>()]));
    const size = (id: string) => links.get(id)!.size;
    const connect = (a: string, b: string) => void (links.get(a)!.add(b), links.get(b)!.add(a));
    this.#ring.forEach((id, i) => {
      const next = this.#ring[(i + 1) % this.#ring.length]!;
      if (next !== id) connect(id, next);
    });
    for (const a of core) {
      for (const b of old.get(a) ?? []) if (core.has(b) && size(a) < MAX_LINKS && size(b) < MAX_LINKS) connect(a, b);
    }
    for (const a of this.#shuffle(core)) {
      const others = this.#shuffle(core).filter((b) => b !== a && !links.get(a)!.has(b) && size(b) < MAX_LINKS);
      others.sort((x, y) => size(x) - size(y));
      while (size(a) < TARGET && others.length > 0) connect(a, others.shift()!);
    }

    const leaves = new Map([...core].map((id) => [id, 0]));
    const attach = (leaf: string, to: string) => {
      connect(leaf, to);
      leaves.set(to, leaves.get(to)! + 1);
    };
    const outside = everyone.filter((id) => !core.has(id));
    for (const leaf of outside) {
      for (const to of old.get(leaf) ?? []) {
        if (size(leaf) < LEAF_LINKS && (leaves.get(to) ?? MAX_LEAVES) < MAX_LEAVES) attach(leaf, to);
      }
    }
    for (const leaf of outside) {
      while (size(leaf) < LEAF_LINKS) {
        const free = this.#shuffle(core).filter((id) => !links.get(leaf)!.has(id));
        attach(leaf, free.reduce((a, b) => (leaves.get(b)! < leaves.get(a)! ? b : a)));
      }
    }
    this.#links = links;
  }

  #shuffle(ids: Iterable<string>): string[] {
    const list = [...ids];
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(this.#random() * (i + 1));
      [list[i], list[j]] = [list[j]!, list[i]!];
    }
    return list;
  }
}
