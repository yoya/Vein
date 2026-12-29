// 実際のブラウザで試験する。npm run test:browser [-- 試験の名前の一部]
// Chrome と、macOS なら標準の WebKit（Safari と同じエンジン）を、同時に動かす。

import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toBase64Url } from "../../src/protocol/bytes.ts";
import { createRoomKey } from "../../src/protocol/room.ts";
import { listenLocal } from "../../src/supernode/listen.ts";
import { listenEvil } from "./evil.ts";
import { servePages } from "./serve.ts";

const DEADLINE = 50_000;
const WEBKIT_SHARDS = 4;
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const work = await mkdtemp(join(tmpdir(), "vein-test-"));
const webkit = join(work, "webkit");
const hasWebKit =
  process.platform === "darwin" &&
  spawnSync("swiftc", [new URL("./webkit.swift", import.meta.url).pathname, "-o", webkit]).status === 0;
const hasChrome = existsSync(CHROME);
const launchers: { engine: string; command: string; args: string[]; shard: number; shards: number }[] = [];
if (hasChrome) {
  const args = ["--headless=new", `--user-data-dir=${join(work, "chrome")}`, "--no-first-run"];
  launchers.push({ engine: "chrome", command: CHROME, args, shard: 0, shards: 1 });
}
// WebKit は 1 ページに多くの接続を置けないので、試験を分けて別々のプロセスで動かす。
for (let shard = 0; hasWebKit && shard < WEBKIT_SHARDS; shard++) {
  launchers.push({ engine: "webkit", command: webkit, args: [], shard, shards: WEBKIT_SHARDS });
}

const crossKeys = [0, 1].map(() => toBase64Url(createRoomKey()));
// 誰も受け付けていないポート。
const closed = createServer().listen(0, "127.0.0.1");
await new Promise((resolve) => closed.once("listening", resolve));
const nobody = `ws://127.0.0.1:${(closed.address() as AddressInfo).port}/`;
await new Promise((resolve) => closed.close(resolve));
const children: ChildProcess[] = [];
const closers: (() => Promise<void> | void)[] = [];
const reports: { engine: string; results: { name: string; ok: boolean; note?: string; seconds: number }[] }[] = [];
const done = Promise.withResolvers<void>();

const evil = await listenEvil();
const main = await listenLocal({ port: 0, turnPort: 0, extraServers: evil.urls });
evil.forwardTo(main.url);
closers.push(() => evil.close(), () => main.close());

// 切断と再起動の試験は、ほかの試験を巻き込まないよう、ブラウザごとに別のスーパーノードで行う。
const page = new URL("./page.html", import.meta.url);
for (const { engine, command, args, shard, shards } of launchers) {
  let flaky = await listenLocal({ port: 0, turnPort: 0 });
  closers.push(() => flaky.close());
  const server = await servePages(0, { "/": page, "/page.js": new URL("./page.js", import.meta.url) }, async (request, response) => {
    if (request.url === "/config") {
      response.end(JSON.stringify({
        main: main.url,
        flaky: flaky.url,
        evil: Object.fromEntries(evil.urls.map((u) => [u.split("/").at(-1), u])),
        engine,
        shard,
        shards,
        both: hasChrome && hasWebKit,
        crossKeys,
        nobody,
        only: process.argv[2] ?? "",
      }));
    } else if (request.url === "/control/disconnect") {
      flaky.disconnectAll();
      response.end();
    } else if (request.url === "/control/restart") {
      const options = { port: Number(new URL(flaky.url).port), turnPort: flaky.turnPort };
      await flaky.close();
      flaky = await listenLocal(options);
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
