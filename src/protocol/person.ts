// 複数の端末や、入り直した後のノードが、同じ人だと示す。設計は docs/DESIGN.md の 2.5。

import { frame, fromBase64Url, toBase64Url, utf8 } from "./bytes.ts";
import type { Bytes } from "./bytes.ts";

const SECRET_SIZE = 32;
const PUBLIC_KEY_SIZE = 32;
const SIGNATURE_SIZE = 64;
/** Ed25519 の秘密鍵を PKCS #8（RFC 8410）で表すときの、鍵の前の部分。 */
const PKCS8_HEAD = [0x30, 0x2e, 2, 1, 0, 0x30, 5, 6, 3, 0x2b, 0x65, 0x70, 4, 0x22, 4, 0x20];

/** 紹介に載せる証明。どちらも base64url。 */
export interface PersonProof {
  key: string;
  sig: string;
}

/** 本人の鍵を作る。持っている端末は、すべて同じ人になる。 */
export function createPersonKey(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(SECRET_SIZE)));
}

export function isPersonKey(text: unknown): text is string {
  return typeof text === "string" && fromBase64Url(text)?.length === SECRET_SIZE;
}

/** nodeId が自分のノードだという証明を作る。鍵はルームごとに違うので、別のルームの人と同じ人だとは分からない。 */
export async function provePerson(personKey: string, roomId: string, nodeId: string): Promise<PersonProof> {
  const base = await crypto.subtle.importKey("raw", fromBase64Url(personKey)!, "HKDF", false, ["deriveBits"]);
  const info = frame("vein/1 person key", utf8(roomId));
  const seed = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info }, base, 256);
  const pkcs8 = new Uint8Array([...PKCS8_HEAD, ...new Uint8Array(seed)]);
  // 公開鍵を知るには、取り出せる形で読み込むしかない。
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", true, ["sign"]);
  const sig = await crypto.subtle.sign("Ed25519", key, target(roomId, nodeId));
  return { key: (await crypto.subtle.exportKey("jwk", key)).x!, sig: toBase64Url(new Uint8Array(sig)) };
}

/** 証明が正しければ、このルームでのその人の ID を返す。 */
export async function readPerson(proof: unknown, roomId: string, nodeId: string): Promise<string | undefined> {
  const { key, sig } = (proof ?? {}) as Partial<Record<keyof PersonProof, unknown>>;
  if (typeof key !== "string" || typeof sig !== "string") return undefined;
  const publicKey = fromBase64Url(key);
  const signature = fromBase64Url(sig);
  if (publicKey?.length !== PUBLIC_KEY_SIZE || signature?.length !== SIGNATURE_SIZE) return undefined;
  try {
    const verifier = await crypto.subtle.importKey("raw", publicKey, "Ed25519", false, ["verify"]);
    return (await crypto.subtle.verify("Ed25519", verifier, signature, target(roomId, nodeId))) ? key : undefined;
  } catch {
    return undefined; // 正しくない鍵か、Ed25519 を使えない古いブラウザ。
  }
}

function target(roomId: string, nodeId: string): Bytes {
  return frame("vein/1 person", utf8(roomId), utf8(nodeId));
}
