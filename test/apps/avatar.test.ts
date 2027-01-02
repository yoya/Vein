import assert from "node:assert/strict";
import { test } from "node:test";
import { ANIMALS, myAvatar } from "../../apps/common/avatar.ts";
import { animalOf } from "../../apps/world/animal.ts";

test("外した動物（くま）を選んでいた人は、今ある動物に決め直し、その後は変わらない", () => {
  const saved = new Map([["animal", "bear"], ["hue", "200"]]);
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) },
  });
  try {
    const mine = myAvatar();
    assert.ok(Object.hasOwn(ANIMALS, mine.animal));
    assert.equal(mine.hue, 200);
    for (let i = 0; i < 20; i++) assert.deepEqual(myAvatar(), mine);
  } finally {
    if (before) Object.defineProperty(globalThis, "localStorage", before);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("前の版から届いたくまや、姿を送らない人は、服の色から決めた今ある動物になる", () => {
  for (const animal of ["bear", "toString", undefined]) {
    for (let hue = 0; hue < 360; hue++) assert.ok(Object.hasOwn(ANIMALS, animalOf(animal, hue)));
  }
  for (const id of Object.keys(ANIMALS)) assert.equal(animalOf(id, 5), id);
});
