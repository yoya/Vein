// 3D の看板に書く文字。板に収まるように折り返し、1 枚の絵にする。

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
