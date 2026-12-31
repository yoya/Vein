// サンプルを、どこにでも置ける静的なファイルに書き出す。
//
//   npm run build:samples -- --supernode wss://vein.example.org/ [--out dist]

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { bundleSamples } from "./bundle.ts";

const { values } = parseArgs({ options: { supernode: { type: "string" }, out: { type: "string", default: "dist" } } });
if (!values.supernode?.startsWith("wss://") || !URL.canParse(values.supernode)) {
  console.error("--supernode に、公開したスーパーノードの URL（wss://…）を指定する");
  process.exit(1);
}
for (const [path, text] of await bundleSamples(new URL(values.supernode).href)) {
  const to = join(values.out, path);
  await mkdir(dirname(to), { recursive: true });
  await writeFile(to, text);
}
console.log(`${values.out}/ に書き出した。${values.out} の中身を HTTPS で配り、トップページを開く。/voice で voice.html を返す設定が要る`);
