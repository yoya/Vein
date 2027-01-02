// ルームの一覧。参加中のルーム、以前入ったルーム、参加していない公開ルームを並べ、選んだものを見せる。
// 招待なしで開いたときは、先にこの一覧だけを画面全体に出す。
// 広い画面では左の欄に出し続け、狭い画面では上のボタンから開くメニューにする。
// 2 つ目からのルームと、上の欄のタブで選んだ別のアプリは、ページを <iframe> で重ねて開く。だから各アプリは、1 つのルームだけを考えればよい。

import { describeInvite, listRooms } from "../../src/client/index.ts";
import type { JoinOptions, Member, Room, RoomList } from "../../src/client/index.ts";
import { landField } from "./land.ts";
import { forgetPast, keepPast, readPast } from "./past.ts";
import { groupPeople, isMine } from "./people.ts";
import { isBoxSong } from "./player.ts";
import { pageName } from "./header.ts";
import { FRAME, SOUNDS, VIEW, button, shell } from "./ui.ts";

const REFRESH = 20_000;
/** 参加者に、自分の知っている公開ルームを知らせる種類。まだ試しなので、Vein の標準の種類にはしていない。 */
const KNOWN = "org.example.rooms";
const MAX_KNOWN = 20;
const NO_NAME = "名前のないルーム";

interface Known {
  invite: string;
  members: number;
}

export const roomTypes: NonNullable<JoinOptions["types"]> = {
  [KNOWN]: { version: 1, check: (data) => Array.isArray(data) && data.length <= MAX_KNOWN && data.every(isKnown) },
};

function isKnown(value: Known | null): boolean {
  if (typeof value?.invite !== "string" || !Number.isInteger(value.members) || value.members < 1) return false;
  try {
    return describeInvite(value.invite).kind === "public";
  } catch {
    return false;
  }
}

interface Joined {
  /** 入り終えるまでは undefined。 */
  room?: Room;
  invite: string;
  name: string;
  /** 見ていない間に届いた、文字とファイルの数。 */
  unread: number;
  /** 開いているアプリ。名前は pageName() のもの。最初のルームの最初のアプリは、このページ自身なので、枠がない。 */
  views: Map<string, HTMLIFrameElement | undefined>;
  /** views のうち、見えるもの。 */
  page: string;
  /** 2 つ目からのアプリで入ったルーム。 */
  more: Room[];
}

/** 声を鳴らすアプリ。 */
const VOICES = ["", "voice"];

/** ルームに入ったら呼ぶ。重ねて開いたページなら、外側の欄に載せてもらう。 */
export function showRoom(room: Room, invite: string): void {
  if (window.name === FRAME) parent.dispatchEvent(new CustomEvent(FRAME, { detail: { room, invite, frame: window.frameElement } }));
  else showRooms(describeInvite(invite).supernode, { room, invite });
}

/** 一覧だけを出し、選んだルームか、新しく作るルームを、URL の # から後ろの形で返す。 */
export function chooseRoom(supernode: string): Promise<string> {
  return new Promise((resolve) => showRooms(supernode, undefined, resolve));
}

