// 試作 P1：中継を強制したとき、ブラウザ同士が Vein の中継だけで繋がるかを確かめる。
//
//   npm run try:relay            手元の 127.0.0.1 だけで受け付ける
//   npm run try:relay -- --host 192.168.1.10             指定した自分の IP アドレスで受け付ける
//   npm run try:relay -- --port 8788 --turn-port 3479    2 つ目を同時に動かす
//
// /lab?nodes=6 を開くと、1 つのページの中で 6 ノードを動かす。mode と hold も付けられる。
//
// 2 つのブラウザで表示された URL を開いて「始める」を押すと、同じ URL の 2 つが組になる。
// URL に付けられるもの：
//   ?mode=relay     中継だけを使う（省略時）
//   ?mode=blocked   普通の設定で、直接の経路だけを塞ぐ
//   ?mode=direct    普通の設定。直接繋がるはず
//   ?hold=660       試験の後、指定した秒数だけ繋がり続けるかを確かめる
//   ?auto           「始める」を押さずに始める（自動試験用。音声は別途、自動再生の許可が要る）

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { listenTurn } from "../../src/supernode/turn.ts";

const { values: args } = parseArgs({
  options: {
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "8787" },
    "turn-port": { type: "string", default: "3478" },
  },
});
const { host } = args;
const httpPort = Number(args.port);
const turnPort = Number(args["turn-port"]);

const turn = await listenTurn({ host, port: turnPort, publicIp: host });
const pages = new Map([
  ["/", await readFile(new URL("./index.html", import.meta.url))],
  ["/lab", await readFile(new URL("./lab.html", import.meta.url))],
]);

/** 組ごとの郵便受け。相手が受け取りに来るまで、メッセージを置いておく。 */
const pairs = new Map<string, [string[], string[]]>();
const open = new Map<string, string>();
let count = 0;

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const page = pages.get(url.pathname);
  if (request.method === "GET" && page) {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(page);
    return;
  }
  if (request.method === "POST" && url.pathname === "/join") {
    // auto の有無は、組み合わせに影響させない。
    url.searchParams.delete("auto");
    const group = url.searchParams.toString();
    const waiting = open.get(group);
    const side = waiting === undefined ? 0 : 1;
    const id = waiting ?? String(++count);
    if (side === 1) {
      open.delete(group);
    } else {
      open.set(group, id);
      pairs.set(id, [[], []]);
    }
    const credentials = turn.server.issue(id, String(side));
    response.end(JSON.stringify({ id, side, urls: `turn:${host}:${turn.port}?transport=udp`, ...credentials }));
    return;
  }
  const boxes = pairs.get(url.searchParams.get("id") ?? "");
  const side = url.searchParams.get("side") === "0" ? 0 : 1;
  if (boxes && request.method === "GET" && url.pathname === "/signal") {
    // 待たせずに返す。待たせると、同じブラウザからの接続数の上限（6 本）に達して、
    // 多くのノードを同時に動かせない。
    response.end(`[${boxes[side].splice(0).join(",")}]`);
    return;
  }
  if (request.method === "POST" && (url.pathname === "/signal" || url.pathname === "/result")) {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (url.pathname === "/result") {
      console.log(body);
    } else {
      boxes?.[side === 0 ? 1 : 0].push(body);
    }
    response.end();
    return;
  }
  response.statusCode = 404;
  response.end();
});
server.listen(httpPort, host, () => {
  console.log(`2 つのブラウザで開いてください: http://${host}:${httpPort}/`);
  console.log(`1 つのページで複数のノードを動かす: http://${host}:${httpPort}/lab?nodes=6`);
});
