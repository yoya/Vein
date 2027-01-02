// 自分のほかの端末を、同じ人として登録する。設計は docs/DESIGN.md の 2.5。
// 登録済みの端末が、2 台だけの private room を作り、追加する端末の公開鍵を受け取って、名前と見た目、名簿と本人の鍵を送る。

import { createRoom, describeInvite, joinRoom } from "../../src/client/index.ts";
import type { JoinOptions, Room } from "../../src/client/index.ts";
import { SUPERNODE } from "../common/enter.ts";
import { DEVICES, deviceName, deviceTypes, forgetDevices, loadDevices, removerOf, touch, updateDevices } from "../common/devices.ts";
import type { Saved } from "../common/devices.ts";
import { DeviceError, addDevice, adopt, createMe, createRegistry, idOf, isDeviceName, isPub, open, removeDevice, resolve, seal } from "../common/registry.ts";
import type { Entry } from "../common/registry.ts";
import { isLook, myLook, useLook } from "../common/profile.ts";
import type { Look } from "../common/profile.ts";
import { button, explain } from "../common/ui.ts";
import { drawQr } from "./qr.ts";

const about = document.querySelector("#about")!;
const step = document.querySelector("#step")!;
const alert = document.querySelector("[role=alert]")!;

const DEVICE = "org.example.device";
const LOOK = "org.example.device-look";
const DONE = "org.example.device-done";
const types: NonNullable<JoinOptions["types"]> = {
  [DEVICE]: { version: 1, check: (data) => isPub((data as Partial<Entry> | null)?.pub) && isDeviceName((data as Partial<Entry>).name) },
  [LOOK]: { version: 1, check: isLook },
  [DONE]: { version: 1, check: (data) => data === true },
  ...deviceTypes,
};
// 名前は、番号を確かめてから送る。
const options: JoinOptions = { profile: { name: "端末の登録", app: "org.example.device" }, types };

addEventListener("hashchange", () => location.reload());
if (location.hash) receive(location.hash);
else start();

// ---- 登録を始める端末 ----

function start(): void {
  const saved = loadDevices();
  const remover = saved && removerOf(saved);
  if (remover) return askRemoved(remover);
  const isOld = localStorage.getItem("person") !== null;
  about.textContent = saved
    ? "この端末は登録済みです。端末を追加すると、どの端末からでも同じ人として表示されます。"
    : isOld
      ? "端末の登録方法が新しくなりました。お手数ですが、登録し直してください。最初の 1 台で「端末を追加」を押し、ほかの端末を 1 台ずつ追加します。"
      : (localStorage.getItem("person-removed") ? "この端末の登録は、ほかの端末から削除されました。" : "") +
        "複数の端末を、同じ人として表示できるようにします。すでに登録済みの端末がある場合は、その端末から操作してください。";
  step.replaceChildren(main(button("端末を追加", () => attempt(offer))));
  if (!saved && !isOld) return;
  step.append(" ", button("この端末の登録を解除", () => {
    if (!confirm("この端末の登録を解除しますか？ ほかの端末の登録はそのまま残ります。")) return;
    forgetDevices();
    start();
  }));
  if (!saved) return;
  const title = Object.assign(document.createElement("h2"), { textContent: "登録した端末" });
  const list = document.createElement("ul");
  list.append(...resolve(saved.registry).devices.map((device) => row(saved, device)));
  const note = document.createElement("p");
  note.textContent = "端末を削除すると、本人の鍵が新しくなり、削除した端末はあなたとして表示されなくなります。ほかの端末には、次に同じルームに参加したときに反映されます。90 日以上参加しなかった端末は、登録し直してください。紛失した端末に残っている招待 URL は無効にならないので、非公開ルームは作り直してください。";
  step.append(title, list, note);
}

// チャットなどのタブが、ほかの端末から名簿を受け取った。
addEventListener("storage", ({ key }) => {
  if ((key === "device-registry" || key === null) && !location.hash && step.querySelector("ul, #removed")) start();
});

