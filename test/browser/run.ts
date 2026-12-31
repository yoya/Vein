// 実際のブラウザで試験する。npm run test:browser [-- 試験の名前の一部]
// Chrome と、macOS なら標準の WebKit（Safari と同じエンジン）を、同時に動かす。

import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toBase64Url } from "../../src/protocol/bytes.ts";
import { createRoomKey } from "../../src/protocol/room.ts";
import { readConfig } from "../../src/supernode/config.ts";
import { listenLocal, listenPublic } from "../../src/supernode/listen.ts";
import { PAGE_HEADERS } from "../../samples/bundle.ts";
import { listenEvil } from "./evil.ts";
import { servePages } from "./serve.ts";

const DEADLINE = 100_000;
const CHROME_SHARDS = 4;
const WEBKIT_SHARDS = 8;
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const work = await mkdtemp(join(tmpdir(), "vein-test-"));
const webkit = join(work, "webkit");
const hasWebKit =
  process.platform === "darwin" &&
  spawnSync("swiftc", [new URL("./webkit.swift", import.meta.url).pathname, "-o", webkit]).status === 0;
const hasChrome = existsSync(CHROME);
const launchers: { engine: string; command: string; args: string[]; shard: number; shards: number }[] = [];
// 1 ページに接続を置きすぎると、処理が間に合わず、試したいこととは別の理由で失敗する。試験を分けて、別々のプロセスで動かす。
for (let shard = 0; hasChrome && shard < CHROME_SHARDS; shard++) {
  const args = ["--headless=new", `--user-data-dir=${join(work, `chrome${shard}`)}`, "--no-first-run", "--ignore-certificate-errors",
    "--disable-audio-output", "--autoplay-policy=no-user-gesture-required"];
  launchers.push({ engine: "chrome", command: CHROME, args, shard, shards: CHROME_SHARDS });
}
// 音の出力は使わない（--disable-audio-output）。画面が消えているときなどに止まり、音声の試験が進まなくなるため。
// WebKit は特に、多くの接続を置くと、まとめて止まる。
for (let shard = 0; hasWebKit && shard < WEBKIT_SHARDS; shard++) {
  launchers.push({ engine: "webkit", command: webkit, args: [], shard, shards: WEBKIT_SHARDS });
}

const crossKeys = [0, 1, 2, 3].map(() => toBase64Url(createRoomKey()));
// 誰も受け付けていないポート。
const closed = createServer().listen(0, "127.0.0.1");
await new Promise((resolve) => closed.once("listening", resolve));
const nobody = `ws://127.0.0.1:${(closed.address() as AddressInfo).port}/`;
const spare = createServer().listen(0, "127.0.0.1");
await new Promise((resolve) => spare.once("listening", resolve));
const publicPort = (spare.address() as AddressInfo).port;
await Promise.all([closed, spare].map((s) => new Promise((resolve) => s.close(resolve))));
const children: ChildProcess[] = [];
const closers: (() => Promise<void> | void)[] = [];
const reports: { engine: string; results: { name: string; ok: boolean; note?: string; seconds: number }[] }[] = [];
const done = Promise.withResolvers<void>();
/** 重い試験を始める前に、軽い試験がすべて終わるのを待つ。同時に動かすと、参加の時間切れなどで失敗する。 */
const lightDone = Promise.withResolvers<void>();
let waiting = 0;

const evil = await listenEvil();
const mixed = await listenLocal({ port: 0, turnPort: 0, limits: { directMembers: 4 } });
closers.push(() => mixed.close());
const main = await listenLocal({ port: 0, turnPort: 0, extraServers: evil.urls });
evil.forwardTo(main.url);
closers.push(() => evil.close(), () => main.close());

// 公開用の起動と、書き出したサンプル。自分で作った証明書を認めるよう頼める Chrome だけで試す。
const files = { cert: join(work, "cert.pem"), key: join(work, "key.pem") };
const publicUrl = `wss://127.0.0.1:${publicPort}/`;
const built = join(work, "built");
const openssl = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=127.0.0.1", "-keyout", files.key, "-out", files.cert];
const canPublish = hasChrome && spawnSync("openssl", openssl).status === 0;
if (canPublish) {
  const config = readConfig(JSON.stringify({ url: publicUrl, publicIp: "203.0.113.5", host: "127.0.0.1", port: publicPort, turnBind: "127.0.0.1", tls: files }));
  // 試験なので、外からは届かないようにする。
  const supernode = await listenPublic({ ...config, publicIp: "127.0.0.1", turnPort: 0 });
  closers.push(() => supernode.close());
  const flags = ["--disable-warning=ExperimentalWarning", "--experimental-strip-types"];
  const build = new URL("../../samples/build.ts", import.meta.url).pathname;
  const { status, stderr } = spawnSync(process.execPath, [...flags, build, "--supernode", publicUrl, "--out", built], { encoding: "utf8" });
  if (status !== 0) throw new Error(`サンプルを書き出せない: ${stderr}`);
}

