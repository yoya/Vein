// 自分の名前とアイコン。覚えておくことと、「プロフ変更」の欄。

import { VeinError, describeInvite } from "../../src/client/index.ts";
import type { Room } from "../../src/client/index.ts";
import { avatarFields } from "./avatar.ts";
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

/** 名前、アイコン、3D の姿、端末の登録は、このボタンの中だけで変える。 */
export function profileButton(room: Room, invite: string, name: string): HTMLButtonElement {
  const { supernode } = describeInvite(invite);
  const me = button("", () => {
    askNewName("自分の名前", name, async (next) => {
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
    const choose = button(room.icon ? "画像を変える" : "プロフィール画像を選ぶ", () => picker.click());
    iconRow.replaceChildren(iconOf(room), choose, ...(room.icon ? [button("外す", () => void changeIcon(undefined))] : []));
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
      problem.textContent = unreadable ? "画像として読めません" : explain(error);
    }
  };

  const about = document.createElement("p");
  about.textContent = "画像は、小さく縮めて、ルームの全員に見せます。名前のほかは、選ぶとすぐに変わります。";
  const devices = document.createElement("p");
  const href = `device?${new URLSearchParams({ supernode })}`;
  devices.append(Object.assign(document.createElement("a"), { href, target: "_blank", textContent: "端末の登録と一覧" }));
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
