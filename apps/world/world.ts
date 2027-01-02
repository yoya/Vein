// 3D の地形を歩いて、近くの人と声で、全員と文字で話す。
// 全員には粗い位置（毎秒 1 回）、近くの人には細かい位置（毎秒 10 回）と声を送る。誰が近いかは、自分で決める。

import { myAvatar, onAvatar } from "../common/avatar.ts";
import { enterRoom } from "../common/enter.ts";
import { LANDS, onLand } from "../common/land.ts";
import { isBoxSong } from "../common/player.ts";
import { FRAME, explain, iconOf, showName } from "../common/ui.ts";
import type { Member } from "../../src/client/index.ts";
import { Avatar, isPose, turn } from "./avatar.ts";
import type { Pose } from "./avatar.ts";
import { BOX_FULL, BOX_HEARING, Boxes, MAX_BOXES, boxTypes } from "./box.ts";
import { Controls } from "./controls.ts";
import type { Circle } from "./controls.ts";
import { daylight, hourOf } from "./daylight.ts";
import { Painter, Parts } from "./draw.ts";
import { landOf } from "./lands.ts";
import { drawMap } from "./map.ts";
import type { Vec } from "./matrix.ts";
import { HEARING, Sound } from "./sound.ts";

const POSE = "org.example.world.pose";
/** setNear で選べる人数。 */
const MAX_NEAR = 8;
/** この距離から、近くの人として繋いでおく。声が届く距離（HEARING）より、少し遠い。 */
const NEAR = 25;
const WALK = 5;
/** 歩き続けたときの速さ。HURRY_AFTER 秒たってから、HURRY_IN 秒かけて上げる。 */
const HURRY = 6.5;
const HURRY_AFTER = 1;
const HURRY_IN = 0.5;
const RUN = 9;
/** この間、様子が届かない人は消す。ブロックした人も、届かなくなるので消える。 */
const LOST = 10_000;
const BUBBLE = 8000;
/** カメラからこの距離までの人は、細部も描く。 */
const FINE = 14;
/** 指でキャラを掴める半径の下限。CSS の画素。 */
const GRIP = 100;

const get = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const view = get("#view");
const scene = get<HTMLCanvasElement>("#scene");
const talk = get<HTMLButtonElement>("#talk");
const log = get("#log");

const room = await enterRoom("org.example.world", { [POSE]: { version: 1, check: isPose }, ...boxTypes });
const boxes = new Boxes(room);

let land = landOf("town");

let painter: Painter | undefined;
try {
  painter = new Painter(scene);
  painter.setFixed(land.parts);
} catch (error) {
  console.error(error);
  write("このブラウザでは、3D を表示できません（WebGL2 が必要です）。文字と音声は利用できます");
}

// ---- 人 ----

interface Person {
  member: Member | undefined;
  avatar: Avatar;
  label: HTMLElement;
  /** 吹き出しを消す時刻。 */
  quietAt: number;
}
const people = new Map<string, Person>();

function addPerson(member: Member | undefined, pose: Pose): Person {
  const label = document.createElement("div");
  label.append(document.createElement("p"), document.createElement("b"));
  get("#labels").append(label);
  const person = { member, avatar: new Avatar(pose), label, quietAt: 0 };
  if (member) showName(label.lastElementChild!, member);
  return person;
}

const start = Math.random() * Math.PI * 2;
const me = addPerson(undefined, {
  x: Math.sin(start) * 7, y: 0, z: Math.cos(start) * 7, yaw: start,
  act: "", ...myAvatar(),
});
const mine = me.avatar;
onAvatar(() => (mine.pose = { ...mine.pose, ...myAvatar() }));

