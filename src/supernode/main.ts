// npm run supernode で起動する。--config を付けると公開用、付けなければ手元用。

import { parseArgs } from "node:util";
import { DEFAULT_PORT } from "./config.ts";
import { listenLocal } from "./listen.ts";
import { startPublic } from "./main-public.ts";

const { values } = parseArgs({
  options: {
    config: { type: "string" },
    port: { type: "string" },
    "turn-port": { type: "string" },
  },
});

if (values.config !== undefined) {
  if (values.port ?? values["turn-port"]) {
    console.error("起動できない: 公開用のポートは、設定ファイルに書く");
    process.exit(1);
  }
  await startPublic(values.config);
} else {
  const supernode = await listenLocal({ port: Number(values.port ?? DEFAULT_PORT), turnPort: Number(values["turn-port"] ?? 3478) });
  console.log(`スーパーノード（手元用）: ${supernode.url}  STUN/TURN: UDP ${supernode.turnPort}`);
}
