// 公開用の起動。設定を読み、起動した内容か、起動できない理由を表示する。

import type { RequestListener } from "node:http";
import { readFile } from "node:fs/promises";
import { isPrivateIp, readConfig } from "./config.ts";
import type { PublicConfig } from "./config.ts";
import { listenPublic } from "./listen.ts";

/** pages を渡すと、同じポートで画面も配る。 */
export async function startPublic(
  file: string,
  pages?: (config: PublicConfig) => Promise<RequestListener>,
): Promise<PublicConfig> {
  try {
    const config = readConfig(await readFile(file, "utf8"));
    await listenPublic(config, { ...(pages && { onRequest: await pages(config) }) });
    const via = config.tls ? "TLS" : "プロキシからだけ受け付ける";
    console.log(`スーパーノード（公開用）: ${config.url}  TCP ${config.port}（${via}）  STUN/TURN: ${config.publicIp} UDP ${config.turnPort}`);
    if (isPrivateIp(config.publicIp)) console.warn(`注意: ${config.publicIp} は、同じネットワークの中からしか使えない`);
    return config;
  } catch (error) {
    // 理由だけを短く示す。
    console.error(`起動できない: ${(error as Error).message}`);
    process.exit(1);
  }
}
