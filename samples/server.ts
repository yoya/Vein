// サンプルを手元で試す。画面とスーパーノードを、1 つのポートでまとめて動かす。
//
//   npm run samples
//   npm run samples -- --port 4849 --turn-port 3479   2 つ目を同時に動かす

import { parseArgs } from "node:util";
import { listenLocal } from "../src/supernode/listen.ts";
import { pageListener } from "../test/browser/serve.ts";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "4848" },
    "turn-port": { type: "string", default: "3478" },
  },
});
const supernode = await listenLocal({
  port: Number(values.port),
  turnPort: Number(values["turn-port"]),
  onRequest: pageListener({}),
});
// 画面の既定の接続先は 4848 なので、変えたときだけ伝える。
const query = values.port === "4848" ? "" : `?supernode=${supernode.url}`;
for (const [name, page] of [["チャット", ""], ["音声共有", "voice"], ["ホワイトボード", "board"], ["3D ワールド", "world"]]) {
  console.log(`${name}: http://127.0.0.1:${values.port}/${page}${query}`);
}
