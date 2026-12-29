import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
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
import type { Address, Attribute, StunMessage } from "../../src/supernode/stun.ts";
import { TurnServer, listenTurn } from "../../src/supernode/turn.ts";
import type { TurnCredentials, TurnLimits } from "../../src/supernode/turn.ts";

const PUBLIC_IP = "203.0.113.1";
const UDP = { type: Attr.RequestedTransport, value: Buffer.from([17, 0, 0, 0]) };
const peer = (port: number, ip = PUBLIC_IP) => ({
  type: Attr.XorPeerAddress,
  value: encodeXorAddress({ ip, port }),
});
const u32 = (type: number, n: number) => {
  const value = Buffer.alloc(4);
  value.writeUInt32BE(n);
  return { type, value };
};
const channelNumber = (n: number) => u32(Attr.ChannelNumber, n * 65536);

function setup(limits: Partial<TurnLimits> = {}) {
  const world = {
    now: 1_000_000_000_000,
    sent: [] as { data: Buffer; to: Address }[],
    advance(seconds: number) {
      world.now += seconds * 1000;
    },
  };
  const server = new TurnServer({
    publicIp: PUBLIC_IP,
    now: () => world.now,
    send: (data, to) => world.sent.push({ data: Buffer.from(data), to }),
    limits,
  });
  let nextPort = 1000;
  const client = (room: string, node: string, credentials = server.issue(room, node)) =>
    new Client(server, world.sent, { ip: "198.51.100.7", port: nextPort++ }, credentials);
  return { world, server, client };
}

/** 試験用の小さな TURN クライアント。 */
class Client {
  server: TurnServer;
  sent: { data: Buffer; to: Address }[];
  address: Address;
  credentials: TurnCredentials;
  nonce = Buffer.alloc(0);
  relayPort = 0;

  constructor(
    server: TurnServer,
    sent: { data: Buffer; to: Address }[],
    address: Address,
    credentials: TurnCredentials,
  ) {
    this.server = server;
    this.sent = sent;
    this.address = address;
    this.credentials = credentials;
  }

  get key() {
    const { username, password } = this.credentials;
    return createHash("md5").update(`${username}:vein:${password}`).digest();
  }

  /** 自分宛てに届いた最後のデータを取り出す。 */
  take(): Buffer | undefined {
    const i = this.sent.findLastIndex((s) => s.to.port === this.address.port && s.to.ip === this.address.ip);
    return i < 0 ? undefined : this.sent.splice(i, 1)[0]!.data;
  }

  raw(data: Buffer): Buffer | undefined {
    this.server.handle(data, this.address);
    return this.take();
  }

  request(method: number, attributes: Attribute[], transactionId = randomBytes(12)): StunMessage {
    const auth = [
      { type: Attr.Username, value: Buffer.from(this.credentials.username) },
      { type: Attr.Realm, value: Buffer.from("vein") },
      { type: Attr.Nonce, value: this.nonce },
    ];
    const message = { method, class: Class.Request, transactionId, attributes: [...attributes, ...auth] };
    const reply = decode(this.raw(encode(message, this.key))!);
    assert.ok(reply);
    return reply;
  }

  challenge(): StunMessage {
    const message = { method: Method.Allocate, class: Class.Request, transactionId: randomBytes(12), attributes: [UDP] };
    const reply = decode(this.raw(encode(message))!)!;
    this.nonce = Buffer.from(find(reply, Attr.Nonce)!);
    return reply;
  }

  allocate(attributes: Attribute[] = [UDP]): StunMessage {
    this.challenge();
    const reply = this.request(Method.Allocate, attributes);
    const relayed = find(reply, Attr.XorRelayedAddress);
    if (relayed) this.relayPort = (decodeXorAddress(relayed) as Address).port;
    return reply;
  }

  send(to: number, data: Buffer, ip = PUBLIC_IP): void {
    const attributes = [peer(to, ip), { type: Attr.Data, value: data }];
    this.server.handle(
      encode({ method: Method.Send, class: Class.Indication, transactionId: randomBytes(12), attributes }),
      this.address,
    );
  }
}

