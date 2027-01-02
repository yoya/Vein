// 付属アプリの入口。名前を聞いてルームに入り、上の欄とルームの一覧を出す。
// ページには <header> を 1 つ置き、common.css を読み込む。

import { VeinError, createRoom, describeInvite, joinRoom } from "../../src/client/index.ts";
import type { JoinOptions, Room } from "../../src/client/index.ts";
import { deviceTypes, myPerson, startDevices } from "./devices.ts";
import { ROOM_NAME, appTabs, showHeader } from "./header.ts";
import { landField, landTypes, startLand } from "./land.ts";
import { musicTypes } from "./music.ts";
import { isPast, keepLand, pastLand } from "./past.ts";
import { visitPerson } from "./people.ts";
import { saveName, savedIcon, savedName } from "./profile.ts";
import { chooseRoom, roomTypes, showRoom } from "./rooms.ts";
import { FRAME, askNewName, button, explain, outer } from "./ui.ts";

const params = new URLSearchParams(location.search);
/** 新しいルームを作るときの接続先。招待されたときは、招待の中の接続先を使う。 */
export const SUPERNODE = params.get("supernode") ?? "ws://127.0.0.1:4848/";

/** 自分の名前を聞いて、覚える。 */
async function askMyName(ask: Ask, host: string, problem = "", current = savedName(host).name): Promise<string> {
  const about = `接続先は ${host} です。同じルームの参加者には、お互いの IP アドレスが見えます。名前の入力は初回だけです。`;
  const name = await ask("サーバーに接続", about, problem, "名前", current);
  saveName(host, name);
  return name;
}

/**
 * ルームに入れるまで待つ。app はアプリの名前、types は独自の種類。
 * 自分の名前は、初めて繋ぐスーパーノードでだけ聞く。招待がなければ、ルームの一覧を出して選んでもらう。
 */
