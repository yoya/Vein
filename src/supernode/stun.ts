// STUN（RFC 8489）と TURN（RFC 8656）のメッセージの読み書き。

import { createHmac, timingSafeEqual } from "node:crypto";
import { crc32 } from "node:zlib";

const MAGIC_COOKIE = 0x2112a442;
const HEADER_SIZE = 20;
const FINGERPRINT_XOR = 0x5354554e;
const INTEGRITY_SIZE = 20;

export const Method = {
  Binding: 0x001,
  Allocate: 0x003,
  Refresh: 0x004,
  Send: 0x006,
  Data: 0x007,
  CreatePermission: 0x008,
  ChannelBind: 0x009,
} as const;

export const Class = {
  Request: 0x000,
  Indication: 0x010,
  Success: 0x100,
  Error: 0x110,
} as const;

export const Attr = {
  Username: 0x0006,
  MessageIntegrity: 0x0008,
  ErrorCode: 0x0009,
  UnknownAttributes: 0x000a,
  ChannelNumber: 0x000c,
  Lifetime: 0x000d,
  XorPeerAddress: 0x0012,
  Data: 0x0013,
  Realm: 0x0014,
  Nonce: 0x0015,
  XorRelayedAddress: 0x0016,
  RequestedAddressFamily: 0x0017,
  RequestedTransport: 0x0019,
  XorMappedAddress: 0x0020,
  Fingerprint: 0x8028,
} as const;

/** IPv4 のアドレスとポート。 */
export interface Address {
  ip: string;
  port: number;
}

export interface Attribute {
  type: number;
  value: Buffer;
}

export interface StunMessage {
  method: number;
  class: number;
  transactionId: Buffer;
  /** MESSAGE-INTEGRITY より前にあるもの。後ろにあるものは検証できないので含めない。 */
  attributes: Attribute[];
  /** 受信したままのバイト列と、その中の MESSAGE-INTEGRITY の位置。 */
  raw: Buffer;
  integrityOffset: number | undefined;
}

/** 形式が正しくなければ null を返す。例外は投げない。 */
export function decode(raw: Buffer): StunMessage | null {
  if (raw.length < HEADER_SIZE) return null;
  const type = raw.readUInt16BE(0);
  if ((type & 0xc000) !== 0) return null;
  const length = raw.readUInt16BE(2);
  if (length % 4 !== 0 || raw.length !== HEADER_SIZE + length) return null;
  if (raw.readUInt32BE(4) !== MAGIC_COOKIE) return null;

  const attributes: Attribute[] = [];
  let integrityOffset: number | undefined;
  let offset = HEADER_SIZE;
  while (offset < raw.length) {
    // 全体が 4 の倍数で、offset も 4 ずつ進むので、見出しの 4 バイトは必ずある。
    const attrType = raw.readUInt16BE(offset);
    const attrLength = raw.readUInt16BE(offset + 2);
    const start = offset + 4;
    const next = start + ((attrLength + 3) & ~3);
    if (next > raw.length) return null;
    const value = raw.subarray(start, start + attrLength);

    if (attrType === Attr.Fingerprint) {
      if (attrLength !== 4 || next !== raw.length) return null;
      if (value.readUInt32BE(0) !== fingerprint(raw.subarray(0, offset))) return null;
    } else if (integrityOffset === undefined) {
      if (attrType === Attr.MessageIntegrity) {
        if (attrLength !== INTEGRITY_SIZE) return null;
        integrityOffset = offset;
      } else {
        attributes.push({ type: attrType, value });
      }
    }
    offset = next;
  }

  return {
    method: (type & 0x000f) | ((type & 0x00e0) >> 1) | ((type & 0x3e00) >> 2),
    class: type & 0x0110,
    transactionId: raw.subarray(8, HEADER_SIZE),
    attributes,
    raw,
    integrityOffset,
  };
}

export interface EncodeInput {
  method: number;
  class: number;
  transactionId: Buffer;
  attributes: Attribute[];
}

/** key を渡すと MESSAGE-INTEGRITY を付ける。FINGERPRINT は必ず付ける。 */
export function encode(message: EncodeInput, key?: Buffer): Buffer {
  const { method } = message;
  const header = Buffer.alloc(HEADER_SIZE);
  header.writeUInt16BE(
    (method & 0x000f) | ((method & 0x0070) << 1) | ((method & 0x0f80) << 2) | message.class,
    0,
  );
  header.writeUInt32BE(MAGIC_COOKIE, 4);
  message.transactionId.copy(header, 8);

  let out = Buffer.concat([header, ...message.attributes.map(encodeAttribute)]);
  if (key) {
    // 長さは、これから付ける属性を含めた値で計算する決まり。
    setLength(out, 4 + INTEGRITY_SIZE);
    const value = createHmac("sha1", key).update(out).digest();
    out = Buffer.concat([out, encodeAttribute({ type: Attr.MessageIntegrity, value })]);
  }
  setLength(out, 8);
  const value = Buffer.alloc(4);
  value.writeUInt32BE(fingerprint(out));
  return Buffer.concat([out, encodeAttribute({ type: Attr.Fingerprint, value })]);
}

export function verifyIntegrity(message: StunMessage, key: Buffer): boolean {
  const offset = message.integrityOffset;
  if (offset === undefined) return false;
  const signed = Buffer.from(message.raw.subarray(0, offset));
  setLength(signed, 4 + INTEGRITY_SIZE);
  const expected = createHmac("sha1", key).update(signed).digest();
  return timingSafeEqual(expected, message.raw.subarray(offset + 4, offset + 4 + INTEGRITY_SIZE));
}

export function find(message: StunMessage, type: number): Buffer | undefined {
  return message.attributes.find((a) => a.type === type)?.value;
}

export function encodeXorAddress(address: Address): Buffer {
  const value = Buffer.alloc(8);
  value.writeUInt8(1, 1);
  value.writeUInt16BE(address.port ^ (MAGIC_COOKIE >>> 16), 2);
  value.writeUInt32BE((ipToNumber(address.ip) ^ MAGIC_COOKIE) >>> 0, 4);
  return value;
}

/** IPv6 なら "ipv6"、形式が違えば null を返す。 */
export function decodeXorAddress(value: Buffer): Address | "ipv6" | null {
  if (value.length === 20 && value[1] === 2) return "ipv6";
  if (value.length !== 8 || value[1] !== 1) return null;
  const ip = (value.readUInt32BE(4) ^ MAGIC_COOKIE) >>> 0;
  return {
    ip: [ip >>> 24, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255].join("."),
    port: value.readUInt16BE(2) ^ (MAGIC_COOKIE >>> 16),
  };
}

export function encodeErrorCode(code: number, reason: string): Buffer {
  return Buffer.concat([Buffer.from([0, 0, Math.floor(code / 100), code % 100]), Buffer.from(reason)]);
}

function encodeAttribute({ type, value }: Attribute): Buffer {
  const out = Buffer.alloc(4 + ((value.length + 3) & ~3));
  out.writeUInt16BE(type, 0);
  out.writeUInt16BE(value.length, 2);
  value.copy(out, 4);
  return out;
}

/** 見出しの長さを、今の長さに extra を足した値にする。 */
function setLength(message: Buffer, extra: number): void {
  message.writeUInt16BE(message.length - HEADER_SIZE + extra, 2);
}

function fingerprint(message: Buffer): number {
  return (crc32(message) ^ FINGERPRINT_XOR) >>> 0;
}

function ipToNumber(ip: string): number {
  return ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
}
