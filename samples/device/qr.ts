// QR コード（ISO/IEC 18004）を描く。招待 URL が収まる、バージョン 9・誤り訂正 L だけを扱う。

const SIZE = 53;
const BLOCKS = 2;
const DATA_SIZE = 116;
const CHECK_SIZE = 30;
const ALIGNMENTS = [[26, 6], [6, 26], [26, 26], [46, 26], [26, 46], [46, 46]] as const;
/** 誤り訂正 L とマスク 0、バージョン 9 を表す、規格で決まった値。 */
const FORMAT = 0b111011111000100;
const VERSION = 0b001001101010011001;
/** 入る文字数。種類と長さの 12 ビットを除いた分。 */
const MAX_LENGTH = BLOCKS * DATA_SIZE - 2;

/** 描けたら true。長すぎれば false。 */
export function drawQr(canvas: HTMLCanvasElement, text: string): boolean {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_LENGTH) return false;
  const cells = place(encode(bytes));
  const margin = 4;
  const scale = 5;
  canvas.width = canvas.height = (SIZE + 2 * margin) * scale;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff"; // 暗い配色でも、白地に黒でないと読めない。
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#000";
  cells.forEach((dark, i) => {
    if (dark) context.fillRect((i % SIZE + margin) * scale, (Math.floor(i / SIZE) + margin) * scale, scale, scale);
  });
  return true;
}

/** 中身に誤り訂正を付け、並べる順にする。 */
function encode(bytes: Uint8Array): number[] {
  // 先頭は、8 ビットの文字を表す 4 と、長さ。4 ビットずれるので、16 進の文字列で繋ぐ。
  const hex = `4${[bytes.length, ...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}0`;
  const data = hex.match(/../g)!.map((pair) => parseInt(pair, 16));
  for (let i = 0; data.length < BLOCKS * DATA_SIZE; i++) data.push(i % 2 ? 0x11 : 0xec);

  const divisor = [1];
  for (let i = 0, root = 1; i < CHECK_SIZE; i++, root = multiply(root, 2)) {
    divisor.push(0);
    for (let j = divisor.length - 1; j > 0; j--) divisor[j]! ^= multiply(divisor[j - 1]!, root);
  }
  const blocks = Array.from({ length: BLOCKS }, (_, i) => data.slice(i * DATA_SIZE, (i + 1) * DATA_SIZE));
  const checks = blocks.map((block) => {
    const rest = [...block, ...Array<number>(CHECK_SIZE).fill(0)];
    for (let i = 0; i < DATA_SIZE; i++) {
      const factor = rest[i]!;
      divisor.forEach((d, j) => (rest[i + j]! ^= multiply(d, factor)));
    }
    return rest.slice(DATA_SIZE);
  });
  return [blocks, checks].flatMap((group) => group[0]!.flatMap((_, i) => group.map((block) => block[i]!)));
}

/** GF(256) の掛け算。 */
function multiply(a: number, b: number): number {
  let product = 0;
  for (let i = 7; i >= 0; i--) product = (product << 1) ^ ((product >> 7) * 0x11d) ^ (((b >> i) & 1) * a);
  return product;
}

/** 目印と中身を、升目に置く。 */
function place(codes: number[]): boolean[] {
  const cells: (boolean | undefined)[] = Array(SIZE * SIZE).fill(undefined);
  const set = (x: number, y: number, dark: boolean) => {
    if (x >= 0 && x < SIZE && y >= 0 && y < SIZE) cells[y * SIZE + x] = dark;
  };
  const square = (cx: number, cy: number, radius: number, isDark: (distance: number) => boolean) => {
    for (let y = -radius; y <= radius; y++) {
      for (let x = -radius; x <= radius; x++) set(cx + x, cy + y, isDark(Math.max(Math.abs(x), Math.abs(y))));
    }
  };
  for (let i = 0; i < SIZE; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [x, y] of [[3, 3], [SIZE - 4, 3], [3, SIZE - 4]] as const) square(x, y, 4, (d) => d !== 2 && d !== 4);
  for (const [x, y] of ALIGNMENTS) square(x, y, 2, (d) => d !== 1);
  for (let i = 0; i < 15; i++) {
    const dark = ((FORMAT >> i) & 1) === 1;
    if (i < 8) set(8, i < 6 ? i : i + 1, dark);
    else set(i === 8 ? 7 : 14 - i, 8, dark);
    if (i < 8) set(SIZE - 1 - i, 8, dark);
    else set(8, SIZE - 15 + i, dark);
  }
  set(8, SIZE - 8, true);
  for (let i = 0; i < 18; i++) {
    const dark = ((VERSION >> i) & 1) === 1;
    const [a, b] = [SIZE - 11 + (i % 3), Math.floor(i / 3)];
    set(a, b, dark);
    set(b, a, dark);
  }

  // 右下から 2 列ずつ、上下に折り返しながら埋める。縦の目印の列は飛ばす。
  let next = 0;
  for (let right = SIZE - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < SIZE; step++) {
      const y = upward ? SIZE - 1 - step : step;
      for (const x of [right, right - 1]) {
        if (cells[y * SIZE + x] !== undefined) continue;
        const bit = ((codes[next >> 3]! >> (7 - (next & 7))) & 1) === 1;
        next++;
        set(x, y, bit !== ((x + y) % 2 === 0));
      }
    }
  }
  return cells as boolean[];
}
