import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import {
  Attr,
  Class,
  Method,
  decode,
  decodeXorAddress,
  encode,
  encodeXorAddress,
  find,
  verifyIntegrity,
} from "../../src/supernode/stun.ts";

const hex = (s: string) => Buffer.from(s.replace(/\s+/g, ""), "hex");

// RFC 5769 の試験データ。
const PASSWORD = Buffer.from("VOkJxbRl1RmTxUk/WvJxBt");
const REQUEST = hex(`
  00010058 2112a442 b7e7a701 bc34d686 fa87dfae
  80220010 5354554e 20746573 7420636c 69656e74
  00240004 6e0001ff 80290008 932ff9b1 51263b36
  00060009 6576746a 3a683676 59202020
  00080014 9aeaa70c bfd8cb56 781ef2b5 b2d3f249 c1b571a2
  80280004 e57a3bcf`);
const RESPONSE_V4 = hex(`
  0101003c 2112a442 b7e7a701 bc34d686 fa87dfae
  8022000b 74657374 20766563 746f7220
  00200008 0001a147 e112a643
  00080014 2b91f599 fd9e90c3 8c7489f9 2af9ba53 f06be7d7
  80280004 c07d4c96`);
const RESPONSE_V6 = hex(`
  01010048 2112a442 b7e7a701 bc34d686 fa87dfae
  8022000b 74657374 20766563 746f7220
  00200014 0002a147 0113a9fa a5d3f179 bc25f4b5 bed2b9d9
  00080014 a382954e 4be67bf1 1784c97c 8292c275 bfe3ed41
  80280004 c8fb0b4c`);
const LONG_TERM = hex(`
  00010060 2112a442 78ad3433 c6ad72c0 29da412e
  00060012 e3839ee3 8388e383 aae38383 e382afe3 82b90000
  0015001c 662f2f34 39396b39 35346436 4f4c3334 6f4c3946 53547679 36347341
  0014000b 6578616d 706c652e 6f726700
  00080014 f6702465 6dd64a3e 02b8e071 2e85c9a2 8ca89666`);

test("RFC 5769 の要求を読める", () => {
  const m = decode(REQUEST);
  assert.ok(m);
  assert.equal(m.method, Method.Binding);
  assert.equal(m.class, Class.Request);
  assert.equal(find(m, Attr.Username)?.toString(), "evtj:h6vY");
  assert.ok(verifyIntegrity(m, PASSWORD));
  assert.ok(!verifyIntegrity(m, Buffer.from("wrong")));
});

test("RFC 5769 の応答を読める", () => {
  const v4 = decode(RESPONSE_V4);
  assert.ok(v4 && verifyIntegrity(v4, PASSWORD));
  assert.equal(v4.class, Class.Success);
  assert.deepEqual(decodeXorAddress(find(v4, Attr.XorMappedAddress)!), { ip: "192.0.2.1", port: 32853 });
  const v6 = decode(RESPONSE_V6);
  assert.ok(v6 && verifyIntegrity(v6, PASSWORD));
  assert.equal(decodeXorAddress(find(v6, Attr.XorMappedAddress)!), "ipv6");
});

test("RFC 5769 の長期認証を検証できる", () => {
  const m = decode(LONG_TERM);
  assert.ok(m);
  const key = createHash("md5").update("マトリックス:example.org:TheMatrIX").digest();
  assert.ok(verifyIntegrity(m, key));
});

test("書いたものを読むと元に戻る", () => {
  const key = randomBytes(16);
  for (const method of Object.values(Method)) {
    for (const cls of Object.values(Class)) {
      const input = {
        method,
        class: cls,
        transactionId: randomBytes(12),
        attributes: [{ type: Attr.Data, value: randomBytes(5) }],
      };
      const m = decode(encode(input, key));
      assert.ok(m && verifyIntegrity(m, key));
      assert.deepEqual([m.method, m.class], [method, cls]);
      assert.deepEqual(m.transactionId, input.transactionId);
      assert.deepEqual(m.attributes, input.attributes);
    }
  }
});

test("アドレスの両端の値を扱える", () => {
  for (const a of [{ ip: "0.0.0.0", port: 0 }, { ip: "255.255.255.255", port: 65535 }]) {
    assert.deepEqual(decodeXorAddress(encodeXorAddress(a)), a);
  }
});

test("どの 1 ビットを変えても拒否する", () => {
  // FINGERPRINT の種類番号だけは例外。別の属性になり、署名の後ろなので無視される。
  const fingerprintType = RESPONSE_V4.length - 8;
  for (let i = 0; i < RESPONSE_V4.length * 8; i++) {
    if (i >> 4 === fingerprintType >> 1) continue;
    const broken = Buffer.from(RESPONSE_V4);
    broken[i >> 3]! ^= 1 << (i & 7);
    const m = decode(broken);
    assert.ok(!m || !verifyIntegrity(m, PASSWORD), `ビット ${i}`);
  }
});

test("途中で切れたデータと乱数で例外を投げない", () => {
  for (let i = 0; i < REQUEST.length; i++) assert.equal(decode(REQUEST.subarray(0, i)), null);
  for (let i = 0; i < 20000; i++) {
    const junk = randomBytes(20 + 4 * (i % 12));
    junk[0]! &= 0x3f;
    junk.writeUInt16BE(junk.length - 20, 2);
    junk.writeUInt32BE(0x2112a442, 4);
    decode(junk);
  }
});

test("MESSAGE-INTEGRITY の後ろの属性は無視する", () => {
  const key = randomBytes(16);
  const base = { method: Method.Binding, class: Class.Request, transactionId: randomBytes(12) };
  const signed = encode({ ...base, attributes: [] }, key).subarray(0, -8);
  const forged = Buffer.concat([signed, hex("00060004 65766900")]);
  forged.writeUInt16BE(forged.length - 20, 2);
  const m = decode(forged);
  assert.ok(m && verifyIntegrity(m, key));
  assert.equal(find(m, Attr.Username), undefined);
});
