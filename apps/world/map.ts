// 地図。小さいときは自分の周り、開いたときは全体と名前を出す。上はいつも同じ向き。

import type { Pose } from "./avatar.ts";
import { RADIUS } from "./land.ts";
import type { Land, Thing } from "./land.ts";

/** 地図に出す人。 */
export interface Mark {
  pose: Pose;
  name: string;
  near: boolean;
}

/** 小さい地図に入る範囲の半径。 */
const AROUND = 28;
/** 全体の半径。砂浜まで入れる。 */
const WHOLE = RADIUS + 8;

const grounds = new Map<Land, HTMLCanvasElement>();
/** 真上から見た地形。低いものから順に塗る。 */
function groundOf(land: Land): HTMLCanvasElement {
  const done = grounds.get(land);
  if (done) return done;
  const ground = document.createElement("canvas");
  grounds.set(land, ground);
  ground.width = ground.height = 1024;
  const paint = ground.getContext("2d")!;
  paint.scale(ground.width / (2 * WHOLE), ground.width / (2 * WHOLE));
  paint.translate(WHOLE, WHOLE);
  const things = land.plan.map((thing) => ({ ...thing, top: thing.at[1] + thing.size[1] / 2 })).sort((a, b) => a.top - b.top);
  for (const { shape, at: [x, , z], size: [w, , d], color, yaw, top } of things) {
    paint.save();
    paint.translate(x, z);
    paint.rotate(-yaw);
    // 高いものほど、少し明るくする。
    paint.fillStyle = `rgb(${color.map((c) => Math.min(255, Math.round(c * (235 + 4 * top)))).join()})`;
    paint.beginPath();
    if (shape === "box") paint.rect(-w / 2, -d / 2, w, d);
    else paint.ellipse(0, 0, w / 2, d / 2, 0, 0, Math.PI * 2);
    paint.fill();
    paint.restore();
  }
  return ground;
}

/** 地図を描く。look はカメラの向き、hearing は声が届く距離。 */
export function drawMap(canvas: HTMLCanvasElement, land: Land, open: boolean, me: Pose, look: number, hearing: number, marks: Mark[], boxes: { x: number; z: number }[], things: Thing[] = []): void {
  const size = canvas.clientWidth;
  const dots = Math.round(size * devicePixelRatio);
  if (canvas.width !== dots || canvas.height !== dots) canvas.width = canvas.height = dots;
  const paint = canvas.getContext("2d")!;
  const center = open ? { x: 0, z: 0 } : me;
  const scale = size / (2 * (open ? WHOLE : AROUND));
  const place = (x: number, z: number) => [size / 2 + (x - center.x) * scale, size / 2 + (z - center.z) * scale] as const;

  paint.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  paint.fillStyle = `rgb(${land.sea.map((c) => Math.round(c * 255)).join()})`;
  paint.fillRect(0, 0, size, size);
  paint.drawImage(groundOf(land), ...place(-WHOLE, -WHOLE), 2 * WHOLE * scale, 2 * WHOLE * scale);

  const disc = (x: number, y: number, r: number, fill: string, line: string) => {
    paint.beginPath();
    paint.arc(x, y, r, 0, Math.PI * 2);
    paint.fillStyle = fill;
    paint.fill();
    paint.lineWidth = 1.5;
    paint.strokeStyle = line;
    paint.stroke();
  };
  const write = (text: string, x: number, y: number, font: string) => {
    paint.textAlign = "center";
    paint.lineJoin = "round";
    paint.font = `${font} system-ui, sans-serif`;
    paint.lineWidth = 3;
    paint.strokeStyle = "#fffd";
    paint.strokeText(text, x, y);
    paint.fillStyle = "#123";
    paint.fillText(text, x, y);
  };

  const [x, y] = place(me.x, me.z);
  disc(x, y, hearing * scale, "#ffffff2e", "#fffb");
  if (open) for (const [name, px, pz] of land.places) write(name, ...place(px, pz), "600 12px");

  paint.textAlign = "center";
  paint.font = "16px system-ui, sans-serif";
  for (const thing of things) if (thing.mark) paint.fillText(thing.mark, place(thing.x, thing.z)[0], place(thing.x, thing.z)[1] + 6);
  for (const box of boxes) write("♪", ...place(box.x, box.z), "700 16px");

  for (const { pose, name, near } of marks) {
    let [px, py] = place(pose.x, pose.z);
    if (!open) {
      // 範囲の外にいる人は、縁に出して方向だけを示す。
      const [dx, dy] = [px - x, py - y];
      const pull = Math.min(1, (size / 2 - 6) / (Math.hypot(dx, dy) || 1));
      [px, py] = [x + dx * pull, y + dy * pull];
    }
    disc(px, py, open ? 5 : 4, near ? "#1f9d63" : "#fff", near ? "#fff" : "#345");
    if (open) write(name.length > 10 ? `${name.slice(0, 10)}…` : name, px, py - 9, "11px");
  }

  // 自分。扇は見ている向き、矢印は体の向き。
  paint.save();
  paint.translate(x, y);
  paint.rotate(-look);
  paint.beginPath();
  paint.moveTo(0, 0);
  paint.arc(0, 0, 26, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5);
  paint.fillStyle = "#ffd43b80";
  paint.fill();
  paint.rotate(look - me.yaw);
  paint.beginPath();
  for (const [ax, ay] of [[0, -9], [6.5, 7], [0, 3.5], [-6.5, 7]] as const) paint.lineTo(ax, ay);
  paint.closePath();
  paint.fillStyle = "#ffd43b";
  paint.fill();
  paint.lineWidth = 1.5;
  paint.strokeStyle = "#432";
  paint.stroke();
  paint.restore();
}
