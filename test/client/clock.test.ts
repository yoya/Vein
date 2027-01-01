import assert from "node:assert/strict";
import { test } from "node:test";
import { SharedClock } from "../../src/client/clock.ts";

/** 端末の中の時刻は 0 から、スーパーノードの時刻は 1,000,000 から始まる。 */
function setup() {
  const env = { local: 0, asked: 0 };
  const clock = new SharedClock(() => void env.asked++, () => env.local);
  /** 行きと帰りにかかる時間を決めて、1 回の返事を届ける。 */
  const reply = (there: number, back: number) => {
    const remote = 1_000_000 + env.local + there;
    env.local += there + back;
    clock.receive(remote, env.local);
  };
  const error = () => clock.now() - (1_000_000 + env.local);
  return { env, clock, reply, error };
}

test("共通の時刻は、往復が最も短かった返事から決める", () => {
  const { env, clock, reply, error } = setup();
  clock.start(1_000_000 - 80); // 知らせが届くまでに 80 ミリ秒かかった。
  assert.equal(error(), -80);
  for (const [there, back] of [[200, 10], [20, 22], [10, 300], [90, 90], [400, 5]] as const) reply(there, back);
  assert.equal(env.asked, 5);
  assert.equal(error(), -1);
  reply(0, 0); // 頼んでいない返事。
  assert.equal(error(), -1);
});

test("共通の時刻は 5 分ごとに測り直し、戻ったときも測り直す", () => {
  const { env, clock, reply } = setup();
  clock.start(1_000_000);
  for (let i = 0; i < 5; i++) reply(10, 10);
  clock.tick();
  assert.equal(env.asked, 5);
  env.local += 5 * 60 * 1000 + 1;
  clock.tick();
  clock.tick();
  assert.equal(env.asked, 6);
  clock.start(1_000_000 + env.local); // 測っている途中で切れて、戻った。
  for (let i = 0; i < 5; i++) reply(10, 10);
  assert.equal(env.asked, 11);
});

test("時刻を知らせないスーパーノードには尋ねず、端末の時計を使う", () => {
  const { env, clock } = setup();
  clock.start(undefined);
  clock.tick();
  assert.equal(env.asked, 0);
  assert.ok(Math.abs(clock.now() - Date.now()) < 1000);
});
