import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { test } from "node:test";
import { frame, fromBase64Url, toBase64Url, utf8 } from "../../src/protocol/bytes.ts";
import { createIdentity, readPeer } from "../../src/protocol/identity.ts";
import { formatInvite, parseInvite } from "../../src/protocol/invite.ts";
import type { Invite } from "../../src/protocol/invite.ts";
import { createRoomKey, normalizeRoomName, openPrivateRoom, publicRoomId } from "../../src/protocol/room.ts";

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i);
const throwsCode = (code: string, f: () => unknown, message?: string) =>
  assert.throws(f, (e: { code?: string }) => e.code === code, message);

test("base64url は往復し、正しくない形を拒否する", () => {
  for (let n = 0; n < 70; n++) {
    const bytes = webcrypto.getRandomValues(new Uint8Array(n));
    assert.equal(toBase64Url(bytes), Buffer.from(bytes).toString("base64url"));
    assert.deepEqual(fromBase64Url(toBase64Url(bytes)), bytes);
  }
  for (const bad of ["A", "AB=", "A+", "A/", " AA", "AB", "あ"]) assert.equal(fromBase64Url(bad), null, bad);
});

test("区切りの位置が違えば、署名の対象も違う", () => {
  const pairs = [["ab", "c"], ["a", "bc"], ["abc", ""], ["", "abc"]] as const;
  const seen = new Set(pairs.map(([a, b]) => toBase64Url(frame("x", utf8(a), utf8(b)))));
  assert.equal(seen.size, 4);
  assert.notDeepEqual(frame("x", utf8("y")), frame("xy"));
});

// 形式を固定する値。node:crypto で別に計算した。変わったら、互換性が失われている。
test("ルーム鍵からの導出が、決めた値と一致する", async () => {
  const room = await openPrivateRoom(KEY);
  assert.equal(room.roomId, "u3fMeqF-njKa7NiqRAiEiQ");
  assert.equal(toBase64Url(room.admission), "Vn1n1w4UVHooDn947VYglSu99priE_8UzHmrwhAZE8g");
  const publicKey = new Uint8Array(65).fill(7);
  assert.equal(toBase64Url(await room.proveMember(publicKey)), "a41luhERgld1goqRIaKlE-FhaDgPzo170No8MXaD2pk");
  assert.equal(await publicRoomId("広場"), "UY4g1oLKNUmhMMqsAIheTA");
});

test("参加者の証明は、鍵・ルーム・証明のどれが違っても通らない", async () => {
  const room = await openPrivateRoom(createRoomKey());
  const other = await openPrivateRoom(createRoomKey());
  const { publicKey } = await createIdentity();
  const proof = await room.proveMember(publicKey);
  assert.ok(await room.verifyMember(publicKey, proof));
  assert.ok(!(await other.verifyMember(publicKey, proof)));
  assert.ok(!(await room.verifyMember((await createIdentity()).publicKey, proof)));
  assert.ok(!(await room.verifyMember(publicKey, new Uint8Array(0))));
  for (let i = 0; i < proof.length; i++) {
    const broken = proof.slice();
    broken[i]! ^= 1;
    assert.ok(!(await room.verifyMember(publicKey, broken)));
  }
  await assert.rejects(openPrivateRoom(new Uint8Array(31)), RangeError);
});

test("署名は、内容・用途名・鍵のどれが違っても通らない", async () => {
  const me = await createIdentity();
  const peer = (await readPeer(me.publicKey))!;
  assert.equal(peer.nodeId, me.nodeId);
  assert.equal(me.nodeId, createHash("sha256").update(me.publicKey).digest().subarray(0, 16).toString("base64url"));
  const signature = await me.sign("a", utf8("b"), utf8("c"));
  assert.equal(signature.length, 64);
  assert.ok(await peer.verify(signature, "a", utf8("b"), utf8("c")));
  assert.ok(!(await peer.verify(signature, "a", utf8("bc"), utf8(""))));
  assert.ok(!(await peer.verify(signature, "A", utf8("b"), utf8("c"))));
  assert.ok(!(await peer.verify(signature.slice(1), "a", utf8("b"), utf8("c"))));
  const other = (await readPeer((await createIdentity()).publicKey))!;
  assert.notEqual(other.nodeId, me.nodeId);
  assert.ok(!(await other.verify(signature, "a", utf8("b"), utf8("c"))));
});

