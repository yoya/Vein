// 線を描くホワイトボード。独自の種類のデータと、最新の値、途中から入った人への引き継ぎの例。

import { enterRoom } from "../common/enter.ts";
import { explain, iconOf } from "../common/ui.ts";
import type { Member } from "../../src/client/index.ts";

const COLORS = ["#222222", "#dd3333", "#2277cc"];
/** 1 本の線の、x と y を交互に並べた数の上限。長い線は、ここで分ける。 */
const MAX_POINTS = 800;

const canvas = document.querySelector("canvas")!;
const paper = canvas.getContext("2d")!;
const text = document.querySelector("#text")!;

interface Line {
  color: string;
  points: number[];
}
/** 引き終えた線。n は重なる順番。 */
interface Stroke extends Line {
  id: string;
  n: number;
}
/**
 * page は、何枚目の紙か。全部消すと次の紙に替わる。前の紙の線が後から届いても、出さない。
 * どんな順番で届いても、何度届いても、全員の絵が同じになる。
 */
interface Sheet {
  page: number;
  strokes: Stroke[];
}

const SHEET = "org.example.board.sheet";
const PEN = "org.example.board.pen";

const room = await enterRoom("org.example.board", {
  [SHEET]: { version: 1, check: isSheet },
  // 引いている途中の線。最後の点が、ペンのある場所。空なら、紙の外。
  [PEN]: { version: 1, check: isLine },
});

// ---- 線 ----

let page = 0;
const strokes = new Map<string, Stroke>();

function add(sheet: Sheet): void {
  if (sheet.page > page) {
    page = sheet.page;
    strokes.clear();
  }
  if (sheet.page === page) for (const stroke of sheet.strokes) strokes.set(stroke.id, stroke);
  redraw();
}

/** 自分の画面に出して、全員に送る。 */
async function share(sheet: Sheet): Promise<void> {
  add(sheet);
  try {
    await room.send(SHEET, sheet);
  } catch (error) {
    text.textContent = explain(error);
  }
}

room.on("message", ({ from, type, data }) => {
  if (type === SHEET) add(data);
  // 同じルームに、チャットから入っている人の文字。
  if (type === "vein.text") text.replaceChildren(iconOf(from), `${from.name}: ${data.text}`);
});

document.querySelector<HTMLButtonElement>("#tools button")!.onclick = () => {
  if (confirm("全員の画面から消去されます。よろしいですか？")) share({ page: page + 1, strokes: [] });
};

// ---- 描く ----

let color = COLORS[0]!;
let points: number[] = [];

for (const value of COLORS) {
  const choice = Object.assign(document.createElement("input"), { type: "radio", name: "color", checked: value === color });
  choice.ariaLabel = `色 ${value}`;
  choice.style.setProperty("--color", value);
  choice.onchange = () => (color = value);
  document.querySelector("#tools button")!.before(choice);
}

function position(event: PointerEvent): [number, number] {
  const box = canvas.getBoundingClientRect();
  const x = ((event.clientX - box.left) / box.width) * canvas.width;
  const y = ((event.clientY - box.top) / box.height) * canvas.height;
  return [Math.round(Math.min(canvas.width, Math.max(0, x))), Math.round(Math.min(canvas.height, Math.max(0, y)))];
}

function finish(): void {
  if (points.length === 0) return;
  const n = Math.max(0, ...[...strokes.values()].map((s) => s.n)) + 1;
  share({ page, strokes: [{ id: crypto.randomUUID(), n, color, points }] });
  room.publish(PEN, { color, points: points.slice(-2) });
  points = [];
}

canvas.onpointerdown = (event) => {
  points = position(event);
  redraw();
  canvas.setPointerCapture(event.pointerId); // 紙の外に出ても、離すまで追う。
};
canvas.onpointermove = (event) => {
  const at = position(event);
  if (points.length > 0) points.push(...at);
  room.publish(PEN, { color, points: points.length > 0 ? points : at });
  if (points.length === MAX_POINTS) {
    finish();
    points = at;
  }
  redraw();
};
canvas.onpointerup = canvas.onpointercancel = finish;
canvas.onpointerleave = () => room.publish(PEN, { color, points: [] });

// ---- ほかの人 ----

const pens = new Map<string, Line & { from: Member }>();
/** 紙に描くための、読み込んだアイコン。 */
const icons = new WeakMap<Blob, HTMLImageElement>();

