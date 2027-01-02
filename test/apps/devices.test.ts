import assert from "node:assert/strict";
import { test } from "node:test";
import { DEVICES, deviceName, loadDevices, myPerson, startDevices, updateDevices } from "../../apps/common/devices.ts";
import type { Room } from "../../src/client/index.ts";
import { isLook } from "../../apps/common/profile.ts";
import { OLD_KEY_LIFE, addDevice, adopt, createMe, createRegistry, idOf, isRegistry, merge, open, removeDevice, resolve, seal } from "../../apps/common/registry.ts";
import type { Me, Registry } from "../../apps/common/registry.ts";

interface Device {
  me: Me;
  registry: Registry;
}

const names = ({ registry }: Device) => resolve(registry).devices.map(({ name }) => name);
const keyOf = ({ registry }: Device) => registry.key?.key;

async function first(name: string): Promise<Device> {
  const me = await createMe();
  return { me, registry: await createRegistry(me, name) };
}

/** giver から、画面の番号を確かめて登録する。 */
async function register(giver: Device, name: string): Promise<Device> {
  const me = await createMe();
  giver.registry = await addDevice(giver.registry, giver.me, me.pub, name);
  const box = await seal(giver.registry, giver.registry.entries.at(-1)!);
  const registry = await adopt((await open(box, me))!, me);
  assert.ok(registry, `${name} を登録できない`);
  return { me, registry };
}

/** from が to のいるルームに入ったとき。全部の端末の分を送り、to は開けるものだけを開く。 */
async function tell(from: Device, to: Device): Promise<void> {
  let opened = 0;
  for (const entry of from.registry.entries) {
    const next = await open(await seal(from.registry, entry), to.me);
    if (!next) continue;
    assert.ok(isRegistry(next));
    opened++;
    to.registry = await merge(to.registry, next, to.me);
  }
  assert.ok(opened <= 1);
}

/** 同じルームに参加したとき。互いに送り、変わったらもう一度送る。 */
async function meet(a: Device, b: Device): Promise<void> {
  for (let i = 0; i < 2; i++) {
    await tell(a, b);
    await tell(b, a);
  }
}

const remove = async (by: Device, target: Device) => void (by.registry = await removeDevice(by.registry, by.me, idOf(target.me)));

test("削除すると鍵が新しくなり、残りの端末だけに伝わる。後から登録した端末からも伝わる", async () => {
  const pc = await first("PC");
  const phone = await register(pc, "電話");
  const tablet = await register(pc, "タブレット");
  await tell(pc, phone);
  const before = keyOf(pc)!;
  assert.ok([phone, tablet].every((d) => keyOf(d) === before));

  await remove(pc, phone);
  assert.notEqual(keyOf(pc), before);
  assert.deepEqual(names(pc), ["PC", "タブレット"]);
  assert.ok(pc.registry.old.some(({ key }) => key === before), "更新前の端末を見つけられない");

  // タブレットは laptop を知らないが、PC の署名をたどって確かめられる。
  const laptop = await register(pc, "ノート");
  await tell(laptop, tablet);
  assert.equal(keyOf(tablet), keyOf(pc));
  assert.deepEqual(names(tablet), ["PC", "タブレット", "ノート"]);

  // 失くした端末には、削除されたことだけが伝わる。後から登録した端末のことも教えない。
  await tell(pc, phone);
  assert.equal(phone.registry.key, null);
  assert.equal(resolve(phone.registry).removedBy.get(idOf(phone.me)), idOf(pc.me));
  assert.ok(!phone.registry.entries.some(({ name }) => name === "ノート"));
});

test("同時に別々の端末を削除しても、どの順に伝わっても同じ名簿と鍵になる", async () => {
  const a = await first("A");
  const b = await register(a, "B");
  const c = await register(b, "C");
  const d = await register(a, "D");
  const e = await register(d, "E");
  const all = [a, b, c, d, e];
  for (let i = 0; i < 2; i++) for (const x of all) for (const y of all) if (x !== y) await meet(x, y);
  await remove(b, c);
  await remove(d, e);
  const start = structuredClone([a, b, d]);
  for (const order of [[[0, 1], [1, 2]], [[2, 1], [1, 0]], [[2, 0], [0, 1]]]) {
    const now = structuredClone(start);
    for (let i = 0; i < 3; i++) for (const [x, y] of order) await meet(now[x!]!, now[y!]!);
    for (const device of now) {
      assert.deepEqual(names(device), ["A", "B", "D"]);
      assert.equal(keyOf(device), keyOf(now[0]!));
      assert.deepEqual(device.registry.key!.without, [c, e].map(({ me }) => idOf(me)).sort());
    }
  }
});

