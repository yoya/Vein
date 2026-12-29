// npm run supernode で起動する。今は手元用だけ。

import { parseArgs } from "node:util";
import { listenLocal } from "./listen.ts";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "8787" },
    "turn-port": { type: "string", default: "3478" },
  },
});
const supernode = await listenLocal({ port: Number(values.port), turnPort: Number(values["turn-port"]) });
console.log(`スーパーノード（手元用）: ${supernode.url}  STUN/TURN: UDP ${supernode.turnPort}`);
