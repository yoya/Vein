// 文字と画像のチャット。

import { button, enterRoom, explain } from "../common/enter.ts";

const log = document.querySelector("#log")!;
const compose = document.querySelector<HTMLFormElement>("#compose")!;
const { attach, image, text } = compose.elements as unknown as Record<"attach" | "image" | "text", HTMLInputElement>;

const room = await enterRoom("org.example.chat");

// ---- 文字 ----

room.on("message", ({ from, data }) => addPost(from.name, data.text));

compose.onsubmit = async (event) => {
  event.preventDefault();
  const post = addPost("自分", text.value, "mine");
  try {
    const sending = room.send("vein.text", { text: text.value });
    text.value = "";
    await sending;
    if (room.members.length === 0) post.append("（まだ自分だけなので、誰にも届いていません）");
  } catch (error) {
    post.append(`（${explain(error)}）`);
  }
};

// ---- 画像 ----

attach.onclick = () => image.click();

image.onchange = async () => {
  const file = image.files![0]!;
  image.value = ""; // 同じ画像を続けて選べるようにする。
  const post = addPost("自分", "", "mine");
  const progress = document.createElement("small");
  post.append(picture(file, file.name), progress);
  const received = new Map<string, number>();
  try {
    await room.sendFile(file, {
      onProgress: ({ nodeId, ratio }) => {
        received.set(nodeId, ratio);
        const done = [...received.values()].filter((r) => r === 1).length;
        progress.textContent = ratio < 1 ? `送信中 ${percent(ratio)}` : `${done} 人に届きました`;
      },
    });
    if (room.members.length === 0) progress.textContent = "まだ自分だけなので、誰にも届いていません";
  } catch (error) {
    progress.textContent = explain(error);
  }
};

room.on("file", (file) => {
  const post = addPost(file.from.name, "");
  const receive = async () => {
    try {
      const blob = await file.blob({ onProgress: (ratio) => (post.textContent = `${file.name} 受信中 ${percent(ratio)}`) });
      post.replaceChildren(file.isImage ? picture(blob, file.name) : saveLink(blob, file.name));
    } catch (error) {
      post.textContent = `${file.name}：${explain(error)} `;
      post.append(button("もう一度", receive));
    }
  };
  if (file.isImage) receive();
  else post.append(`${file.name} `, button(`受け取る（${Math.ceil(file.size / 1000)} KB）`, receive));
});

// ---- 出入り ----

room.on("member-join", ({ name }) => addPost("", `${name} がいます`, "note"));
room.on("member-leave", ({ name }) => addPost("", `${name} が出ました`, "note"));
room.on("gap", ({ from, count }) => addPost("", `${from.name} からの ${count} 件が届きませんでした`, "note"));
room.on("closed", () => compose.remove());

// ---- 表示 ----

/** 1 件を足し、中身の入れ物を返す。相手の文字は、HTML として扱わない。 */
function addPost(name: string, content: string, kind = ""): HTMLElement {
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 50;
  const item = document.createElement("li");
  item.className = kind;
  if (kind !== "note") item.innerHTML = "<b></b> <time></time><p></p>";
  const [who, time, body = item] = item.children as unknown as HTMLElement[];
  if (who) who.textContent = name;
  if (time) time.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  body.textContent = content;
  log.append(item);
  // 過去の発言を読んでいるときは、動かさない。
  if (atBottom || kind === "mine") log.scrollTop = log.scrollHeight;
  return body;
}

function picture(blob: Blob, name: string): HTMLImageElement {
  return Object.assign(new Image(), { src: URL.createObjectURL(blob), alt: name });
}

function saveLink(blob: Blob, name: string): HTMLAnchorElement {
  return Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name, textContent: `${name} を保存` });
}

function percent(ratio: number): string {
  return `${Math.floor(ratio * 100)}%`;
}
