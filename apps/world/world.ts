// 3D の地形を歩いて、近くの人と声で、全員と文字で話す。
// 全員には粗い位置（毎秒 1 回）、近くの人には細かい位置（毎秒 10 回）と声を送る。誰が近いかは、自分で決める。

import { enterRoom, explain, iconOf, showName } from "../common/enter.ts";
import type { Member } from "../../src/client/index.ts";
import { ANIMALS, animalOf } from "./animal.ts";
import { Avatar, isPose, turn } from "./avatar.ts";
import type { Pose } from "./avatar.ts";
import { Painter, Parts, STYLES } from "./draw.ts";
import type { Vec } from "./draw.ts";
import { LANDS, choose, isChoice, isNewer, landOf } from "./lands.ts";
import type { Choice } from "./lands.ts";
import { drawMap } from "./map.ts";

const POSE = "org.example.world.pose";
const LAND = "org.example.world.land";
/** setNear で選べる人数。 */
const MAX_NEAR = 8;
/** 声が届く距離。これより少し遠くから、近くの人として繋いでおく。 */
const HEARING = 20;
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

const get = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const view = get("#view");
const scene = get<HTMLCanvasElement>("#scene");
const talk = get<HTMLButtonElement>("#talk");
const hue = get<HTMLInputElement>("#hue");
const animal = get<HTMLSelectElement>("#animal");
const landMenu = get<HTMLSelectElement>("#land");
const log = get("#log");

const room = await enterRoom("org.example.world", { [POSE]: { version: 1, check: isPose }, [LAND]: { version: 1, check: isChoice } });

let choice: Choice = { land: "town", n: 0 };
let land = landOf(choice.land);

let painter: Painter | undefined;
try {
  painter = new Painter(scene, land.sky);
  painter.setFixed(land.parts);
} catch (error) {
  console.error(error);
  write("このブラウザでは、3D を表示できません（WebGL2 が要ります）。文字と声は使えます");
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
  hue: Number(localStorage.getItem("hue") ?? Math.floor(Math.random() * 360)), act: "",
  animal: animalOf(localStorage.getItem("animal") ?? undefined, Math.floor(Math.random() * 360)),
});
const mine = me.avatar;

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

/** 1 人だけのときに読み込み直しても、選んだ地形を残す。 */
const LAND_KEY = `land@${location.hash}`;

/** 新しければ使い、全員を始めの場所に戻す。使ったら true。 */
function useLand(next: Choice): boolean {
  if (!isNewer(next, choice)) return false;
  const before = land;
  choice = next;
  sessionStorage.setItem(LAND_KEY, next.land);
  land = landOf(next.land);
  landMenu.value = next.land; // 知らない地形なら、空欄になる。
  if (land === before) return true;
  if (painter) {
    painter.sky = land.sky;
    painter.setFixed(land.parts);
  }
  const angle = Math.random() * Math.PI * 2;
  rising = 0;
  look.yaw = angle;
  mine.pose = { ...mine.pose, x: Math.sin(angle) * 7, y: 0, z: Math.cos(angle) * 7, yaw: angle };
  return true;
}
async function shareLand(id: string): Promise<void> {
  const next = choose(id, choice);
  useLand(next);
  try {
    await room.send(LAND, next);
  } catch (error) {
    write(`地形を伝えられませんでした: ${explain(error)}`);
  }
}
landMenu.append(...Object.entries(LANDS).map(([id, { name }]) => new Option(name, id)));
landMenu.onchange = () => {
  void shareLand(landMenu.value);
  write(`地形を「${LANDS[landMenu.value]!.name}」に変えました`);
  scene.focus(); // すぐに歩けるように。
};
room.on("message", ({ from, type, data, past }) => {
  if (type !== LAND || !useLand(data) || past || data.handed) return;
  const name = Object.hasOwn(LANDS, data.land) ? `「${LANDS[data.land]!.name}」` : "この版にないもの（街を表示します。読み込み直すと見られることがあります）";
  write(`${from.name || "名前不明"} が地形を${name}に変えました`, from);
});
// 過去のメッセージからも伝わるが、多いと古いものから消える。ID が最も小さい 1 人が、今の地形を渡す。
room.on("member-join", ({ nodeId: to, types }) => {
  const others = room.members.filter((m) => m.nodeId !== to && m.types.includes(LAND));
  if (choice.n === 0 || !types.includes(LAND) || others.some((m) => m.nodeId < room.nodeId)) return;
  room.send(LAND, { ...choice, handed: true }, { to }).catch(() => {}); // 渡す前に去った。
});

// ---- 画風 ----

