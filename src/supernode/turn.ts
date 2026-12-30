// STUN / TURN サーバー。設計は docs/DESIGN.md の 4 章。
//
// 普通の TURN と違い、割り当てごとのポートは開かない。同じルームの割り当て同士の間でだけ、
// プロセスの中で転送する。外部へは転送しないので、踏み台にならない。

import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { createSocket } from "node:dgram";
import { Buckets } from "./buckets.ts";
import {
  Attr,
  Class,
  Method,
  decode,
  decodeXorAddress,
  encode,
  encodeErrorCode,
  encodeXorAddress,
  find,
  verifyIntegrity,
} from "./stun.ts";
import type { Address, Attribute, StunMessage } from "./stun.ts";

const SECOND = 1000;
const DEFAULT_LIFETIME = 600;
const MAX_LIFETIME = 3600;
const PERMISSION_LIFETIME = 300 * SECOND;
const CHANNEL_LIFETIME = 600 * SECOND;
const NONCE_LIFETIME = 3600 * SECOND;
const CREDENTIAL_LIFETIME = 3600 * SECOND;
const TRANSPORT_UDP = 17;
const FAMILY_IPV4 = 1;
const FIRST_RELAY_PORT = 49152;

/** 理解できる必須属性。これ以外の必須属性（0x8000 未満）が来たら 420 を返す。 */
const KNOWN_ATTRIBUTES: ReadonlySet<number> = new Set(Object.values(Attr));

export interface TurnLimits {
  allocationsPerNode: number;
  allocations: number;
  /** 中継の上限。バイト毎秒。 */
  nodeRate: number;
  roomRate: number;
  totalRate: number;
  /**
   * 認証していない相手への応答の上限。IP アドレスごと。null なら制限しない（手元用）。
   * 同じ NAT の内側から 10 人が同時に入ると、数百回になる。burst はそれが収まる値にする。
   */
  unauthenticated: { perSecond: number; burst: number } | null;
}

/** 初期値は DESIGN.md 10.2 の private room の値。 */
export const DEFAULT_LIMITS: TurnLimits = {
  allocationsPerNode: 40,
  allocations: 6000,
  nodeRate: 4_000_000 / 8,
  roomRate: 40_000_000 / 8,
  totalRate: 200_000_000 / 8,
  unauthenticated: { perSecond: 50, burst: 1000 },
};

export interface TurnOptions {
  /** ノードから見える、このサーバーの IPv4 アドレス。 */
  publicIp: string;
  send: (data: Buffer, to: Address) => void;
  limits?: Partial<TurnLimits>;
  now?: () => number;
}

export interface TurnCredentials {
  username: string;
  password: string;
  /** 1 ノードが中継で送れる量の上限。毎秒のバイト数。 */
  rate: number;
}

/** ほかより厳しい上限。public room に使う。 */
export interface Rates {
  nodeRate: number;
  roomRate: number;
}

interface Grant {
  rates: Rates;
  room: string;
  node: string;
  key: Buffer;
  expiresAt: number;
}

interface Channel {
  number: number;
  peerPort: number;
  expiresAt: number;
}

interface Allocation {
  client: Address;
  username: string;
  grant: Grant;
  /** 割り当てを見分ける番号。実際のポートは開いていない。 */
  relayPort: number;
  transactionId: Buffer;
  lifetime: number;
  expiresAt: number;
  /** 許可できる相手はこのサーバーのアドレスだけなので、期限を 1 つ持てば足りる。 */
  permissionUntil: number;
  channelsByNumber: Map<number, Channel>;
  channelsByPeer: Map<number, Channel>;
}

export class TurnServer {
  readonly #publicIp: string;
  readonly #send: TurnOptions["send"];
  readonly #now: () => number;
  readonly #limits: TurnLimits;
  readonly #secret = randomBytes(32);
  readonly #realm = "vein";
  readonly #grants = new Map<string, Grant>();
  readonly #byClient = new Map<string, Allocation>();
  readonly #byRelayPort = new Map<number, Allocation>();
  readonly #nodeBuckets = new Buckets();
  readonly #roomBuckets = new Buckets();
  readonly #totalBucket = new Buckets();
  readonly #ipBuckets = new Buckets();

  constructor(options: TurnOptions) {
    this.#publicIp = options.publicIp;
    this.#send = options.send;
    this.#now = options.now ?? Date.now;
    this.#limits = { ...DEFAULT_LIMITS, ...options.limits };
  }

  get allocationCount(): number {
    return this.#byClient.size;
  }

