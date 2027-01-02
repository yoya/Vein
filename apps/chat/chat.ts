// 文字とファイルのチャット。

import { enterRoom } from "../common/enter.ts";
import { groupPeople, isMine, isMyView } from "../common/people.ts";
import { isBoxSong } from "../common/player.ts";
import { MY_ICON } from "../common/profile.ts";
import { button, explain, iconOf } from "../common/ui.ts";
import type { Member } from "../../src/client/index.ts";

const log = document.querySelector("#log")!;
const compose = document.querySelector<HTMLFormElement>("#compose")!;
const { attach, file: picker, text } = compose.elements as unknown as Record<"attach" | "file" | "text", HTMLInputElement>;

const room = await enterRoom("org.example.chat");

/** 自分のほかの端末は、自分として見せる。 */
const addTheirs = (from: Member, content: string, at: Date) =>
  isMine(room, from) ? addPost(isMyView(from.nodeId) ? "自分" : "自分（別の端末）", content, "mine", at, from) : addPost(from.name, content, "", at, from);

// ---- 文字 ----

room.on("message", ({ from, type, data, at }) => type === "vein.text" && addTheirs(from, data.text, at));

compose.onsubmit = async (event) => {
  event.preventDefault();
  const post = addPost("自分", text.value, "mine");
  try {
    const sending = room.send("vein.text", { text: text.value });
    text.value = "";
    await sending;
    if (groupPeople(room).others.length === 0) post.append("（まだほかの参加者がいません。あとから参加した人に届きます）");
  } catch (error) {
    post.append(`（${explain(error)}）`);
  }
};

// ---- ファイル ----
// すぐに届くのは、名前と大きさと、画像の小さなプレビューだけ。
// 中身は送った人が持っていて、受け取る人が求めたら直接渡す。

/** 送り受けする種類。開くと動くもの（実行ファイル、スクリプト、HTML、SVG など）は扱わない。 */
const KINDS = [
  "png jpg jpeg webp gif", // 画像
  "txt md csv tsv json log yaml yml srt vtt", // テキスト
  "mp3 m4a aac wav ogg opus flac mid mp4 m4v mov webm mkv avi", // 音声と動画
  "zip 7z rar tar gz tgz bz2 xz zst lzh", // アーカイブ
].join(" ").split(" ");
const isAllowed = (name: string) => name.includes(".") && KINDS.includes(name.split(".").pop()!.toLowerCase());

picker.accept = KINDS.map((kind) => `.${kind}`).join();
attach.onclick = () => picker.click();

picker.onchange = async () => {
  const file = picker.files![0]!;
  picker.value = ""; // 同じファイルを続けて選べるようにする。
  const post = addPost("自分", "", "mine");
  const progress = document.createElement("small");
  post.append(file.type.startsWith("image/") ? picture(file, file.name) : `${file.name} `, progress);
  if (!isAllowed(file.name)) {
    progress.textContent = "この形式のファイルは送信できません。送信できるのは、画像・テキスト・音声・動画・圧縮ファイルです";
    return;
  }
  const received = new Set<string>();
  try {
    const id = await room.sendFile(file, {
      onProgress: ({ nodeId, ratio }) => {
        if (ratio === 1) received.add(nodeId);
        else received.delete(nodeId);
        progress.textContent = ratio < 1 ? `送信中 ${percent(ratio)}` : `${received.size} 人に届きました`;
      },
    });
    progress.textContent = "相手がダウンロードするときに送信します。このページは開いたままにしてください";
    const remove = button("削除", async () => {
      try {
        await room.removeFile(id);
        post.textContent = "ファイルを削除しました";
      } catch (error) {
        remove.replaceWith(explain(error));
      }
    });
    post.append(" ", remove);
  } catch (error) {
    progress.textContent = explain(error);
  }
};

/** 届いたファイルの表示。送った人が消したら、消す。 */
const shown = new Map<string, HTMLElement>();
room.on("file-remove", ({ id }) => shown.get(id)?.replaceChildren("送信者がファイルを削除しました"));

