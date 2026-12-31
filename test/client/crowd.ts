// スーパーノードの割り当てどおりに繋ぐ、仮想の回線のルーム。

import assert from "node:assert/strict";
import { Topology } from "../../src/supernode/topology.ts";
import { Net, text } from "./net.ts";
import type { Node } from "./net.ts";

/** 接続には 300 ミリ秒かかり、要らなくなった接続は、割り当てが変わって 3 秒後に切る。 */
export class Crowd {
  readonly net: Net;
  readonly topology: Topology;
  readonly phones = new Set<Node>();
  /** ルームに入って出た人も含めた、送ったもの。 */
  readonly sent = new Map<Node, { body: string; at: number }[]>();
  readonly joinedAt = new Map<Node, number>();

  constructor(seed: number) {
    this.net = new Net(seed);
    this.net.relayToAll = false;
    this.topology = new Topology(10, this.net.random);
    this.#heal();
  }

  /** src/client/mesh.ts と同じく、受け取り元が 1 つ以下になったら、誰かと繋ぐ。 */
  #heal(): void {
    const { net } = this;
    for (const n of net.nodes) {
      if (net.nodes.length < 3 || net.neighbors(n).length >= 2) continue;
      const others = net.nodes.filter((o) => o !== n && !net.linked(n, o));
      const other = others[Math.floor(net.random() * others.length)];
      if (other) net.after(300, () => net.link(n, other));
    }
    net.after(5000, () => this.#heal());
  }

  async enter(phone = false): Promise<Node> {
    const node = await this.net.join();
    if (phone) this.phones.add(node);
    this.joinedAt.set(node, this.net.now);
    this.sent.set(node, []);
    this.topology.set(node.id, !phone);
    this.#rewire();
    return node;
  }

  leave(node: Node): void {
    this.net.leave(node);
    this.topology.remove(node.id);
    this.#rewire();
  }

  /** 何も言わずに止まる。スーパーノードは 60 秒後に気付く。 */
  crash(node: Node): void {
    for (const other of this.net.neighbors(node)) this.net.cut(node, other);
    node.gone = true;
    this.net.nodes.splice(this.net.nodes.indexOf(node), 1);
    this.net.after(60_000, () => {
      for (const other of this.net.nodes) other.delivery.removeMember(node.id);
      this.topology.remove(node.id);
      this.#rewire();
    });
  }

  async say(node: Node): Promise<void> {
    const list = this.sent.get(node)!;
    list.push({ body: `${list.length}`, at: this.net.now });
    await node.delivery.send(text(list.at(-1)!.body));
  }

  wants(a: Node, b: Node): boolean {
    const { all, peers } = this.topology.get(a.id);
    return all || peers.includes(b.id);
  }

  #rewire(): void {
    const { net } = this;
    for (const n of net.nodes) {
      const { forward, peers } = this.topology.get(n.id);
      n.delivery.relay = forward;
      n.delivery.relayPeers = peers;
    }
    net.after(300, () => {
      for (const a of net.nodes) for (const b of net.nodes) if (a.id < b.id && this.wants(a, b)) net.link(a, b);
    });
    net.after(3000, () => {
      if (net.dials) return; // 近くの人との接続を残す。
      for (const a of net.nodes) for (const b of net.neighbors(a)) if (!this.wants(a, b)) net.cut(a, b);
    });
  }

  /** 残った全員に、その人が入った後の分が、欠けず、重ならず、順番どおりに届いたか。 */
  verify(): void {
    for (const a of this.net.nodes) {
      assert.deepEqual(a.accused, []);
      assert.deepEqual(a.gaps, []);
      for (const b of this.net.nodes) {
        if (a === b) continue;
        const got = a.messages.filter((m) => m.from === b.id).map((m) => m.body);
        // 続けて人が入ると、入ったばかりの隣から古い始点を引き継ぎ、少し前の分から届く（DESIGN.md の 7.4）。途中が欠けてはいけない。
        const all = this.sent.get(b)!;
        const first = all.findIndex((s) => s.body === got[0]);
        const joined = this.joinedAt.get(a)!;
        const expected = all.filter((s, i) => s.at > joined || (s.at > joined - 10_000 && first >= 0 && i >= first));
        assert.deepEqual(got, expected.map((s) => s.body));
      }
    }
  }
}
