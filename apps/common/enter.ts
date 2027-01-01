// 付属アプリの共通部品。名前を聞いてルームに入り、参加者と接続の様子を見せる。
// ページには <header> を 1 つ置き、common.css を読み込む。

import { VeinError, createRoom, describeInvite, joinRoom } from "../../src/client/index.ts";
import type { JoinOptions, Member, Room } from "../../src/client/index.ts";
import { avatarFields } from "./avatar.ts";
import { deviceTypes, startDevices } from "./devices.ts";
import { landField, landTypes, startLand } from "./land.ts";
import { musicTypes, startMusic } from "./music.ts";
import { FRAME, chooseRoom, isPast, keepLand, pastLand, roomTypes, showRoom } from "./rooms.ts";

const params = new URLSearchParams(location.search);
/** 新しいルームを作るときの接続先。招待されたときは、招待の中の接続先を使う。 */
export const SUPERNODE = params.get("supernode") ?? "ws://127.0.0.1:4848/";

const REASONS: Partial<Record<VeinError["code"], string>> = {
  "invalid-invite": "招待 URL が正しくありません",
  "unsupported-version": "ページが古いため、この招待を開けません",
  unreachable: "スーパーノードに繋がりません",
  "public-off": "このスーパーノードでは、公開ルームを使えません",
  banned: "退出させられたか、この回線からは入れません",
  closed: "このルームは、運用者が閉鎖しました",
  "not-owner": "作成者だけができます",
  "room-full": "ルームが満員です",
  "rate-limited": "混み合っています。少し待ってください",
  "invalid-room-name": "使えない文字が含まれているか、長すぎます",
  "invalid-data": "使えない文字が含まれているか、長すぎます",
  "too-large": "大きすぎます（20 MB まで）",
  "file-lost": "持っている人がいなくなりました",
  "file-removed": "送った人が消しました",
  "mic-denied": "マイクの使用が許可されていません。ブラウザの設定で許可してください",
  "mic-unavailable": "マイクを使えません。繋がっているか、ほかのアプリが使っていないか確かめてください",
  busy: "送信待ちが多すぎます。少し待ってください",
  left: "ルームを離れています",
};

/** エラーか、その code を、画面に出す文にする。 */
export function explain(error: unknown): string {
  const code = error instanceof VeinError ? error.code : error;
  return REASONS[code as VeinError["code"]] ?? `うまくいきませんでした（${code}）`;
}

export function button(label: string, onclick: () => void): HTMLButtonElement {
  return Object.assign(document.createElement("button"), { type: "button", textContent: label, onclick });
}

/** 同じブラウザのほかのタブが、直接教えてくれた nodeId。登録していなくても、確かに自分だと分かる。 */
const myTabs = new Set<string>();

/** 自分のほかの端末か、同じブラウザのほかのタブか。 */
export function isMine(room: Room, { nodeId, person }: { nodeId?: string; person?: string }): boolean {
  if (nodeId !== undefined && myTabs.has(nodeId)) return true;
  // 登録する前から開いているタブでは、自分の person がない。登録した後に開いたタブの person で分かる。
  return person !== undefined && (person === room.person || room.members.some((m) => m.person === person && myTabs.has(m.nodeId)));
}

/** 参加者を、人ごとにまとめる。端末の登録をしていない人は、1 台ごとに別の人とみなす。mine は、自分のほかの端末とタブ。 */
export function groupPeople(room: Room): { mine: Member[]; others: Member[][] } {
  const people = new Map<string, Member[]>();
  const mine: Member[] = [];
  for (const member of room.members) {
    if (isMine(room, member)) {
      mine.push(member);
      continue;
    }
    const id = member.person ?? member.nodeId;
    people.set(id, [...(people.get(id) ?? []), member]);
  }
  return { mine, others: [...people.values()] };
}

/** 自分のアイコンを変えたときに、このページの window で起きる。 */
export const MY_ICON = "vein-my-icon";

const pictures = new WeakMap<Blob, string>();
/** 名前の左に置くアイコン。付けていない人では、何も出さない。 */
export function iconOf({ icon }: { icon?: Blob }): HTMLImageElement | "" {
  if (!icon) return "";
  if (!pictures.has(icon)) pictures.set(icon, URL.createObjectURL(icon));
  return Object.assign(new Image(), { className: "icon", alt: "", src: pictures.get(icon) });
}

/** アイコンと名前を出す。 */
export function showName(element: Element, { name, icon }: { name: string; icon?: Blob }): void {
  element.replaceChildren(iconOf({ icon }), name || "名前不明");
}

/** 覚えている自分のアイコン。どの接続先でも、同じものを使う。 */
function savedIcon(): Blob | undefined {
  const text = localStorage.getItem("icon");
  return text ? new Blob([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))], { type: "image/jpeg" }) : undefined;
}

async function saveIcon(icon: Blob | undefined): Promise<void> {
  if (icon) localStorage.setItem("icon", btoa(String.fromCharCode(...new Uint8Array(await icon.arrayBuffer()))));
  else localStorage.removeItem("icon");
}

