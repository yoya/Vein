// 画面の上の欄。ルーム名、招待、プロフ変更、参加者、BGM、ほかのアプリ、接続の様子を並べる。

import type { Room } from "../../src/client/index.ts";
import { startMusic } from "./music.ts";
import { peopleList } from "./people.ts";
import { profileButton } from "./profile.ts";
import { askNewName, button, explain } from "./ui.ts";

export const ROOM_NAME = "ルーム名（全員に見えます）";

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
      prompt("この URL を相手に渡してください", invite);
    }
  });
  const me = profileButton(room, invite, name);
  const roomName = button("", () => askNewName(ROOM_NAME, room.roomName ?? "", (next) => room.setRoomName(next)));
  Object.assign(roomName, { id: "room", title: "ルーム名を変える" });
  if (room.kind === "public") {
    roomName.disabled = true; // 名前で見分けるので、変えられない。
    roomName.title = room.listed ? "公開ルーム。一覧に載っています" : "公開ルーム。一覧には載っていません";
  }
  const app = document.title;
  const showRoomName = () => {
    roomName.textContent = room.roomName ?? "ルーム名を付ける";
    if (!room.roomName) return;
    document.title = `${room.roomName} - ${app}`;
    sessionStorage.setItem(`room@${location.hash}`, room.roomName);
  };
  // 別のアプリからも、同じルームに入れる。
  const others = document.createElement("nav");
  for (const [label, page] of [["Chat", ""], ["Voice", "voice"], ["Canvas", "board"], ["3DChat", "world"]] as const) {
    if (location.pathname.endsWith(`/${page}`)) continue;
    const href = `./${page}${location.hash}`;
    others.append(Object.assign(document.createElement("a"), { href, target: "_blank", textContent: label }), " ");
  }
  document.querySelector("header")!.replaceChildren(roomName, copy, me, peopleList(room, report), startMusic(room), others, status);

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
