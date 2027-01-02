import assert from "node:assert/strict";
import { test } from "node:test";
import { Parts } from "../../apps/world/draw.ts";
import { Flock, RAIL, SHOW_EVERY, SHOW_LONG, showLevel } from "../../apps/world/life-town.ts";
import type { Scene } from "../../apps/world/life.ts";
import { gap } from "../../apps/world/land.ts";
import type { Thing } from "../../apps/world/land.ts";
import { BUILD, landOf } from "../../apps/world/lands.ts";

const scene = (time: number, people: Scene["people"] = []): Scene => ({ now: new Date(0), time, people, eye: [0, 2, 12] });
/** 描いた形を、数の並びにする。 */
const drawn = (parts: Parts) => [...parts.data].map(([shape, { numbers, count }]) => [shape, count, [...numbers.subarray(0, count * 20)]]);
/** 2027 年ごろの、共通の時刻（秒）。 */
const NOW = 1.8e9;
const ids = Object.keys(BUILD) as (keyof typeof BUILD)[];

test("同じ時刻なら、どの端末でも動くものが同じ所に見える", () => {
  for (const id of ids) {
    const [mine, theirs] = [BUILD[id](), BUILD[id]()];
    for (const time of [0, 1, NOW + 7.3, NOW + 41.9, NOW + 605]) {
      const [a, b] = [new Parts(), new Parts()];
      mine.moving!(a, scene(time));
      theirs.moving!(b, scene(time));
      assert.deepEqual(drawn(a), drawn(b), `${id} ${time}`);
      assert.ok(drawn(a).every(([, , numbers]) => (numbers as number[]).every(Number.isFinite)), `${id} ${time}`);
      assert.deepEqual(mine.things?.(time), theirs.things?.(time));
    }
  }
});

test("動くものは急に飛ばず、建物や木を通り抜けず、始めに立つ所にも来ない", () => {
  for (const id of ids) {
    const land = landOf(id);
    let before: Thing[] | undefined;
    for (let time = NOW; time < NOW + 420; time += 0.1) {
      const things = land.things?.(time) ?? [];
      things.forEach((thing, i) => {
        const was = before?.[i];
        if (was) assert.ok(Math.hypot(thing.x - was.x, thing.z - was.z) < 1, `${id} ${time} に飛んだ`);
        if (thing.size === 0) return;
        assert.ok(Math.hypot(thing.x, thing.z) > 15, `${id} ${time} に広場へ来た`);
        for (const solid of land.solids) {
          if (!solid.hill) assert.ok(gap(solid, thing.x, thing.z) > thing.size - 0.35, `${id} ${time} に ${solid.x},${solid.z} とぶつかる`);
        }
      });
      before = things;
    }
  }
});

test("汽車は、線路の上を一周して、駅に止まる", () => {
  const head = (time: number) => landOf("town").things!(time)[0]!;
  assert.deepEqual(head(70), head(75));
  assert.notDeepEqual(head(95), head(96));
  for (let time = 0; time < 70; time += 0.5) assert.ok(Math.abs(Math.hypot(head(time).x, head(time).z) - RAIL) < 1e-9);
});

test("汽車の前に立っていると押しのけられ、離れていれば動かされない", () => {
  const land = landOf("town");
  const { x, z } = land.things!(40)[0]!;
  const pushed = land.shove(x + 0.2, 0, z, 40);
  assert.ok(Math.hypot(pushed.x - x, pushed.z - z) > 1.15);
  assert.deepEqual(land.shove(x, 3, z, 40), { x, z }); // 跳び越えている。
  assert.deepEqual(land.shove(0, 0, 7, 40), { x: 0, z: 7 });
});

test("小鳥は、人が近づくと飛び立ち、離れてしばらくすると戻る", () => {
  const flock = new Flock(0, 0, 3);
  let time = NOW;
  const wait = (seconds: number, people: Scene["people"]) => {
    for (const end = time + seconds; time < end; time += 0.05) flock.draw(new Parts(), scene(time, people));
  };
  wait(3, [[8, 0, 0]]);
  assert.equal(flock.lift, 0);
  wait(2, [[2, 0, 0]]);
  assert.equal(flock.lift, 1);
  wait(4, [[8, 0, 0]]);
  assert.equal(flock.lift, 1);
  wait(6, [[8, 0, 0]]);
  assert.equal(flock.lift, 0);
});

test("噴水のショーは、毎時 0 分から 10 分ごとに始まって終わる", () => {
  const hour = Math.floor(NOW / 3600) * 3600;
  for (const start of [hour, hour + SHOW_EVERY]) {
    assert.equal(showLevel(start), 0);
    assert.equal(showLevel(start + SHOW_LONG / 2), 1);
    assert.equal(showLevel(start + SHOW_LONG + 1), 0);
    assert.equal(showLevel(start - 1), 0);
  }
});
