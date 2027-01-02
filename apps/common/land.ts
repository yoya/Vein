// 3D の地形を、ルームに 1 つ決める。ルームを作る人が選び、後からは変えない。
// チャットなどから作ったルームも 3D で歩けるので、どのアプリでも選び、覚え、後から来た人に渡す。

import type { JoinOptions, Room } from "../../src/client/index.ts";

/** 地形の ID と名前。形は、3D のアプリだけが持つ。 */
export const LANDS = { town: "街", forest: "森", snow: "雪山", desert: "砂漠", moon: "月面" };

const LAND = "org.example.world.land";
/** 決まってから、この間に届いた別の地形とは比べる。同時に作った人がいても、全員でそろえるため。 */
const SETTLE = 10_000;

/** n は、いつも 1。地形を変えられた前の版では、変えるたびに 1 増えた。 */
export interface Choice {
  land: string;
  n: number;
}

export function isChoice(data: unknown): data is Choice {
  const { land, n } = (data ?? {}) as Partial<Choice>;
  return typeof land === "string" && land.length > 0 && land.length <= 20 && Number.isInteger(n) && n! > 0 && n! <= 1e9;
}

/** 届く順番によらず、全員が同じほうを選ぶ。 */
export function isNewer(next: Choice, now: Choice): boolean {
  return next.n > now.n || (next.n === now.n && next.land > now.land);
}

export const landTypes: NonNullable<JoinOptions["types"]> = { [LAND]: { version: 1, check: isChoice } };

// 1 つのページで開くルームは 1 つなので、ここに持つ。
/** n が 0 なら、まだ決まっていない。 */
let choice: Choice = { land: "town", n: 0 };
let settledAt = Infinity;
let show = (_land: string): void => {};

/** 地形が分かったときに呼ぶ。今の地形でも、すぐに 1 度呼ぶ。 */
export function onLand(listener: (land: string) => void): void {
  show = listener;
  show(choice.land);
}

/**
 * ルームに入ったら呼ぶ。wanted は、作るときに選んだか、前に覚えた地形。誰もいなかったときだけ使う。
 * 決める関数を返す。まだ決まっていなければ、後から呼べる。
 */
export function startLand(room: Room, wanted: string | undefined, remember: (land: string) => void): (land: string) => void {
  const use = (next: Choice): void => {
    if (Date.now() > settledAt || !isNewer(next, choice)) return;
    if (choice.n === 0) settledAt = Date.now() + SETTLE;
    choice = next;
    remember(next.land);
    show(next.land);
  };
  const send = (to?: string) => room.send(LAND, choice, { to }).catch(() => {}); // 送る前に、自分か相手が去った。
  const decide = (land: string): void => {
    if (choice.n > 0) return;
    use({ land, n: 1 });
    void send();
  };
  room.on("message", ({ type, data }) => type === LAND && use(data));
  // 過去のメッセージからも伝わるが、多いと古いものから消える。ID が最も小さい 1 人が渡す。
  room.on("member-join", ({ nodeId: to, types }) => {
    const others = room.members.filter((m) => m.nodeId !== to && m.types.includes(LAND));
    if (choice.n > 0 && types.includes(LAND) && !others.some((m) => m.nodeId < room.nodeId)) void send(to);
  });
  if (room.isFirst && wanted && isChoice({ land: wanted, n: 1 })) decide(wanted);
  return decide;
}

/** 地形を選ぶ欄。 */
export function landField(): { label: HTMLLabelElement; select: HTMLSelectElement } {
  const select = document.createElement("select");
  select.append(...Object.entries(LANDS).map(([id, name]) => new Option(name, id)));
  const label = document.createElement("label");
  label.append("3D の地形（あとから変更できません） ", select);
  return { label, select };
}
