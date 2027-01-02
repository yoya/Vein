// 付属アプリで共通の、小さな画面の部品。

import { VeinError } from "../../src/client/index.ts";

/** 左の欄で開いた 2 つ目からのルームは、この名前の <iframe> に入れる。 */
export const FRAME = "vein-room";
/** 一番外側のページ。開いているルームすべてに、同じことを伝えるときに使う。 */
export const outer = (): Window => (window.name === FRAME ? parent : window);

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