function row(saved: Saved, device: Entry): HTMLLIElement {
  const item = document.createElement("li");
  const id = idOf(device);
  const seen = saved.registry.seen[id];
  const at = seen ? ` 最終使用：${new Date(seen).toLocaleString([], { dateStyle: "short", timeStyle: "short" })} ` : " ";
  const isMe = device.pub === saved.me.pub;
  item.append(Object.assign(document.createElement("b"), { textContent: device.name }), isMe ? "（この端末）" : at);
  if (!isMe) {
    item.append(button("削除", () => {
      if (confirm(`${device.name} を削除しますか？ この操作は取り消せません。開いているチャットなどは、自動で再読み込みされます。`)) attempt(() => remove(id));
    }));
  }
  return item;
}

async function remove(id: string): Promise<void> {
  await updateDevices(async (saved) => saved && { me: saved.me, registry: await removeDevice(saved.registry, saved.me, id) });
  start();
}

/** 後から登録した端末に削除された。その端末を拾った人の操作かもしれないので、どうするかを聞く。 */
function askRemoved({ id, name }: { id: string; name: string }): void {
  about.textContent = `この端末の登録は、「${name}」から削除されました。自分で削除した場合は、登録を解除してください。心当たりがない場合は、「${name}」を削除すると、この端末の登録が元に戻ります。`;
  const forget = button("この端末の登録を解除", () => {
    forgetDevices();
    start();
  });
  forget.id = "removed";
  step.replaceChildren(forget, " ", button(`「${name}」を削除`, () => attempt(() => remove(id))));
}

async function offer(): Promise<void> {
  const { room, invite } = await createRoom({ supernode: SUPERNODE, ...options });
  const url = location.origin + location.pathname + invite;
  const canvas = document.createElement("canvas");
  canvas.ariaLabel = "追加する端末で開く URL の QR コード";
  about.textContent = "追加する端末のカメラで読み取ってください。ほかの人には見せないでください。";
  const copy = button("URL をコピー", async () => {
    try {
      await navigator.clipboard.writeText(url);
      copy.textContent = "コピーしました";
    } catch {
      prompt("この URL を、追加する端末で開いてください", url);
    }
  });
  step.replaceChildren(...(drawQr(canvas, url) ? [canvas] : []), copy);
  const arrived = new Promise<Pick<Entry, "pub" | "name"> & { nodeId: string }>((resolve) => {
    room.on("message", ({ type, from, data }) => type === DEVICE && resolve({ pub: data.pub, name: data.name, nodeId: from.nodeId }));
  });
  let given: string | undefined;
  onlyTwo(room, (other, code) => {
    about.textContent = "追加する端末に表示された 6 桁の番号を入力してください。";
    const form = document.createElement("form");
    form.innerHTML = '<input required inputmode="numeric" autocomplete="off" maxlength="6" aria-label="6 桁の番号"> <button class="main">登録する</button>';
    form.onsubmit = (event) => {
      event.preventDefault();
      if (form.querySelector("input")!.value !== code) {
        alert.textContent = "番号が違います。追加する端末の画面を確認してください";
        return;
      }
      alert.textContent = "";
      form.querySelector("button")!.disabled = true;
      attempt(async () => {
        const device = await arrived;
        if (device.nodeId !== other) throw new DeviceError("別の端末の情報が届きました。もう一度やり直してください");
        // 番号が合ったので、この公開鍵は、目の前の端末のもの。
        const saved = await updateDevices(async (now) => {
          const me = now?.me ?? (await createMe());
          const registry = now?.registry ?? (await createRegistry(me, deviceName()));
          return touch({ me, registry: await addDevice(registry, me, device.pub, device.name) });
        });
        given = other;
        await room.send(LOOK, myLook(new URL(SUPERNODE).host), { to: other });
        await room.send(DEVICES, await seal(saved!.registry, saved!.registry.entries.find(({ pub }) => pub === device.pub)!), { to: other });
      });
    };
    step.replaceChildren(form);
    form.querySelector("input")!.focus();
  });
  room.on("message", ({ type, from, data }) => {
    if (type === DONE && from.nodeId === given) finish(room);
  });
}