/** 覚えている自分の名前。known は、その接続先で一度聞いたかどうか。 */
function savedName(host: string): { name: string; known: boolean } {
  const known = localStorage.getItem(`name@${host}`);
  // ほかのタブで別の名前に変えていても、このタブの名前を続ける。
  return { name: sessionStorage.getItem("name") || known || localStorage.getItem("name") || "", known: !!known };
}

function saveName(host: string, name: string): void {
  for (const storage of [sessionStorage, localStorage]) storage.setItem("name", name);
  localStorage.setItem(`name@${host}`, name);
}

/** 自分の名前を聞いて、覚える。 */
async function askMyName(ask: Ask, host: string, problem = "", current = savedName(host).name): Promise<string> {
  const about = `接続先は ${host} です。同じルームの人には、互いの IP アドレスが見えます。名前は、次からは聞きません。`;
  const name = await ask("サーバーに繋ぐ", about, problem, "自分の名前", current);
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

  const { ask, close } = openQuestions();
  const back = button("ルームの一覧に戻る", () => {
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
      await ask(`公開ルーム「${publicName}」に入る`, `接続先は ${host} です。誰でも入れるので、見知らぬ人にも IP アドレスと会話が見えます。スーパーノードの運用者も会話を見ることができます。秘密の話には使わないでください。`);
    }
    askName = warn = false;
    try {
      // 端末を登録してあれば、ほかの端末と同じ人だと示す。
      const person = localStorage.getItem("person") ?? undefined;
      const options = { profile: { name, app, icon: savedIcon() }, person, types: { ...types, ...roomTypes, ...landTypes, ...deviceTypes, ...musicTypes } };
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
      showHeader(room, location.origin + location.pathname + invite, name, (next) => saveName(host, next));
      showRoom(room, invite);
      startDevices(room, () => (window.name === FRAME ? parent : window).location.reload());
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
        const next = await ask("ルーム名を変える", "", problem, "ルーム名");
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
      submit!.textContent = label ? "決める" : "続ける";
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

const ROOM_NAME = "ルーム名（全員に見えます）";
/** 自分かルームの名前を変える欄を出す。change が失敗したら、理由を見せて、もう一度入れてもらう。also は、一緒に聞く欄。 */
function askNewName(label: string, current: string, change: (name: string) => Promise<void>, also?: HTMLElement): void {
  const dialog = document.createElement("dialog");
  dialog.innerHTML = `
    <form>
      <label>${label} <input required maxlength="64" autocomplete="off"></label>
      <button class="main">決める</button>
      <p role="alert"></p>
    </form>`;
  const input = dialog.querySelector("input")!;
  input.value = current;
  dialog.querySelector("form")!.append(button(also ? "閉じる" : "やめる", () => dialog.close()));
  if (also) dialog.querySelector(".main")!.before(also);
  dialog.onclose = () => dialog.remove();
  dialog.onsubmit = async (event) => {
    event.preventDefault();
    try {
      await change(input.value);
      dialog.close();
    } catch (error) {
      dialog.querySelector("[role=alert]")!.textContent = explain(error);
    }
  };
  document.body.append(dialog);
  dialog.showModal();
  input.select();
}

/** 2 台以上のときだけ、台数を出す。 */
function count(devices: number): string {
  return devices > 1 ? `（${devices} 台）` : "";
}

function showHeader(room: Room, invite: string, name: string, remember: (name: string) => void): void {
  const people = document.createElement("details");
  people.innerHTML = "<summary></summary><ul></ul>";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const copy = button("招待 URL をコピー", async () => {
    try {
      await navigator.clipboard.writeText(invite);
      copy.textContent = "コピーしました";
      setTimeout(() => (copy.textContent = "招待 URL をコピー"), 2000);
    } catch {
      prompt("この URL を相手に渡してください", invite);
    }
  });
  const rename = async (next: string) => {
    await room.setName(next);
    name = next;
    showMe();
  };
  /** 名前、アイコン、3D の姿、端末の登録は、このボタンの中だけで変える。 */
  const showMe = () => {
    me.replaceChildren(iconOf(room), "プロフ変更");
    me.title = `${name || "名前不明"} として参加中${room.owner === room.nodeId ? "。あなたが作成者です" : ""}`;
  };
  // 左の欄で開いた、ほかのルームの名前とアイコンも一緒に変える。
  const outer = window.name === FRAME ? parent : window;
  const devices = document.createElement("p");
  const register = Object.assign(document.createElement("a"), { target: "_blank", textContent: "端末の登録と一覧" });
  register.href = `device?${new URLSearchParams({ supernode: describeInvite(invite).supernode })}`;
  devices.append(register);

  const settings = document.createElement("div");
  const iconRow = document.createElement("div");
  iconRow.className = "my-icon";
  const picker = Object.assign(document.createElement("input"), { type: "file", accept: "image/*", hidden: true });
  const changeIcon = async (image: Blob | undefined) => {
    const problem = iconRow.closest("dialog")!.querySelector("[role=alert]")!;
    problem.textContent = "";
    try {
      await room.setIcon(image);
      await saveIcon(room.icon);
      showIcon();
      outer.dispatchEvent(new CustomEvent("vein-icon", { detail: room.icon }));
    } catch (error) {
      const unreadable = error instanceof VeinError && error.code === "invalid-data";
      problem.textContent = unreadable ? "画像として読めません" : explain(error);
    }
  };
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
  const about = document.createElement("p");
  about.textContent = "画像は、小さく縮めて、ルームの全員に見せます。名前のほかは、選ぶとすぐに変わります。";
  settings.className = "profile";
  settings.append(iconRow, picker, ...avatarFields(), about, devices);

  const me = button("", () =>
    askNewName("自分の名前", name, async (next) => {
      await rename(next);
      remember(next);
      outer.dispatchEvent(new CustomEvent("vein-name", { detail: next }));
    }, settings),
  );
  outer.addEventListener("vein-name", (event) => {
    const next: string = (event as CustomEvent).detail;
    if (next !== name) rename(next).catch(() => {}); // もう離れたルーム。
  });
  outer.addEventListener("vein-icon", (event) => {
    const next: Blob | undefined = (event as CustomEvent).detail;
    if (next !== room.icon) room.setIcon(next).then(showIcon, () => {});
  });
  me.id = "me";
  showIcon();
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
  for (const [label, page] of [["チャット", ""], ["声", "voice"], ["白板", "board"], ["3D", "world"]] as const) {
    if (location.pathname.endsWith(`/${page}`)) continue;
    const href = `./${page}${location.hash}`;
    others.append(Object.assign(document.createElement("a"), { href, target: "_blank", textContent: label }), " ");
  }
  document.querySelector("header")!.replaceChildren(roomName, copy, me, people, startMusic(room), others, status);

  const blocked = new Set<string>();
  /** 自分が作成者のとき、抜けたら引き継ぐ人。 */
  let heir: string | undefined;
  /** 1 人分。その人の端末すべてに、同じことをする。 */
  const row = (person: Member[]) => {
    const item = document.createElement("li");
    const ids = person.map((m) => m.nodeId);
    const name = person[0]!.name || "名前不明";
    const isBlocked = ids.every((id) => blocked.has(id));
    const who = document.createElement("span");
    who.append(iconOf(person.find((m) => m.icon) ?? {}), `${name}${count(person.length)}`);
    item.append(who, " ", button(isBlocked ? "ブロックを解除" : "ブロック", () => {
      for (const id of ids) {
        if (isBlocked) room.unblock(id);
        else room.block(id);
        if (isBlocked) blocked.delete(id);
        else blocked.add(id);
      }
      show();
    }));
    if (ids.includes(room.owner!)) who.prepend("★ ");
    if (room.owner === room.nodeId) {
      const manage = (label: string, action: () => void) =>
        button(label, () => {
          try {
            action();
          } catch (error) {
            status.textContent = explain(error);
          }
          show();
        });
      item.append(
        manage(ids.includes(heir!) ? "引き継ぐ人" : "引き継ぐ人にする", () => {
          heir = ids[0]!;
          room.setHeir(heir);
        }),
        manage("退出させる", () => {
          // 同じ回線の人は、自分も含めて、入り直せなくなる。
          if (confirm(`${name} を退出させます。同じ回線からは 1 時間入れません。`)) ids.forEach((id) => room.kick(id));
        }),
      );
    }
    return item;
  };
  const show = () => {
    const { mine, others } = groupPeople(room);
    const devices = mine.length ? count(mine.length + 1) : "";
    people.firstElementChild!.textContent = others.length ? `自分${devices}と ${others.length} 人` : `まだ自分だけ${devices}`;
    showMe();
    people.lastElementChild!.replaceChildren(...others.map(row));
  };
  const tabs = new BroadcastChannel("vein-tabs");
  tabs.onmessage = ({ data }) => {
    if (myTabs.has(data)) return;
    myTabs.add(data);
    tabs.postMessage(room.nodeId); // 先に開いていたことを、相手にも伝える。
    show();
  };
  tabs.postMessage(room.nodeId);
  room.on("member-join", show);
  room.on("member-leave", show);
  room.on("member-rename", show);
  room.on("member-icon", show);
  room.on("owner-change", show);
  room.on("room-rename", showRoomName);
  room.on("reconnecting", () => (status.textContent = "再接続中…"));
  room.on("reconnected", () => (status.textContent = ""));
  room.on("security-error", ({ detail }) => (status.textContent = `警告: ${detail}`));
  room.on("closed", ({ reason }) => {
    show();
    me.disabled = roomName.disabled = true;
    status.textContent = explain(reason);
    status.append(" ", button("入り直す", () => location.reload()));
  });
  show();
  showRoomName();
}
