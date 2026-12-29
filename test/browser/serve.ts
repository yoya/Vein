// 試験と実験のためのページを配る。src/ の TypeScript は、型を取り除いてブラウザに渡す。

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { stripTypeScriptTypes } from "node:module";

const ROOT = new URL("../../", import.meta.url);

export type Handler = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;

/** pages は URL のパスとファイルの組。この PC の中からだけ使える。 */
export async function servePages(port: number, pages: Record<string, URL>, handler?: Handler): Promise<Server> {
  const server = createServer(async (request, response) => {
    try {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      if (request.method === "GET" && /^\/src\/(client|protocol)\/[a-z-]+\.ts$/.test(path)) {
        const source = await readFile(new URL(`.${path}`, ROOT), "utf8");
        response.setHeader("content-type", "text/javascript; charset=utf-8");
        response.end(stripTypeScriptTypes(source));
      } else if (request.method === "GET" && pages[path]) {
        const body = await readFile(pages[path]);
        const type = pages[path].pathname.endsWith(".js") ? "text/javascript" : "text/html";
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
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
}