  /** ルームの参加者に、中継を使うための認証情報を発行する。 */
  issue(room: string, node: string, rates: Rates = this.#limits): TurnCredentials {
    const expiresAt = this.#now() + CREDENTIAL_LIFETIME;
    const username = `${Math.floor(expiresAt / SECOND)}:${randomBytes(12).toString("base64url")}`;
    const password = createHmac("sha1", this.#secret).update(username).digest("base64");
    const key = createHash("md5").update(`${username}:${this.#realm}:${password}`).digest();
    this.#grants.set(username, { rates, room, node, key, expiresAt });
    return { username, password, rate: rates.nodeRate };
  }

  /** ルームを離れたノードの認証情報と割り当てを消す。 */
  revoke(room: string, node: string): void {
    for (const [username, grant] of this.#grants) {
      if (grant.room === room && grant.node === node) this.#grants.delete(username);
    }
    for (const allocation of this.#byClient.values()) {
      const { grant } = allocation;
      if (grant.room === room && grant.node === node) this.#remove(allocation);
    }
  }

  /** 期限切れのものを消す。定期的に呼ぶ。 */
  sweep(): void {
    const now = this.#now();
    for (const allocation of this.#byClient.values()) {
      if (allocation.expiresAt <= now) this.#remove(allocation);
    }
    const inUse = new Set([...this.#byClient.values()].map((a) => a.username));
    for (const [username, grant] of this.#grants) {
      if (grant.expiresAt <= now && !inUse.has(username)) this.#grants.delete(username);
    }
    for (const b of [this.#nodeBuckets, this.#roomBuckets, this.#ipBuckets]) b.sweep(now);
  }

  /** 受信したデータを 1 つ処理する。何が来ても例外を投げない。 */
  handle(data: Buffer, from: Address): void {
    const first = data[0];
    if (first === undefined) return;
    if (first >= 0x40 && first <= 0x4f) {
      this.#handleChannelData(data, from);
      return;
    }
    const message = decode(data);
    if (!message) return;
    if (message.class === Class.Indication) {
      if (message.method === Method.Send) this.#handleSend(message, from);
      return;
    }
    if (message.class === Class.Request) this.#handleRequest(message, from);
  }

  #handleRequest(message: StunMessage, from: Address): void {
    if (message.method === Method.Binding) {
      if (!this.#allowUnauthenticated(from)) return;
      const unknown = unknownAttributes(message);
      if (unknown.length > 0) this.#replyUnknown(message, from, unknown);
      else this.#reply(message, from, [mappedAddress(from)]);
      return;
    }

    const auth = this.#authenticate(message, from);
    if (!auth) return;
    const { username, grant } = auth;
    const unknown = unknownAttributes(message);
    if (unknown.length > 0) return this.#replyUnknown(message, from, unknown, grant.key);

    const allocation = this.#allocationOf(from);
    if (allocation && allocation.username !== username) {
      return this.#replyError(message, from, 441, "Wrong Credentials", grant.key);
    }
    if (message.method === Method.Allocate) {
      return this.#allocate(message, from, username, grant, allocation);
    }
    if (!allocation) {
      return this.#replyError(message, from, 437, "Allocation Mismatch", grant.key);
    }
    switch (message.method) {
      case Method.Refresh:
        return this.#refresh(message, allocation);
      case Method.CreatePermission:
        return this.#createPermission(message, allocation);
      case Method.ChannelBind:
        return this.#bindChannel(message, allocation);
      default:
        return this.#replyError(message, from, 400, "Bad Request", grant.key);
    }
  }

  /** 長期認証（RFC 8489 9.2）。失敗したら応答まで済ませて null を返す。 */
  #authenticate(message: StunMessage, from: Address): { username: string; grant: Grant } | null {
    const challenge = (code: number, reason: string) => {
      if (!this.#allowUnauthenticated(from)) return null;
      this.#replyError(message, from, code, reason, undefined, [
        { type: Attr.Realm, value: Buffer.from(this.#realm) },
        { type: Attr.Nonce, value: this.#createNonce(from) },
      ]);
      return null;
    };
    if (message.integrityOffset === undefined) return challenge(401, "Unauthenticated");

    const username = find(message, Attr.Username)?.toString();
    const nonce = find(message, Attr.Nonce);
    if (username === undefined || !nonce || !find(message, Attr.Realm)) {
      if (this.#allowUnauthenticated(from)) this.#replyError(message, from, 400, "Bad Request");
      return null;
    }
    if (!this.#isValidNonce(nonce, from)) return challenge(438, "Stale Nonce");
    const grant = this.#grants.get(username);
    if (!grant || !verifyIntegrity(message, grant.key)) return challenge(401, "Unauthenticated");
    return { username, grant };
  }

  #allocate(
    message: StunMessage,
    from: Address,
    username: string,
    grant: Grant,
    existing: Allocation | undefined,
  ): void {
    const fail = (code: number, reason: string) =>
      this.#replyError(message, from, code, reason, grant.key);
    if (existing) {
      // 応答が失われて再送された要求には、同じ応答を返す。
      if (existing.transactionId.equals(message.transactionId)) {
        return this.#replyAllocated(message, existing);
      }
      return fail(437, "Allocation Mismatch");
    }
    // 期限を見るのはここだけ。使用中の割り当ての更新は、期限を過ぎても認める。
    if (grant.expiresAt <= this.#now()) return fail(401, "Unauthenticated");

    const transport = find(message, Attr.RequestedTransport);
    if (transport?.length !== 4) return fail(400, "Bad Request");
    if (transport[0] !== TRANSPORT_UDP) return fail(442, "Unsupported Transport Protocol");
    const family = find(message, Attr.RequestedAddressFamily);
    if (family && family[0] !== FAMILY_IPV4) return fail(440, "Address Family not Supported");
    const lifetime = readLifetime(message);
    if (lifetime === null) return fail(400, "Bad Request");

    let owned = 0;
    for (const a of this.#byClient.values()) {
      if (a.grant.room === grant.room && a.grant.node === grant.node) owned++;
    }
    if (owned >= this.#limits.allocationsPerNode) return fail(486, "Allocation Quota Reached");
    if (this.#byClient.size >= this.#limits.allocations) return fail(508, "Insufficient Capacity");

    let relayPort: number;
    do relayPort = randomInt(FIRST_RELAY_PORT, 65536);
    while (this.#byRelayPort.has(relayPort));

    const seconds = Math.max(lifetime ?? DEFAULT_LIFETIME, DEFAULT_LIFETIME);
    const allocation: Allocation = {
      client: from,
      username,
      grant,
      relayPort,
      transactionId: Buffer.from(message.transactionId),
      lifetime: seconds,
      expiresAt: this.#now() + seconds * SECOND,
      permissionUntil: 0,
      channelsByNumber: new Map(),
      channelsByPeer: new Map(),
    };
    this.#byClient.set(clientKey(from), allocation);
    this.#byRelayPort.set(relayPort, allocation);
    this.#replyAllocated(message, allocation);
  }

  #replyAllocated(message: StunMessage, allocation: Allocation): void {
    const relayed = { ip: this.#publicIp, port: allocation.relayPort };
    this.#reply(
      message,
      allocation.client,
      [
        { type: Attr.XorRelayedAddress, value: encodeXorAddress(relayed) },
        mappedAddress(allocation.client),
        lifetimeAttribute(allocation.lifetime),
      ],
      allocation.grant.key,
    );
  }

  #refresh(message: StunMessage, allocation: Allocation): void {
    const { client, grant } = allocation;
    const family = find(message, Attr.RequestedAddressFamily);
    if (family && family[0] !== FAMILY_IPV4) {
      return this.#replyError(message, client, 443, "Peer Address Family Mismatch", grant.key);
    }
    const requested = readLifetime(message);
    if (requested === null) return this.#replyError(message, client, 400, "Bad Request", grant.key);
    let seconds = 0;
    if (requested === 0) {
      this.#remove(allocation);
    } else {
      seconds = Math.max(requested ?? DEFAULT_LIFETIME, DEFAULT_LIFETIME);
      allocation.lifetime = seconds;
      allocation.expiresAt = this.#now() + seconds * SECOND;
    }
    this.#reply(message, client, [lifetimeAttribute(seconds)], grant.key);
  }

  #createPermission(message: StunMessage, allocation: Allocation): void {
    const { client, grant } = allocation;
    const peers = message.attributes.filter((a) => a.type === Attr.XorPeerAddress);
    if (peers.length === 0) return this.#replyError(message, client, 400, "Bad Request", grant.key);
    for (const { value } of peers) {
      const error = this.#checkPeer(value);
      if (error) return this.#replyError(message, client, ...error, grant.key);
    }
    allocation.permissionUntil = this.#now() + PERMISSION_LIFETIME;
    this.#reply(message, client, [], grant.key);
  }

  #bindChannel(message: StunMessage, allocation: Allocation): void {
    const { client, grant, channelsByNumber, channelsByPeer } = allocation;
    const fail = (code: number, reason: string) =>
      this.#replyError(message, client, code, reason, grant.key);
    const channelValue = find(message, Attr.ChannelNumber);
    const peerValue = find(message, Attr.XorPeerAddress);
    if (channelValue?.length !== 4 || !peerValue) return fail(400, "Bad Request");
    const number = channelValue.readUInt16BE(0);
    if (number < 0x4000 || number > 0x4fff) return fail(400, "Bad Request");
    const error = this.#checkPeer(peerValue);
    if (error) return fail(...error);
    const { port: peerPort } = decodeXorAddress(peerValue) as Address;

    const now = this.#now();
    const live = (c: Channel | undefined) => (c && c.expiresAt > now ? c : undefined);
    const sameNumber = live(channelsByNumber.get(number));
    const samePeer = live(channelsByPeer.get(peerPort));
    if ((sameNumber && sameNumber.peerPort !== peerPort) || (samePeer && samePeer.number !== number)) {
      return fail(400, "Bad Request");
    }
    // 期限切れの古い組が残っていたら、両方の表から消してから入れ直す。
    const staleNumber = channelsByNumber.get(number);
    if (staleNumber) channelsByPeer.delete(staleNumber.peerPort);
    const stalePeer = channelsByPeer.get(peerPort);
    if (stalePeer) channelsByNumber.delete(stalePeer.number);
    const channel = { number, peerPort, expiresAt: now + CHANNEL_LIFETIME };
    channelsByNumber.set(number, channel);
    channelsByPeer.set(peerPort, channel);
    allocation.permissionUntil = now + PERMISSION_LIFETIME;
    this.#reply(message, client, [], grant.key);
  }

  /** 相手として認めるのは、このサーバーのアドレス（＝他の割り当て）だけ。 */
  #checkPeer(value: Buffer): [number, string] | null {
    const peer = decodeXorAddress(value);
    if (peer === null) return [400, "Bad Request"];
    if (peer === "ipv6") return [443, "Peer Address Family Mismatch"];
    if (peer.ip !== this.#publicIp) return [403, "Forbidden"];
    return null;
  }

  #handleSend(message: StunMessage, from: Address): void {
    const allocation = this.#allocationOf(from);
    const peerValue = find(message, Attr.XorPeerAddress);
    const data = find(message, Attr.Data);
    if (!allocation || !peerValue || !data || unknownAttributes(message).length > 0) return;
    const peer = decodeXorAddress(peerValue);
    if (peer === null || peer === "ipv6" || peer.ip !== this.#publicIp) return;
    this.#relay(allocation, peer.port, data);
  }

  #handleChannelData(packet: Buffer, from: Address): void {
    if (packet.length < 4) return;
    const allocation = this.#allocationOf(from);
    const channel = allocation?.channelsByNumber.get(packet.readUInt16BE(0));
    const end = 4 + packet.readUInt16BE(2);
    if (!allocation || !channel || channel.expiresAt <= this.#now() || end > packet.length) return;
    this.#relay(allocation, channel.peerPort, packet.subarray(4, end));
  }

  /** 同じルームで、互いに許可している割り当ての間でだけ渡す。 */
  #relay(source: Allocation, targetPort: number, data: Buffer): void {
    const now = this.#now();
    const target = this.#byRelayPort.get(targetPort);
    if (!target || target.expiresAt <= now || target.grant.room !== source.grant.room) return;
    if (source.permissionUntil <= now || target.permissionUntil <= now) return;
    if (!this.#allowRelay(source.grant, data.length, now)) return;

    const channel = target.channelsByPeer.get(source.relayPort);
    if (channel && channel.expiresAt > now) {
      const header = Buffer.alloc(4);
      header.writeUInt16BE(channel.number, 0);
      header.writeUInt16BE(data.length, 2);
      this.#send(Buffer.concat([header, data]), target.client);
      return;
    }
    const peer = { ip: this.#publicIp, port: source.relayPort };
    const indication = encode({
      method: Method.Data,
      class: Class.Indication,
      transactionId: randomBytes(12),
      attributes: [
        { type: Attr.XorPeerAddress, value: encodeXorAddress(peer) },
        { type: Attr.Data, value: data },
      ],
    });
    this.#send(indication, target.client);
  }

  #allowRelay(grant: Grant, size: number, now: number): boolean {
    const { nodeRate, roomRate } = grant.rates;
    const { totalRate } = this.#limits;
    return (
      this.#nodeBuckets.take(`${grant.room}/${grant.node}`, size, nodeRate, now) &&
      this.#roomBuckets.take(grant.room, size, roomRate, now) &&
      this.#totalBucket.take("", size, totalRate, now)
    );
  }

  #allowUnauthenticated(from: Address): boolean {
    const limit = this.#limits.unauthenticated;
    return !limit || this.#ipBuckets.take(from.ip, 1, limit.perSecond, this.#now(), limit.burst);
  }

  #allocationOf(client: Address): Allocation | undefined {
    const allocation = this.#byClient.get(clientKey(client));
    if (allocation && allocation.expiresAt <= this.#now()) {
      this.#remove(allocation);
      return undefined;
    }
    return allocation;
  }

  #remove(allocation: Allocation): void {
    this.#byClient.delete(clientKey(allocation.client));
    this.#byRelayPort.delete(allocation.relayPort);
  }

  /** 発行した相手のアドレスと時刻を署名に含めるので、サーバーは覚えておかなくてよい。 */
  #createNonce(from: Address, issuedAt = this.#now()): Buffer {
    const time = issuedAt.toString(36);
    const mac = createHmac("sha256", this.#secret).update(`nonce ${time} ${clientKey(from)}`);
    return Buffer.from(`${time}-${mac.digest("base64url").slice(0, 22)}`);
  }

  #isValidNonce(nonce: Buffer, from: Address): boolean {
    const issuedAt = parseInt(nonce.toString("latin1").split("-", 1)[0]!, 36);
    if (!Number.isSafeInteger(issuedAt) || issuedAt + NONCE_LIFETIME <= this.#now()) return false;
    const expected = this.#createNonce(from, issuedAt);
    return nonce.length === expected.length && timingSafeEqual(nonce, expected);
  }

  #reply(message: StunMessage, to: Address, attributes: Attribute[], key?: Buffer): void {
    const { method, transactionId } = message;
    this.#send(encode({ method, class: Class.Success, transactionId, attributes }, key), to);
  }

  #replyError(
    message: StunMessage,
    to: Address,
    code: number,
    reason: string,
    key?: Buffer,
    extra: Attribute[] = [],
  ): void {
    const { method, transactionId } = message;
    const attributes = [{ type: Attr.ErrorCode, value: encodeErrorCode(code, reason) }, ...extra];
    this.#send(encode({ method, class: Class.Error, transactionId, attributes }, key), to);
  }

  #replyUnknown(message: StunMessage, to: Address, types: number[], key?: Buffer): void {
    const value = Buffer.alloc(types.length * 2);
    types.forEach((type, i) => value.writeUInt16BE(type, i * 2));
    this.#replyError(message, to, 420, "Unknown Attribute", key, [
      { type: Attr.UnknownAttributes, value },
    ]);
  }
}