room.on("file", (file) => {
  if (isBoxSong(file)) return; // 3D で、置いた所の近くにいる人だけが聴く。
  const post = addTheirs(file.from, "", file.at);
  shown.set(file.id, post);
  if (!isAllowed(file.name)) {
    post.textContent = `${file.name}：この形式のファイルは受信できません`;
    return;
  }
  const thumbnail = file.preview && picture(file.preview, file.name);
  if (thumbnail) post.append(thumbnail);
  const label = thumbnail ? "" : `${file.name} `; // 絵が見えていれば、名前は出さない。
  const state = document.createElement("small");
  const receive = async () => {
    try {
      const blob = await file.blob({
        onlySender: true,
        onProgress: (ratio) => (state.textContent = `${label}受信中 ${percent(ratio)}`),
      });
      const url = URL.createObjectURL(blob);
      if (thumbnail && file.isImage) thumbnail.src = url;
      const link = Object.assign(document.createElement("a"), { href: url, download: file.name, textContent: "もう一度保存" });
      state.replaceChildren(label, link);
      link.click(); // 続けて、そのまま保存する。
    } catch (error) {
      state.textContent = `${label}${explain(error)} `;
      state.append(button("もう一度ダウンロード", receive));
    }
  };
  state.append(label, button(`ダウンロード（${Math.ceil(file.size / 1000)} KB）`, receive));
  post.append(state);
});

// ---- 出入り ----

room.on("member-join", (member) => isMine(room, member) || addPost("", `${member.name} が参加しています`, "note"));
room.on("member-rename", ({ member, oldName }) => addPost("", `${oldName || "名前不明"} が ${member.name} に名前を変更しました`, "note"));
room.on("room-rename", ({ name }) => addPost("", `ルーム名は「${name}」です`, "note"));
room.on("member-leave", (member) => isMine(room, member) || addPost("", `${member.name} が退出しました`, "note"));
room.on("gap", ({ from, count }) => addPost("", `${from.name} からのメッセージ ${count} 件を受信できませんでした`, "note"));
room.on("closed", () => compose.remove());

// ---- 表示 ----

/** 発言の名前の欄と、送った人。自分の発言では room。 */
const names = new Map<HTMLElement, Pick<Member, "icon" | "person">>();

/** 名前の左のアイコン。付けていない端末からの発言には、同じ人のほかの端末のものを出す。 */
function showIcon(who: HTMLElement, from: Pick<Member, "icon" | "person">): void {
  const same = from.person && [room, ...room.members].find(({ icon, person }) => icon && person === from.person);
  const next = iconOf({ icon: from.icon ?? (same || undefined)?.icon });
  const old = who.querySelector<HTMLImageElement>(".icon");
  if ((old?.src ?? "") === (next && next.src)) return;
  old?.remove();
  who.prepend(next);
}

/** アイコンを変えたら、前の発言の分も変える。 */
const showIcons = () => names.forEach((from, who) => showIcon(who, from));
addEventListener(MY_ICON, showIcons);
room.on("member-icon", showIcons);
room.on("member-join", ({ icon, person }) => icon && person && showIcons());

/** 1 件を時刻の順に足し、中身の入れ物を返す。相手の文字は、HTML として扱わない。 */
function addPost(name: string, content: string, kind = "", at = new Date(), from: Pick<Member, "icon" | "person"> = room): HTMLElement {
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 50;
  const item = document.createElement("li");
  item.className = kind;
  if (kind !== "note") item.innerHTML = "<b></b> <time></time><p></p>";
  const [who, time, body = item] = item.children as unknown as HTMLElement[];
  if (who) {
    who.textContent = name;
    names.set(who, from);
    showIcon(who, from);
  }
  if (time) {
    const today = at.toDateString() === new Date().toDateString();
    time.textContent = at.toLocaleString([], { ...(!today && { month: "numeric", day: "numeric" }), hour: "2-digit", minute: "2-digit" });
  }
  body.textContent = content;
  item.dataset.at = String(at.getTime());
  const next = [...log.children].find((other) => Number((other as HTMLElement).dataset.at) > at.getTime());
  log.insertBefore(item, next ?? null);
  // 過去の発言を読んでいるときは、動かさない。
  if (atBottom || kind === "mine") log.scrollTop = log.scrollHeight;
  return body;
}

function picture(blob: Blob, name: string): HTMLImageElement {
  return Object.assign(new Image(), { src: URL.createObjectURL(blob), alt: name });
}

function percent(ratio: number): string {
  return `${Math.floor(ratio * 100)}%`;
}
