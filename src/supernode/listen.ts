// スーパーノードの起動。WebSocket と UDP を、参加の受付と中継に繋ぐ。

import { WebSocketServer } from "ws";
import type { AddressInfo } from "node:net";
import { MAX_MESSAGE_SIZE } from "../protocol/messages.ts";
import { Hub } from "./hub.ts";
import type { HubLimits } from "./hub.ts";
import { listenTurn } from "./turn.ts";
import type { TurnServer } from "./turn.ts";

const MAX_BUFFERED = 1024 * 1024;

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
}

/** 手元用。この PC の中からだけ使える。 */
export async function listenLocal(options: LocalOptions): Promise<Supernode> {
  const host = "127.0.0.1";
  // 全ノードが同じ IP になるので、IP ごとの上限は使わない。
  const turn = await listenTurn({ host, port: options.turnPort, publicIp: host, limits: { unauthenticated: null } });
  const sockets = new WebSocketServer({ host, port: options.port, maxPayload: MAX_MESSAGE_SIZE });
  try {
    await new Promise<void>((resolve, reject) => {
      sockets.once("listening", resolve);
      sockets.once("error", reject);
    });
  } catch (error) {
    await turn.close();
    throw error;
  }
  sockets.on("error", (error) => console.error("supernode: エラー", error));
  const { port } = sockets.address() as AddressInfo;
  const hub = new Hub({
    turn: turn.server,
    turnUrls: [`stun:${host}:${turn.port}`, `turn:${host}:${turn.port}?transport=udp`],
    servers: [`ws://localhost:${port}/`, `ws://${host}:${port}/`, ...(options.extraServers ?? [])],
    limits: { perIp: null, ...options.limits },
  });

  sockets.on("connection", (socket, request) => {
    const session = hub.open({
      ip: request.socket.remoteAddress ?? "",
      send: (text) => {
        // 受け取らない相手のために、ためこみ続けない。
        if (socket.bufferedAmount > MAX_BUFFERED) socket.terminate();
        else socket.send(text);
      },
      close: () => socket.close(),
    });
    socket.on("message", (data, isBinary) => {
      if (isBinary) session.fail("bad-request");
      else void session.receive(data.toString());
    });
    socket.on("close", () => session.close());
    socket.on("error", () => socket.terminate());
  });
  const timer = setInterval(() => hub.sweep(), 1000);

  return {
    url: `ws://${host}:${port}/`,
    turnPort: turn.port,
    hub,
    turn: turn.server,
    disconnectAll: () => {
      for (const socket of sockets.clients) socket.terminate();
    },
    close: async () => {
      clearInterval(timer);
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      await turn.close();
    },
  };
}
