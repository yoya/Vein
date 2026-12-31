// サンプルを、ブラウザがそのまま読めるファイルの組にする。型を取り除き、読み込む名前を .js に変えるだけ。

import { readFile, readdir } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FOLDERS = ["src/client", "src/protocol", "samples/common", "samples/chat", "samples/voice", "samples/board", "samples/device"];
const LOCAL = '"ws://127.0.0.1:4848/"';

/** 画面を配るときに付ける。ほかのサイトに埋め込まれて、知らずに「入る」を押させられるのも防ぐ。自分自身は、左の欄で選んだルームを重ねるために埋め込む。 */
export const PAGE_HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src blob:; connect-src wss:; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

/** 戻り値は、samples/chat/index.html のようなパスと中身の組。supernode は、ルームを作るときの接続先。 */
export async function bundleSamples(supernode: string): Promise<Map<string, string>> {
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
      files.set(`${folder}/${file.replace(/\.ts$/, ".js")}`, text);
    }
  }
  return files;
}
