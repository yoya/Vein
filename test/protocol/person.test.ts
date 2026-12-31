import assert from "node:assert/strict";
import { test } from "node:test";
import { createPersonKey, isPersonKey, provePerson, readPerson } from "../../src/protocol/person.ts";

const KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

test("本人の証明は、同じ鍵なら同じ人になり、ルームが違えば別の人に見える", async () => {
  const [a, b, other, elsewhere] = await Promise.all([
    provePerson(KEY, "room1", "nodeA"),
    provePerson(KEY, "room1", "nodeB"),
    provePerson(createPersonKey(), "room1", "nodeA"),
    provePerson(KEY, "room2", "nodeA"),
  ]);
  assert.equal(await readPerson(a, "room1", "nodeA"), a.key);
  assert.equal(await readPerson(b, "room1", "nodeB"), a.key);
  assert.notEqual(other.key, a.key);
  assert.notEqual(elsewhere.key, a.key);
});

test("本人の証明は、ほかのノードやルームでは使い回せず、壊れた形も受け付けない", async () => {
  const proof = await provePerson(KEY, "room1", "nodeA");
  const { key: otherKey } = await provePerson(createPersonKey(), "room1", "nodeA");
  assert.equal(await readPerson(proof, "room1", "nodeB"), undefined);
  assert.equal(await readPerson(proof, "room2", "nodeA"), undefined);
  assert.equal(await readPerson({ ...proof, key: otherKey }, "room1", "nodeA"), undefined);
  for (const bad of [null, 1, "x", {}, { ...proof, key: 1 }, { ...proof, sig: "AA" }, { ...proof, key: "" }, { ...proof, key: "!" }]) {
    assert.equal(await readPerson(bad, "room1", "nodeA"), undefined);
  }
});

// 変わると、登録した端末が、前の版の端末と別の人になる。
test("ルームごとの鍵の作り方が変わっていない", async () => {
  assert.equal((await provePerson(KEY, "AAECAwQFBgcICQoLDA0ODw", "n")).key, "BkGehMQF-s2JAdGWjo-Qfb0KJMbep6pitSjxXpO2iXQ");
});

test("本人の鍵の形を確かめる", () => {
  assert.ok(isPersonKey(createPersonKey()));
  for (const bad of ["", "AA", `${KEY}A`, undefined, 1]) assert.ok(!isPersonKey(bad));
});