function clientKey({ ip, port }: Address): string {
  return `${ip}:${port}`;
}

function unknownAttributes(message: StunMessage): number[] {
  return message.attributes.map((a) => a.type).filter((t) => t < 0x8000 && !KNOWN_ATTRIBUTES.has(t));
}

function mappedAddress(address: Address): Attribute {
  return { type: Attr.XorMappedAddress, value: encodeXorAddress(address) };
}

function lifetimeAttribute(seconds: number): Attribute {
  const value = Buffer.alloc(4);
  value.writeUInt32BE(seconds);
  return { type: Attr.Lifetime, value };
}

/** 指定がなければ undefined、形式が違えば null。長すぎる値は上限に切り詰める。 */
function readLifetime(message: StunMessage): number | undefined | null {
  const value = find(message, Attr.Lifetime);
  if (!value) return undefined;
  if (value.length !== 4) return null;
  return Math.min(value.readUInt32BE(0), MAX_LIFETIME);
}

export interface TurnListener {
  server: TurnServer;
  port: number;
  close: () => Promise<void>;
}

export async function listenTurn(
  options: Omit<TurnOptions, "send"> & { host: string; port: number },
): Promise<TurnListener> {
  const socket = createSocket("udp4");
  const server = new TurnServer({
    ...options,
    // 送れなかったデータは捨てる。UDP なので、届かないことは相手も想定している。
    send: (data, to) => socket.send(data, to.port, to.ip, () => {}),
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.bind(options.port, options.host, () => {
      socket.off("error", reject);
      resolve();
    });
  });
  socket.on("error", (error) => console.error("turn: ソケットのエラー", error));
  socket.on("message", (data, from) => server.handle(data, { ip: from.address, port: from.port }));
  const timer = setInterval(() => server.sweep(), 10 * SECOND);
  return {
    server,
    port: socket.address().port,
    close: () => {
      clearInterval(timer);
      return new Promise((resolve) => socket.close(() => resolve()));
    },
  };
}
