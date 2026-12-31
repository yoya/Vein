// ルームの一覧。上に参加中のルーム、下に参加していない公開ルームを並べ、選んだものを見せる。
// 広い画面では左の欄に出し続け、狭い画面では上のボタンから開くメニューにする。
// 2 つ目からのルームは、同じページを <iframe> で重ねて開く。だから各サンプルは、1 つのルームだけを考えればよい。

import { describeInvite, listRooms } from "../../src/client/index.ts";
import type { JoinOptions, Member, Room, RoomList } from "../../src/client/index.ts";
import { button, groupPeople } from "./enter.ts";

export const FRAME = "vein-room";
const REFRESH = 20_000;
/** 参加者に、自分の知っている公開ルームを知らせる種類。まだ試しなので、Vein の標準の種類にはしていない。 */
const KNOWN = "org.example.rooms";
const MAX_KNOWN = 20;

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
  /** 最初のルームは、このページ自身に出ている。 */
  frame: HTMLIFrameElement | undefined;
}

/** ルームに入ったら呼ぶ。重ねて開いたページなら、外側の欄に載せてもらう。 */
export function showRoom(room: Room, invite: string): void {
  if (window.name === FRAME) parent.dispatchEvent(new CustomEvent(FRAME, { detail: { room, invite, frame: window.frameElement } }));
  else showSidebar(room, invite);
}