room.on("value", ({ from, type, data }) => {
  if (type !== POSE) return;
  const person = people.get(from.nodeId);
  if (person) person.avatar.moveTo(data);
  else people.set(from.nodeId, addPerson(from, data));
});
const showAgain = (member: Member) => {
  const person = people.get(member.nodeId);
  if (person) showName(person.label.lastElementChild!, member);
};
room.on("member-rename", ({ member }) => showAgain(member));
room.on("member-icon", showAgain);
room.on("member-leave", ({ nodeId }) => remove(nodeId));
function remove(nodeId: string): void {
  people.get(nodeId)?.label.remove();
  people.delete(nodeId);
}

// ---- 地形 ----

const controls = new Controls(scene, get("#stick"), start, { around, jump, toggleMap, type: () => get("#say input").focus() });
const { look } = controls;
/** 上がる速さ。 */
let rising = 0;
// 決まる前に描き始めるので、後から分かったら入れ替えて、始めの場所に立つ。
onLand((id) => {
  if (!Object.hasOwn(LANDS, id)) write("このルームの地形に対応していないバージョンのため、代わりに街を表示しています。再読み込みすると表示できる場合があります");
  get("#map").ariaLabel = `${Object.hasOwn(LANDS, id) ? LANDS[id as keyof typeof LANDS] : LANDS.town}の地図`;
  if (land === landOf(id)) return;
  land = landOf(id);
  if (painter) {
    painter.setFixed(land.parts);
  }
  const angle = Math.random() * Math.PI * 2;
  rising = 0;
  look.yaw = angle;
  mine.pose = { ...mine.pose, x: Math.sin(angle) * 7, y: 0, z: Math.cos(angle) * 7, yaw: angle };
});

// ---- 位置を送る ----

const round = (value: number) => Math.round(value * 100) / 100;
let sent = "";
function publish(scope: "all" | "near"): void {
  const { x, y, z, yaw, hue, act, animal } = mine.pose;
  const pose = { x: round(x), y: round(y), z: round(z), yaw: round(yaw), hue, act, animal };
  if (scope === "near") {
    const text = JSON.stringify(pose);
    if (text === sent) return;
    sent = text;
  }
  room.publish(POSE, pose, { scope });
}
const sendAll = setInterval(() => publish("all"), 1000);
const sendNear = setInterval(() => publish("near"), 100);
publish("all");

/** 近い人を選ぶ。境目で入れ替わり続けないよう、今の相手を少し優先する。 */
let near: string[] = [];
function chooseNear(): void {
  const now = performance.now();
  const candidates: { nodeId: string; far: number }[] = [];
  for (const [nodeId, { avatar }] of people) {
    if (now - avatar.heardAt > LOST) {
      remove(nodeId);
      continue;
    }
    const { x, z } = avatar.pose;
    const far = Math.hypot(x - mine.pose.x, z - mine.pose.z) * (near.includes(nodeId) ? 0.8 : 1);
    if (far < NEAR) candidates.push({ nodeId, far });
  }
  const next = candidates
    .sort((a, b) => a.far - b.far)
    .slice(0, MAX_NEAR)
    .map(({ nodeId }) => nodeId);
  if (next.length !== near.length || next.some((id) => !near.includes(id))) {
    near = next;
    room.setNear(near);
    sent = ""; // 新しく近づいた人に、すぐ送る。
  }
  get("#near").textContent = near.length > 0 ? `近くに ${near.length} 人` : "近くに誰もいません";
}
const choosing = setInterval(chooseNear, 500);
chooseNear();

room.on("closed", () => {
  for (const timer of [sendAll, sendNear, choosing]) clearInterval(timer);
  for (const nodeId of people.keys()) remove(nodeId);
  get("#panel").remove();
});

// ---- 声 ----

/** マイクを頼んでから、使い終わるまで。 */
let usesMic = false;
talk.onclick = async () => {
  try {
    if (room.mic.on) room.mic.release();
    else {
      usesMic = true;
      setSession();
      await room.mic.request({ scope: "near" });
    }
  } catch (error) {
    write(explain(error));
  }
  usesMic = room.mic.on;
};
room.on("mic", ({ on }) => {
  usesMic = on;
  talk.textContent = on ? "話すのをやめる" : "近くの人と話す";
});

