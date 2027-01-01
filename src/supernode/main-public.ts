// 公開用の起動。設定を読み、起動した内容か、起動できない理由を表示する。

import type { RequestListener } from "node:http";
import { readFile } from "node:fs/promises";
import { isPrivateIp, readConfig } from "./config.ts";
import type { PublicConfig } from "./config.ts";
import type { Hub } from "./hub.ts";
import { listenPublic } from "./listen.ts";
import { publicRoomId } from "../protocol/room.ts";

const CONFIG_CHECK = 5000;

/** pages を渡すと、同じポートで画面も配る。 */
export async function startPublic(
  file: string,
  pages?: (config: PublicConfig) => Promise<RequestListener>,
): Promise<PublicConfig> {
  try {
    const text = await readFile(file, "utf8");
    const config = readConfig(text);
    const { hub } = await listenPublic(config, { ...(pages && { onRequest: await pages(config) }) });
    await moderate(hub, config);
    watchModeration(file, text, hub);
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

async function moderate(hub: Hub, { closedRooms, hiddenRooms, deniedIps, unlimitedIps }: PublicConfig): Promise<void> {
  const ids = async (names: string[]) => new Set(await Promise.all(names.map(publicRoomId)));
  hub.moderate({ closedRooms: await ids(closedRooms), hiddenRooms: await ids(hiddenRooms), deniedIps, unlimitedIps });
}

/** 荒らしには急いで対処したいので、閉鎖・除外・拒否と、上限を外す IP だけは、起動し直さずに反映する。戻り値を呼ぶと、見るのをやめる。 */
export function watchModeration(file: string, text: string, hub: Hub, interval = CONFIG_CHECK): () => void {
  const timer = setInterval(async () => {
    try {
      const next = await readFile(file, "utf8");
      if (next === text) return;
      text = next; // 誤りがあれば、直されるまで 1 回だけ知らせる。
      await moderate(hub, readConfig(next));
      console.log("supernode: closedRooms・hiddenRooms・deniedIps・unlimitedIps を反映した（ほかの項目は、起動し直すと変わる）");
    } catch (error) {
      console.error(`supernode: 設定を読み直せない。前のものを使い続ける: ${(error as Error).message}`);
    }
  }, interval);
  return () => clearInterval(timer);
}
