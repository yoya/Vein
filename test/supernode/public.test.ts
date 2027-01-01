import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import { isIPv4 } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { connect as connectTls } from "node:tls";
import { WebSocket } from "ws";
import { clientIp, limitKey } from "../../src/supernode/client-ip.ts";
import { ConfigError, isPrivateIp, readConfig } from "../../src/supernode/config.ts";
import { listenPublic } from "../../src/supernode/listen.ts";
import { Hub } from "../../src/supernode/hub.ts";
import type { Moderation } from "../../src/supernode/hub.ts";
import { watchModeration } from "../../src/supernode/main-public.ts";
import { publicRoomId } from "../../src/protocol/room.ts";

const TLS = { url: "wss://vein.example.org", publicIp: "203.0.113.5", tls: { cert: "c", key: "k" } };
const PROXY = { url: "wss://vein.example.org", publicIp: "203.0.113.5", proxies: ["127.0.0.1", "10.0.0.0/24"] };
const read = (value: unknown) => readConfig(JSON.stringify(value));

test("公開用の設定を読み、書かなかった項目には安全な値を使う", () => {
  const tls = read(TLS);
  assert.deepEqual(
    [tls.url, tls.host, tls.port, tls.turnName, tls.turnBind, tls.turnPort, tls.nodes, tls.relayMbps],
    ["wss://vein.example.org:4848/", undefined, 4848, "vein.example.org", "0.0.0.0", 3478, 300, 200],
  );
  assert.deepEqual([tls.publicRooms, tls.publicList], [false, false], "許していない公開ルームが使える");
  const open = read({ ...TLS, publicRooms: true, publicList: true });
  assert.deepEqual([open.publicRooms, open.publicList], [true, true]);
  const ports = (value: object) => { const { url, port } = read(value); return [url, port]; };
  assert.deepEqual(ports({ ...TLS, url: "wss://vein.example.org:8443" }), ["wss://vein.example.org:8443/", 8443], "URL のポートに合わせる");
  assert.deepEqual(ports({ ...TLS, url: "wss://vein.example.org:443" }), ["wss://vein.example.org/", 443], "443 を直接使う");
  assert.deepEqual(ports({ ...TLS, port: 443 }), ["wss://vein.example.org/", 443]);
  assert.deepEqual(ports({ ...TLS, port: 9000 }), ["wss://vein.example.org/", 9000], "443 を別のポートに転送している");
  const proxy = read(PROXY);
  assert.deepEqual([proxy.url, proxy.host, proxy.port], ["wss://vein.example.org/", "127.0.0.1", 4848], "外からは 443、中では 4848");
});

test("公開用の設定に少しでもおかしな点があれば、起動しない", () => {
  const wrong: Record<string, unknown> = {
    "TLS もプロキシもない": { ...TLS, tls: undefined },
    "TLS とプロキシの両方": { ...TLS, proxies: ["127.0.0.1"] },
    "公開 IP がない": { ...TLS, publicIp: undefined },
    "公開 IP が自分だけ": { ...TLS, publicIp: "127.0.0.1" },
    "公開 IP が IPv6": { ...TLS, publicIp: "2001:db8::1" },
    "公開 IP が 0.0.0.0": { ...TLS, publicIp: "0.0.0.0" },
    "暗号化しない URL": { ...TLS, url: "ws://vein.example.org" },
    "URL に利用者名": { ...TLS, url: "wss://a@vein.example.org" },
    "綴りの誤り": { ...TLS, turnport: 3478 },
    "ポートが文字列": { ...TLS, port: "443" },
    "ポートが範囲外": { ...TLS, port: 70000 },
    "鍵がない": { ...TLS, tls: { cert: "c" } },
    "プロキシが空": { ...PROXY, proxies: [] },
    "誰でもプロキシ": { ...PROXY, proxies: ["0.0.0.0/0"] },
    "プロキシが名前": { ...PROXY, proxies: ["localhost"] },
    "公開ルームが文字列": { ...TLS, publicRooms: "true" },
    "閉鎖するルームが文字列": { ...TLS, closedRooms: "広場" },
    "使えないルーム名": { ...TLS, hiddenRooms: [""] },
    "全員を拒否": { ...TLS, deniedIps: ["0.0.0.0/0"] },
    "全員の上限を外す": { ...TLS, unlimitedIps: ["::/0"] },
    "拒否が名前": { ...TLS, deniedIps: ["example.org"] },
    "一覧だけ": { ...TLS, publicList: true },
    "一覧": [],
    "null": null,
  };
  for (const [what, value] of Object.entries(wrong)) assert.throws(() => read(value), ConfigError, what);
  assert.throws(() => readConfig("{"), ConfigError);
});