// 切断と再起動の試験は、ほかの試験を巻き込まないよう、ブラウザごとに別のスーパーノードで行う。
const pages = {
  "/": new URL("./page.html", import.meta.url),
  "/home": new URL("../../samples/home/index.html", import.meta.url), // 入口。/ は試験のページが使う。
  "/page.js": new URL("./page.js", import.meta.url),
  "/README.md": new URL("../../README.md", import.meta.url),
  "/API.md": new URL("../../docs/API.md", import.meta.url),
};
for (const { engine, command, args, shard, shards } of launchers) {
  let flaky = await listenLocal({ port: 0, turnPort: 0 });
  closers.push(() => flaky.close());
  // 切断されると、すぐに去ったとみなす。
  const strict = await listenLocal({ port: 0, turnPort: 0, limits: { rejoinGrace: 500 } });
  closers.push(() => strict.close());
  // 5 人になるとピアリレーに切り替わり、2 人になると戻る。同時に話せるのは 2 人。
  const crowded = await listenLocal({ port: 0, turnPort: 0, limits: { directMembers: 4, speakers: 2 } });
  closers.push(() => crowded.close());
  const server = await servePages(0, pages, async (request, response) => {
    if (request.url === "/config") {
      response.end(JSON.stringify({
        main: main.url,
        flaky: flaky.url,
        strict: strict.url,
        crowded: crowded.url,
        mixed: mixed.url,
        evil: Object.fromEntries(evil.urls.map((u) => [u.split("/").at(-1), u])),
        engine,
        shard,
        shards,
        both: hasChrome && hasWebKit,
        crossKeys,
        nobody,
        publicUrl: canPublish && engine === "chrome" ? publicUrl : null,
        only: process.argv[2] ?? "",
      }));
    } else if (request.url === "/hello") {
      // 文書の「最小のコード」を、接続先だけ変えて、そのまま配る。
      const html = /```html\n(.*?)```/s.exec(await readFile(pages["/API.md"], "utf8"))![1]!;
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(html.replace("ws://127.0.0.1:4848/", main.url));
    } else if (/^\/built\/([a-z-]+|[a-z-]+(\/[a-z-]+)+\.(js|css))(\?|$)/.test(request.url!)) {
      // 書き出したものをそのまま、npm run serve と同じ制限を付けて配る。試験の枠に入れることだけは許す。
      response.setHeader("content-security-policy", PAGE_HEADERS["content-security-policy"]);
      const path = new URL(request.url!, "http://localhost").pathname.replace(/^\/built\/[a-z]+$/, "$&.html");
      const type = { js: "text/javascript", css: "text/css", html: "text/html" }[path.split(".").pop()!];
      response.setHeader("content-type", `${type}; charset=utf-8`);
      response.end(await readFile(join(built, path.slice("/built/".length))));
    } else if (request.url === "/control/disconnect") {
      flaky.disconnectAll();
      response.end();
    } else if (request.url === "/light-done") {
      if (++waiting === launchers.length) lightDone.resolve();
      await lightDone.promise;
      response.end();
    } else if (request.url === "/control/restart") {
      const port = Number(new URL(flaky.url).port);
      await flaky.close();
      // UDP は同じ番号にしない。閉じている間に、ブラウザの接続に使われることがある。新しい番号は、入り直すと伝わる。
      flaky = await listenLocal({ port, turnPort: 0 });
      response.end();
    } else if (request.url === "/result") {
      let body = "";
      for await (const chunk of request) body += chunk;
      response.end();
      reports.push({ engine, results: JSON.parse(body) });
      if (reports.length === launchers.length) done.resolve();
    } else {
      response.writeHead(404).end();
    }
  });
  closers.push(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  children.push(spawn(command, [...args, url], { stdio: "ignore" }));
}

const timer = setTimeout(() => done.resolve(), DEADLINE);
if (launchers.length === 0) done.resolve();
await done.promise;
clearTimeout(timer);

for (const child of children) {
  const exited = new Promise((resolve) => child.once("exit", resolve));
  if (child.exitCode === null && child.kill()) await exited;
}
for (const close of closers) await close();
await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

for (const engine of new Set(reports.map((r) => r.engine))) {
  console.log(`\n${engine}`);
  for (const r of reports.filter((x) => x.engine === engine).flatMap((x) => x.results)) console.log(`  ${r.ok ? "成功" : "失敗"} ${r.seconds.toFixed(1)}s ${r.name}${r.note ? ` — ${r.note}` : ""}`);
}
if (!hasWebKit) console.log("\nWebKit は使えないので省略した");
if (reports.length < launchers.length) console.log(`\n失敗: ${launchers.length - reports.length} 個のプロセスから結果が届かない`);
const passed = launchers.length > 0 && reports.length === launchers.length && reports.every((r) => r.results.every((x) => x.ok));
process.exitCode = passed ? 0 : 1;
