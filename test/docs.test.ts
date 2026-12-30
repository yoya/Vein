// 文書に載せたコードの型検査。実際に動くことは、test/browser/page.js で確かめる。

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

test("文書の TypeScript の例に、型の誤りがない", async () => {
  const work = await mkdtemp(join(tmpdir(), "vein-docs-"));
  try {
    const files: string[] = [];
    for (const doc of ["README.md", "docs/API.md"]) {
      const text = await readFile(join(ROOT, doc), "utf8");
      const blocks = [...text.matchAll(/```ts\n(.*?)```/gs)].map((m) => m[1]!.replace(/^import .*$/gm, ""));
      assert.ok(blocks.length > 0, `${doc} に例がない`);
      for (const [i, block] of blocks.entries()) {
        const path = join(work, `${doc.replace(/\W/g, "-")}-${i + 1}.ts`);
        files.push(path);
        await writeFile(path, `import { VeinError, createRoom, describeInvite, joinRoom } from ${JSON.stringify(join(ROOT, "src/client/index.ts"))};
import type { Room } from ${JSON.stringify(join(ROOT, "src/client/index.ts"))};
export async function example(room: Room, file: File, nodeId: string) {
{
${block}
}
}
`);
      }
    }
    const options = "--ignoreConfig --noEmit --strict --target ES2023 --module NodeNext --lib ES2024,DOM,DOM.Iterable --types node --allowImportingTsExtensions --skipLibCheck";
    const args = [...options.split(" "), "--typeRoots", join(ROOT, "node_modules/@types"), ...files];
    const { status, stdout } = spawnSync(join(ROOT, "node_modules/.bin/tsc"), args, { encoding: "utf8" });
    assert.equal(status, 0, stdout);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
