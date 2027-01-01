// 3D での自分の姿。どのアプリの「プロフ変更」でも選べるように、ここに置く。

import { FRAME } from "./rooms.ts";

/** 動物の ID と名前。形は、3D のアプリだけが持つ。コアラの ID は旧版と同じ panda。並びを変えると、姿を送らない人の見え方が変わる。 */
export const ANIMALS = { cat: "ねこ", dog: "いぬ", rabbit: "うさぎ", bear: "くま", panda: "コアラ", fox: "きつね", penguin: "ペンギン", frog: "かえる" };

const CHANGED = "vein-avatar";
/** 左の欄で開いた、ほかのルームにも一緒に伝える。 */
const outer = () => (window.name === FRAME ? parent : window);

/** 覚えている姿。初めてなら、くじで決めて覚える。hue は服の色で、0〜359。 */
export function myAvatar(): { animal: string; hue: number } {
  const ids = Object.keys(ANIMALS);
  const animal = localStorage.getItem("animal");
  if (!animal || !ids.includes(animal)) localStorage.setItem("animal", ids[Math.floor(Math.random() * ids.length)]!);
  if (localStorage.getItem("hue") === null) localStorage.setItem("hue", String(Math.floor(Math.random() * 360)));
  return { animal: localStorage.getItem("animal")!, hue: Number(localStorage.getItem("hue")) };
}

export function onAvatar(listener: () => void): void {
  outer().addEventListener(CHANGED, listener);
}

/** 動物と服の色を選ぶ欄。選ぶと、すぐに変わる。 */
export function avatarFields(): HTMLElement[] {
  const { animal, hue } = myAvatar();
  const keep = (key: string, value: string) => {
    localStorage.setItem(key, value);
    outer().dispatchEvent(new CustomEvent(CHANGED));
  };
  const select = document.createElement("select");
  select.append(...Object.entries(ANIMALS).map(([id, name]) => new Option(name, id)));
  select.value = animal;
  select.onchange = () => keep("animal", select.value);
  const color = Object.assign(document.createElement("input"), { type: "range", min: "0", max: "359", value: String(hue) });
  color.oninput = () => keep("hue", color.value);
  return ([["3D の姿 ", select], ["服の色 ", color]] as const).map(([text, field]) => {
    const label = document.createElement("label");
    label.append(text, field);
    return label;
  });
}