test("正しくない公開鍵を拒否し、受け取った後の書き換えに影響されない", async () => {
  const { publicKey } = await createIdentity();
  const offCurve = publicKey.slice();
  offCurve[64]! ^= 1;
  const compressed = publicKey.slice(0, 33);
  compressed[0] = 2;
  for (const bad of [offCurve, compressed, new Uint8Array(65), new Uint8Array(0)]) {
    assert.equal(await readPeer(bad), null);
  }
  const received = publicKey.slice();
  const peer = (await readPeer(received))!;
  received.fill(0);
  assert.deepEqual(peer.publicKey, publicKey);
});

test("ルーム名をそろえ、紛らわしい名前を拒否する", async () => {
  assert.equal(normalizeRoomName("  が  "), "が");
  assert.equal(await publicRoomId("か\u3099"), await publicRoomId("が"));
  assert.equal(normalizeRoomName("👨‍👩‍👧"), "👨‍👩‍👧");
  assert.equal(normalizeRoomName("😀".repeat(64)).length, 128);
  const bad = ["", "   ", "あ".repeat(65), "a\nb", "a\0b", "a\u202eb", "a\u2066b", "a\u200bb", "a\u2028b", "\ud800"];
  for (const name of bad) throwsCode("invalid-room-name", () => normalizeRoomName(name), JSON.stringify(name));
});

const PRIVATE: Invite = { kind: "private", supernode: "wss://supernode.example/", roomKey: KEY };
const PUBLIC: Invite = { kind: "public", supernode: "ws://localhost:8787/", roomName: "広場" };

test("招待情報は往復し、どのアプリの URL に付けても読める", () => {
  for (const invite of [PRIVATE, PUBLIC]) {
    const hash = formatInvite(invite);
    assert.match(hash, /^#vein=[A-Za-z0-9_-]+$/);
    for (const text of [hash, `https://example.org/chat/${hash}`, `https://a.example/?x=1#tab=2&${hash.slice(1)}`]) {
      assert.deepEqual(parseInvite(text), invite);
    }
  }
});

test("正しくない招待情報を拒否し、エラーに中身を含めない", () => {
  const make = (data: unknown) => `#vein=${toBase64Url(utf8(JSON.stringify(data)))}`;
  const k = toBase64Url(KEY);
  const s = "wss://supernode.example/";
  const bad = [
    "", "#vein=", "vein=abc", "#vein=!!", "#vein=AAAA", `?${formatInvite(PRIVATE).slice(1)}`,
    make(null), make([]), make({}), make({ v: 1, s }), make({ v: 0, s, k }), make({ v: "1", s, k }),
    make({ v: 1, s, k, r: "x" }), make({ v: 1, s, k: k.slice(1) }), make({ v: 1, s, k: 1 }), make({ v: 1, k }),
    `#vein=${"A".repeat(4000)}`,
  ];
  for (const text of bad) throwsCode("invalid-invite", () => parseInvite(text), text.slice(0, 80));
  throwsCode("unsupported-version", () => parseInvite(make({ v: 2 })));
  throwsCode("invalid-room-name", () => parseInvite(make({ v: 1, s, r: "a\u202eb" })));
  try {
    parseInvite(make({ v: 1, s: "http://x", k }));
    assert.fail();
  } catch (e) {
    assert.ok(!String(e).includes(k));
  }
});

test("スーパーノードは wss だけ。手元の試験用の ws は認める", () => {
  const format = (supernode: string) => formatInvite({ ...PRIVATE, supernode });
  for (const url of ["ws://localhost:1", "ws://127.0.0.1:8787", "ws://[::1]:1", "wss://a.example:444/path"]) format(url);
  const bad = [
    "ws://a.example", "http://localhost", "https://a.example", "javascript:alert(1)", "wss://user@a.example",
    "ws://localhost.evil.example", "ws://127.0.0.1.evil.example", "wss://a.example/?x", "wss://a.example/#x", "a.example", "",
  ];
  for (const url of bad) throwsCode("invalid-invite", () => format(url), url);
});