/** iPhone は、消音モードのとき、AudioContext の音だけを消す。箱が鳴っている間は、音楽の再生だと伝える。そのままではマイクを使えないので、使う間は任せる。 */
function setSession(): void {
  const { audioSession } = navigator as { audioSession?: { type: string } };
  const type = boxes.audible && !usesMic ? "playback" : "auto";
  if (audioSession && audioSession.type !== type) audioSession.type = type;
}

const sound = new Sound(room, () => ({ ...mine.pose, yaw: look.yaw }));
function placeVoices(): void {
  for (const [nodeId, { avatar, label }] of people) {
    const loud = sound.aimVoice(nodeId, avatar.pose);
    label.classList.toggle("talking", loud !== undefined);
    avatar.loud = loud ?? 0;
  }
}

// ---- ミュージックボックス ----

const boxButton = get<HTMLButtonElement>("#box");
const boxPanel = get("#box-panel");
const boxPlace = sound.place(boxes.player.audio, BOX_FULL, BOX_HEARING);
boxPanel.append(boxes.player.panel);

boxButton.onclick = () => {
  placeBox(); // 画面が裏にあった後は、どれが近いかが古い。
  if (boxes.atHand) {
    boxPanel.hidden = !boxPanel.hidden;
    return;
  }
  if (boxes.placed.length >= MAX_BOXES) return write(`ミュージックボックスは ${MAX_BOXES} 台までです。どれかを片付けてください`);
  // 自分の体に隠れないよう、右の前に、自分のほうへ向けて置く。
  const { x, y, z, yaw } = mine.pose;
  const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
  const at = land.pushOut(x - s * 1.5 + c * 1.4, y, z - c * 1.5 - s * 1.4);
  if (land.keepOff?.(at.x, at.z, 1)) return write("ここは乗り物などが通るため、置けません。少し離れた場所でお試しください");
  boxes.put(at.x, land.floorAt(at.x, y, at.z), at.z, Math.atan2(x - at.x, z - at.z));
  placeBox(); // すぐに曲を足せるように。
  boxPanel.hidden = false;
};
get("#box-close").onclick = () => {
  boxPanel.hidden = true;
  scene.focus();
};
get("#box-remove").onclick = () => {
  const box = boxes.atHand;
  if (box && confirm("このミュージックボックスを片付けますか？ 追加した曲も削除されます。")) boxes.remove(box);
};
/** 一番近い 1 台を、置いてある向きと距離から鳴らす。離れたら、操作する欄を閉じる。 */
function placeBox(): void {
  const { x, y, z } = mine.pose;
  const box = boxes.listen(x, y, z);
  setSession();
  if (box) sound.aim(boxPlace, box);
  const label = boxes.atHand ? "♪ 曲を選ぶ" : "♪ 置く";
  if (boxButton.textContent !== label) boxButton.textContent = label;
  if (!boxes.atHand) boxPanel.hidden = true;
}

// ---- 文字 ----

function write(text: string, from: { icon?: Blob } = {}): void {
  const line = document.createElement("p");
  line.append(iconOf(from), text);
  log.append(line);
  while (log.children.length > 30) log.firstElementChild!.remove();
}
function say(person: Person | undefined, text: string): void {
  if (!person) return;
  person.label.firstElementChild!.textContent = text.length > 120 ? `${text.slice(0, 120)}…` : text;
  person.quietAt = performance.now() + BUBBLE;
}
room.on("message", ({ from, type, data, past }) => {
  if (type !== "vein.text") return;
  write(`${from.name || "名前不明"}: ${data.text}`, from);
  if (!past) say(people.get(from.nodeId), data.text);
});
room.on("file", (file) => {
  if (!isBoxSong(file)) write(`${file.from.name || "名前不明"} が ${file.name} を送りました（Chat で開けます）`, file.from);
});
get<HTMLFormElement>("#say").onsubmit = async (event) => {
  event.preventDefault();
  const input = get<HTMLInputElement>("#say input");
  const text = input.value.trim();
  input.value = "";
  scene.focus(); // すぐに歩けるように。
  if (!text) return;
  say(me, text);
  write(`自分: ${text}`);
  try {
    await room.send("vein.text", { text });
  } catch (error) {
    write(`送れませんでした: ${explain(error)}`);
  }
};