// ---- 追加する端末 ----

function receive(invite: string): void {
  let host: string;
  try {
    host = new URL(describeInvite(invite).supernode).host;
  } catch (error) {
    alert.textContent = explain(error);
    return;
  }
  // 人から送られた URL を開くと、その人の鍵を受け取り、同じ人だと名乗られてしまう。
  about.textContent = `この端末を、QR コードを表示した端末と同じ人として登録します。QR コードや URL が自分の端末のものでない場合は、このページを閉じてください。名前、画像、3D の姿も同じになります。接続先は ${host} です。ルームに入ると、同じルームの参加者には、お互いの IP アドレスが見えます。`;
  const isRegistered = loadDevices() !== undefined;
  if (isRegistered) {
    about.append(" この端末はすでに登録済みです。続けると、今の登録は上書きされます。");
  }
  step.replaceChildren(main(button("自分の端末なので、続ける", () => attempt(async () => {
    const room = await joinRoom(invite, options);
    if (room.isFirst) {
      // 使い終わった URL か、相手が先に閉じた。待っても来ない。
      const done = isRegistered ? "この端末は登録済みなので、このまま使えます。" : "";
      return stop(room, `QR コードを表示した端末に接続できません。${done}登録し直す場合は、もう 1 台の端末で「端末を追加」を押して、新しい QR コードを読み取ってください`);
    }
    about.textContent = "もう 1 台の端末を待っています…";
    step.replaceChildren();
    const me = await createMe();
    onlyTwo(room, (other, code) => {
      about.textContent = "この番号を、もう 1 台の端末に入力してください。";
      step.replaceChildren(Object.assign(document.createElement("p"), { id: "code", textContent: code }));
      attempt(() => room.send(DEVICE, { pub: me.pub, name: deviceName() }, { to: other }));
    });
    let look: Look | undefined;
    room.on("message", ({ type, from, data }) => {
      if (type === LOOK) look = data;
      if (type !== DEVICES) return;
      attempt(async () => {
        const given = await open(data, me);
        const registry = given && (await adopt(given, me));
        if (!registry) throw new DeviceError("登録の情報を確認できませんでした。もう一度やり直してください");
        await updateDevices(async () => touch({ me, registry }));
        if (look) useLook(host, look);
        await room.send(DONE, true, { to: from.nodeId });
        finish(room);
      });
    });
  }))));
}

// ---- 共通 ----

/** 相手が 1 台のときだけ進める。3 台目がいれば、URL を盗み見た人かもしれないので、やめる。 */
function onlyTwo(room: Room, found: (nodeId: string, code: string) => void): void {
  let other: string | undefined;
  room.on("member-join", async ({ nodeId }) => {
    if (other) return stop(room, "ほかの端末からも接続があったため、中止しました。もう一度やり直してください");
    other = nodeId;
    const code = await codeOf(room.nodeId, nodeId);
    if (!ended.has(room)) found(nodeId, code); // 計算の間に、中止していることがある。
  });
  room.on("member-leave", () => stop(room, "もう 1 台の端末との接続が切れました。もう一度やり直してください"));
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
  if (!location.hash) step.append(button("やり直す", () => location.reload()));
}

function finish(room: Room): void {
  if (ended.has(room)) return;
  ended.add(room);
  // 最後の知らせが届いてから離れる。
  setTimeout(() => room.leave(), 1000);
  // 招待は 1 回で使い終わる。残すと、読み込み直したときに、来ない相手を待ってしまう。
  history.replaceState(null, "", location.pathname + location.search);
  about.textContent = "登録が完了しました。すでに開いているチャットなどは、再読み込みすると反映されます。";
  step.replaceChildren(Object.assign(document.createElement("a"), { href: `./${location.search}`, textContent: "3DChat を開く" }));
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
    alert.textContent = error instanceof DeviceError ? error.message : explain(error);
    for (const b of step.querySelectorAll("button")) b.disabled = false;
  }
}
