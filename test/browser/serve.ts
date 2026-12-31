// 試験、実験、サンプルのページを配る。src/ の TypeScript は、型を取り除いてブラウザに渡す。

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, RequestListener, Server, ServerResponse } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { extname } from "node:path";
import { PAGES, movedTo } from "../../samples/bundle.ts";

const ROOT = new URL("../../", import.meta.url);
const TYPES: Record<string, string> = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css" };

/** 型を取り除いた結果。多くのページが同時に読むと、取り除くだけで手一杯になる。 */
const stripped = new Map<string, { source: string; code: string }>();

export type Handler = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;

/** pages は URL のパスとファイルの組。listenLocal に渡すと、スーパーノードと同じポートで配れる。 */
export function pageListener(pages: Record<string, URL>, handler?: Handler): RequestListener {
  return async (request, response) => {
    try {
      const { pathname } = new URL(request.url ?? "/", "http://localhost");
      const page = !pages[pathname] && Object.hasOwn(PAGES, pathname) && `/samples/${PAGES[pathname]}/`;
      const path = (page || pathname).replace(/^(\/samples\/[a-z]+\/)$/, "$1index.html");
      const moved = movedTo(request.url ?? "/");
      if (moved) {
        response.writeHead(302, { location: moved }).end();
      } else if (request.method === "GET" && /^\/(src\/(client|protocol)|samples\/[a-z]+)\/[a-z-]+\.ts$/.test(path)) {
        const source = await readFile(new URL(`.${path}`, ROOT), "utf8");
        response.setHeader("content-type", "text/javascript; charset=utf-8");
        let known = stripped.get(path);
        if (known?.source !== source) stripped.set(path, (known = { source, code: stripTypeScriptTypes(source) }));
        response.end(known.code);
      } else if (request.method === "GET" && (pages[path] || /^\/samples\/[a-z]+\/[a-z-]+\.(html|css)$/.test(path))) {
        const file = pages[path] ?? new URL(`.${path}`, ROOT);
        const body = await readFile(file);
        const type = TYPES[extname(file.pathname)] ?? "text/plain";
        response.setHeader("content-type", `${type}; charset=utf-8`);
        response.end(body);
      } else if (handler) {
        await handler(request, response);
      } else {
        response.writeHead(404).end();
      }
    } catch (error) {
      console.error(error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  };
}

/** ページだけを配る。この PC の中からだけ使える。 */
export async function servePages(port: number, pages: Record<string, URL>, handler?: Handler): Promise<Server> {
  const server = createServer(pageListener(pages, handler));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
}
