import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { toBase64Url, utf8 } from "../../src/protocol/bytes.ts";
import {
  Format, Kind, MAX_ENVELOPE_SIZE, MAX_HOPS, readEnvelope, seal, sealedSize, verifyEnvelope, withHops,
} from "../../src/protocol/envelope.ts";
import { createIdentity, readPeer } from "../../src/protocol/identity.ts";

const id = () => toBase64Url(new Uint8Array(randomBytes(16)));
const ROOM = id();
const base = { kind: Kind.Message, maxHops: MAX_HOPS, seq: 7, type: "vein.text", typeVersion: 3, format: Format.Json, body: utf8('{"text":"あ"}') };

test("封筒は往復し、項目の位置が設計どおり", async () => {
  const me = await createIdentity();
  const bytes = await seal(me, ROOM, base);
  assert.equal(bytes.length, sealedSize(base));
  assert.deepEqual(readEnvelope(bytes), { ...base, hops: 1, sender: me.nodeId });
  // 互換性のための固定。版 1、区分 1、段数 1、最大 8、連番は 20 バイト目から、種類名は 24 バイト目から。
  assert.deepEqual([...bytes.subarray(0, 4)], [1, 1, 1, 8]);
  assert.deepEqual([...bytes.subarray(20, 25)], [0, 0, 0, 7, 9]);
  assert.equal(Buffer.from(bytes.subarray(25, 34)).toString(), "vein.text");
  assert.deepEqual([...bytes.subarray(34, 37)], [0, 3, 1]);
});

test("段数を除き、どの 1 ビットを変えても拒否する", async () => {
  const me = await createIdentity();
  const peer = (await readPeer(me.publicKey))!;
  const bytes = await seal(me, ROOM, { ...base, body: utf8("1") });
  assert.ok(await verifyEnvelope(peer, ROOM, bytes));
  assert.ok(await verifyEnvelope(peer, ROOM, withHops(bytes, 5)));
  for (let bit = 0; bit < bytes.length * 8; bit++) {
    if (bit >> 3 === 2) continue;
    const broken = bytes.slice();
    broken[bit >> 3]! ^= 1 << (bit & 7);
    assert.ok(typeof readEnvelope(broken) === "string" || !(await verifyEnvelope(peer, ROOM, broken)), `ビット ${bit}`);
  }
});

test("別のルームや、別の宛先には使い回せない", async () => {
  const me = await createIdentity();
  const peer = (await readPeer(me.publicKey))!;
  const [bob, carol] = [id(), id()];
  const direct = await seal(me, ROOM, { ...base, kind: Kind.Direct, maxHops: 1 }, bob);
  assert.ok(await verifyEnvelope(peer, ROOM, direct, bob));
  assert.ok(!(await verifyEnvelope(peer, ROOM, direct, carol)));
  assert.ok(!(await verifyEnvelope(peer, ROOM, direct)));
  assert.ok(!(await verifyEnvelope(peer, id(), direct, bob)));
});

test("形の正しくない封筒と、新しい版の封筒を見分ける", async () => {
  const me = await createIdentity();
  const bytes = await seal(me, ROOM, base);
  const change = (at: number, value: number) => {
    const copy = bytes.slice();
    copy[at] = value;
    return readEnvelope(copy);
  };
  assert.equal(change(0, 2), "unknown");
  assert.equal(change(1, 6), "unknown");
  assert.equal(change(36, 2), "unknown");
  assert.equal(change(2, 0), "malformed");
  assert.equal(change(2, 9), "malformed");
  assert.equal(change(3, 9), "malformed");
  assert.equal(change(3, 1), "malformed", "全員宛てなのに範囲が狭い");
  assert.equal(change(1, Kind.Direct), "malformed", "1 人宛てなのに範囲が広い");
  assert.equal(change(24, 255), "malformed");
  assert.equal(change(24, 0), "malformed");
  assert.equal(change(25, 0x2e), "malformed");
  assert.equal(change(23, 0), "malformed", "連番 0");
  await assert.rejects(seal(me, ROOM, { ...base, body: new Uint8Array(MAX_ENVELOPE_SIZE) }), RangeError);
  assert.equal(readEnvelope(new Uint8Array(MAX_ENVELOPE_SIZE + 1)), "malformed");
  for (let n = 0; n < bytes.length; n++) readEnvelope(bytes.slice(0, n));
  for (let i = 0; i < 20000; i++) {
    const noise = new Uint8Array(randomBytes(i % 200));
    noise.set([1, 1 + (i % 5)].slice(0, noise.length));
    readEnvelope(noise);
  }
});