test("プロキシが伝えた元の IP だけを信じ、名乗りは信じない", () => {
  const { proxies } = read(PROXY);
  const ip = (remoteAddress: string, forwarded?: string) =>
    clientIp({ socket: { remoteAddress }, headers: { "x-forwarded-for": forwarded } } as unknown as IncomingMessage, proxies);
  assert.equal(ip("127.0.0.1", "198.51.100.7"), "198.51.100.7");
  assert.equal(ip("::ffff:127.0.0.1", "198.51.100.7"), "198.51.100.7");
  assert.equal(ip("127.0.0.1", "1.1.1.1, 198.51.100.7"), "198.51.100.7", "左側は相手が書いたもの");
  assert.equal(ip("127.0.0.1", "198.51.100.7, 10.0.0.3"), "198.51.100.7", "プロキシを 2 段通ったとき");
  assert.equal(ip("127.0.0.1", "2001:db8::7"), "2001:db8::7");
  assert.equal(ip("198.51.100.7", "1.1.1.1"), null, "プロキシを通らない接続");
  for (const bad of [undefined, "", "unknown", "10.0.0.3", "1.1.1.1, x"]) assert.equal(ip("127.0.0.1", bad), null);
});

test("IPv6 では、1 つの回線を 1 人として数える", () => {
  assert.equal(limitKey("198.51.100.7"), "198.51.100.7");
  assert.equal(limitKey("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2::/64");
  assert.equal(limitKey("2001:db8:1:2::9"), limitKey("2001:0db8:0001:0002:ffff::"));
  assert.notEqual(limitKey("2001:db8:1:3::9"), limitKey("2001:db8:1:2::9"));
  assert.equal(limitKey("::1"), "0:0:0:0::/64");
  assert.equal(limitKey("fe80::1%en0"), "fe80:0:0:0::/64");
});

test("公開できないアドレスを見分ける", () => {
  for (const ip of ["10.1.2.3", "192.168.0.2", "172.16.0.1", "172.31.0.1", "169.254.1.1", "100.64.0.1"]) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ["203.0.113.5", "172.32.0.1", "100.128.0.1", "11.0.0.1"]) assert.ok(isIPv4(ip) && !isPrivateIp(ip), ip);
});

async function freePort(): Promise<number> {
  const free = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => free.once("listening", resolve));
  const { port } = free.address() as AddressInfo;
  await new Promise((resolve) => free.close(resolve));
  return port;
}