test("互いに削除し合うと、先に登録した端末が残る", async () => {
  const pc = await first("PC");
  const phone = await register(pc, "電話");
  const tablet = await register(pc, "タブレット");
  // PC を削除した後に知った端末は、本物か分からないので認めない。
  const unaware = structuredClone({ phone, tablet });
  await remove(unaware.phone, pc);
  await meet(unaware.phone, unaware.tablet);
  assert.deepEqual([names(unaware.phone), names(unaware.tablet)], [["電話"], ["PC", "電話", "タブレット"]]);

  // 拾った人が、電話から先に PC を削除した。
  await meet(pc, phone);
  await remove(phone, pc);
  await meet(phone, tablet);
  assert.deepEqual(names(tablet), ["電話", "タブレット"]);
  await tell(tablet, pc);
  assert.equal(resolve(pc.registry).removedBy.get(idOf(pc.me)), idOf(phone.me));
  // PC で削除し返す。
  await remove(pc, phone);
  await tell(pc, tablet);
  assert.deepEqual(names(tablet), ["PC", "タブレット"]);
  assert.equal(keyOf(tablet), keyOf(pc));
  const key = keyOf(pc);
  await meet(phone, tablet);
  await meet(tablet, pc);
  assert.deepEqual([names(tablet), names(pc), keyOf(pc)], [["PC", "タブレット"], ["PC", "タブレット"], key]);
});

test("削除された端末は、新しい端末の追加も、ほかの端末の削除も、鍵の差し替えもできない", async () => {
  const pc = await first("PC");
  const phone = await register(pc, "電話");
  const tablet = await register(pc, "タブレット");
  await tell(pc, phone);
  // 失くした電話が、つながらないところで書き換えた記録。
  const fake = await register(phone, "偽の端末");
  await remove(phone, tablet);
  await remove(pc, phone);
  await tell(pc, tablet);
  const now = structuredClone([pc, tablet]);
  for (const bad of [phone, fake]) for (const good of [pc, tablet]) await meet(bad, good);
  for (const [i, good] of [pc, tablet].entries()) {
    assert.deepEqual(names(good), ["PC", "タブレット"]);
    assert.equal(keyOf(good), keyOf(now[i]!));
    assert.equal(good.registry.entries.length, 3, "認めない端末の記録が残った");
  }

  // 削除を知る前の端末に、電話が作った鍵を渡しておいても、削除が伝わると使われなくなる。
  const b = await first("B");
  const lost = await register(b, "失くす端末");
  const other = await register(b, "残す端末");
  lost.registry = { ...lost.registry, key: { ...lost.registry.key!, key: "A".repeat(43), without: [idOf(lost.me)] } };
  await tell(lost, other);
  assert.equal(keyOf(other), keyOf(b), "署名の合わない鍵を使った");
  await remove(b, lost);
  await tell(b, other);
  assert.equal(keyOf(other), keyOf(b));
});

test("別の人の名簿、書き換えた名簿は受け取らない", async () => {
  const pc = await first("PC");
  const phone = await register(pc, "電話");
  const other = await first("別の人");
  const before = structuredClone(pc.registry);
  assert.deepEqual(await merge(pc.registry, other.registry, pc.me), before);
  assert.equal(await open(await seal(pc.registry, pc.registry.entries[1]!), other.me), undefined);
  const forged = structuredClone(phone.registry);
  forged.removals = [{ by: idOf(pc.me), out: [idOf(phone.me)], keep: [], sig: forged.entries[0]!.sig }];
  forged.entries[1]!.name = "書き換え";
  const merged = await merge(pc.registry, forged, pc.me);
  assert.deepEqual([merged.entries, merged.removals, merged.key], [before.entries, before.removals, before.key]);
  assert.equal(await adopt({ ...phone.registry, entries: phone.registry.entries.map((e) => ({ ...e, name: "x" })) }, phone.me), undefined);
});

test("更新する前の鍵は、90 日で捨てる", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const pc = await first("PC");
  const phone = await register(pc, "電話");
  const tablet = await register(pc, "タブレット");
  await remove(pc, phone);
  await tell(pc, tablet);
  t.mock.timers.tick(OLD_KEY_LIFE - 1);
  await tell(pc, tablet);
  await tell(tablet, pc);
  assert.equal(pc.registry.old.length, 1);
  t.mock.timers.tick(1);
  await tell(tablet, pc);
  assert.equal(pc.registry.old.length, 0);
});

test("名簿は、いっぱいまで登録しても 1 通に収まり、その後も削除できる", async () => {
  const pc = await first("Windows の Chrome");
  let count = 1;
  try {
    for (; count < 100; count++) pc.registry = await addDevice(pc.registry, pc.me, (await createMe()).pub, "Windows の Chrome");
  } catch (error) {
    assert.match(String(error), /上限/);
  }
  assert.ok(count >= 20, `${count} 台しか登録できない`);
  for (let i = 0; i < 10; i++) pc.registry = await removeDevice(pc.registry, pc.me, idOf(resolve(pc.registry).devices.at(-1)!));
  assert.equal(new Set(pc.registry.entries.map(({ name }) => name)).size, count, "同じ名前の端末がある");
  for (const entry of pc.registry.entries) {
    pc.registry.seen[idOf(entry)] = Date.now();
    assert.ok((await seal(pc.registry, entry)).length < 16_000);
  }
});