const errorCode = (m: StunMessage) => {
  const v = find(m, Attr.ErrorCode);
  return v ? v[2]! * 100 + v[3]! : 0;
};
const ok = (m: StunMessage) => assert.equal(errorCode(m), 0);

/** 互いに許可した 2 つの割り当て。 */
function pair(s: ReturnType<typeof setup>, roomA = "r1", roomB = "r1") {
  const a = s.client(roomA, "a");
  const b = s.client(roomB, "b");
  ok(a.allocate());
  ok(b.allocate());
  ok(a.request(Method.CreatePermission, [peer(b.relayPort)]));
  ok(b.request(Method.CreatePermission, [peer(a.relayPort)]));
  return { a, b };
}

test("Binding に、外から見たアドレスを返す", () => {
  const c = setup().client("r1", "a");
  const reply = decode(
    c.raw(encode({ method: Method.Binding, class: Class.Request, transactionId: randomBytes(12), attributes: [] }))!,
  )!;
  assert.deepEqual(decodeXorAddress(find(reply, Attr.XorMappedAddress)!), c.address);
});

test("認証しないと 401、正しく認証すると割り当てられる", () => {
  const c = setup().client("r1", "a");
  assert.equal(errorCode(c.challenge()), 401);
  const reply = c.allocate();
  ok(reply);
  assert.ok(verifyIntegrity(reply, c.key));
  assert.equal(find(reply, Attr.Lifetime)!.readUInt32BE(0), 600);
  assert.equal((decodeXorAddress(find(reply, Attr.XorRelayedAddress)!) as Address).ip, PUBLIC_IP);
});

test("間違った認証情報、他人の nonce、古い nonce を拒否する", () => {
  const s = setup();
  const { username } = s.server.issue("r1", "x");
  assert.equal(errorCode(s.client("r1", "x", { username, password: "wrong", rate: 1 }).allocate()), 401);
  assert.equal(errorCode(s.client("r1", "x", { username: "1:none", password: "", rate: 1 }).allocate()), 401);
  const a = s.client("r1", "a");
  const b = s.client("r1", "b");
  a.challenge();
  b.nonce = a.nonce;
  assert.equal(errorCode(b.request(Method.Allocate, [UDP])), 438);
  s.world.advance(3601);
  assert.equal(errorCode(a.request(Method.Allocate, [UDP])), 438);
});

test("期限切れの認証情報では割り当てられないが、使用中なら更新できる", () => {
  const s = setup();
  const c = s.client("r1", "a");
  const late = s.client("r1", "a", c.credentials);
  ok(c.allocate());
  for (let i = 0; i < 8; i++) {
    s.world.advance(500);
    s.server.sweep();
    c.challenge();
    ok(c.request(Method.Refresh, []));
  }
  assert.equal(errorCode(late.allocate()), 401);
});

test("Allocate の再送には同じ応答、別の要求には 437", () => {
  const c = setup().client("r1", "a");
  c.challenge();
  const id = randomBytes(12);
  const first = c.request(Method.Allocate, [UDP], id);
  const again = c.request(Method.Allocate, [UDP], id);
  assert.deepEqual(find(first, Attr.XorRelayedAddress), find(again, Attr.XorRelayedAddress));
  assert.equal(errorCode(c.request(Method.Allocate, [UDP])), 437);
});

test("対応しない要求に、規格どおりのエラーを返す", () => {
  const s = setup();
  const code = (attributes: Attribute[]) => errorCode(s.client("r1", "a").allocate(attributes));
  assert.equal(code([]), 400);
  assert.equal(code([{ type: Attr.RequestedTransport, value: Buffer.from([6, 0, 0, 0]) }]), 442);
  assert.equal(code([UDP, { type: Attr.RequestedAddressFamily, value: Buffer.from([2, 0, 0, 0]) }]), 440);
  const reply = s.client("r1", "a").allocate([UDP, { type: 0x0018, value: Buffer.from([0]) }]);
  assert.equal(errorCode(reply), 420);
  assert.deepEqual(find(reply, Attr.UnknownAttributes), Buffer.from([0, 0x18]));
});

