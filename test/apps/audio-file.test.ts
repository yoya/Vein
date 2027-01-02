import assert from "node:assert/strict";
import { test } from "node:test";
import { isAppleLossless } from "../../apps/common/audio-file.ts";

test("Apple ロスレスの曲だけを見分ける", async () => {
  const song = (kind: string) => new Blob(["moov stsd", "\0\0\0\0", "\0\0\0\x01", "\0\0\0\x24", kind, "あと"]);
  assert.equal(await isAppleLossless(song("alac")), true);
  assert.equal(await isAppleLossless(song("mp4a")), false);
  for (const other of ["", "alac", "stsd", "曲名は stsd と alac"]) assert.equal(await isAppleLossless(new Blob([other])), false);
});