function loadIcon({ icon }: Member): HTMLImageElement | undefined {
  if (!icon) return undefined;
  if (!icons.has(icon)) icons.set(icon, Object.assign(iconOf({ icon }), { onload: redraw }) as HTMLImageElement);
  return icons.get(icon);
}

room.on("value", ({ from, data }) => {
  pens.set(from.nodeId, { ...data, from });
  redraw();
});

room.on("member-leave", ({ nodeId }) => {
  pens.delete(nodeId);
  redraw();
});

// 過去の線は Vein が届けるが、多いと古いものから消える。今の紙を、ID が最も小さい 1 人が渡す。
room.on("member-join", async ({ nodeId: to, types }) => {
  if (!types.includes(SHEET)) return;
  if (room.members.some((m) => m.nodeId !== to && m.nodeId < room.nodeId && m.types.includes(SHEET))) return;
  // 送信中に紙が変わっても、参加時点の線を最後まで渡す。白紙でも 1 通送る。
  const now = page;
  const snapshot = [...strokes.values()];
  let start = 0;
  try {
    do {
      let end = start;
      let size = 0;
      // 1 通の上限 16 KB に対し、最後の線と封筒の分を残す。
      while (end < snapshot.length && size < 10_000) {
        size += JSON.stringify(snapshot[end]).length;
        end++;
      }
      await room.send(SHEET, { page: now, strokes: snapshot.slice(start, end) }, { to });
      start = end;
    } while (start < snapshot.length);
  } catch {
    // 渡し終える前に去った。
  }
});

// ---- 表示 ----

let waiting = false;

/** 続けて呼ばれても、描き直すのは 1 コマに 1 回。 */
function redraw(): void {
  if (waiting) return;
  waiting = true;
  requestAnimationFrame(() => {
    waiting = false;
    paper.clearRect(0, 0, canvas.width, canvas.height);
    // 重なる順番も、全員で同じにする。
    const order = [...strokes.values()].sort((a, b) => a.n - b.n || (a.id < b.id ? -1 : 1));
    const drawing = [...pens.values()].filter((pen) => pen.points.length > 2);
    for (const line of [...order, ...drawing, { color, points }]) drawLine(line);
    // 紙が小さく表示されていても、名前を読める大きさにする。
    const size = (14 * canvas.width) / canvas.clientWidth;
    paper.font = `${size}px system-ui`;
    for (const pen of pens.values()) {
      const [x, y] = pen.points.slice(-2);
      if (x === undefined || y === undefined) continue;
      paper.fillStyle = pen.color;
      paper.fillText("✎", x, y);
      let left = x + paper.measureText("✎ ").width;
      const icon = loadIcon(pen.from);
      if (icon?.naturalWidth) {
        paper.save();
        paper.beginPath();
        paper.arc(left + size * 0.65, y - size * 0.35, size * 0.65, 0, Math.PI * 2);
        paper.clip();
        paper.drawImage(icon, left, y - size, size * 1.3, size * 1.3);
        paper.restore();
        left += size * 1.6;
      }
      paper.fillText(pen.from.name, left, y);
    }
  });
}

function drawLine({ color, points }: Line): void {
  paper.strokeStyle = color;
  paper.lineWidth = 6;
  paper.lineCap = paper.lineJoin = "round";
  paper.beginPath();
  // 長さのない線は描かれない。点を 1 つ打っただけでも見えるよう、わずかにずらす。
  paper.moveTo((points[0] ?? 0) + 0.1, points[1] ?? 0);
  for (let i = 0; i < points.length; i += 2) paper.lineTo(points[i]!, points[i + 1]!);
  paper.stroke();
}

// ---- 届いたデータの検査 ----

function isLine(d: any): boolean {
  return COLORS.includes(d?.color) && Array.isArray(d.points) && d.points.length % 2 === 0 && d.points.length <= MAX_POINTS &&
    d.points.every((v: unknown, i: number) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= (i % 2 ? canvas.height : canvas.width));
}

function isSheet(d: any): boolean {
  return Number.isSafeInteger(d?.page) && d.page >= 0 && Array.isArray(d.strokes) &&
    d.strokes.every((s: any) => isLine(s) && typeof s.id === "string" && Number.isSafeInteger(s.n));
}
