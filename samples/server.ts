// サンプルを手元で試す。スーパーノードも一緒に動かす。
//
//   npm run samples
//   npm run samples -- --port 8781 --supernode-port 8788 --turn-port 3479   2 つ目を同時に動かす

import { parseArgs } from "node:util";
import { listenLocal } from "../src/supernode/listen.ts";
import { servePages } from "../test/browser/serve.ts";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "8780" },
    "supernode-port": { type: "string", default: "8787" },
    "turn-port": { type: "string", default: "3478" },
  },
});
const supernode = await listenLocal({ port: Number(values["supernode-port"]), turnPort: Number(values["turn-port"]) });
await servePages(Number(values.port), {});
const query = values["supernode-port"] === "8787" ? "" : `?supernode=${supernode.url}`;
for (const [name, folder] of [["チャット", "chat"], ["音声共有", "voice"], ["ホワイトボード", "board"]]) {
  console.log(`${name}: http://127.0.0.1:${values.port}/samples/${folder}/${query}`);
}
