// 画像の、小さなプレビューを作る。目録に入れて、すぐ全員に見せるため。設計は docs/DESIGN.md の 6.3。

import type { Bytes } from "../protocol/bytes.ts";
import { MAX_PREVIEW } from "../protocol/file.ts";

/** 長い方の辺。1 通に収まらなければ、粗くし、さらに小さくする。 */
const SIDES = [320, 240, 160, 96];
const QUALITIES = [0.75, 0.5, 0.3];

/** 画像として読めなければ undefined。 */
export async function makePreview(image: Blob): Promise<Bytes | undefined> {
  const source = await createImageBitmap(image).catch(() => undefined);
  if (!source) return undefined;
  try {
    for (const side of SIDES) {
      const scale = Math.min(1, side / Math.max(source.width, source.height));
      const canvas = new OffscreenCanvas(Math.max(1, source.width * scale), Math.max(1, source.height * scale));
      const context = canvas.getContext("2d")!;
      // JPEG には透明がない。そのままだと黒くなる。
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      for (const quality of QUALITIES) {
        const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
        if (blob.size <= MAX_PREVIEW) return new Uint8Array(await blob.arrayBuffer());
      }
    }
    return undefined;
  } finally {
    source.close();
  }
}