test("形の違う名簿は受け取らない", async () => {
  const { registry } = await first("PC");
  assert.ok(isRegistry(JSON.parse(JSON.stringify(registry))));
  const [entry] = registry.entries;
  const bad = [
    null, [], {}, { ...registry, root: "x" }, { ...registry, entries: [null] }, { ...registry, entries: [{ ...entry, name: "あ".repeat(41) }] },
    { ...registry, entries: [{ ...entry, n: -1 }] }, { ...registry, entries: Array(101).fill(entry) }, { ...registry, removals: [{}] },
    { ...registry, key: undefined }, { ...registry, key: { ...registry.key, key: "x" } }, { ...registry, old: [{}] }, { ...registry, seen: { a: "x" } },
  ];
  for (const data of bad) assert.ok(!isRegistry(data), JSON.stringify(data)?.slice(0, 200));
});

test("削除した端末の画面が閉じていて知らせが届かなくても、すぐに新しい鍵で入り直す", async (t) => {
  const pc = await first("PC");
  const phone = await register(pc, "電話");
  const stored = new Map<string, string>();
  const listeners: [event: string, listener: (event: { key: string }) => void][] = [];
  const replace = (name: string, value: unknown) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => (old ? Object.defineProperty(globalThis, name, old) : Reflect.deleteProperty(globalThis, name)));
  };
  replace("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) });
  replace("navigator", { locks: { request: (_: string, action: () => unknown) => action() } });
  replace("addEventListener", (...listener: (typeof listeners)[number]) => listeners.push(listener));

  /** 本人の鍵 joined で入ったルーム。電話はいるが、画面が閉じているので、何を送っても届かない。 */
  const enter = async (joined: string) => {
    let reloads = 0;
    let sent = 0;
    const room = {
      person: joined,
      personOf: async (key: string) => key,
      members: [{ nodeId: "phone", person: keyOf(phone), types: [DEVICES] }],
      on: () => {},
      send: () => (sent++, new Promise(() => {})),
    };
    listeners.length = 0;
    await startDevices(room as unknown as Room, joined, () => reloads++);
    const fire = (wanted: string) => listeners.forEach(([event, listener]) => event === wanted && listener({ key: "device-registry" }));
    return { change: () => fire("storage"), show: () => fire("visibilitychange"), reloads: () => reloads, sent: () => sent };
  };
  await updateDevices(async () => pc);
  const before = myPerson()!;
  const old = await enter(before);
  assert.equal(old.reloads(), 0);

  await updateDevices(async (saved) => ({ me: saved!.me, registry: await removeDevice(saved!.registry, pc.me, idOf(phone.me)) }));
  old.change();
  assert.equal(old.reloads(), 1, "知らせが届くのを待って、前の鍵のまま残った");
  assert.notEqual(myPerson(), before);

  // 入り直した後に、前の鍵のままの端末へ送る。
  const next = await enter(myPerson()!);
  await t.waitFor(() => assert.ok(next.sent() > 0));
  assert.equal(next.reloads(), 0);

  // 止まっている間に、ほかのタブで登録を解除した。知らせが届かなくても、前の鍵のまま残さない。
  next.show();
  assert.equal(next.reloads(), 0);
  stored.clear();
  next.show();
  assert.equal(loadDevices(), undefined);
  assert.equal(next.reloads(), 1);
});

test("形の違う名前や見た目は受け取らない", () => {
  const look = { name: "ゆい", icon: "/9j/AAAA", animal: "fox", hue: 200 };
  for (const good of [look, { ...look, icon: null }, { ...look, name: "" }, { ...look, hue: 0 }]) assert.ok(isLook(good));
  const wrong = [
    null, "x", {}, { ...look, name: "あ".repeat(65) }, { ...look, name: 1 }, { ...look, animal: "bear" }, { ...look, animal: "toString" },
    { ...look, hue: 360 }, { ...look, hue: -1 }, { ...look, hue: "200" }, { ...look, icon: undefined }, { ...look, icon: "<svg>" }, { ...look, icon: `/9j/${"A".repeat(4000)}` },
  ];
  for (const bad of wrong) assert.ok(!isLook(bad), JSON.stringify(bad));
});

test("端末の名前は、機種とブラウザから決める", () => {
  const safari = "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/604.1";
  const chrome = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
  assert.equal(deviceName(`Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) ${safari}`, 5), "iPhone の Safari");
  assert.equal(deviceName(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${safari}`, 0), "Mac の Safari");
  assert.equal(deviceName(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${safari}`, 5), "iPad の Safari");
  assert.equal(deviceName(`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Edg/159.0.0.0`, 0), "Windows の Edge");
  assert.equal(deviceName(`Mozilla/5.0 (Linux; Android 10; K) ${chrome}`, 5), "Android の Chrome");
  assert.equal(deviceName("", 0), "端末 の ブラウザ");
});
