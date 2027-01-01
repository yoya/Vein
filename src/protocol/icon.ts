// 参加者のアイコン。紹介（vein.profile）に載せる。設計は docs/DESIGN.md の 6.6。

import type { Bytes } from "./bytes.ts";
import { fromBase64Url } from "./bytes.ts";

/** 縦と横の上限。 */
export const ICON_SIDE = 64;
/** 大きさの上限。紹介は全員に届き、送り直すこともあるので、小さくする。 */
export const MAX_ICON = 2000;

/** 正しい JPEG でないか、大きすぎれば undefined。 */
export function readIcon(value: unknown): Bytes | undefined {
  if (typeof value !== "string" || value.length > Math.ceil((MAX_ICON * 4) / 3)) return undefined;
  const bytes = fromBase64Url(value);
  return bytes && isSmallJpeg(bytes) ? bytes : undefined;
}

/** 小さなデータでも、縦横が巨大だと名乗れば、表示する側のメモリーを使い切らせることができる。 */
function isSmallJpeg(bytes: Bytes): boolean {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  for (let at = 2; at + 9 <= bytes.length && bytes[at] === 0xff; at += 2 + view.getUint16(at + 2)) {
    const marker = bytes[at + 1]!;
    if (marker === 0xda) return false; // 縦横より先に、画素が始まった。
    if (marker < 0xc0 || marker > 0xcf || [0xc4, 0xc8, 0xcc].includes(marker)) continue;
    const sides = [view.getUint16(at + 5), view.getUint16(at + 7)];
    return sides.every((side) => side > 0 && side <= ICON_SIDE);
  }
  return false;
}
