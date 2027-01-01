// 画像を縮めて、小さな JPEG にする。撮影した場所などの情報は残らない。

import type { Bytes } from "../protocol/bytes.ts";
import { MAX_PREVIEW } from "../protocol/file.ts";
import { ICON_SIDE, MAX_ICON } from "../protocol/icon.ts";

/** ファイルの目録に入れて、すぐ全員に見せるもの。設計は docs/DESIGN.md の 6.3。画像として読めなければ undefined。 */
export function makePreview(image: Blob): Promise<Bytes | undefined> {
  return shrink(image, [320, 240, 160, 96], MAX_PREVIEW, false);
}

/** 参加者のアイコン。真ん中を正方形に切り取る。画像として読めなければ undefined。 */
export function makeIcon(image: Blob): Promise<Bytes | undefined> {
  return shrink(image, [ICON_SIDE, 48, 32], MAX_ICON, true);
}

/** sides は、長い方の辺。max に収まらなければ、粗くし、さらに小さくする。 */
async function shrink(image: Blob, sides: number[], max: number, square: boolean): Promise<Bytes | undefined> {
  const source = await createImageBitmap(image).catch(() => undefined);
  if (!source) return undefined;
  try {
    const short = Math.min(source.width, source.height);
    const [width, height] = square ? [short, short] : [source.width, source.height];
    for (const side of sides) {
      const scale = Math.min(1, side / Math.max(width, height));
      const canvas = new OffscreenCanvas(Math.max(1, width * scale), Math.max(1, height * scale));
      const context = canvas.getContext("2d")!;
      context.imageSmoothingQuality = "high";
      // JPEG には透明がない。そのままだと黒くなる。
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(source, (source.width - width) / 2, (source.height - height) / 2, width, height, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.75, 0.5, 0.3]) {
        const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
        if (blob.size <= max) return new Uint8Array(await blob.arrayBuffer());
      }
    }
    return undefined;
  } finally {
    source.close();
  }
}