function showRooms(supernode: string, first?: { room: Room; invite: string }, choose?: (hash: string) => void): void {
  const joined: Joined[] = [];
  let current: Joined | undefined;
  const ownPage = pageName();
  let restored = false;
  let loaded = false;
  /** 新しいルームを作る先。 */
  const home = () => (joined[0] ? describeInvite(joined[0].invite).supernode : supernode);
  /** スーパーノードごとの一覧。 */
  const lists = new Map<string, RoomList>();
  /** 参加者が教えてくれたもの。本当かどうかは分からない。 */
  const told = new Map<string, { from: string; members: number; at: number }>();

  const side = document.createElement("aside");
  side.id = "rooms";
  side.innerHTML = "<div><h1>ルームを選ぶ</h1><h2>参加中</h2><ul></ul><h2>以前入ったルーム</h2><ul></ul><h2>参加していない公開ルーム</h2><input placeholder='名前で検索' aria-label='公開ルームを検索' autocomplete='off'><ul></ul><p></p></div>";
  const menu = side.firstElementChild!;
  const [title, mineTitle, mine, pastTitle, past, othersTitle, , others, note] = menu.children as unknown as HTMLElement[];
  title!.hidden = !choose;
  mineTitle!.hidden = !!choose;
  if (choose) {
    side.className = "lobby";
    othersTitle!.textContent = "公開ルーム";
  }
  const search = menu.querySelector("input")!;
  search.oninput = () => show();
  /** 狭い画面でだけ使う。広い画面では、いつも出ている。 */
  const openMenu = (open: boolean) => {
    side.classList.toggle("open", open);
    toggle.ariaExpanded = String(open);
  };
  const toggle = button("", () => openMenu(!side.classList.contains("open")));
  side.onclick = ({ target }) => target === side && openMenu(false); // メニューの外を押した。
  side.onkeydown = ({ key }) => {
    if (key !== "Escape" || !side.classList.contains("open")) return;
    openMenu(false);
    toggle.focus();
  };
  const isReading = (entry: Joined) => entry === current && !document.hidden;
  const create = button("公開ルームを作る", () => askNewRoom("public", home, open));
  side.prepend(toggle);
  menu.append(create, button("非公開ルームを作る", () => askNewRoom("private", home, open)));
  document.body.prepend(side);

  const add = (entry: Joined) => {
    joined.push(entry);
    select(entry);
  };
  const openFrame = (page: string, hash: string, name: string) => {
    const frame = document.createElement("iframe");
    frame.name = FRAME;
    frame.title = name;
    frame.src = `./${page}${location.search}${hash}`;
    document.body.append(frame);
    return frame;
  };
  const open = (hash: string, name: string, page = current?.page ?? ownPage) => {
    if (choose) return choose(hash);
    add({ invite: hash, name, unread: 0, views: new Map([[page, openFrame(page, hash, name)]]), page, more: [] });
  };
  function select(entry: Joined, page = entry.page): void {
    current = entry;
    if (!entry.views.has(page)) entry.views.set(page, openFrame(page, entry.invite, entry.name));
    entry.page = page;
    const shown = entry.views.get(page);
    for (const { views } of joined) for (const frame of views.values()) frame?.classList.toggle("shown", frame === shown);
    // 同じルームの BGM は、見えるアプリだけが鳴らす。声は、3D か音声共有のうち、最後に見たほうが鳴らす。
    for (const [other, frame] of entry.views) {
      const { dataset } = shell(frame);
      const voice = VOICES.includes(page) ? other !== page : dataset.quiet?.includes("voice");
      dataset.quiet = `${other === page ? "" : "bgm"} ${voice ? "voice" : ""}`;
    }
    dispatchEvent(new Event(SOUNDS));
    // 読み込み直しても、見ていたアプリが開くように。
    if (entry.views.has(ownPage) && !entry.views.get(ownPage)) history.replaceState(null, "", `./${page}${location.search}${entry.invite}`);
    openMenu(false);
    search.value = "";
    show();
  }
  const close = (entry: Joined) => {
    for (const room of [entry.room, ...entry.more]) room?.leave();
    const isOwn = [...entry.views.values()].includes(undefined);
    for (const frame of entry.views.values()) frame?.remove();
    joined.splice(joined.indexOf(entry), 1);
    const next = joined[0];
    // 読み込み直したときに、離れたルームへ戻らないように。
    if (isOwn || !next) history.replaceState(null, "", `${location.pathname}${location.search}${next?.invite ?? ""}`);
    if (!next) location.reload();
    else if (entry === current) select(next);
    else show();
  };
  const enter = (entry: Joined, room: Room, invite: string) => {
    Object.assign(entry, { room, invite });
    const rename = () => {
      entry.name = room.roomName ?? NO_NAME;
      keepPast(invite, room.roomName ?? "");
      show();
    };
    room.on("room-rename", rename);
    room.on("member-join", show);
    room.on("member-leave", show);
    room.on("closed", show);
    const count = ({ past, from }: { past: boolean; from: Member }) => {
      if (past || isMine(room, from) || isReading(entry)) return;
      entry.unread++;
      show();
    };
    room.on("file", (file) => !isBoxSong(file) && count(file));
    room.on("message", (message) => message.type === "vein.text" && count(message));
    room.on("value", ({ type, from, data }) => {
      if (type !== KNOWN) return;
      for (const { invite, members } of data as Known[]) {
        // 自分の PC の中を指すものは、よその人からは受け取らない。
        if (isLocal(invite) && !isLocal(entry.invite)) continue;
        if (told.size < 200 || told.has(invite)) told.set(invite, { from: from.name, members, at: Date.now() });
      }
      show();
    });
    rename();
    void refresh();
  };
  const find = (frame?: HTMLIFrameElement) => joined.find(({ views }) => [...views.values()].includes(frame));
  addEventListener(VIEW, (event) => {
    const { page, frame } = (event as CustomEvent).detail;
    const entry = find(frame);
    if (!entry) return;
    select(entry, page);
    (entry.views.get(page)?.contentWindow ?? window).focus(); // 3D では、すぐにキーで歩けるように。
  });
  addEventListener(FRAME, (event) => {
    const { room, invite, frame } = (event as CustomEvent).detail;
    const entry = find(frame);
    if (!entry) return room.leave();
    if (entry.room) return void entry.more.push(room);
    const same = joined.find((e) => e !== entry && e.invite === invite);
    if (!same) return enter(entry, room, invite);
    room.leave(); // 同じ名前で作ろうとした。もう入っているほうを見せる。
    close(entry);
    select(same);
  });

  async function refresh(): Promise<void> {
    const servers = new Set(choose ? [supernode] : joined.filter((e) => e.room).map((e) => describeInvite(e.invite).supernode));
    for (const server of lists.keys()) if (!servers.has(server)) lists.delete(server);
    await Promise.all([...servers].map(async (server) => {
      try {
        lists.set(server, await listRooms(server));
      } catch {
        lists.delete(server);
      }
    }));
    loaded = true;
    for (const [invite, { at }] of told) if (Date.now() - at > 3 * REFRESH) told.delete(invite);
    // 教えるのは、招待した人だけの private room の中で、一覧に載っているものだけ。人から聞いたものは、また教えない。
    const known = [...lists.values()].flatMap(({ rooms }) => rooms.filter((r) => r.members > 0).map(({ invite, members }) => ({ invite, members })));
    for (const { room } of joined) {
      try {
        if (room?.kind === "private" && known.length > 0) room.publish(KNOWN, known.slice(0, MAX_KNOWN));
      } catch {
        // 離れた後のルーム。
      }
    }
    show();
  }

  function show(): void {
    // 読み込み直しても、同じルームに戻れるように。
    const rest = joined.slice(1).filter((e) => e.room).map(({ invite, name, page }) => ({ invite, name, page }));
    if (restored && joined[0]) sessionStorage.setItem(`joined@${joined[0].invite}`, JSON.stringify(rest));
    if (current && isReading(current)) current.unread = 0;
    toggle.textContent = "ルーム一覧 ▾";
    const total = joined.reduce((sum, { unread }) => sum + unread, 0);
    if (total > 0) toggle.append(badge(total));
    mine!.replaceChildren(...joined.map((entry) => {
      const count = entry.room ? `${groupPeople(entry.room).others.length + 1} 人` : "接続前";
      const choose = button(entry.name, () => select(entry));
      if (entry === current) choose.ariaCurrent = "true";
      const leave = button("×", () => close(entry));
      leave.ariaLabel = leave.title = `${entry.name} から退出`;
      return row(choose, ...(entry.unread > 0 ? [badge(entry.unread)] : []), count, leave);
    }));
    const rooms = new Map<string, { members: number; from?: string }>(told);
    for (const list of lists.values()) for (const { invite, members } of list.rooms) rooms.set(invite, { members });
    for (const { invite } of joined) rooms.delete(invite);
    // 公開ルームの一覧にあるものは、そちらにだけ出す。
    const before = readPast().filter(({ invite }) => !rooms.has(invite) && !joined.some((e) => e.invite === invite));
    pastTitle!.hidden = before.length === 0;
    past!.replaceChildren(...before.map(({ invite, name, at }) => {
      const choose = button(name || NO_NAME, () => {
        // 誰もいなくても、前の名前で入り直せるように。
        if (name) sessionStorage.setItem(`room@${invite}`, name);
        open(invite, name || NO_NAME);
      });
      const forget = button("×", () => {
        forgetPast(invite);
        show();
      });
      forget.ariaLabel = forget.title = `${name || NO_NAME} を一覧から削除`;
      return row(choose, new Date(at).toLocaleDateString([], { month: "numeric", day: "numeric" }), forget);
    }));
    const words = foldName(search.value).split(/\s+/);
    const found = [...rooms].filter(([invite]) => words.every((word) => foldName(describeInvite(invite).roomName!).includes(word)));
    others!.replaceChildren(...found.map(([invite, { members, from }]) => {
      const { roomName, supernode } = describeInvite(invite);
      const choose = button(roomName!, () => open(invite, roomName!));
      choose.title = `接続先: ${new URL(supernode).host}`;
      return row(choose, `${members} 人${from ? `・${from} から` : ""}`);
    }));
    const usable = lists.get(home())?.open;
    create.hidden = !usable;
    search.hidden = !usable && rooms.size === 0;
    note!.textContent = found.length > 0 && usable ? ""
      : search.value.trim() ? "見つかりません。一覧に表示されないルームに参加するには、「公開ルームを作る」で同じ名前を入力してください"
      : !loaded ? "読み込み中…"
      : usable === undefined ? "サーバーに接続できません"
      : usable ? "公開ルームはありません" : "このサーバーでは、公開ルームを利用できません";
  }

  if (first) {
    const entry: Joined = { invite: first.invite, name: "", unread: 0, views: new Map([[ownPage, undefined]]), page: ownPage, more: [] };
    add(entry);
    enter(entry, first.room, first.invite);
    for (const { invite, name, page } of JSON.parse(sessionStorage.getItem(`joined@${first.invite}`) ?? "[]")) open(invite, name, page);
    restored = true;
    select(entry);
  } else {
    show();
    void refresh();
  }
  setInterval(() => document.hidden || refresh(), REFRESH);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    show(); // 見えたので、未読を消す。
    void refresh();
  });
}

