// 試作 P2：符号化した音声を、署名付きの封筒のまま 4 段渡して、300 ミリ秒以内に届くかを測る。
//
//   npm run try:voice                Chrome と、macOS なら WebKit で測る
//   npm run try:voice -- --open      好きなブラウザで開くための URL を出す
//   npm run try:voice -- --engine chrome --seconds 30
//   npm run try:voice -- --only "2 通り"    名前にこの言葉を含む条件だけを測る
//   npm run try:voice -- --detail    段階ごとにかかった時間（中央・95%・最大）も出す
//
// 4 人が同時に話す。11 ノードを 1 つのページで動かすので、ほかの重い計算と同時に動かすと、結果が大きく悪くなる。
//
// 測るのは、音が話す人のマイクの処理に入ってから、聞く人の再生の処理を出るまで。
// マイクとスピーカーそのものの遅れは含まない。

import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { listenTurn } from "../../src/supernode/turn.ts";
import { servePages } from "../../test/browser/serve.ts";

const { values: args } = parseArgs({
  options: {
    open: { type: "boolean", default: false },
    engine: { type: "string" },
    detail: { type: "boolean", default: false },
    only: { type: "string", default: "" },
    seconds: { type: "string", default: "10" },
  },
});
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const seconds = Number(args.seconds);

/** frame は 1 回分の長さ、delay・jitter は 1 段ごとの片道の遅れと揺らぎ（ミリ秒）、loss は 1 段ごとの欠落（%）。
 * worker は音声の処理を Worker で行うこと、busy は、ページが塞がる時間（ミリ秒）。塞いだ後、同じ長さだけ空ける。 */
const usual = { frame: 40, hops: 4, width: 2, delay: 30, jitter: 0, loss: 1, talkers: 4, seconds };
const cases = [
  { name: "回線の遅れなし、1 段", ...usual, hops: 1, width: 1, delay: 0, loss: 0 },
  { name: "回線の遅れなし、4 段", ...usual, delay: 0, loss: 0 },
  { name: "目標の条件、1 本道", ...usual, width: 1 },
  { name: "目標の条件、2 通りの道", ...usual },
  { name: "Worker：2 通りの道", ...usual, worker: true },
  { name: "ページが忙しい、2 通りの道", ...usual, busy: 50 },
  { name: "Worker：ページが忙しい、2 通りの道", ...usual, busy: 50, worker: true },
  { name: "揺らぎ 20 ミリ秒", ...usual, jitter: 20 },
  { name: "Worker：揺らぎ 20 ミリ秒", ...usual, jitter: 20, worker: true },
  { name: "20 ミリ秒ごとに送る", ...usual, frame: 20 },
].filter((c) => c.name.includes(args.only));

const show = ({ options, result: r }: any) => console.log(
  r.error ? `  ${options.name}: 失敗 ${r.error}` :
  `  ${options.name}: 音が届くまで 中央 ${r.delay[0]}・95% ${r.delay[1]}・最大 ${r.delay[2]} ms、300 ms 以内 ${r.within300}%（${r.heard}/${r.pulses}）、` +
  `回線と受け渡し ${r.travel[0]}・${r.travel[1]}・${r.travel[2]} ms、欠落 ${r.lost}%、間に合わず ${r.late}%、封筒 ${r.envelope} バイト、出力 ${r.output} ms、経路 ${r.path}、署名の確認 毎秒 ${r.checks} 通${args.detail ? `\n    ${r.detail}` : ""}`);
let finished = () => {};
const turn = await listenTurn({ host: "127.0.0.1", port: 0, publicIp: "127.0.0.1", limits: { unauthenticated: null } });
let nodes = 0;
const server = await servePages(0, { "/": new URL("./index.html", import.meta.url), "/node.js": new URL("./node.js", import.meta.url) }, async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  if (request.url === "/cases") response.end(JSON.stringify(cases));
  else if (request.url === "/turn") {
    const { username, password } = turn.server.issue("voice", String(++nodes));
    response.end(JSON.stringify({ urls: `turn:127.0.0.1:${turn.port}?transport=udp`, username, credential: password }));
  } else response.writeHead(request.method === "POST" ? 200 : 404).end();
  if (request.url === "/result") show(JSON.parse(body));
  if (request.url === "/done") finished();
});
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

if (args.open) {
  console.log(`ブラウザで開く: ${url}`);
} else {
  const work = await mkdtemp(join(tmpdir(), "vein-voice-"));
  const webkit = join(work, "webkit");
  const engines = [
    { engine: "chrome", command: CHROME, args: ["--headless=new", `--user-data-dir=${join(work, "chrome")}`, "--no-first-run", "--mute-audio", "--autoplay-policy=no-user-gesture-required"] },
    { engine: "webkit", command: webkit, args: [] },
  ].filter((e) => !args.engine || e.engine === args.engine);
  for (const { engine, command, args: flags } of engines) {
    const source = new URL("../../test/browser/webkit.swift", import.meta.url).pathname;
    if (engine === "webkit" && (process.platform !== "darwin" || spawnSync("swiftc", [source, "-o", webkit]).status !== 0)) continue;
    console.log(engine);
    // 互いに邪魔をしないよう、1 つずつ動かす。
    const done = new Promise<void>((resolve) => (finished = resolve));
    const child = spawn(command, [...flags, `${url}?auto`], { stdio: "ignore" });
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const late = setTimeout(() => (console.log("  終わらないので止めた"), finished()), cases.length * (seconds + 15) * 1000);
    await Promise.race([done, exited]);
    clearTimeout(late);
    child.kill();
    await exited;
  }
  server.closeAllConnections();
  server.close();
  await turn.close();
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
