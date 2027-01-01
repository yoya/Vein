// 3D の地形を歩いて、近くの人と声で、全員と文字で話す。
// 全員には粗い位置（毎秒 1 回）、近くの人には細かい位置（毎秒 10 回）と声を送る。誰が近いかは、自分で決める。

import { enterRoom, explain, iconOf, showName } from "../common/enter.ts";
import { myAvatar, onAvatar } from "../common/avatar.ts";
import { LANDS, onLand } from "../common/land.ts";
import { isBoxSong } from "../common/music.ts";
import type { Member } from "../../src/client/index.ts";
import { Avatar, isPose, turn } from "./avatar.ts";
import type { Pose } from "./avatar.ts";
import { BOX_FULL, BOX_HEARING, Boxes, MAX_BOXES, boxTypes } from "./box.ts";
import { Painter, Parts } from "./draw.ts";
import type { Vec } from "./draw.ts";
import { landOf } from "./lands.ts";
import { drawMap } from "./map.ts";

const POSE = "org.example.world.pose";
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
const log = get("#log");

const room = await enterRoom("org.example.world", { [POSE]: { version: 1, check: isPose }, ...boxTypes });
const boxes = new Boxes(room);

let land = landOf("town");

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

const look = { yaw: start, pitch: 0.35, far: 7 };
/** 上がる速さ。 */
let rising = 0;
// 決まる前に描き始めるので、後から分かったら入れ替えて、始めの場所に立つ。
onLand((id) => {
  if (!Object.hasOwn(LANDS, id)) write("このルームの地形は、この版にはないので、街を表示します。読み込み直すと見られることがあります");
  get("#map").ariaLabel = `${Object.hasOwn(LANDS, id) ? LANDS[id as keyof typeof LANDS] : LANDS.town}の地図`;
  if (land === landOf(id)) return;
  land = landOf(id);
  if (painter) {
    painter.sky = land.sky;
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

/** 音の出る所を、自分から見た向きに置く。 */
function aim({ positionX, positionY, positionZ }: PannerNode, x: number, y: number, z: number): void {
  const [dx, dz] = [x - mine.pose.x, z - mine.pose.z];
  const [c, s] = [Math.cos(look.yaw), Math.sin(look.yaw)];
  for (const [param, value] of [[positionX, dx * c - dz * s], [positionY, y - mine.pose.y], [positionZ, dx * s + dz * c]] as const) {
    param.setTargetAtTime(value, audio.currentTime, 0.05); // 急に動かすと、雑音になる。
  }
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
    aim(voice.place, avatar.pose.x, avatar.pose.y, avatar.pose.z);
  }
}

// ---- ミュージックボックス ----

const boxButton = get<HTMLButtonElement>("#box");
const boxPanel = get("#box-panel");
const boxPlace = new PannerNode(audio, { panningModel: "HRTF", distanceModel: "linear", refDistance: BOX_FULL, maxDistance: BOX_HEARING, positionZ: -1 });
audio.createMediaElementSource(boxes.player.audio).connect(boxPlace).connect(audio.destination);
boxPanel.append(boxes.player.panel);

const atHand = () => boxes.within(mine.pose.x, mine.pose.y, mine.pose.z);
boxButton.onclick = () => {
  placeBox(); // 画面が裏にあった後は、どれが近いかが古い。
  if (atHand()) {
    boxPanel.hidden = !boxPanel.hidden;
    return;
  }
  if (boxes.placed.length >= MAX_BOXES) return write(`ミュージックボックスは ${MAX_BOXES} 台までです。どれかを片付けてください`);
  // 自分の体に隠れないよう、右の前に、自分のほうへ向けて置く。
  const { x, y, z, yaw } = mine.pose;
  const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
  const at = land.pushOut(x - s * 1.5 + c * 1.4, y, z - c * 1.5 - s * 1.4);
  boxes.put(at.x, land.floorAt(at.x, y, at.z), at.z, Math.atan2(x - at.x, z - at.z));
  placeBox(); // すぐに曲を足せるように。
  boxPanel.hidden = false;
};
get("#box-close").onclick = () => {
  boxPanel.hidden = true;
  scene.focus();
};
get("#box-remove").onclick = () => {
  const box = atHand();
  if (box && confirm("このミュージックボックスを片付けます。入れた曲も、全員の所から消えます。")) boxes.remove(box);
};
/** 一番近い 1 台を、置いてある向きと距離から鳴らす。離れたら、操作する欄を閉じる。 */
function placeBox(): void {
  const { x, y, z } = mine.pose;
  const box = boxes.listen(x, y, z);
  setSession();
  if (box) aim(boxPlace, box.x, box.y, box.z);
  const near = atHand() !== undefined;
  const label = near ? "♪ 曲を選ぶ" : "♪ 置く";
  if (boxButton.textContent !== label) boxButton.textContent = label;
  if (!near) boxPanel.hidden = true;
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
  if (!isBoxSong(file)) write(`${file.from.name || "名前不明"} が ${file.name} を送りました（チャットで開けます）`, file.from);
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

const keys = new Set<string>();
/** 画面の棒の傾き。右と手前が正。 */
const stick = { x: 0, y: 0 };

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
const moves = get<HTMLSelectElement>("#moves");
moves.onchange = () => {
  const move = moves.value;
  moves.value = ""; // 同じものを続けて選べるようにする。
  scene.focus();
  if (move === "jump") jump();
  else act(move as Pose["act"]);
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
    ({ x, z } = boxes.pushOut(x + dx * speed, y, z + dz * speed));
    ({ x, z } = land.pushOut(x, y, z));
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
  const eye = at(Math.min(far, look.far));
  for (const { avatar } of everyone) {
    avatar.draw(parts, time / 1000, Math.hypot(avatar.pose.x - eye[0], avatar.pose.z - eye[2]) < FINE);
  }
  boxes.draw(parts, time / 1000);
  land.moving?.(parts, new Date());
  painter!.draw({ eye, target }, parts);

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
  const covered = window.name === "vein-room" ? !frameElement?.classList.contains("shown") : document.querySelector("iframe.shown");
  if (covered) return;
  if (painter) draw(time, everyone);
  const marks = [...people].map(([nodeId, { member, avatar }]) => ({ pose: avatar.pose, name: member?.name || "名前不明", near: near.includes(nodeId) }));
  drawMap(mapCanvas, land, map.classList.contains("open"), mine.pose, look.yaw, HEARING, marks, boxes.placed);
}
scene.focus();
requestAnimationFrame(frame);
