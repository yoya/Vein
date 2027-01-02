// 付属アプリで共通の、小さな画面の部品。

import { VeinError } from "../../src/client/index.ts";

/** 左の欄で開いた 2 つ目からのルームは、この名前の <iframe> に入れる。 */
export const FRAME = "vein-room";
/** 一番外側のページ。開いているルームすべてに、同じことを伝えるときに使う。 */
export const outer = (): Window => (window.name === FRAME ? parent : window);

/** 上の欄のタブで、同じルームの別のアプリを見たいときに、一番外側のページへ伝える。detail は {page, frame}。 */
export const VIEW = "vein-view";
/** 音を鳴らす画面が替わったことを、一番外側のページが伝える。 */
export const SOUNDS = "vein-sounds";
/** 画面の外枠。黙る音の種類を、data-quiet に入れる。 */
export const shell = (frame?: HTMLIFrameElement): HTMLElement => frame ?? document.documentElement;
/** 同じルームの別のアプリが鳴らしているので、二重に鳴らないように、このページでは黙るか。 */
export function isQuiet(sound: "bgm" | "voice"): boolean {
  const frame = window.name === FRAME ? (window.frameElement as HTMLIFrameElement | null) : undefined;
  return shell(frame ?? undefined).dataset.quiet?.includes(sound) ?? false;
}

const REASONS: Partial<Record<VeinError["code"], string>> = {
  "invalid-invite": "招待 URL が正しくありません",
  "unsupported-version": "ページのバージョンが古いため、この招待を開けません。ページを再読み込みしてください",
  unreachable: "サーバーに接続できません",
  "public-off": "このサーバーでは、公開ルームを利用できません",
  banned: "退出させられたため、この回線からは参加できません",
  closed: "このルームは、サーバーの運営者によって閉鎖されました",
  "not-owner": "この操作ができるのは、ルームの作成者だけです",
  "room-full": "ルームが満員です",
  "rate-limited": "混み合っています。しばらくしてから、もう一度お試しください",
  "invalid-room-name": "使えない文字が含まれているか、長すぎます",
  "invalid-data": "使えない文字が含まれているか、長すぎます",
  "too-large": "大きすぎます（20 MB まで）",
  "file-lost": "ファイルを持っている人が退出したため、受信できません",
  "file-removed": "送信者が削除しました",
  "mic-denied": "マイクの使用が許可されていません。ブラウザの設定で許可してください",
  "mic-unavailable": "マイクを使用できません。接続されているか、ほかのアプリで使用中でないかを確認してください",
  busy: "送信が追いついていません。しばらくしてから、もう一度お試しください",
  left: "ルームから退出しています",
};

/** エラーか、その code を、画面に出す文にする。 */
export function explain(error: unknown): string {
  const code = error instanceof VeinError ? error.code : error;
  return REASONS[code as VeinError["code"]] ?? `エラーが発生しました（${code}）`;
}

export function button(label: string, onclick: () => void): HTMLButtonElement {
  return Object.assign(document.createElement("button"), { type: "button", textContent: label, onclick });
}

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

/** 自分かルームの名前を変える欄を出す。change が失敗したら、理由を見せて、もう一度入れてもらう。also は、一緒に聞く欄。 */
export function askNewName(label: string, current: string, change: (name: string) => Promise<void>, also?: HTMLElement): void {
  const dialog = document.createElement("dialog");
  dialog.innerHTML = `
    <form>
      <label>${label} <input required maxlength="64" autocomplete="off"></label>
      <button class="main">決定</button>
      <p role="alert"></p>
    </form>`;
  const input = dialog.querySelector("input")!;
  input.value = current;
  dialog.querySelector("form")!.append(button(also ? "閉じる" : "キャンセル", () => dialog.close()));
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
