// 自分のほかの端末を、同じ人として登録する。設計は docs/DESIGN.md の 2.5。
// 登録済みの端末が、2 台だけの private room を作り、本人の鍵を直接渡す。

import { createPersonKey, createRoom, describeInvite, isPersonKey, joinRoom } from "../../src/client/index.ts";
import type { JoinOptions, Room } from "../../src/client/index.ts";
import { SUPERNODE } from "../common/enter.ts";
import { DEVICES, addDevices, addMyDevice, deviceTypes, forgetPerson, loadDevices, myDeviceId } from "../common/devices.ts";
import type { Device } from "../common/devices.ts";
import { button, explain } from "../common/ui.ts";
import { drawQr } from "./qr.ts";

const about = document.querySelector("#about")!;
const step = document.querySelector("#step")!;
const alert = document.querySelector("[role=alert]")!;

const KEY = "org.example.person-key";
const DONE = "org.example.person-done";
const types: NonNullable<JoinOptions["types"]> = {
  [KEY]: { version: 1, check: (data) => isPersonKey((data as { key?: unknown } | null)?.key) },
  [DONE]: { version: 1, check: (data) => data === true },
  ...deviceTypes,
};
const options: JoinOptions = { profile: { name: localStorage.getItem("name") || "名前なし", app: "org.example.device" }, types };

addEventListener("hashchange", () => location.reload());
if (location.hash) receive(location.hash);
else start();

// ---- 登録を始める端末 ----

function start(): void {
  const registered = localStorage.getItem("person") !== null;
  const removed = localStorage.getItem("person-removed") ? "この端末の登録は、ほかの端末から削除されました。" : "";
  about.textContent = registered
    ? "この端末は登録済みです。ほかの端末を足すと、同じ人として見えます。"
    : removed + "ほかの端末と、同じ人として見えるようにします。すでに登録した端末があれば、そちらで始めてください。";
  step.replaceChildren(main(button("端末を足す", () => attempt(offer))));
  if (!registered) return;
  step.append(" ", button("この端末の登録を消す", () => {
    if (!confirm("この端末を、同じ人から外します。ほかの端末の登録は残ります。")) return;
    forgetPerson();
    start();
  }));
  addMyDevice();
  const list = document.createElement("ul");
  const show = () => list.replaceChildren(...loadDevices().filter((d) => !d.gone).map(row));
  show();
  // チャットなどのタブが、ほかの端末から聞いた。
  onstorage = ({ key }) => key === "devices" && list.isConnected && show();
  const title = Object.assign(document.createElement("h2"), { textContent: "登録した端末" });
  const note = document.createElement("p");
  note.textContent = "ほかの端末は、同じルームで出会うと載ります。失くした端末や盗まれた端末は、削除しても、鍵が残っていれば同じ人だと名乗れます。その心配があるときは、残りの端末すべてで登録を消し、登録し直してください。";
  step.append(title, list, note);

  function row(device: Device): HTMLLIElement {
    const item = document.createElement("li");
    const isMe = device.id === myDeviceId();
    const at = new Date(device.seen).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
    item.append(Object.assign(document.createElement("b"), { textContent: device.name }), isMe ? "（この端末）" : ` 最後に使ったのは ${at} `);
    const mark = (change: Partial<Device>) => {
      addDevices([{ ...device, ...change }]);
      show();
    };
    if (device.removed) item.append("削除待ち。次に同じルームで出会うと、その端末の登録が消えます ", button("一覧から隠す", () => mark({ gone: true })));
    else if (!isMe) {
      item.append(button("削除", () => {
        if (confirm(`${device.name} を、同じ人から外します。取り消せません。`)) mark({ removed: true });
      }));
    }
    return item;
  }
}

async function offer(): Promise<void> {
  const { room, invite } = await createRoom({ supernode: SUPERNODE, ...options });
  const url = location.origin + location.pathname + invite;
  const canvas = document.createElement("canvas");
  canvas.ariaLabel = "足す端末で開く URL の QR コード";
  about.textContent = "足す端末のカメラで読み取ってください。ほかの人には見せないでください。";
  const copy = button("URL をコピー", async () => {
    try {
      await navigator.clipboard.writeText(url);
      copy.textContent = "コピーしました";
    } catch {
      prompt("この URL を、足す端末で開いてください", url);
    }
  });
  step.replaceChildren(...(drawQr(canvas, url) ? [canvas] : []), copy);
  let given: string | undefined;
  onlyTwo(room, (other, code) => {
    about.textContent = "足す端末に出ている 6 桁の数字を入れてください。";
    const form = document.createElement("form");
    form.innerHTML = '<input required inputmode="numeric" autocomplete="off" maxlength="6" aria-label="6 桁の数字"> <button class="main">登録する</button>';
    form.onsubmit = (event) => {
      event.preventDefault();
      if (form.querySelector("input")!.value !== code) {
        alert.textContent = "数字が違います。足す端末の画面を確かめてください";
        return;
      }
      alert.textContent = "";
      form.querySelector("button")!.disabled = true;
      attempt(async () => {
        const key = localStorage.getItem("person") ?? createPersonKey();
        usePerson(key);
        given = other;
        await room.send(KEY, { key }, { to: other });
        await room.send(DEVICES, loadDevices(), { to: other });
      });
    };
    step.replaceChildren(form);
    form.querySelector("input")!.focus();
  });
  room.on("message", ({ type, from, data }) => {
    if (from.nodeId !== given) return;
    if (type === DEVICES) addDevices(data);
    if (type === DONE) finish(room);
  });
}

