// スーパーノードの起動。WebSocket と UDP を、参加の受付と中継に繋ぐ。

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, RequestListener, Server } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { MAX_MESSAGE_SIZE } from "../protocol/messages.ts";
import { clientIp } from "./client-ip.ts";
import type { PublicConfig } from "./config.ts";
import { publicRoomId } from "../protocol/room.ts";
import { Hub, PUBLIC_ROOM_LIMITS, STANDING_ROOM } from "./hub.ts";
import type { HubLimits } from "./hub.ts";
import { listenTurn } from "./turn.ts";
import type { TurnListener, TurnServer } from "./turn.ts";

const MAX_BUFFERED = 1024 * 1024;
const MAX_CONNECTIONS = 2000;
const TLS_HANDSHAKE_TIMEOUT = 10_000;
const CERTIFICATE_CHECK = 60 * 60 * 1000;

export interface Supernode {
  url: string;
  turnPort: number;
  hub: Hub;
  turn: TurnServer;
  /** 今の接続をすべて切る。試験で、切断と再接続を確かめるために使う。 */
  disconnectAll(): void;
  close(): Promise<void>;
}

export interface LocalOptions {
  port: number;
  turnPort: number;
  limits?: Partial<HubLimits>;
  /** 自分のほかに、自分の URL として認めるもの。 */
  extraServers?: string[];
  /** 同じポートで画面も配るとき。 */
  onRequest?: RequestListener;
}

/** 手元用。この PC の中からだけ使える。 */
export async function listenLocal(options: LocalOptions): Promise<Supernode> {
  const host = "127.0.0.1";
  // 全ノードが同じ IP になるので、IP ごとの上限は使わない。
  const turn = await listenTurn({ host, port: options.turnPort, publicIp: host, limits: { unauthenticated: null } });
  const server = createServer();
  const port = await listen(server, host, options.port, turn);
  const hub = new Hub({
    turn: turn.server,
    turnUrls: turnUrls(host, turn.port),
    servers: [`ws://localhost:${port}/`, `ws://${host}:${port}/`, ...(options.extraServers ?? [])],
    limits: { perIp: null, publicRooms: { ...PUBLIC_ROOM_LIMITS, standing: await standingRoom() }, ...options.limits },
  });
  return serve(server, hub, turn, `ws://${host}:${port}/`, (request) => clientIp(request, undefined), options.onRequest);
}

export interface PublicOptions {
  /** 同じポートで画面も配るとき。なければ配らない（F-55）。 */
  onRequest?: RequestListener;
  /** 証明書が変わっていないかを見る間隔。 */
  certificateCheck?: number;
}

/** 公開用。TLS を自分で受けるか、手前のプロキシに任せる。 */
export async function listenPublic(
  config: PublicConfig,
  { onRequest, certificateCheck = CERTIFICATE_CHECK }: PublicOptions = {},
): Promise<Supernode> {
  const { tls, proxies, publicIp, url } = config;
  const readTls = async (files: { cert: string; key: string }) => {
    const [cert, key] = [await readFile(files.cert, "utf8"), await readFile(files.key, "utf8")];
    // 書き換えの途中は空のことがある。空でも誤りにならず、証明書なしで動いてしまう。
    if (cert.trim() === "" || key.trim() === "") throw new Error("証明書か鍵のファイルが空");
    return { cert, key };
  };
  let current = tls && (await readTls(tls));
  const secure = current && createTlsServer({ ...current, handshakeTimeout: TLS_HANDSHAKE_TIMEOUT, minVersion: "TLSv1.2" });
  const server = secure ?? createServer();

  const turn = await listenTurn({
    host: config.turnBind,
    port: config.turnPort,
    publicIp,
    limits: { totalRate: (config.relayMbps * 1_000_000) / 8 },
  });
  await listen(server, config.host, config.port, turn);
  const publicRooms = config.publicRooms
    ? { ...PUBLIC_ROOM_LIMITS, list: config.publicList, ...(config.publicList && { standing: await standingRoom() }) }
    : null;
  const hub = new Hub({
    turn: turn.server,
    turnUrls: turnUrls(config.turnName, turn.port),
    servers: [url],
    limits: { nodes: config.nodes, publicRooms },
    log: (line) => console.log(`hub: ${line}`),
  });
  const supernode = serve(server, hub, turn, url, (request) => clientIp(request, proxies), onRequest);

  // 証明書は数十日ごとに更新される。止めずに、新しいものへ切り替える。
  const timer = setInterval(async () => {
    try {
      const next = await readTls(tls!);
      if (next.cert === current!.cert && next.key === current!.key) return;
      secure!.setSecureContext({ ...next, minVersion: "TLSv1.2" });
      current = next;
      console.log("supernode: 証明書を新しくした");
    } catch (error) {
      console.error("supernode: 証明書を読み直せない。前のものを使い続ける", error);
    }
  }, certificateCheck);
  if (!tls) clearInterval(timer);
  return {
    ...supernode,
    close: () => {
      clearInterval(timer);
      return supernode.close();
    },
  };
}

async function standingRoom(): Promise<{ id: string; name: string }> {
  return { id: await publicRoomId(STANDING_ROOM), name: STANDING_ROOM };
}

function turnUrls(host: string, port: number): string[] {
  return [`stun:${host}:${port}`, `turn:${host}:${port}?transport=udp`];
}

/** 実際のポートを返す。使えなければ、先に始めた中継も止める。 */
async function listen(server: Server, host: string | undefined, port: number, turn: TurnListener): Promise<number> {
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ port, ...(host !== undefined && { host }) }, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await turn.close();
    throw error;
  }
  server.maxConnections = MAX_CONNECTIONS;
  server.on("error", (error) => console.error("supernode: エラー", error));
  return (server.address() as AddressInfo).port;
}

function serve(
  server: Server,
  hub: Hub,
  turn: TurnListener,
  url: string,
  ipOf: (request: IncomingMessage) => string | null,
  onRequest: RequestListener = (_, response) => response.writeHead(426, { upgrade: "websocket" }).end("WebSocket only\n"),
): Supernode {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_SIZE });
  server.on("request", onRequest);
  server.on("upgrade", (request, socket, head) => {
    const ip = ipOf(request);
    if (ip === null) {
      warnProxy();
      socket.on("error", () => socket.destroy());
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (webSocket) => {
      const session = hub.open({
        ip,
        send: (text) => {
          // 受け取らない相手のために、ためこみ続けない。
          if (webSocket.bufferedAmount > MAX_BUFFERED) webSocket.terminate();
          else webSocket.send(text);
        },
        close: () => webSocket.close(),
      });
      webSocket.on("message", (data, isBinary) => {
        if (isBinary) session.fail("bad-request");
        else void session.receive(data.toString());
      });
      webSocket.on("close", () => session.close());
      webSocket.on("error", () => webSocket.terminate());
    });
  });
  let warned = false;
  const warnProxy = () => {
    if (!warned) console.error("supernode: プロキシ以外からの接続か、X-Forwarded-For のない接続を断った（以後は表示しない）");
    warned = true;
  };
  const timer = setInterval(() => hub.sweep(), 1000);

  return {
    url,
    turnPort: turn.port,
    hub,
    turn: turn.server,
    disconnectAll: () => {
      for (const socket of sockets.clients) socket.terminate();
    },
    close: async () => {
      clearInterval(timer);
      for (const socket of sockets.clients) socket.terminate();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await turn.close();
    },
  };
}
