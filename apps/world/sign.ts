// 3D の看板に貼る絵。文字は、板に収まるように折り返す。人のアイコンは、丸く切り抜く。

/** 看板の文字を書く所の、横と縦（メートル）。 */
export const SIGN_SIZE = [2.1, 0.56] as const;
/** 絵の 1 メートル分の画素数。 */
const SHARP = 480;
/** 1 行に収まるときの文字の大きさと、2 行のときの大きさ。 */
const [LARGE, SMALL] = [150, 104];
const FONT = "system-ui, sans-serif";

/** 2 行までに分ける。入りきらなければ「…」で切る。width は、文字の並びの幅を測る。 */
export function wrap(text: string, room: number, width: (text: string) => number): string[] {
  if (width(text) <= room) return [text];
  const fit = (letters: string[], end = "") => {
    let count = letters.length;
    while (count > 1 && width(letters.slice(0, count).join("") + end) > room) count--;
    return count;
  };
  const letters = [...text];
  let count = fit(letters);
  // 英語の曲名は、なるべく語の切れ目で折る。
  const space = letters.lastIndexOf(" ", count);
  if (space > count / 2) count = space;
  const rest = letters.slice(count).join("").trim();
  if (width(rest) <= room) return [letters.slice(0, count).join(""), rest];
  return [letters.slice(0, count).join(""), `${[...rest].slice(0, fit([...rest], "…")).join("")}…`];
}

const ruler = typeof document === "undefined" ? undefined : document.createElement("canvas").getContext("2d")!;
/** drawLetters で書いた文字の幅（メートル）。 */
export function lettersWidth(text: string): number {
  ruler!.font = `800 ${LARGE}px ${FONT}`;
  return Math.min(SIGN_SIZE[0] * 0.95, ruler!.measureText(text).width / SHARP);
}

export function drawLetters(text: string): HTMLCanvasElement {
  const [width, height] = SIGN_SIZE.map((size) => Math.round(size * SHARP)) as [number, number];
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const pen = canvas.getContext("2d")!;
  const use = (size: number) => (pen.font = `800 ${size}px ${FONT}`);
  const measure = (part: string) => pen.measureText(part).width;
  const room = width * 0.95;
  use(LARGE);
  // 少しはみ出すだけなら、小さくして 1 行に収める。
  const size = Math.max(SMALL, Math.min(LARGE, (LARGE * room) / measure(text)));
  use(size);
  const lines = wrap(text, room, measure);
  Object.assign(pen, { fillStyle: "#1a181c", textAlign: "center", textBaseline: "middle" });
  lines.forEach((line, i) => pen.fillText(line, width / 2, height / 2 + (i - (lines.length - 1) / 2) * size * 1.2));
  return canvas;
}

const icons = new WeakMap<Blob, { canvas?: HTMLCanvasElement }>();
/** 丸く切り抜いたアイコン。読み終わるまでは undefined。 */
export function drawIcon(icon: Blob): HTMLCanvasElement | undefined {
  const known = icons.get(icon);
  if (known) return known.canvas;
  const made: { canvas?: HTMLCanvasElement } = {};
  icons.set(icon, made);
  createImageBitmap(icon).then((image) => {
    const size = 128;
    const canvas = Object.assign(document.createElement("canvas"), { width: size, height: size });
    const pen = canvas.getContext("2d")!;
    pen.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2);
    pen.clip();
    // 縦横の短いほうに合わせ、真ん中を切り取る。
    const side = Math.min(image.width, image.height);
    pen.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
    made.canvas = canvas;
  }, () => {}); // 読めない画像では、何も出さない。
  return undefined;
}
