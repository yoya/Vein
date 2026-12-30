// サンプルの共通部品。名前を聞いてルームに入り、参加者と接続の様子を見せる。
// ページには <header> を 1 つ置き、common.css を読み込む。

import { VeinError, createRoom, describeInvite, joinRoom } from "../../src/client/index.ts";
import type { JoinOptions, Member, Room } from "../../src/client/index.ts";

const params = new URLSearchParams(location.search);
/** 新しいルームを作るときの接続先。招待されたときは、招待の中の接続先を使う。 */
const SUPERNODE = params.get("supernode") ?? "ws://127.0.0.1:8787/";

const REASONS: Partial<Record<VeinError["code"], string>> = {
  "invalid-invite": "招待 URL が正しくありません",
  "unsupported-version": "ページが古いため、この招待を開けません",
  unreachable: "スーパーノードに繋がりません",
  "room-full": "ルームが満員です",
  "rate-limited": "混み合っています。少し待ってください",
  "invalid-data": "使えない文字が含まれているか、長すぎます",
  "too-large": "大きすぎます（20 MB まで）",
  "file-lost": "持っている人がいなくなりました",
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

/** 名前の欄を出し、ルームに入れるまで待つ。app はアプリの名前、types は独自の種類。 */
export async function enterRoom(app: string, types: JoinOptions["types"] = {}): Promise<Room> {
  // 開いたままのページで別の招待を開くと、# の後ろだけが変わり、自動では読み込み直されない。
  addEventListener("hashchange", () => location.reload());

  const dialog = document.createElement("dialog");
  dialog.innerHTML = `
    <form>
      <h1></h1>
      <p></p>
      <label>名前 <input required maxlength="64" autocomplete="nickname"></label>
      <button class="main">入る</button>
      <p role="alert"></p>
    </form>`;
  document.body.append(dialog);
  const [title, about, , submit, alert] = dialog.querySelector("form")!.children as unknown as HTMLElement[];
  const name = dialog.querySelector("input")!;
  // このタブで使った名前がなければ、この端末で最後に使った名前にする。
  name.value = params.get("name") || sessionStorage.getItem("name") || localStorage.getItem("name") || "";
  title!.textContent = location.hash ? "招待されたルームに入る" : "新しいルームを作る";
  let server = SUPERNODE;
  try {
    if (location.hash) server = describeInvite(location.hash).supernode;
  } catch (error) {
    alert!.textContent = explain(error);
  }
  about!.textContent = `接続先は ${new URL(server).host} です。参加者には、互いの IP アドレスが見えます。後から入った人には、それまでの会話も見えます。`;
  dialog.oncancel = (event) => event.preventDefault();
  dialog.showModal();

  // 一度入った後の読み込み直しなら、聞かずに入る。招待を開いただけでは入らない。
  let ask = !history.state?.entered;
  for (;;) {
    if (ask) await new Promise<void>((resolve) => (dialog.onsubmit = (event) => (event.preventDefault(), resolve())));
    ask = true;
    submit!.toggleAttribute("disabled", true);
    try {
      const options = { profile: { name: name.value, app }, types };
      let room: Room;
      let invite = location.hash;
      if (invite) room = await joinRoom(invite, options);
      else ({ room, invite } = await createRoom({ supernode: SUPERNODE, ...options }));
      for (const storage of [sessionStorage, localStorage]) storage.setItem("name", name.value);
      history.replaceState({ entered: true }, "", location.pathname + location.search + invite);
      showHeader(room, location.origin + location.pathname + invite);
      dialog.remove();
      return room;
    } catch (error) {
      alert!.textContent = explain(error);
      submit!.toggleAttribute("disabled", false);
    }
  }
}

function showHeader(room: Room, invite: string): void {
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
  // 別のアプリからも、同じルームに入れる。
  const others = document.createElement("nav");
  for (const [label, folder] of [["チャット", "chat"], ["声", "voice"], ["白板", "board"]] as const) {
    if (location.pathname.includes(`/${folder}/`)) continue;
    const href = `../${folder}/${location.hash}`;
    others.append(Object.assign(document.createElement("a"), { href, target: "_blank", textContent: label }), " ");
  }
  document.querySelector("header")!.replaceChildren(copy, people, others, status);

  const blocked = new Set<string>();
  const row = ({ nodeId, name }: Member) => {
    const item = document.createElement("li");
    const isBlocked = blocked.has(nodeId);
    item.append(`${name || "名前不明"} `, button(isBlocked ? "ブロックを解除" : "ブロック", () => {
      if (isBlocked) room.unblock(nodeId);
      else room.block(nodeId);
      if (!blocked.delete(nodeId)) blocked.add(nodeId);
      show();
    }));
    return item;
  };
  const show = () => {
    const { members } = room;
    people.firstElementChild!.textContent = members.length ? `自分と ${members.length} 人` : "まだ自分だけ";
    people.lastElementChild!.replaceChildren(...members.map(row));
  };
  room.on("member-join", show);
  room.on("member-leave", show);
  room.on("reconnecting", () => (status.textContent = "再接続中…"));
  room.on("reconnected", () => (status.textContent = ""));
  room.on("security-error", ({ detail }) => (status.textContent = `警告: ${detail}`));
  room.on("closed", ({ reason }) => {
    show();
    status.textContent = explain(reason);
    status.append(" ", button("入り直す", () => location.reload()));
  });
  show();
}
