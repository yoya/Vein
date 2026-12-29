// 複数のノードが同じルームに集まる実験。
//
//   npm run try:room                                                  手元で動かす
//   npm run try:room -- --port 8785 --supernode-port 8788 --turn-port 3479   2 つ目を同時に動かす

import { parseArgs } from "node:util";
import { listenLocal } from "../../src/supernode/listen.ts";
import { servePages } from "../../test/browser/serve.ts";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "8786" },
    "supernode-port": { type: "string", default: "8787" },
    "turn-port": { type: "string", default: "3478" },
  },
});
const supernode = await listenLocal({
  port: Number(values["supernode-port"]),
  turnPort: Number(values["turn-port"]),
});
await servePages(Number(values.port), { "/": new URL("./index.html", import.meta.url) }, (request, response) => {
  if (request.url === "/config") {
    response.end(JSON.stringify({ supernode: supernode.url }));
  } else if (request.url === "/disconnect" && request.method === "POST") {
    supernode.disconnectAll();
    response.end();
  } else {
    response.writeHead(404).end();
  }
});
console.log(`ブラウザで開いてください: http://127.0.0.1:${values.port}/?nodes=4`);
