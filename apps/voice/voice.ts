// 声を共有する。話している人が分かり、相手ごとに音量を変えられる。

import { enterRoom } from "../common/enter.ts";
import { explain, showName } from "../common/ui.ts";
import type { Member } from "../../src/client/index.ts";

const people = document.querySelector("#people")!;
const note = document.querySelector("#note")!;
const talk = document.querySelector<HTMLButtonElement>("#talk")!;

const room = await enterRoom("org.example.voice");

// ---- 話す ----

talk.onclick = async () => {
  note.textContent = "";
  try {
    if (room.mic.on || room.mic.waiting > 0) room.mic.release();
    else await room.mic.request();
  } catch (error) {
    note.textContent = explain(error);
  }
};
// 人数の多いルームでは、同時に話せる人数が決まっていて、順番を待つことがある。
room.on("mic", ({ on, waiting, full }) => {
  if (on) talk.textContent = "話すのをやめる";
  else if (waiting > 0) talk.textContent = `順番待ち ${waiting} 番目（押すとキャンセル）`;
  else talk.textContent = full ? "話す（順番を待つ）" : "話す";
});

// ---- 聞く ----

const audio = new AudioContext();
const sound = document.createElement("p");
sound.textContent = "画面を押すと、音声が再生されます";
const showSound = () => (sound.hidden = audio.state === "running");
note.after(sound);
showSound();
audio.onstatechange = showSound;
// ブラウザは、利用者が触れるまで音を出させない。iPhone では、電話などの後にも止まる。
document.addEventListener("click", () => audio.resume());

interface Row {
  item: HTMLLIElement;
  /** その人の音量。 */
  volume: GainNode;
  /** 声の大きさを調べる。 */
  meter: AnalyserNode;
  source?: MediaStreamAudioSourceNode;
  element?: HTMLAudioElement;
}
const rows = new Map<string, Row>();

room.on("audio", ({ from, stream }) => {
  const row = rows.get(from.nodeId)!;
  // Chrome は、audio 要素にも繋がないと、相手の音声を AudioContext に流さない。
  row.element = Object.assign(new Audio(), { srcObject: stream, muted: true });
  row.source?.disconnect();
  row.source = audio.createMediaStreamSource(stream);
  row.source.connect(row.volume);
  row.source.connect(row.meter);
});

room.on("speakers", (speakers) => {
  for (const [nodeId, { item }] of rows) {
    const on = speakers.some((s) => s.nodeId === nodeId);
    item.classList.toggle("on", on);
    item.querySelector("span")!.textContent = on ? "マイク オン" : "マイク オフ";
  }
});

const wave = new Float32Array(1024);
setInterval(() => {
  for (const { item, meter } of rows.values()) {
    meter.getFloatTimeDomainData(wave);
    item.classList.toggle("loud", item.classList.contains("on") && wave.some((v) => Math.abs(v) > 0.03));
  }
}, 100);

// ---- 参加者 ----

room.on("member-join", (member: Member) => {
  const { nodeId } = member;
  const item = document.createElement("li");
  item.innerHTML = `<b></b> <span>マイク オフ</span> <label>音量 <input type="range" min="0" max="2" step="0.1" value="1"></label>`;
  showName(item.querySelector("b")!, member);
  const volume = new GainNode(audio);
  volume.connect(audio.destination);
  const slider = item.querySelector("input")!;
  slider.oninput = () => (volume.gain.value = Number(slider.value));
  rows.set(nodeId, { item, volume, meter: new AnalyserNode(audio, { fftSize: 1024 }) });
  people.append(item);
});

const showAgain = (member: Member) => showName(rows.get(member.nodeId)!.item.querySelector("b")!, member);
room.on("member-rename", ({ member }) => showAgain(member));
room.on("member-icon", showAgain);

room.on("member-leave", ({ nodeId }) => {
  const row = rows.get(nodeId)!;
  row.source?.disconnect();
  row.volume.disconnect();
  row.item.remove();
  rows.delete(nodeId);
});

room.on("closed", () => talk.remove());