// ---- 操作 ----

function jump(): void {
  const { x, y, z } = mine.pose;
  if (y - land.floorAt(x, y, z) < 0.01) rising = 7;
}
function act(name: Pose["act"]): void {
  mine.pose = { ...mine.pose, act: mine.pose.act === name ? "" : name };
  waveUntil = performance.now() + 2500;
}
let waveUntil = 0;
const moves = get<HTMLSelectElement>("#moves");
moves.onchange = () => {
  const move = moves.value;
  moves.value = ""; // 同じものを続けて選べるようにする。
  scene.focus();
  if (move === "jump") jump();
  else act(move as Pose["act"]);
};

/** 止まらずに歩いている秒数。 */
let walked = 0;
/** 自分を動かす。 */
function walk(seconds: number): void {
  const { right, back, running } = controls.step(seconds);
  const tilt = Math.hypot(right, back);
  let { x, y, z, yaw, act } = mine.pose;
  if (act === "wave" && performance.now() > waveUntil) act = "";
  walked = tilt > 0.1 ? walked + seconds : 0;
  if (tilt > 0.1) {
    const pace = WALK + (HURRY - WALK) * Math.min(1, Math.max(0, (walked - HURRY_AFTER) / HURRY_IN));
    const speed = ((running ? RUN : pace) * Math.min(1, tilt) * seconds) / tilt;
    const [c, s] = [Math.cos(look.yaw), Math.sin(look.yaw)];
    const [dx, dz] = [right * c + back * s, back * c - right * s];
    ({ x, z } = boxes.pushOut(x + dx * speed, y, z + dz * speed));
    ({ x, z } = land.pushOut(x, y, z));
    yaw += turn(yaw, Math.atan2(-dx, -dz)) * Math.min(1, seconds * 12);
    if (act === "dance") act = "";
  }
  // 立っているだけでも、汽車などには押しのけられる。
  const shoved = land.shove(x, y, z, room.now() / 1000);
  if (shoved.x !== x || shoved.z !== z) ({ x, z } = land.pushOut(shoved.x, y, shoved.z));
  const floor = land.floorAt(x, y, z);
  rising -= land.gravity * seconds;
  y += rising * seconds;
  if (y <= floor) {
    // 段差は、滑らかに上る。
    y = floor - y > 0.05 && rising <= 0 && floor > mine.pose.y ? Math.min(floor, mine.pose.y + seconds * 4) : floor;
    rising = 0;
  }
  mine.show({ ...mine.pose, x, y, z, yaw, act }, seconds);
}

// ---- 描く ----

