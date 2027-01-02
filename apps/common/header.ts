// 画面の上の欄。ルーム名、招待、プロフ変更、参加者、BGM、ほかのアプリ、接続の様子を並べる。

import type { Room } from "../../src/client/index.ts";
import { startMusic } from "./music.ts";
import { peopleList } from "./people.ts";
import { profileButton } from "./profile.ts";
import { FRAME, VIEW, askNewName, button, explain, outer } from "./ui.ts";

/** このページのアプリ。URL の最後の部分で、3DChat は空。 */
export const pageName = () => location.pathname.split("/").at(-1)!;

export const ROOM_NAME = "ルーム名（全員に見えます）";

/** 同じルームを、別のアプリで見るタブ。今の画面は、裏で動かし続ける。 */
export function appTabs(): HTMLElement {
  const tabs = document.createElement("nav");
  for (const [label, page] of [["3DChat", ""], ["Chat", "chat"], ["Voice", "voice"], ["Canvas", "board"]] as const) {
    const tab = Object.assign(document.createElement("a"), { href: `./${page}${location.search}${location.hash}`, textContent: label });
    if (page === pageName()) tab.ariaCurrent = "page";
    tab.onclick = (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return; // ブラウザの別のタブで開く。
      event.preventDefault();
      outer().dispatchEvent(new CustomEvent(VIEW, { detail: { page, frame: window.name === FRAME ? window.frameElement : undefined } }));
    };
    tabs.append(tab);
  }
  return tabs;
}

export function showHeader(room: Room, invite: string, name: string): void {
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const report = (text: string) => (status.textContent = text);
  const copy = button("招待 URL をコピー", async () => {
    try {
      await navigator.clipboard.writeText(invite);
      copy.textContent = "コピーしました";
      setTimeout(() => (copy.textContent = "招待 URL をコピー"), 2000);
    } catch {
      prompt("この URL を、招待する相手に送ってください", invite);
    }
  });
  const me = profileButton(room, invite, name);
  const roomName = button("", () => askNewName(ROOM_NAME, room.roomName ?? "", (next) => room.setRoomName(next)));
  Object.assign(roomName, { id: "room", title: "ルーム名を変更" });
  if (room.kind === "public") {
    roomName.disabled = true; // 名前で見分けるので、変えられない。
    roomName.title = room.listed ? "公開ルーム（一覧に表示中）" : "公開ルーム（一覧には非表示）";
  }
  const app = document.title;
  const showRoomName = () => {
    roomName.textContent = room.roomName ?? "ルーム名を設定";
    if (!room.roomName) return;
    document.title = `${room.roomName} - ${app}`;
    sessionStorage.setItem(`room@${location.hash}`, room.roomName);
  };
  document.querySelector("header")!.replaceChildren(roomName, copy, me, peopleList(room, report), startMusic(room), status, appTabs());

  room.on("room-rename", showRoomName);
  room.on("reconnecting", () => report("再接続中…"));
  room.on("reconnected", () => report(""));
  room.on("security-error", ({ detail }) => report(`警告: ${detail}`));
  room.on("closed", ({ reason }) => {
    me.disabled = roomName.disabled = true;
    report(explain(reason));
    status.append(" ", button("入り直す", () => location.reload()));
  });
  showRoomName();
}
