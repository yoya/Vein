import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Topology } from "../../src/supernode/topology.ts";
import { random } from "../client/net.ts";

/** 渡す人だけを通って、全員に届くか。without は抜けた人。 */
function reaches(topology: Topology, ids: string[], without?: string): boolean {
  const alive = ids.filter((id) => id !== without);
  const seen = new Set([alive[0]!]);
  for (const id of seen) {
    if (id !== alive[0] && !topology.get(id).forward) continue;
    for (const peer of topology.get(id).peers) if (peer !== without) seen.add(peer);
  }
  return seen.size === alive.length;
}

function verify(topology: Topology, ids: string[]): void {
  for (const id of ids) {
    const { all, peers, forward } = topology.get(id);
    assert.equal(all, false);
    assert.equal(new Set(peers).size, peers.length);
    assert.ok(!peers.includes(id));
    for (const peer of peers) assert.ok(topology.get(peer).peers.includes(id), "片方だけの割り当て");
    if (!forward) assert.equal(peers.length, 2);
    else assert.ok(peers.length >= Math.min(4, ids.length - 1) && peers.length <= 6 + 4, `${peers.length} 人`);
  }
  assert.ok(reaches(topology, ids));
  for (const id of ids) assert.ok(reaches(topology, ids, id), "1 人が抜けると分断される");
}

test("11 人で切り替わり、8 人で戻る", () => {
  const topology = new Topology(10, random(1));
  const ids = Array.from({ length: 11 }, (_, i) => `n${i}`);
  for (const id of ids.slice(0, 10)) assert.equal(topology.set(id, true).size, 0);
  assert.equal(topology.set(ids[10]!, true).size, 11, "全員に知らせる");
  verify(topology, ids);
  topology.remove(ids[0]!);
  topology.remove(ids[1]!);
  assert.equal(topology.get(ids[2]!).all, false, "9 人ではまだ戻さない");
  assert.equal(topology.remove(ids[2]!).size, 8);
  assert.equal(topology.get(ids[3]!).all, true);
});

test("転送役や接続先の並びが変わった人だけに割り当てを知らせる", () => {
  const topology = new Topology(4, random(7));
  const ids = Array.from({ length: 12 }, (_, i) => `n${i}`);
  for (const id of ids) topology.set(id, true);
  for (const willing of [false, true]) {
    for (const id of ids) {
      const before = ids.map((member) => topology.get(member));
      const changed = topology.set(id, willing);
      const expected = ids.filter((member, i) => !isDeepStrictEqual(before[i], topology.get(member)));
      assert.deepEqual(changed, new Set(expected));
    }
  }
});

test("出入りを繰り返しても、どの 1 人が抜けても分断されず、割り当ての変わる人は少ない", () => {
  for (const seed of [1, 2, 3]) {
    const next = random(seed);
    const topology = new Topology(10, next);
    const ids: string[] = [];
    let [changed, count] = [0, 0];
    for (let i = 0; i < 400; i++) {
      if (ids.length < 20 || (ids.length < 100 && next() < 0.55)) {
        const phone = next() < 0.4;
        if (!topology.canAdd(!phone)) continue;
        const id = `n${i}`;
        ids.push(id);
        changed += topology.set(id, !phone).size;
      } else changed += topology.remove(ids.splice(Math.floor(next() * ids.length), 1)[0]!).size;
      count++;
      // 渡す人が抜けて足りなくなった後は、受け持つ人数を超えることがある。
      if (ids.length > 10 && ids.filter((id) => topology.get(id).forward).length >= 3) {
        assert.ok(reaches(topology, ids));
        if (i % 10 === 0) for (const id of ids) assert.ok(reaches(topology, ids, id), "1 人が抜けると分断される");
      }
    }
    assert.ok(changed / count < 12, `1 回の出入りで、平均 ${changed / count} 人の割り当てが変わる`);
  }
});

test("渡さない人が多すぎれば断り、渡す人が抜けて足りなくなったら、全員で渡す", () => {
  const topology = new Topology(10, random(1));
  const phones = Array.from({ length: 10 }, (_, i) => `p${i}`);
  for (const id of phones) topology.set(id, false);
  assert.equal(topology.canAdd(true), false, "渡せる人が 1 人だけ");
  assert.equal(topology.canAdd(false), false);
  const mixed = new Topology(10, random(1));
  for (const id of phones.slice(0, 6)) mixed.set(id, false);
  for (const id of ["a", "b", "c", "d"]) mixed.set(id, true);
  assert.equal(mixed.canAdd(false), true);
  mixed.set("p6", false);
  verify(mixed, [...phones.slice(0, 7), "a", "b", "c", "d"]);
  mixed.set("p7", false);
  assert.equal(mixed.canAdd(false), false, "4 人で 8 人まで");
  mixed.remove("a");
  mixed.remove("b");
  assert.ok(phones.slice(0, 8).every((id) => mixed.get(id).forward));
  verify(mixed, [...phones.slice(0, 8), "c", "d"]);
});

test("100 人でも、ほとんどが 4 段以内、一番遠い人にも 5 段で届く", () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const topology = new Topology(10, random(seed));
    const ids = Array.from({ length: 100 }, (_, i) => `n${i}`);
    for (const id of ids) topology.set(id, true);
    verify(topology, ids);
    const counts: number[] = [];
    for (const from of ids) {
      const hops = new Map([[from, 0]]);
      for (const [id, n] of hops) for (const peer of topology.get(id).peers) if (!hops.has(peer)) hops.set(peer, n + 1);
      for (const n of hops.values()) counts[n] = (counts[n] ?? 0) + 1;
    }
    const pairs = ids.length * (ids.length - 1);
    assert.ok(counts.length - 1 <= 5, `最大 ${counts.length - 1} 段`);
    assert.ok((counts[5] ?? 0) / pairs < 0.05, `5 段が ${((100 * (counts[5] ?? 0)) / pairs).toFixed(1)}%`);
  }
});
