// ルームの識別子と、private room の鍵。設計は docs/DESIGN.md の 2.2 と 2.3。

import { frame, toBase64Url, utf8 } from "./bytes.ts";
import type { Bytes } from "./bytes.ts";
import { VeinError } from "./errors.ts";

export const ROOM_KEY_SIZE = 32;
const ROOM_ID_SIZE = 16;
const MAX_NAME_LENGTH = 64;

export interface PrivateRoom {
  /** スーパーノードに渡す値。ここからルーム鍵は求められない。 */
  roomId: string;
  admission: Bytes;
  /** この公開鍵の持ち主がルーム鍵を知っていることの証明を作る。 */
  proveMember(publicKey: Bytes): Promise<Bytes>;
  verifyMember(publicKey: Bytes, proof: Bytes): Promise<boolean>;
}

/** 鍵がないので、参加者であることを確かめられない。スーパーノードを信頼する。 */
export interface PublicRoom {
  roomId: string;
  admission?: undefined;
}

export function createRoomKey(): Bytes {
  return crypto.getRandomValues(new Uint8Array(ROOM_KEY_SIZE));
}

export async function openPrivateRoom(roomKey: Bytes): Promise<PrivateRoom> {
  if (roomKey.length !== ROOM_KEY_SIZE) throw new RangeError("ルーム鍵は 32 バイト");
  const base = await crypto.subtle.importKey("raw", roomKey, "HKDF", false, ["deriveBits", "deriveKey"]);
  const derivation = (info: string) =>
    ({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: utf8(info) });
  const derive = async (info: string, size: number) =>
    new Uint8Array(await crypto.subtle.deriveBits(derivation(info), base, size * 8));

  const id = await derive("vein/1 room-id", ROOM_ID_SIZE);
  const memberKey = await crypto.subtle.deriveKey(
    derivation("vein/1 member"),
    base,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
  const proofTarget = (publicKey: Bytes) => frame("vein/1 proof", id, publicKey);
  return {
    roomId: toBase64Url(id),
    admission: await derive("vein/1 admission", 32),
    proveMember: async (publicKey) =>
      new Uint8Array(await crypto.subtle.sign("HMAC", memberKey, proofTarget(publicKey))),
    verifyMember: (publicKey, proof) =>
      crypto.subtle.verify("HMAC", memberKey, proof, proofTarget(publicKey)),
  };
}

/**
 * ルームや人の名前をそろえる。使えない名前なら null。
 * 制御文字・改行と、文字の向きを変える文字は、画面の表示を偽装できるので拒否する。
 */
export function normalizeName(name: string, maxLength = MAX_NAME_LENGTH): string | null {
  const normalized = name.normalize("NFC").trim();
  const length = [...normalized].length;
  if (length < 1 || length > maxLength) return null;
  if (/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u.test(normalized)) {
    return null;
  }
  return normalized;
}

/** 相手から届いた名前が、そろえた後の形になっているか。 */
export function isDisplayName(name: string, maxLength = MAX_NAME_LENGTH): boolean {
  return normalizeName(name, maxLength) === name;
}

/** 見た目が同じ名前を同じルームにそろえる。使えない名前なら例外を投げる。 */
export function normalizeRoomName(name: string): string {
  const normalized = normalizeName(name);
  if (normalized === null) {
    throw new VeinError("invalid-room-name", `ルーム名は 1〜${MAX_NAME_LENGTH} 文字で、制御文字などを含まない`);
  }
  return normalized;
}

export async function publicRoomId(name: string): Promise<string> {
  const target = frame("vein/1 public", utf8(normalizeRoomName(name)));
  return toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", target), 0, ROOM_ID_SIZE));
}
