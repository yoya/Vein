import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { RADIUS } from "../../apps/world/land.ts";
import type { Land } from "../../apps/world/land.ts";
import { isChoice, isNewer, onLand, startLand } from "../../apps/common/land.ts";
import type { Choice } from "../../apps/common/land.ts";
import { BUILD, landOf } from "../../apps/world/lands.ts";

const each = (check: (land: Land, id: string) => void) => {
  for (const id of Object.keys(BUILD)) check(landOf(id), id);
};

test("どの地形も、始めに立つ所と、その後ろのカメラの周りが空いている", () => {
  each((land, id) => {
    for (let angle = 0; angle < Math.PI * 2; angle += 0.02) {
      const [x, z] = [Math.sin(angle), Math.cos(angle)];
      assert.equal(land.floorAt(x * 7, 0, z * 7), 0, id);
      const at = land.pushOut(x * 7, 0, z * 7);
      assert.ok(Math.hypot(at.x - x * 7, at.z - z * 7) < 1e-9, `${id} ${angle}`);
      for (let far = 1; far <= 7; far += 0.3) {
        const r = 7 + Math.cos(0.35) * far;
        assert.ok(!land.isInside(x * r, 1.3 + Math.sin(0.35) * far, z * r), `${id}: ${angle} の ${far} m 後ろ`);
      }
    }
  });
});

test("どの地形も、毎回同じ形になり、乗れる高さは位置の検査の範囲に収まる", () => {
  each((land, id) => {
    assert.deepEqual(BUILD[id as keyof typeof BUILD]().plan, land.plan);
    for (const { shape, at, size } of land.plan) assert.ok([...at, ...size].every(Number.isFinite), `${id} ${shape}`);
    for (const { top } of land.solids) assert.ok(top + 7 ** 2 / (2 * land.gravity) < 30, `${id} ${top}`);
  });
});

/** 始めの所から目的地まで、まっすぐ歩き続けたときの、着いた高さ。 */
function climb(land: Land, x: number, z: number): number {
  let [px, py, pz] = [0, 0, Math.sign(z) * 7];
  for (let i = 0; i < 3000 && Math.hypot(x - px, z - pz) > 0.3; i++) {
    const far = Math.hypot(x - px, z - pz);
    ({ x: px, z: pz } = land.pushOut(px + ((x - px) / far) * 0.08, py, pz + ((z - pz) / far) * 0.08));
    const floor = land.floorAt(px, py, pz);
    py = floor > py ? Math.min(floor, py + 4 / 60) : floor;
  }
  return py;
}
test("雪山の頂上とピラミッドの頂上まで、跳ばずに登れる", () => {
  assert.ok(climb(landOf("snow"), 1, -37) > 13);
  assert.ok(climb(landOf("desert"), 0, -36) > 8.5);
});

test("どの地形も、歩ける範囲の外へは出られない", () => {
  each((land) => {
    const { x, z } = land.pushOut(200, 0, 100);
    assert.ok(Math.hypot(x, z) <= RADIUS + 1e-9);
  });
});

test("同時に作った人がいても、届く順番によらず全員で同じ地形になり、知らない地形なら街を見せる", () => {
  const all: Choice[] = [{ land: "forest", n: 1 }, { land: "moon", n: 1 }, { land: "desert", n: 1 }];
  const end = (order: number[]) => order.reduce<Choice>((now, i) => (isNewer(all[i]!, now) ? all[i]! : now), { land: "town", n: 0 }).land;
  for (const order of [[0, 1, 2], [2, 1, 0], [1, 0, 2], [2, 0, 1, 0]]) assert.equal(end(order), "moon");
  assert.equal(landOf("underwater"), landOf("town"));
  assert.equal(landOf("constructor"), landOf("town"));
});

test("おかしな地形の選択は受け取らない", () => {
  assert.ok(isChoice({ land: "forest", n: 1 }));
  for (const bad of [null, {}, { land: "forest" }, { land: "", n: 1 }, { land: "a".repeat(21), n: 1 }, { land: "forest", n: 0 }, { land: "forest", n: 1.5 }, { land: "forest", n: 1e10 }]) {
    assert.ok(!isChoice(bad), JSON.stringify(bad));
  }
});

test("地形は、決まってから少したつと、もう変わらない", () => {
  mock.timers.enable({ apis: ["Date"] });
  const listeners: Record<string, (event: any) => void> = {};
  const sent: unknown[] = [];
  const kept: string[] = [];
  let shown = "";
  const room = { isFirst: true, nodeId: "b", members: [], on: (name: string, f: any) => (listeners[name] = f), send: async (_: string, data: unknown) => void sent.push(data) };
  onLand((land) => (shown = land));
  const decide = startLand(room as any, "forest", (land) => kept.push(land));
  assert.deepEqual([shown, kept, sent], ["forest", ["forest"], [{ land: "forest", n: 1 }]]);
  const hear = (land: string, n: number) => listeners.message!({ type: "org.example.world.land", data: { land, n } });
  decide("town");
  assert.equal(shown, "forest");
  hear("moon", 1); // 同時に作った人。
  assert.equal(shown, "moon");
  mock.timers.tick(10_001);
  hear("town", 2);
  hear("zoo", 1);
  assert.equal(shown, "moon");
  mock.timers.reset();
});
