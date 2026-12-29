// バイト列の変換。ブラウザと Node.js の両方で動く。

export type Bytes = Uint8Array<ArrayBuffer>;

export function utf8(text: string): Bytes {
  return new TextEncoder().encode(text);
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** 正しい形でなければ null。同じバイト列を表す別の書き方も認めない。 */
export function fromBase64Url(text: string): Bytes | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return toBase64Url(bytes) === text ? bytes : null;
}

/**
 * 署名やハッシュの対象を作る。用途名と各項目の前に、4 バイトの長さを付けて繋ぐ。
 * 長さがないと、区切りの位置だけが違う別の内容が、同じバイト列になりうる。
 */
export function frame(label: string, ...parts: Uint8Array[]): Bytes {
  const all = [utf8(label), ...parts];
  const out = new Uint8Array(all.reduce((n, p) => n + 4 + p.length, 0));
  const view = new DataView(out.buffer);
  let offset = 0;
  for (const part of all) {
    view.setUint32(offset, part.length);
    out.set(part, offset + 4);
    offset += 4 + part.length;
  }
  return out;
}
