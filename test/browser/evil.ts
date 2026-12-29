// 悪意のあるスーパーノードの代わり。本物との間に入って、メッセージを書き換える。

import { createHash } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import type { AddressInfo } from "node:net";
import { toBase64Url } from "../../src/protocol/bytes.ts";
import { createIdentity } from "../../src/protocol/identity.ts";
import type { Identity } from "../../src/protocol/identity.ts";
import { SIGNAL_LABEL, signalParts } from "../../src/protocol/messages.ts";
import type { Member } from "../../src/protocol/messages.ts";

export type Attack = "none" | "fingerprint" | "impostor" | "swap-key" | "replay";
const ATTACKS: Attack[] = ["none", "fingerprint", "impostor", "swap-key", "replay"];

export interface Evil {
  url(attack: Attack): string;
  /** 本物が自分の URL として認める必要があるもの。 */
  urls: string[];
  forwardTo(url: string): void;
  close(): void;
}

export async function listenEvil(): Promise<Evil> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const url = (attack: Attack) => `ws://127.0.0.1:${port}/${attack}`;
  const mine = await createIdentity();
  let target = "";

  server.on("connection", (client, request) => {
    const attack = request.url!.slice(1) as Attack;
    const upstream = new WebSocket(target);
    const queue: string[] = [];
    let roomId = "";
    client.on("message", (data) => {
      const text = data.toString();
      const message = JSON.parse(text);
      if (message.type === "join") roomId = message.roomId;
      if (upstream.readyState === WebSocket.OPEN) upstream.send(text);
      else queue.push(text);
    });
    upstream.on("open", () => queue.splice(0).forEach((t) => upstream.send(t)));
    // 書き換えは非同期なので、届いた順を保つ。
    let chain = Promise.resolve();
    upstream.on("message", (data) => {
      chain = chain.then(async () => {
        const message = JSON.parse(data.toString());
        const out = await tamper(attack, message, roomId, mine);
        for (const m of out) if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(m));
        if (attack === "replay" && message.type === "signal" && JSON.parse(message.body).kind === "offer") {
          // 繋がった後で、同じ offer をもう一度送る。署名は正しい。
          setTimeout(() => client.readyState === WebSocket.OPEN && client.send(JSON.stringify(message)), 1500);
        }
      });
    });
    client.on("close", () => upstream.close());
    upstream.on("close", () => client.close());
    for (const s of [client, upstream]) s.on("error", () => s.terminate());
  });

  return {
    url,
    urls: ATTACKS.map(url),
    forwardTo: (value) => { target = value; },
    close: () => {
      for (const c of server.clients) c.terminate();
      server.close();
    },
  };
}

/** 書き換えた後の offer のハッシュから、元のハッシュを引く。 */
const originals = new Map<string, string>();
const hash = (sdp: string) => createHash("sha256").update(sdp).digest("base64url");

// 書き換える相手なので、型は決めない。
async function tamper(attack: Attack, m: any, roomId: string, mine: Identity): Promise<unknown[]> {
  if (attack === "fingerprint" && m.type === "signal") {
    const body = JSON.parse(m.body);
    if (body.sdp) {
      const original = hash(body.sdp);
      body.sdp = body.sdp.replace(/(a=fingerprint:sha-256 )([0-9A-F]{2})/g, (_: string, a: string, b: string) =>
        a + (b === "00" ? "11" : "00"));
      originals.set(hash(body.sdp), original);
      // answer に入っている offer のハッシュも、辻褄を合わせる。残る守りは署名だけになる。
      if (body.offer) body.offer = originals.get(body.offer) ?? body.offer;
    }
    return [{ ...m, body: JSON.stringify(body) }];
  }
  if (attack === "impostor") {
    // 自分の鍵で参加者を装い、自分で正しく署名する。ルーム鍵を知らないので、証明だけは作れない。
    const fake = (member: Member) => ({ ...member, nodeId: mine.nodeId, publicKey: toBase64Url(mine.publicKey) });
    if (m.type === "welcome") return [{ ...m, members: m.members.map(fake) }];
    if (m.type === "member-join") return [{ ...m, member: fake(m.member) }];
    if (m.type === "signal") {
      const signature = await mine.sign(SIGNAL_LABEL, ...signalParts(roomId, mine.nodeId, m.to ?? mine.nodeId, m.body));
      return [{ ...m, from: mine.nodeId, signature: toBase64Url(signature) }];
    }
  }
  if (attack === "swap-key") {
    // 名乗る ID はそのままで、鍵だけをすり替える。
    const swap = (member: Member) => ({ ...member, publicKey: toBase64Url(mine.publicKey) });
    if (m.type === "welcome") return [{ ...m, members: m.members.map(swap) }];
    if (m.type === "member-join") return [{ ...m, member: swap(m.member) }];
  }
  return [m];
}