const parts = new Parts();
const glass = new Parts();
function draw(time: number, everyone: Person[]): void {
  const { x, y, z } = mine.pose;
  const target: Vec = [x, y + 1.3, z];
  const horizontal = Math.cos(look.pitch);
  const dx = Math.sin(look.yaw) * horizontal;
  const dy = Math.sin(look.pitch);
  const dz = Math.cos(look.yaw) * horizontal;
  const at = (far: number): Vec => [x + dx * far, target[1] + dy * far, z + dz * far];
  let far = 1;
  while (far < look.far && !land.isInside(...at(far + 0.3))) far += 0.3;
  parts.clear();
  glass.clear();
  const eye = at(Math.min(far, look.far));
  for (const { avatar } of everyone) {
    avatar.draw(parts, time / 1000, Math.hypot(avatar.pose.x - eye[0], avatar.pose.z - eye[2]) < FINE);
  }
  boxes.draw(parts, glass, time / 1000, eye);
  const people = everyone.map(({ avatar: { pose } }): Vec => [pose.x, pose.y, pose.z]);
  const now = new Date();
  land.moving?.(parts, { now, time: room.now() / 1000, people, eye });
  painter!.draw({ eye, target }, parts, glass, daylight(hourOf(now), land.sky, land.airless), people);

  for (const person of everyone) {
    const { pose } = person.avatar;
    const far = Math.hypot(pose.x - eye[0], pose.z - eye[2]);
    const point = far < 45 ? painter!.project([pose.x, pose.y + 2, pose.z]) : undefined;
    person.label.hidden = !point;
    if (!point) continue;
    const scale = Math.max(0.55, Math.min(1, 12 / far));
    person.label.style.transform = `translate(${point.x * view.clientWidth}px, ${point.y * view.clientHeight}px) translateY(-100%) scale(${scale})`;
  }
}

/** 指で掴める、自分のキャラの周り。遠くて小さく見えても掴めるように、広めにする。見回す所も残す。 */
function around(): Circle | undefined {
  const { x, y, z } = mine.pose;
  const [head, feet] = [2, 0].map((up) => painter?.project([x, y + up, z]));
  if (!head || !feet) return undefined;
  const { clientWidth: width, clientHeight: height } = view;
  const tall = Math.abs(feet.y - head.y) * height;
  const radius = Math.min(Math.max(GRIP, tall), Math.min(width, height) * 0.4);
  return { x: ((head.x + feet.x) / 2) * width, y: ((head.y + feet.y) / 2) * height, radius };
}

// 指で使う端末では、一度歩くまで、掴める範囲を見せる。
const grip = get("#grip");
let teaching = matchMedia("(any-pointer: coarse)").matches && !localStorage.getItem("world-walked");
function teach(): void {
  if (teaching && !get("#stick").hidden) {
    teaching = false;
    localStorage.setItem("world-walked", "1");
  }
  const circle = teaching ? around() : undefined;
  grip.hidden = !circle;
  if (circle) grip.style.cssText = `left: ${circle.x}px; top: ${circle.y}px; --radius: ${circle.radius}px`;
}

// ---- 地図 ----

const map = get("#map");
const mapCanvas = get<HTMLCanvasElement>("#map canvas");
function toggleMap(open = !map.classList.contains("open")): void {
  map.classList.toggle("open", open);
  map.setAttribute("aria-expanded", String(open));
  scene.focus(); // 開いたままでも歩ける。
}
map.onclick = () => toggleMap();

let before = performance.now();
function frame(time: number): void {
  requestAnimationFrame(frame);
  const seconds = Math.min(0.1, Math.max(0, (time - before) / 1000));
  before = time;
  walk(seconds);
  for (const { avatar } of people.values()) avatar.step(seconds);
  placeVoices();
  placeBox();
  const everyone = [me, ...people.values()];
  for (const person of everyone) {
    if (person.quietAt && performance.now() > person.quietAt) {
      person.label.firstElementChild!.textContent = "";
      person.quietAt = 0;
    }
  }
  // 左の欄で別のルームを見ている間は、描かない。
  const frameElement = window.frameElement;
  const covered = window.name === FRAME ? !frameElement?.classList.contains("shown") : document.querySelector("iframe.shown");
  if (covered) return;
  if (painter) draw(time, everyone);
  teach();
  const marks = [...people].map(([nodeId, { member, avatar }]) => ({ pose: avatar.pose, name: member?.name || "名前不明", near: near.includes(nodeId) }));
  drawMap(mapCanvas, land, map.classList.contains("open"), mine.pose, look.yaw, HEARING, marks, boxes.placed, land.things?.(room.now() / 1000));
}
scene.focus();
requestAnimationFrame(frame);