test("同じルームの割り当ての間で、両方向に届く", () => {
  const { a, b } = pair(setup());
  a.send(b.relayPort, Buffer.from("hello"));
  const m = decode(b.take()!)!;
  assert.equal(m.method, Method.Data);
  assert.equal(find(m, Attr.Data)!.toString(), "hello");
  assert.deepEqual(decodeXorAddress(find(m, Attr.XorPeerAddress)!), { ip: PUBLIC_IP, port: a.relayPort });
  b.send(a.relayPort, Buffer.from("hi"));
  assert.equal(find(decode(a.take()!)!, Attr.Data)!.toString(), "hi");
});

test("チャネルで届く。期限が切れると届かない", () => {
  const s = setup();
  const { a, b } = pair(s);
  ok(a.request(Method.ChannelBind, [channelNumber(0x4001), peer(b.relayPort)]));
  ok(b.request(Method.ChannelBind, [channelNumber(0x4002), peer(a.relayPort)]));
  const packet = Buffer.from("400100036162630000", "hex");
  a.server.handle(packet, a.address);
  assert.deepEqual(b.take(), Buffer.from("40020003616263", "hex"));
  // 長さが実際より大きいもの、知らない番号は捨てる。
  a.server.handle(Buffer.from("4001ffff6162", "hex"), a.address);
  a.server.handle(Buffer.from("4005000161", "hex"), a.address);
  assert.equal(b.take(), undefined);
  s.world.advance(599);
  ok(a.request(Method.CreatePermission, [peer(b.relayPort)]));
  ok(b.request(Method.CreatePermission, [peer(a.relayPort)]));
  s.world.advance(2);
  a.server.handle(packet, a.address);
  assert.equal(b.take(), undefined);
});

test("チャネルの番号と相手の組は、途中で変えられない", () => {
  const { a, b } = pair(setup());
  ok(a.request(Method.ChannelBind, [channelNumber(0x4001), peer(b.relayPort)]));
  ok(a.request(Method.ChannelBind, [channelNumber(0x4001), peer(b.relayPort)]));
  assert.equal(errorCode(a.request(Method.ChannelBind, [channelNumber(0x4001), peer(1)])), 400);
  assert.equal(errorCode(a.request(Method.ChannelBind, [channelNumber(0x4002), peer(b.relayPort)])), 400);
  assert.equal(errorCode(a.request(Method.ChannelBind, [channelNumber(0x5000), peer(2)])), 400);
});

test("このサーバー以外の宛先を拒否する", () => {
  const s = setup();
  const { a } = pair(s);
  for (const ip of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "192.168.0.1", "8.8.8.8", "0.0.0.0"]) {
    assert.equal(errorCode(a.request(Method.CreatePermission, [peer(80, ip)])), 403, ip);
    assert.equal(errorCode(a.request(Method.CreatePermission, [peer(80), peer(80, ip)])), 403, ip);
    assert.equal(errorCode(a.request(Method.ChannelBind, [channelNumber(0x4001), peer(80, ip)])), 403, ip);
    a.send(80, Buffer.from("x"), ip);
  }
  assert.deepEqual(s.world.sent, []);
});

test("別のルーム、許可していない相手、存在しない番号には届かない", () => {
  const s = setup();
  const other = pair(s, "r1", "r2");
  other.a.send(other.b.relayPort, Buffer.from("x"));
  const c = s.client("r1", "c");
  ok(c.allocate());
  other.a.send(c.relayPort, Buffer.from("x"));
  c.send(other.a.relayPort, Buffer.from("x"));
  other.a.send(1, Buffer.from("x"));
  assert.deepEqual(s.world.sent, []);
});