// ---- 足す端末 ----

function receive(invite: string): void {
  let host: string;
  try {
    host = new URL(describeInvite(invite).supernode).host;
  } catch (error) {
    alert.textContent = explain(error);
    return;
  }
  // 人から送られた URL を開くと、その人の鍵を受け取り、同じ人だと名乗られてしまう。
  about.textContent = `この端末を、URL を出した端末と同じ人にします。自分の端末で出したものでなければ、閉じてください。接続先は ${host} です。`;
  if (localStorage.getItem("person") !== null) {
    about.append(" この端末はすでに登録済みです。続けると、今の登録は置き換わります。");
  }
  step.replaceChildren(main(button("自分の端末なので、続ける", () => attempt(async () => {
    const room = await joinRoom(invite, options);
    if (room.isFirst) {
      // 使い終わった URL か、相手が先に閉じた。待っても来ない。
      const done = localStorage.getItem("person") !== null ? "この端末は登録済みなので、このままでも使えます。" : "";
      return stop(room, `URL を出した端末がいません。${done}登録し直すときは、もう 1 台で「端末を足す」を押して、新しい QR コードを読み取ってください`);
    }
    about.textContent = "もう 1 台の端末を待っています…";
    step.replaceChildren();
    onlyTwo(room, (_, code) => {
      about.textContent = "この数字を、もう 1 台の端末に入れてください。";
      step.replaceChildren(Object.assign(document.createElement("p"), { id: "code", textContent: code }));
    });
    let giver: string | undefined;
    room.on("message", ({ type, from, data }) => {
      if (type === DEVICES && from.nodeId === giver) addDevices(data);
      if (type !== KEY) return;
      giver = from.nodeId;
      attempt(async () => {
        usePerson(data.key);
        if (!localStorage.getItem("name")) localStorage.setItem("name", from.name);
        await room.send(DEVICES, loadDevices(), { to: from.nodeId });
        await room.send(DONE, true, { to: from.nodeId });
        finish(room);
      });
    });
  }))));
}

// ---- 共通 ----

/** 鍵を覚える。別の人だったなら、前の一覧は捨てる。 */
function usePerson(key: string): void {
  if (localStorage.getItem("person") !== key) forgetPerson();
  localStorage.setItem("person", key);
  localStorage.removeItem("person-removed");
  addMyDevice();
}

/** 相手が 1 台のときだけ進める。3 台目がいれば、URL を盗み見た人かもしれないので、やめる。 */
function onlyTwo(room: Room, found: (nodeId: string, code: string) => void): void {
  let other: string | undefined;
  room.on("member-join", async ({ nodeId }) => {
    if (other) return stop(room, "ほかにも開いた端末があるので、中止しました。もう一度始めてください");
    other = nodeId;
    const code = await codeOf(room.nodeId, nodeId);
    if (!ended.has(room)) found(nodeId, code); // 計算の間に、中止していることがある。
  });
  room.on("member-leave", () => stop(room, "もう 1 台の端末が閉じました。もう一度始めてください"));
  room.on("security-error", ({ detail }) => stop(room, `中止しました（${detail}）`));
  room.on("closed", ({ reason }) => stop(room, explain(reason)));
}

/** 両方の画面で同じになる数字。別の端末と繋がっていれば、違う数字になる。 */
async function codeOf(a: string, b: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode([a, b].sort().join(" ")));
  return String(new DataView(hash).getUint32(0) % 1_000_000).padStart(6, "0");
}

const ended = new WeakSet<Room>();

function stop(room: Room, reason: string): void {
  if (ended.has(room)) return;
  ended.add(room);
  room.leave();
  alert.textContent = reason;
  about.textContent = "";
  step.replaceChildren();
  if (!location.hash) step.append(button("もう一度始める", () => location.reload()));
}

function finish(room: Room): void {
  if (ended.has(room)) return;
  ended.add(room);
  // 最後の知らせが届いてから離れる。
  setTimeout(() => room.leave(), 1000);
  // 招待は 1 回で使い終わる。残すと、読み込み直したときに、来ない相手を待ってしまう。
  history.replaceState(null, "", location.pathname + location.search);
  about.textContent = "登録しました。これで終わりです。すでに開いているチャットなどは、読み込み直すと同じ人として見えます。";
  step.replaceChildren(Object.assign(document.createElement("a"), { href: `./${location.search}`, textContent: "チャットを開く" }));
}

function main(element: HTMLButtonElement): HTMLButtonElement {
  element.className = "main";
  return element;
}

async function attempt(action: () => Promise<void>): Promise<void> {
  alert.textContent = "";
  for (const b of step.querySelectorAll("button")) b.disabled = true;
  try {
    await action();
  } catch (error) {
    alert.textContent = explain(error);
    for (const b of step.querySelectorAll("button")) b.disabled = false;
  }
}
