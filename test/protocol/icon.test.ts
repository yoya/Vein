import assert from "node:assert/strict";
import { test } from "node:test";
import { toBase64Url } from "../../src/protocol/bytes.ts";
import { MAX_ICON, readIcon } from "../../src/protocol/icon.ts";

/** 頭と縦横だけの JPEG。 */
function jpeg(width: number, height: number, { before = [] as number[], size = 0 } = {}): string {
  const head = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, ...before];
  const frame = [0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0];
  const bytes = new Uint8Array(Math.max(size, head.length + frame.length));
  bytes.set([...head, ...frame]);
  return toBase64Url(bytes);
}

test("アイコン：小さな JPEG だけを受け取る", () => {
  assert.ok(readIcon(jpeg(64, 64)));
  assert.ok(readIcon(jpeg(1, 32)));
  assert.ok(readIcon(jpeg(64, 64, { size: MAX_ICON })));
  assert.equal(readIcon(jpeg(64, 64, { size: MAX_ICON + 1 })), undefined);
  assert.equal(readIcon(jpeg(64, 64, { before: [0xff, 0xda, 0, 2] })), undefined);
  for (const [width, height] of [[65, 64], [64, 65535], [0, 64]] as const) assert.equal(readIcon(jpeg(width, height)), undefined);
  const png = toBase64Url(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0]));
  const cut = toBase64Url(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11]));
  const still = toBase64Url(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  for (const bad of [undefined, null, 5, {}, "", "!!", "<svg>", png, cut, still]) assert.equal(readIcon(bad), undefined);
});