function showSidebar(firstRoom: Room, firstInvite: string): void {
  const joined: Joined[] = [];
  let current: Joined | undefined;
  let restored = false;
  /** スーパーノードごとの一覧。 */
  const lists = new Map<string, RoomList>();
  /** 参加者が教えてくれたもの。本当かどうかは分からない。 */
  const told = new Map<string, { from: string; members: number; at: number }>();

  const side = document.createElement("aside");
  side.id = "rooms";
  side.innerHTML = "<div><h2>参加中</h2><ul></ul><h2>参加していない公開ルーム</h2><input placeholder='名前で検索' aria-label='公開ルームを検索' autocomplete='off'><ul></ul><p></p></div>";
  const menu = side.firstElementChild!;
  const [, mine, , , others, note] = menu.children as unknown as HTMLElement[];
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
  const create = button("公開ルームを作る", () => askNewRoom("public"));
  side.prepend(toggle);
  menu.append(create, button("非公開ルームを作る", () => askNewRoom("private")));
  document.body.prepend(side);

  const add = (entry: Joined) => {
    joined.push(entry);
    select(entry);
  };
  const open = (hash: string, name: string) => {
    const frame = document.createElement("iframe");
    frame.name = FRAME;
    frame.title = name;
    frame.src = `${location.pathname}${location.search}${hash}`;
    document.body.append(frame);
    add({ invite: hash, name, unread: 0, frame });
  };
  function select(entry: Joined): void {
    current = entry;
    for (const { frame } of joined) frame?.classList.toggle("shown", frame === entry.frame);
    openMenu(false);
    search.value = "";
    show();
  }
  const close = (entry: Joined) => {
    entry.room?.leave();
    entry.frame?.remove();
    joined.splice(joined.indexOf(entry), 1);
    const next = joined[0];
    // 読み込み直したときに、離れたルームへ戻らないように。
    if (!entry.frame) history.replaceState(null, "", `${location.pathname}${location.search}${next?.invite ?? ""}`);
    if (!next) location.reload();
    else if (entry === current) select(next);
    else show();
  };
  const enter = (entry: Joined, room: Room, invite: string) => {
    Object.assign(entry, { room, invite });
    const rename = () => {
      entry.name = room.roomName ?? "名前のないルーム";
      show();
    };
    room.on("room-rename", rename);
    room.on("member-join", show);
    room.on("member-leave", show);
    room.on("closed", show);
    const count = ({ past, from }: { past: boolean; from: Member }) => {
      const isMine = from.person !== undefined && from.person === room.person; // 自分のほかの端末。
      if (past || isMine || isReading(entry)) return;
      entry.unread++;
      show();
    };
    room.on("file", count);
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
  addEventListener(FRAME, (event) => {
    const { room, invite, frame } = (event as CustomEvent).detail;
    const entry = joined.find((e) => e.frame === frame);
    if (!entry) return room.leave();
    const same = joined.find((e) => e !== entry && e.invite === invite);
    if (!same) return enter(entry, room, invite);
    room.leave(); // 同じ名前で作ろうとした。もう入っているほうを見せる。
    close(entry);
    select(same);
  });

  async function refresh(): Promise<void> {
    const servers = new Set(joined.filter((e) => e.room).map((e) => describeInvite(e.invite).supernode));
    for (const server of lists.keys()) if (!servers.has(server)) lists.delete(server);
    await Promise.all([...servers].map(async (server) => {
      try {
        lists.set(server, await listRooms(server));
      } catch {
        lists.delete(server);
      }
    }));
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
    const rest = joined.slice(1).filter((e) => e.room).map(({ invite, name }) => ({ invite, name }));
    if (restored) sessionStorage.setItem(`joined@${joined[0]!.invite}`, JSON.stringify(rest));
    if (current && isReading(current)) current.unread = 0;
    toggle.textContent = "ルーム一覧 ▾";
    const total = joined.reduce((sum, { unread }) => sum + unread, 0);
    if (total > 0) toggle.append(badge(total));
    mine!.replaceChildren(...joined.map((entry) => {
      const count = entry.room ? `${groupPeople(entry.room).others.length + 1} 人` : "入る前";
      const choose = button(entry.name, () => select(entry));
      if (entry === current) choose.ariaCurrent = "true";
      const leave = button("×", () => close(entry));
      leave.ariaLabel = leave.title = `${entry.name} から出る`;
      return row(choose, ...(entry.unread > 0 ? [badge(entry.unread)] : []), count, leave);
    }));
    const rooms = new Map<string, { members: number; from?: string }>(told);
    for (const list of lists.values()) for (const { invite, members } of list.rooms) rooms.set(invite, { members });
    for (const { invite } of joined) rooms.delete(invite);
    const words = foldName(search.value).split(/\s+/);
    const found = [...rooms].filter(([invite]) => words.every((word) => foldName(describeInvite(invite).roomName!).includes(word)));
    others!.replaceChildren(...found.map(([invite, { members, from }]) => {
      const { roomName, supernode } = describeInvite(invite);
      const choose = button(roomName!, () => open(invite, roomName!));
      choose.title = `接続先: ${new URL(supernode).host}`;
      return row(choose, `${members} 人${from ? `・${from} から` : ""}`);
    }));
    const usable = lists.get(describeInvite(joined[0]!.invite).supernode)?.open;
    create.hidden = !usable;
    search.hidden = !usable && rooms.size === 0;
    note!.textContent = found.length > 0 && usable ? ""
      : search.value.trim() ? "見つかりません。一覧に載っていないルームには、「公開ルームを作る」で同じ名前を入れると入れます"
      : usable ? "今はありません" : "このスーパーノードでは、公開ルームを使えません";
  }

  function askNewRoom(kind: "public" | "private"): void {
    const isPublic = kind === "public";
    const dialog = document.createElement("dialog");
    dialog.innerHTML = `
      <form>
        <h1>${isPublic ? "公開ルームを作る" : "非公開ルームを作る"}</h1>
        <p>${isPublic ? "ルーム名を知っている人は、誰でも入れます。同じ名前のルームがあれば、そこに入ります。" : "招待 URL を渡した人だけが入れます。一覧には載りません。"}</p>
        <label>ルーム名 <input required maxlength="64" autocomplete="off"></label>
        ${isPublic ? '<label><input type="checkbox"> 誰でも見られる一覧に載せる</label>' : ""}
        <button class="main">作る</button>
      </form>`;
    const [name, listed] = dialog.querySelectorAll("input");
    dialog.querySelector("form")!.append(button("やめる", () => dialog.close()));
    dialog.querySelector("form")!.onsubmit = (event) => {
      event.preventDefault();
      dialog.close();
      const server = describeInvite(joined[0]!.invite).supernode;
      open(`#${new URLSearchParams({ [kind]: name!.value, server, ...(listed?.checked && { list: "1" }) })}`, name!.value);
    };
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
  }

  const first: Joined = { invite: firstInvite, name: "", unread: 0, frame: undefined };
  add(first);
  enter(first, firstRoom, firstInvite);
  for (const { invite, name } of JSON.parse(sessionStorage.getItem(`joined@${firstInvite}`) ?? "[]")) open(invite, name);
  restored = true;
  select(first);
  setInterval(() => document.hidden || refresh(), REFRESH);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    show(); // 見えたので、未読を消す。
    void refresh();
  });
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