test("許可は 300 秒、割り当ては 600 秒で切れる", () => {
  const s = setup();
  const { a, b } = pair(s);
  s.world.advance(301);
  a.send(b.relayPort, Buffer.from("x"));
  assert.equal(b.take(), undefined);
  s.world.advance(300);
  assert.equal(errorCode(a.request(Method.Refresh, [])), 437);
  s.server.sweep();
  assert.equal(s.server.allocationCount, 0);
});

test("Refresh の 0 と、ルームからの離脱で割り当てが消える", () => {
  const s = setup();
  const { a, b } = pair(s);
  ok(a.request(Method.Refresh, [u32(Attr.Lifetime, 0)]));
  assert.equal(s.server.allocationCount, 1);
  s.server.revoke("r1", "b");
  assert.equal(s.server.allocationCount, 0);
  assert.equal(errorCode(b.allocate()), 401);
});

test("他人の認証情報で、割り当てを操作できない", () => {
  const s = setup();
  const { a } = pair(s);
  const thief = s.client("r1", "c");
  thief.address = a.address;
  thief.challenge();
  assert.equal(errorCode(thief.request(Method.Refresh, [u32(Attr.Lifetime, 0)])), 441);
});

test("割り当ての数、中継量、認証前の応答に上限がある", () => {
  const s = setup({ allocationsPerNode: 2, nodeRate: 1000, unauthenticated: { perSecond: 20, burst: 20 } });
  const { a, b } = pair(s);
  const second = s.client("r1", "a");
  ok(second.allocate());
  assert.equal(errorCode(s.client("r1", "a").allocate()), 486);

  let received = 0;
  for (let i = 0; i < 20; i++) {
    a.send(b.relayPort, Buffer.alloc(100));
    if (b.take()) received++;
  }
  assert.equal(received, 10);
  s.world.advance(1);
  a.send(b.relayPort, Buffer.alloc(100));
  assert.ok(b.take());

  const binding = { method: Method.Binding, class: Class.Request, transactionId: randomBytes(12), attributes: [] };
  let replies = 0;
  for (let i = 0; i < 100; i++) if (a.raw(encode(binding))) replies++;
  assert.equal(replies, 20);
});

test("同じ NAT の内側から 10 人が一斉に入っても、応答を捨てない", () => {
  const s = setup();
  // 1 人が 9 人と繋がるので、接続は 90 本。それぞれが、2 つの網（Wi-Fi と有線など）から問い合わせる。
  const binding = { method: Method.Binding, class: Class.Request, transactionId: randomBytes(12), attributes: [] };
  for (let i = 0; i < 180; i++) {
    const c = s.client("r1", `n${i % 10}`);
    assert.ok(c.raw(encode(binding)), `${i} 本目の問い合わせに応答がない`);
    ok(c.allocate());
  }
});

test("乱数と、1 ビット壊れた要求で例外を投げない", () => {
  const s = setup({ unauthenticated: null });
  const { a, b } = pair(s);
  const valid = encode({
    method: Method.Send,
    class: Class.Indication,
    transactionId: randomBytes(12),
    attributes: [peer(b.relayPort), { type: Attr.Data, value: Buffer.from("x") }],
  }).subarray(0, -8);
  valid.writeUInt16BE(valid.length - 20, 2);
  for (let i = 0; i < valid.length * 8; i++) {
    const broken = Buffer.from(valid);
    broken[i >> 3]! ^= 1 << (i & 7);
    s.server.handle(broken, a.address);
  }
  for (let i = 0; i < 20000; i++) s.server.handle(randomBytes(i % 64), a.address);
});

test("実際の UDP で応答する", async () => {
  const turn = await listenTurn({ host: "127.0.0.1", port: 0, publicIp: "127.0.0.1" });
  const socket = createSocket("udp4");
  socket.send(
    encode({ method: Method.Binding, class: Class.Request, transactionId: randomBytes(12), attributes: [] }),
    turn.port,
    "127.0.0.1",
  );
  const [data] = await once(socket, "message");
  const mapped = decodeXorAddress(find(decode(data)!, Attr.XorMappedAddress)!);
  assert.deepEqual(mapped, { ip: "127.0.0.1", port: socket.address().port });
  socket.close();
  await turn.close();
});
