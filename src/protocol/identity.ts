// ノードの識別子と署名。設計は docs/DESIGN.md の 2.1。

import { frame, toBase64Url } from "./bytes.ts";
import type { Bytes } from "./bytes.ts";

const KEY_TYPE = { name: "ECDSA", namedCurve: "P-256" };
const SIGNATURE_TYPE = { name: "ECDSA", hash: "SHA-256" };

/** 圧縮しない形の P-256 公開鍵。先頭は必ず 4。 */
const PUBLIC_KEY_SIZE = 65;
const NODE_ID_SIZE = 16;

/** 他のノード。公開鍵から作るので、nodeId と鍵の組は必ず正しい。 */
export interface Peer {
  nodeId: string;
  publicKey: Bytes;
  verify(signature: Bytes, label: string, ...parts: Uint8Array[]): Promise<boolean>;
}

/** 自分。秘密鍵の中身は取り出せない。 */
export interface Identity {
  nodeId: string;
  /** Worker でも署名できるように渡すためのもの。ほかには渡さない。 */
  privateKey: CryptoKey;
  publicKey: Bytes;
  sign(label: string, ...parts: Uint8Array[]): Promise<Bytes>;
}

/** 参加のたびに呼び、新しい識別子を作る。 */
export async function createIdentity(): Promise<Identity> {
  const pair = await crypto.subtle.generateKey(KEY_TYPE, false, ["sign", "verify"]);
  return openIdentity(pair.privateKey, new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
}

export async function openIdentity(privateKey: CryptoKey, publicKey: Bytes): Promise<Identity> {
  return {
    nodeId: await toNodeId(publicKey),
    privateKey,
    publicKey,
    async sign(label, ...parts) {
      const data = frame(label, ...parts);
      return new Uint8Array(await crypto.subtle.sign(SIGNATURE_TYPE, privateKey, data));
    },
  };
}

/** 受け取った公開鍵を読む。正しい鍵でなければ null。 */
export async function readPeer(publicKey: Bytes): Promise<Peer | null> {
  if (publicKey.length !== PUBLIC_KEY_SIZE || publicKey[0] !== 4) return null;
  // 後から書き換えられても、確かめた鍵と食い違わないように写しを持つ。
  const copy = publicKey.slice();
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("raw", copy, KEY_TYPE, false, ["verify"]);
  } catch {
    return null; // 曲線の上にない点。
  }
  return {
    nodeId: await toNodeId(copy),
    publicKey: copy,
    verify: (signature, label, ...parts) =>
      crypto.subtle.verify(SIGNATURE_TYPE, key, signature, frame(label, ...parts)),
  };
}

async function toNodeId(publicKey: Bytes): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", publicKey);
  return toBase64Url(new Uint8Array(hash, 0, NODE_ID_SIZE));
}