/** 新しいルームの名前と地形を聞き、URL の # から後ろの形にして open に渡す。 */
function askNewRoom(kind: "public" | "private", server: () => string, open: (hash: string, name: string) => void): void {
  const isPublic = kind === "public";
  const dialog = document.createElement("dialog");
  dialog.innerHTML = `
    <form>
      <h1>${isPublic ? "公開ルームを作る" : "非公開ルームを作る"}</h1>
      <p>${isPublic ? "ルーム名を知っている人は誰でも参加できます。同じ名前のルームがすでに使われている場合は、そのルームに参加します（地形もそのルームのものになります）。" : "招待 URL を知っている人だけが参加できます。公開ルームの一覧には表示されません。あとから参加した人にも、それまでの会話が見えます。"}</p>
      <label>ルーム名 <input required maxlength="64" autocomplete="off"></label>
      ${isPublic ? '<label><input type="checkbox"> 公開ルームの一覧に表示する</label>' : ""}
      <button class="main">作る</button>
    </form>`;
  const [name, listed] = dialog.querySelectorAll("input");
  const { label, select } = landField();
  dialog.querySelector(".main")!.before(label);
  dialog.querySelector("form")!.append(button("キャンセル", () => dialog.close()));
  dialog.querySelector("form")!.onsubmit = (event) => {
    event.preventDefault();
    dialog.close();
    open(`#${new URLSearchParams({ [kind]: name!.value, server: server(), land: select.value, ...(listed?.checked && { list: "1" }) })}`, name!.value);
  };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function row(...content: (HTMLElement | string)[]): HTMLElement {
  const item = document.createElement("li");
  item.append(...content);
  return item;
}

function badge(count: number): HTMLElement {
  const mark = document.createElement("span");
  mark.className = "badge";
  mark.textContent = count > 99 ? "99+" : String(count);
  mark.ariaLabel = `未読 ${count} 件`;
  return mark;
}

/** 全角と半角、大文字と小文字、ひらがなとカタカナの違いを無視して探すための形。 */
function foldName(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).trim();
}

function isLocal(invite: string): boolean {
  return describeInvite(invite).supernode.startsWith("ws:");
}