const hasOpenssl = spawnSync("openssl", ["version"]).status === 0;
test("証明書が新しくなれば、止めずに切り替える。壊れていれば前のものを使う", { skip: !hasOpenssl }, async (t) => {
  const work = await mkdtemp(join(tmpdir(), "vein-tls-"));
  const tls = { cert: join(work, "cert.pem"), key: join(work, "key.pem") };
  const issue = (name: string) =>
    spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${name}`, "-keyout", tls.key, "-out", tls.cert]);
  issue("first");
  t.mock.method(console, "log", () => {});
  const errors = t.mock.method(console, "error", () => {});
  const port = await freePort();
  const config = read({ ...TLS, tls, port, host: "127.0.0.1", turnBind: "127.0.0.1" });
  const supernode = await listenPublic({ ...config, turnPort: 0 }, { certificateCheck: 50 });
  const served = () =>
    new Promise<string>((resolve, reject) => {
      const socket = connectTls({ port, host: "127.0.0.1", rejectUnauthorized: false }, () => {
        resolve(String(socket.getPeerCertificate().subject.CN));
        socket.destroy();
      });
      socket.on("error", reject);
    });
  const until = async (condition: () => boolean | Promise<boolean>) => {
    for (let i = 0; !(await condition()); i++) {
      assert.ok(i < 100, "時間内に起きない");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  try {
    assert.equal(await served(), "first");
    issue("second");
    await until(async () => (await served()) === "second");
    for (const broken of ["壊れた証明書", ""]) {
      await writeFile(tls.cert, broken);
      const before = errors.mock.callCount();
      await until(() => errors.mock.callCount() > before + 1);
      assert.equal(await served(), "second");
    }
  } finally {
    await supernode.close();
    await rm(work, { recursive: true, force: true });
  }
});

test("プロキシ経由の公開用：元の IP ごとに上限が働き、プロキシを通らないものは断る", async () => {
  const port = await freePort();
  // 試験なので、外からは届かないようにする。
  const supernode = await listenPublic({ ...read({ ...PROXY, port, turnBind: "127.0.0.1" }), turnPort: 0 });
  const sockets: WebSocket[] = [];
  /** 最初に届いた種類。繋がらなければ、HTTP の番号。 */
  const connect = (headers: Record<string, string>) =>
    new Promise<string>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/`, { headers });
      sockets.push(socket);
      socket.on("message", (data) => resolve(JSON.parse(String(data)).reason ?? JSON.parse(String(data)).type));
      socket.on("unexpected-response", (_, response) => resolve(String(response.statusCode)));
      socket.on("error", () => {});
    });
  try {
    assert.equal(await connect({}), "403");
    const same = await Promise.all(Array.from({ length: 21 }, (_, i) => connect({ "x-forwarded-for": `9.9.9.${i}, 198.51.100.7` })));
    assert.equal(same.filter((r) => r === "hello").length, 20);
    assert.equal(same.filter((r) => r === "rate-limited").length, 1);
    assert.equal(await connect({ "x-forwarded-for": "198.51.100.8" }), "hello");
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 426, "ページは配らない");
  } finally {
    for (const socket of sockets) socket.terminate();
    await supernode.close();
  }
});

test("設定ファイルの閉鎖・除外・拒否は、起動し直さずに効く。誤りがあれば、前のものを使う", async (t) => {
  const work = await mkdtemp(join(tmpdir(), "vein-config-"));
  const file = join(work, "vein.json");
  t.mock.method(console, "log", () => {});
  const errors = t.mock.method(console, "error", () => {});
  const got: Moderation[] = [];
  const hub = { moderate: (m: Moderation) => void got.push(m) } as unknown as Hub;
  const first = JSON.stringify(TLS);
  await writeFile(file, first);
  const stop = watchModeration(file, first, hub, 20);
  const until = async (condition: () => boolean) => {
    for (let i = 0; !condition(); i++) {
      assert.ok(i < 200, "時間内に起きない");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  try {
    await writeFile(file, "{");
    await until(() => errors.mock.callCount() > 0);
    assert.equal(got.length, 0);
    await writeFile(file, JSON.stringify({ ...TLS, closedRooms: [" 広場 "], hiddenRooms: ["裏"], deniedIps: ["198.51.100.0/24"], unlimitedIps: ["203.0.113.7"] }));
    await until(() => got.length > 0);
    assert.ok(got[0]!.closedRooms.has(await publicRoomId("広場")) && got[0]!.hiddenRooms.has(await publicRoomId("裏")));
    assert.ok(got[0]!.deniedIps.check("198.51.100.7"));
    assert.ok(got[0]!.unlimitedIps.check("203.0.113.7") && !got[0]!.unlimitedIps.check("198.51.100.7"));
  } finally {
    stop();
    await rm(work, { recursive: true, force: true });
  }
});
