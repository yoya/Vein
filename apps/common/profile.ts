// 自分の名前とアイコン。覚えておくことと、「プロフ変更」の欄。

import { VeinError, describeInvite } from "../../src/client/index.ts";
import type { Room } from "../../src/client/index.ts";
import { ANIMALS, avatarFields, myAvatar } from "./avatar.ts";
import { askNewName, button, explain, iconOf, outer } from "./ui.ts";

/** 自分のアイコンを変えたときに、このページの window で起きる。 */
export const MY_ICON = "vein-my-icon";
/** 左の欄で開いた、ほかのルームの名前とアイコンも一緒に変えるために、一番外側のページで起こす。 */
const NEW_NAME = "vein-name";
const NEW_ICON = "vein-icon";

/** 覚えている自分のアイコン。どの接続先でも、同じものを使う。 */
export function savedIcon(): Blob | undefined {
  const text = localStorage.getItem("icon");
  return text ? new Blob([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))], { type: "image/jpeg" }) : undefined;
}

async function saveIcon(icon: Blob | undefined): Promise<void> {
  if (icon) localStorage.setItem("icon", btoa(String.fromCharCode(...new Uint8Array(await icon.arrayBuffer()))));
  else localStorage.removeItem("icon");
}

/** 覚えている自分の名前。known は、その接続先で一度聞いたかどうか。 */
export function savedName(host: string): { name: string; known: boolean } {
  const known = localStorage.getItem(`name@${host}`);
  // ほかのタブで別の名前に変えていても、このタブの名前を続ける。
  return { name: sessionStorage.getItem("name") || known || localStorage.getItem("name") || "", known: !!known };
}

export function saveName(host: string, name: string): void {
  for (const storage of [sessionStorage, localStorage]) storage.setItem("name", name);
  localStorage.setItem(`name@${host}`, name);
}

/** 端末を登録するときに、追加する端末へ渡すもの。icon は、保存している形の JPEG。 */
export interface Look {
  name: string;
  icon: string | null;
  animal: string;
  hue: number;
}

export const myLook = (host: string): Look => ({ name: savedName(host).name, icon: localStorage.getItem("icon"), ...myAvatar() });

export function isLook(data: unknown): data is Look {
  const { name, icon, animal, hue } = (data ?? {}) as Partial<Look>;
  return typeof name === "string" && name.length <= 64 && typeof animal === "string" && Object.hasOwn(ANIMALS, animal) &&
    Number.isInteger(hue) && hue! >= 0 && hue! < 360 &&
    (icon === null || (typeof icon === "string" && icon.length <= 4000 && /^\/9j\/[\w+/]+={0,2}$/.test(icon)));
}

/** 受け取ったものに替える。名前も決まるので、host に初めて繋ぐときに聞かなくなる。 */
export function useLook(host: string, { name, icon, animal, hue }: Look): void {
  if (name) saveName(host, name);
  if (icon) localStorage.setItem("icon", icon);
  else localStorage.removeItem("icon");
  localStorage.setItem("animal", animal);
  localStorage.setItem("hue", String(hue));
}

/** 名前、アイコン、3D の姿、端末の登録は、このボタンの中だけで変える。 */
export function profileButton(room: Room, invite: string, name: string): HTMLButtonElement {
  const { supernode } = describeInvite(invite);
  const me = button("", () => {
    askNewName("名前", name, async (next) => {
      await rename(next);
      saveName(new URL(supernode).host, next);
      outer().dispatchEvent(new CustomEvent(NEW_NAME, { detail: next }));
    }, settings);
  });
  me.id = "me";
  const showMe = () => {
    me.replaceChildren(iconOf(room), "プロフ変更");
    me.title = `${name || "名前不明"} として参加中${room.owner === room.nodeId ? "。あなたが作成者です" : ""}`;
  };
  const rename = async (next: string) => {
    await room.setName(next);
    name = next;
    showMe();
  };

  const iconRow = document.createElement("div");
  iconRow.className = "my-icon";
  const picker = Object.assign(document.createElement("input"), { type: "file", accept: "image/*", hidden: true });
  picker.onchange = () => {
    const image = picker.files![0];
    picker.value = "";
    if (image) void changeIcon(image);
  };
  const showIcon = () => {
    showMe();
    dispatchEvent(new Event(MY_ICON));
    const choose = button(room.icon ? "画像を変更" : "プロフィール画像を選ぶ", () => picker.click());
    iconRow.replaceChildren(iconOf(room), choose, ...(room.icon ? [button("画像を削除", () => void changeIcon(undefined))] : []));
  };
  const changeIcon = async (image: Blob | undefined) => {
    const problem = iconRow.closest("dialog")!.querySelector("[role=alert]")!;
    problem.textContent = "";
    try {
      await room.setIcon(image);
      await saveIcon(room.icon);
      showIcon();
      outer().dispatchEvent(new CustomEvent(NEW_ICON, { detail: room.icon }));
    } catch (error) {
      const unreadable = error instanceof VeinError && error.code === "invalid-data";
      problem.textContent = unreadable ? "画像を読み込めません" : explain(error);
    }
  };

  const about = document.createElement("p");
  about.textContent = "画像は縮小され、ルームの全員に表示されます。名前以外の変更は、すぐに反映されます。";
  const devices = document.createElement("p");
  const href = `device?${new URLSearchParams({ supernode })}`;
  devices.append(Object.assign(document.createElement("a"), { href, target: "_blank", textContent: "端末の登録と管理" }));
  const settings = document.createElement("div");
  settings.className = "profile";
  settings.append(iconRow, picker, ...avatarFields(), about, devices);

  outer().addEventListener(NEW_NAME, (event) => {
    const next: string = (event as CustomEvent).detail;
    if (next !== name) rename(next).catch(() => {}); // もう離れたルーム。
  });
  outer().addEventListener(NEW_ICON, (event) => {
    const next: Blob | undefined = (event as CustomEvent).detail;
    if (next !== room.icon) room.setIcon(next).then(showIcon, () => {});
  });
  room.on("owner-change", showMe);
  showIcon();
  return me;
}
