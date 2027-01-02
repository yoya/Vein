// 音声ファイルの長さを調べ、無音のファイルを作る。

import { MAX_MS } from "./playlist.ts";

/** 曲の長さ（ミリ秒）。鳴らせないものは、ここで分かる。 */
export function lengthOf(file: Blob): Promise<number> {
  const url = URL.createObjectURL(file);
  const audio = Object.assign(new Audio(), { preload: "metadata" });
  return new Promise<number>((resolve, reject) => {
    audio.onloadedmetadata = () => {
      const ms = Math.round(audio.duration * 1000);
      if (ms > 0 && ms <= MAX_MS) resolve(ms);
      else reject("長さを確認できないか、3 時間を超えています");
    };
    audio.onerror = () => reject("このブラウザでは再生できません");
    audio.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}

/** Apple ロスレス（ALAC）か。iPhone や Safari では鳴るが、Chrome などでは鳴らない。 */
export async function isAppleLossless(file: Blob): Promise<boolean> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const has = (at: number, name: string) => [...name].every((c, i) => bytes[at + i] === c.charCodeAt(0));
  // MP4 の中で音声の形式を書く所。「stsd」、版、個数、大きさ、形式の名前の順に並ぶ。
  for (let at = bytes.indexOf(0x73); at >= 0; at = bytes.indexOf(0x73, at + 1)) if (has(at, "stsd") && has(at + 16, "alac")) return true;
  return false;
}

/** 0.1 秒の無音。 */
export function silence(): Blob {
  const rate = 8000;
  const data = new DataView(new ArrayBuffer(44 + rate / 10));
  const text = (at: number, value: string) => [...value].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  data.setUint32(4, data.byteLength - 8, true);
  text(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, rate, true);
  data.setUint32(28, rate, true);
  data.setUint16(32, 1, true);
  data.setUint16(34, 8, true);
  text(36, "data");
  data.setUint32(40, rate / 10, true);
  new Uint8Array(data.buffer, 44).fill(128);
  return new Blob([data], { type: "audio/wav" });
}