export async function enterRoom(app: string, types: JoinOptions["types"] = {}): Promise<Room> {
  // 開いたままのページで別の招待を開くと、# の後ろだけが変わり、自動では読み込み直されない。
  addEventListener("hashchange", () => location.reload());

  // 左の欄で「公開ルームを作る」か「非公開ルームを作る」を選んだとき。
  const wanted = new URLSearchParams(location.hash.slice(1));
  let server = SUPERNODE;
  let publicName = wanted.get("public") ?? undefined;
  let privateName = wanted.get("private") ?? undefined;
  try {
    if ((publicName ?? privateName) !== undefined) server = new URL(wanted.get("server") ?? SUPERNODE).href;
    else if (location.hash) ({ supernode: server, roomName: publicName } = describeInvite(location.hash));
  } catch {
    // 入ろうとしたときに、同じ理由で失敗し、画面に出る。
  }
  const { host } = new URL(server);
  const saved = savedName(host);
  let name = params.get("name") || saved.name;
  // 初めての接続先には、確かめずに繋がない。招待を開かせるだけで、IP アドレスを知られるため。
  let askName = !saved.known || params.has("name");
  // 公開ルームは、見知らぬ人に見えることを確かめる。この端末で一度入ったルームなら、読み込み直しても、3D などを別のタブで開いても聞かない。
  let warn = publicName !== undefined && !isPast(location.hash);
  // 1 人だけのときに読み込み直しても、付けたルーム名を残す。
  let roomName = privateName ?? sessionStorage.getItem(`room@${location.hash}`) ?? undefined;

  // 入るのに時間がかかっても、元のアプリに戻れるように。
  if (window.name === FRAME && location.hash.startsWith("#vein=")) document.querySelector("header")!.replaceChildren(appTabs());
  const { ask, close } = openQuestions();
  const back = button("ルーム一覧に戻る", () => {
    history.replaceState(null, "", location.pathname + location.search);
    location.reload();
  });
  for (let problem = ""; ; ) {
    if (askName) name = await askMyName(ask, host, problem, name);
    if (!location.hash) {
      close();
      params.delete("name"); // もう聞いた。
      history.replaceState(null, "", `${location.pathname}${params.size ? `?${params}` : ""}`);
      location.hash = await chooseRoom(new URL(server).href); // 読み込み直して、そのルームに入る。「戻る」で一覧に戻れる。
      return new Promise(() => {});
    }
    if (warn) {
      await ask(`公開ルーム「${publicName}」に入る`, `接続先は ${host} です。誰でも参加できるため、知らない人にも IP アドレスと会話が見えます。サーバーの運営者も会話を見ることができます。個人情報や秘密の話は書き込まないでください。`);
    }
    askName = warn = false;
    try {
      // 端末を登録してあれば、ほかの端末と同じ人だと示す。
      const person = myPerson();
      const options = { profile: { name, app, icon: savedIcon() }, person: person ?? visitPerson(), types: { ...types, ...roomTypes, ...landTypes, ...deviceTypes, ...musicTypes } };
      let room: Room;
      let invite = location.hash;
      if (wanted.has("public")) {
        const list = wanted.has("list");
        ({ room, invite } = await createRoom({ supernode: server, ...options, kind: "public", roomName: publicName!, list }));
      } else if (invite && privateName === undefined) room = await joinRoom(invite, { ...options, roomName });
      else ({ room, invite } = await createRoom({ supernode: server, ...options, roomName }));
      params.delete("name"); // 読み込み直したときに、変えた名前が戻らないように。
      history.replaceState(null, "", `${location.pathname}${params.size ? `?${params}` : ""}${invite}`);
      close();
      const land = wanted.get("land") ?? pastLand(invite);
      showHeader(room, location.origin + location.pathname + invite, name);
      showRoom(room, invite);
      void startDevices(room, person, () => outer().location.reload());
      const decideLand = startLand(room, land, (next) => keepLand(invite, next));
      // 全員が抜けたルームに、招待で最初に入った。名前は消えているので、作るときと同じことを聞く。
      if (room.isFirst && !room.roomName) {
        const { label, select } = landField();
        askNewName(ROOM_NAME, "", async (next) => {
          await room.setRoomName(next);
          if (!land) decideLand(select.value);
        }, land ? undefined : label);
      }
      return room;
    } catch (error) {
      problem = explain(error);
      const code = error instanceof VeinError ? error.code : undefined;
      if (code === "invalid-data") askName = true;
      else if (code === "invalid-room-name" && wanted.size > 0) {
        const next = await ask("ルーム名を変更", "", problem, "ルーム名");
        if (publicName === undefined) roomName = privateName = next;
        else publicName = next;
      } else {
        if (window.name !== FRAME) document.querySelector("dialog form")!.append(back);
        await ask("ルームに入れませんでした", problem);
        back.remove();
      }
    }
  }
}

type Ask = (heading: string, text: string, problem?: string, label?: string, value?: string) => Promise<string>;

/** 入る前に、1 つずつ聞く欄。label を省くと、確かめるだけになる。 */
function openQuestions(): { ask: Ask; close: () => void } {
  const dialog = document.createElement("dialog");
  dialog.innerHTML = `
    <form>
      <h1></h1>
      <p></p>
      <label><span></span> <input required maxlength="64"></label>
      <button class="main"></button>
      <p role="alert"></p>
    </form>`;
  dialog.oncancel = (event) => event.preventDefault();
  document.body.append(dialog);
  const [title, about, field, submit, alert] = dialog.querySelector("form")!.children as unknown as HTMLElement[];
  const input = dialog.querySelector("input")!;
  const ask: Ask = (heading, text, problem = "", label, value = "") =>
    new Promise<string>((resolve) => {
      title!.textContent = heading;
      about!.textContent = text;
      alert!.textContent = problem;
      field!.hidden = input.disabled = label === undefined;
      field!.firstElementChild!.textContent = label ?? "";
      input.value = value;
      submit!.textContent = label ? "決定" : "続ける";
      submit!.toggleAttribute("disabled", false);
      if (!dialog.open) dialog.showModal();
      if (label) input.focus();
      dialog.onsubmit = (event) => {
        event.preventDefault();
        submit!.toggleAttribute("disabled", true); // 次を聞くか、入るまで。
        resolve(input.value);
      };
    });
  return { ask, close: () => dialog.remove() };
}
