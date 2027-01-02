// 付属アプリを、ブラウザがそのまま読めるファイルの組にする。型を取り除き、読み込む名前を .js に変えるだけ。

import { readFile, readdir } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FOLDERS = ["src/client", "src/protocol", "apps/common", "apps/chat", "apps/voice", "apps/board", "apps/world", "apps/device"];
const LOCAL = '"ws://127.0.0.1:4848/"';

/** 画面の URL と、apps/ の中の置き場所。HTML の中のパスは、この URL から見たもの。 */
export const PAGES: Record<string, string> = { "/": "chat", "/voice": "voice", "/board": "board", "/world": "world", "/device": "device" };

/** 起動したときに案内する画面の、名前と URL の末尾。 */
export const APPS = [["チャット", ""], ["音声共有", "voice"], ["ホワイトボード", "board"], ["3D ワールド", "world"]] as const;

/** 前の URL（/chat や /samples/voice/ など）なら、今の URL を返す。招待の # から後ろは、ブラウザが引き継ぐ。 */
export function movedTo(url: string): string | undefined {
  if (/^\/chat(\?|$)/.test(url)) return url.replace("chat", "");
  const [, page, query] = /^\/samples\/(chat|voice|board|device)\/(?:index\.html)?(\?.*)?$/.exec(url) ?? [];
  return page && `/${page === "chat" ? "" : page}${query ?? ""}`;
}

/** 画面を配るときに付ける。ほかのサイトに埋め込まれて、知らずに「入る」を押させられるのも防ぐ。自分自身は、左の欄で選んだルームを重ねるために埋め込む。 */
export const PAGE_HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src blob:; media-src blob:; connect-src wss:; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

/** 戻り値は、voice.html や apps/chat/chat.js のようなパスと中身の組。チャットは index.html。supernode は、ルームを作るときの接続先。 */
export async function bundleApps(supernode: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const folder of FOLDERS) {
    for (const file of await readdir(join(ROOT, folder))) {
      if (!/\.(ts|html|css)$/.test(file)) continue;
      let text = await readFile(join(ROOT, folder, file), "utf8");
      if (file.endsWith(".ts")) text = stripTypeScriptTypes(text);
      if (!file.endsWith(".css")) {
        text = text.replace(/((?:from |import |new URL\()"\.[^"]*|src="[^"]*)\.ts"/g, '$1.js"');
        text = text.replace(LOCAL, () => JSON.stringify(supernode));
      }
      const page = file === "index.html" && folder.replace("apps/", "").replace("chat", "index");
      files.set(page ? `${page}.html` : `${folder}/${file.replace(/\.ts$/, ".js")}`, text);
    }
  }
  return files;
}