/** 自分の画面だけの設定。 */
const styleMenu = get<HTMLSelectElement>("#style");
function useStyle(): void {
  const style = STYLES.find((name) => name === styleMenu.value)!;
  if (painter) painter.style = style;
  view.classList.toggle("comic", style !== "plain");
}
const savedStyle = localStorage.getItem("style");
if (STYLES.some((name) => name === savedStyle)) styleMenu.value = savedStyle!;
styleMenu.onchange = () => {
  localStorage.setItem("style", styleMenu.value);
  useStyle();
  scene.focus(); // すぐに歩けるように。
};
useStyle();

// ---- 位置を送る ----

const round = (value: number) => Math.round(value * 100) / 100;
let sent = "";
function publish(scope: "all" | "near"): void {
  const { x, y, z, yaw, hue, act, animal } = mine.pose;
  const pose = { x: round(x), y: round(y), z: round(z), yaw: round(yaw), hue, act, animal };
  const text = JSON.stringify(pose);
  if (scope === "near" && text === sent) return;
  if (scope === "near") sent = text;
  room.publish(POSE, pose, { scope });
}
const sendAll = setInterval(() => publish("all"), 1000);
const sendNear = setInterval(() => publish("near"), 100);
publish("all");

/** 近い人を選ぶ。境目で入れ替わり続けないよう、今の相手を少し優先する。 */
let near: string[] = [];
function chooseNear(): void {
  for (const [nodeId, { avatar }] of people) if (performance.now() - avatar.heardAt > LOST) remove(nodeId);
  const distance = ({ avatar: { pose } }: Person) => Math.hypot(pose.x - mine.pose.x, pose.z - mine.pose.z);
  const next = [...people]
    .map(([nodeId, person]) => ({ nodeId, far: distance(person) * (near.includes(nodeId) ? 0.8 : 1) }))
    .filter(({ far }) => far < NEAR)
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

talk.onclick = async () => {
  try {
    if (room.mic.on) room.mic.release();
    else await room.mic.request({ scope: "near" });
  } catch (error) {
    write(explain(error));
  }
};
room.on("mic", ({ on }) => (talk.textContent = on ? "話すのをやめる" : "近くの人と話す"));

const audio = new AudioContext();
// ブラウザは、利用者が触れるまで音を出させない。iPhone では、電話などの後にも止まる。
for (const event of ["click", "touchend", "keydown"]) document.addEventListener(event, () => audio.resume().catch(() => {}));

interface Voice {
  source: MediaStreamAudioSourceNode;
  place: PannerNode;
  meter: AnalyserNode;
  element: HTMLAudioElement;
}
const voices = new Map<string, Voice>();

room.on("audio", ({ from: { nodeId }, stream }) => {
  hush(nodeId);
  // 聞く側を原点に固定し、相手を自分から見た位置に置く。AudioListener の位置は、使えないブラウザがあるため。
  const place = new PannerNode(audio, { panningModel: "HRTF", distanceModel: "linear", refDistance: 2, maxDistance: HEARING, positionZ: -1 });
  const meter = new AnalyserNode(audio, { fftSize: 512 });
  const source = audio.createMediaStreamSource(stream);
  source.connect(place).connect(audio.destination);
  source.connect(meter);
  // Chrome は、audio 要素にも繋がないと、相手の音声を AudioContext に流さない。
  voices.set(nodeId, { source, place, meter, element: Object.assign(new Audio(), { srcObject: stream, muted: true }) });
});
room.on("speakers", (speakers) => {
  for (const nodeId of voices.keys()) if (!speakers.some((s) => s.nodeId === nodeId)) hush(nodeId);
});
function hush(nodeId: string): void {
  const voice = voices.get(nodeId);
  voice?.source.disconnect();
  voice?.place.disconnect();
  voices.delete(nodeId);
}

const sound = new Float32Array(512);
/** 声を、話す人のいる方向と距離から聞こえるようにする。町にいない人（別のアプリから話す人）の声は、すぐ前から聞こえる。 */
function placeVoices(): void {
  for (const [nodeId, { avatar, label }] of people) {
    const voice = voices.get(nodeId);
    label.classList.toggle("talking", !!voice);
    if (!voice) {
      avatar.loud = 0;
      continue;
    }
    voice.meter.getFloatTimeDomainData(sound);
    avatar.loud = Math.min(1, Math.sqrt(sound.reduce((sum, v) => sum + v * v, 0) / sound.length) * 8);
    const [dx, dz] = [avatar.pose.x - mine.pose.x, avatar.pose.z - mine.pose.z];
    const [c, s] = [Math.cos(look.yaw), Math.sin(look.yaw)];
    const { positionX, positionY, positionZ } = voice.place;
    for (const [param, value] of [[positionX, dx * c - dz * s], [positionY, avatar.pose.y - mine.pose.y], [positionZ, dx * s + dz * c]] as const) {
      param.setTargetAtTime(value, audio.currentTime, 0.05); // 急に動かすと、雑音になる。
    }
  }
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
room.on("file", ({ from, name }) => write(`${from.name || "名前不明"} が ${name} を送りました（チャットで開けます）`, from));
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

const look = { yaw: start, pitch: 0.35, far: 7 };
const keys = new Set<string>();
/** 画面の棒の傾き。右と手前が正。 */
const stick = { x: 0, y: 0 };
let rising = 0;

const KEYS = ["KeyW", "KeyS", "KeyA", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight"];
/** 2 つのキーの、どちらを押しているか。-1〜1。 */
const held = (minus: string, plus: string) => Number(keys.has(plus)) - Number(keys.has(minus));
/** 矢印キーで見回す速さ。1 秒あたりのラジアン。 */
const TURN = 2;
addEventListener("keydown", (event) => {
  const { target, code, ctrlKey, metaKey, altKey } = event;
  const typing = target instanceof HTMLInputElement && target.type !== "range";
  if (code === "Escape") {
    if (typing) scene.focus();
    else toggleMap(false);
  }
  // ボタンや入力欄を使っている間は、歩かない。
  const looks = code.startsWith("Arrow") || code.startsWith("Alt"); // ほかの Option（Alt）+ キーは、ブラウザに任せる。
  if (ctrlKey || metaKey || (altKey && !looks) || (target !== scene && target !== document.body)) return;
  if (KEYS.includes(code)) keys.add(code);
  else if (code === "Space") jump();
  else if (code === "KeyM") toggleMap();
  else if (code === "Enter") get("#say input").focus();
  else return;
  event.preventDefault();
});
addEventListener("keyup", ({ code }) => keys.delete(code));
addEventListener("blur", () => keys.clear());
scene.onblur = () => keys.clear();

function jump(): void {
  const { x, y, z } = mine.pose;
  if (y - land.floorAt(x, y, z) < 0.01) rising = 7;
}
function act(name: Pose["act"]): void {
  mine.pose = { ...mine.pose, act: mine.pose.act === name ? "" : name };
  waveUntil = performance.now() + 2500;
}
let waveUntil = 0;
get("#jump").onclick = jump;
get("#wave").onclick = () => act("wave");
get("#dance").onclick = () => act("dance");
animal.append(...Object.entries(ANIMALS).map(([id, { name }]) => new Option(name, id)));
animal.value = mine.pose.animal!;
animal.onchange = () => {
  mine.pose = { ...mine.pose, animal: animal.value };
  localStorage.setItem("animal", animal.value);
  scene.focus(); // すぐに歩けるように。
};
hue.value = String(mine.pose.hue);
hue.oninput = () => {
  mine.pose = { ...mine.pose, hue: Number(hue.value) };
  localStorage.setItem("hue", hue.value);
};

/** 触れている指かマウスの、始めの場所と今の場所。 */
const pointers = new Map<number, { walks: boolean; x0: number; y0: number; x: number; y: number }>();
const STICK = 50;
const pad = get("#stick");
scene.onpointerdown = ({ pointerId, pointerType, offsetX: x, offsetY: y }) => {
  scene.focus();
  scene.setPointerCapture(pointerId);
  // 指なら、画面の左半分は歩く棒、右半分は見回す。
  const walks = pointerType === "touch" && x < scene.clientWidth / 2 && ![...pointers.values()].some((p) => p.walks);
  pointers.set(pointerId, { walks, x0: x, y0: y, x, y });
  if (walks) {
    pad.hidden = false;
    pad.style.cssText = `left: ${x}px; top: ${y}px; --x: 0px; --y: 0px`;
  }
};
scene.onpointermove = ({ pointerId, offsetX: x, offsetY: y }) => {
  const pointer = pointers.get(pointerId);
  if (!pointer) return;
  if (pointer.walks) {
    const [dx, dy] = [x - pointer.x0, y - pointer.y0];
    const scale = 1 / Math.max(STICK, Math.hypot(dx, dy));
    Object.assign(stick, { x: dx * scale, y: dy * scale });
    pad.style.setProperty("--x", `${stick.x * STICK}px`);
    pad.style.setProperty("--y", `${stick.y * STICK}px`);
  } else {
    look.yaw -= (x - pointer.x) * 0.006;
    tiltTo(look.pitch + (y - pointer.y) * 0.005);
  }
  Object.assign(pointer, { x, y });
};
scene.onpointerup = scene.onpointercancel = ({ pointerId }) => {
  if (pointers.get(pointerId)?.walks) {
    Object.assign(stick, { x: 0, y: 0 });
    pad.hidden = true;
  }
  pointers.delete(pointerId);
};
scene.addEventListener("wheel", (event) => {
  event.preventDefault();
  look.far = Math.min(16, Math.max(2.5, look.far * Math.exp(event.deltaY * 0.001)));
}, { passive: false });

/** 止まらずに歩いている秒数。 */
let walked = 0;
/** 見上げすぎ、見下ろしすぎを防ぐ。 */
const tiltTo = (pitch: number) => (look.pitch = Math.min(1.3, Math.max(-0.25, pitch)));
/** 自分を動かす。向きは、カメラから見た向き。矢印キーは、Option（Alt）を押している間は見回すのに使う。 */
function walk(seconds: number): void {
  const [arrowX, arrowY] = [held("ArrowLeft", "ArrowRight"), held("ArrowUp", "ArrowDown")];
  const looking = keys.has("AltLeft") || keys.has("AltRight");
  const running = keys.has("ShiftLeft") || keys.has("ShiftRight");
  if (looking) {
    look.yaw -= arrowX * TURN * seconds;
    tiltTo(look.pitch + arrowY * TURN * 0.6 * seconds);
  }
  const right = Math.sign(held("KeyA", "KeyD") + (looking ? 0 : arrowX)) + stick.x;
  const back = Math.sign(held("KeyW", "KeyS") + (looking ? 0 : arrowY)) + stick.y;
  const tilt = Math.hypot(right, back);
  let { x, y, z, yaw, act } = mine.pose;
  if (act === "wave" && performance.now() > waveUntil) act = "";
  walked = tilt > 0.1 ? walked + seconds : 0;
  if (tilt > 0.1) {
    const pace = WALK + (HURRY - WALK) * Math.min(1, Math.max(0, (walked - HURRY_AFTER) / HURRY_IN));
    const speed = ((running ? RUN : pace) * Math.min(1, tilt) * seconds) / tilt;
    const [c, s] = [Math.cos(look.yaw), Math.sin(look.yaw)];
    const [dx, dz] = [right * c + back * s, back * c - right * s];
    ({ x, z } = land.pushOut(x + dx * speed, y, z + dz * speed));
    yaw += turn(yaw, Math.atan2(-dx, -dz)) * Math.min(1, seconds * 12);
    if (act === "dance") act = "";
  }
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
function draw(time: number): void {
  const { x, y, z } = mine.pose;
  const target: Vec = [x, y + 1.3, z];
  const at = (far: number): Vec => [
    x + Math.sin(look.yaw) * Math.cos(look.pitch) * far, y + 1.3 + Math.sin(look.pitch) * far, z + Math.cos(look.yaw) * Math.cos(look.pitch) * far,
  ];
  let far = 1;
  while (far < look.far && !land.isInside(...at(far + 0.3))) far += 0.3;
  parts.clear();
  const eye = at(Math.min(far, look.far));
  for (const { avatar } of [me, ...people.values()]) {
    avatar.draw(parts, time / 1000, Math.hypot(avatar.pose.x - eye[0], avatar.pose.z - eye[2]) < FINE);
  }
  land.moving?.(parts, new Date());
  painter!.draw({ eye, target }, parts);

  for (const person of [me, ...people.values()]) {
    const { pose } = person.avatar;
    const far = Math.hypot(pose.x - eye[0], pose.z - eye[2]);
    const point = far < 45 ? painter!.project([pose.x, pose.y + 2, pose.z]) : undefined;
    person.label.hidden = !point;
    if (!point) continue;
    const scale = Math.max(0.55, Math.min(1, 12 / far));
    person.label.style.transform = `translate(${point.x * view.clientWidth}px, ${point.y * view.clientHeight}px) translateY(-100%) scale(${scale})`;
  }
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
  for (const person of [me, ...people.values()]) {
    if (person.quietAt && performance.now() > person.quietAt) {
      person.label.firstElementChild!.textContent = "";
      person.quietAt = 0;
    }
  }
  // 左の欄で別のルームを見ている間は、描かない。
  const frameElement = window.frameElement;
  const covered = window.name === "vein-room" ? !frameElement?.classList.contains("shown") : document.querySelector("iframe.shown");
  if (covered) return;
  if (painter) draw(time);
  const marks = [...people].map(([nodeId, { member, avatar }]) => ({ pose: avatar.pose, name: member?.name || "名前不明", near: near.includes(nodeId) }));
  drawMap(mapCanvas, land, map.classList.contains("open"), mine.pose, look.yaw, HEARING, marks);
}
const remembered = sessionStorage.getItem(LAND_KEY);
if (room.isFirst && remembered && remembered !== choice.land) void shareLand(remembered);
scene.focus();
requestAnimationFrame(frame);
