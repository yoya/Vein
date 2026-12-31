// サンプルの画面とスーパーノードを、1 つのポートでまとめて公開する。Web サーバーは要らない。
// 設定は、スーパーノードの公開用と同じ（docs/OPERATION.md）。
//
//   npm run serve [-- --config vein.json]

import { parseArgs } from "node:util";
import { startPublic } from "../src/supernode/main-public.ts";
import { PAGES, PAGE_HEADERS, bundleSamples, movedTo } from "./bundle.ts";

const TYPES: Record<string, string> = { js: "text/javascript", css: "text/css", html: "text/html" };

const { values } = parseArgs({ options: { config: { type: "string", default: "vein.json" } } });
const config = await startPublic(values.config, async ({ url }) => {
  const files = await bundleSamples(url);
  return (request, response) => {
    const moved = movedTo(request.url!);
    const url = request.url!.split("?")[0]!;
    const path = url === "/" ? "index.html" : Object.hasOwn(PAGES, url) ? `${url.slice(1)}.html` : url.slice(1);
    const text = files.get(path);
    if (moved) response.writeHead(302, { location: moved }).end();
    else if (text === undefined || request.method !== "GET") response.writeHead(404).end();
    else {
      const type = `${TYPES[path.split(".").pop()!]}; charset=utf-8`;
      response.writeHead(200, { ...PAGE_HEADERS, "content-type": type, "cache-control": "no-cache" }).end(text);
    }
  };
});
for (const [name, page] of [["入口", ""], ["チャット", "chat"], ["音声共有", "voice"], ["ホワイトボード", "board"]]) {
  console.log(`${name}: ${config.url.replace("wss:", "https:")}${page}`);
}
