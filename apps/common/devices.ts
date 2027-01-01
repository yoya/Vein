// 同じ人として登録した端末の一覧。設計は docs/DESIGN.md の 2.5。
// 一覧を預けるサーバーはない。同じ人の端末が同じルームで出会ったときに、持っている一覧を直接伝え合う。

import type { JoinOptions, Member, Room } from "../../src/client/index.ts";

export interface Device {
  /** 登録するたびに、端末が自分で決める。 */
  id: string;
  name: string;
  /** その端末が最後にルームに入った時刻。 */
  seen: number;
  /** ほかの端末で削除した。本人に伝わると、本人が登録を消す。 */
  removed?: true;
  /** 本人が登録を消し終えたか、利用者が一覧から隠した。 */
  gone?: true;
}

export const DEVICES = "org.example.devices";
const MAX = 50;

export function isDevices(data: unknown): data is Device[] {
  return Array.isArray(data) && data.length <= MAX && data.every((d: Partial<Device> | null) =>
    typeof d?.id === "string" && d.id.length > 0 && d.id.length <= 40 && typeof d.name === "string" && d.name.length <= 40 &&
    Number.isSafeInteger(d.seen) && d.seen! >= 0 && [d.removed, d.gone].every((v) => v === undefined || v === true));
}

export const deviceTypes: NonNullable<JoinOptions["types"]> = { [DEVICES]: { version: 1, check: isDevices } };

/** 届く順番によらず、どの端末でも同じ一覧になる。削除は取り消せない。 */
export function mergeDevices(now: Device[], next: Device[]): Device[] {
  const all = new Map(now.map((d) => [d.id, d]));
  for (const { id, name, seen, removed, gone } of next) {
    const old = all.get(id);
    const newer = !old || seen > old.seen;
    all.set(id, {
      id,
      name: newer ? name : old.name,
      seen: newer ? seen : old.seen,
      ...((removed || old?.removed) && { removed: true }),
      ...((gone || old?.gone) && { gone: true }),
    });
  }
  return [...all.values()].sort((a, b) => b.seen - a.seen || (a.id < b.id ? -1 : 1)).slice(0, MAX);
}

export function loadDevices(): Device[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem("devices") ?? "[]");
    return isDevices(list) ? list : [];
  } catch {
    return [];
  }
}

/** 一覧に足す。変わらなければ書かない。書くと、ほかのタブに storage イベントで伝わる。 */
export function addDevices(next: Device[]): void {
  const text = JSON.stringify(mergeDevices(loadDevices(), next));
  if (text !== localStorage.getItem("devices")) localStorage.setItem("devices", text);
}

export function myDeviceId(): string {
  const id = localStorage.getItem("device-id") ?? crypto.randomUUID();
  localStorage.setItem("device-id", id);
  return id;
}

/** この端末を、今使っているものとして載せる。 */
export function addMyDevice(): void {
  addDevices([{ id: myDeviceId(), name: deviceName(navigator.userAgent, navigator.maxTouchPoints), seen: Date.now() }]);
}

/** この端末の登録を消す。次に登録すると、別の端末として載る。 */
export function forgetPerson(): void {
  for (const key of ["person", "devices", "device-id"]) localStorage.removeItem(key);
}

export function deviceName(agent: string, touchPoints: number): string {
  const find = (names: [RegExp, string][], other: string) => names.find(([pattern]) => pattern.test(agent))?.[1] ?? other;
  const isPad = /Macintosh/.test(agent) && touchPoints > 1; // iPad の Safari は、Mac と名乗る。
  const machine = isPad ? "iPad" : find([[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Macintosh/, "Mac"], [/Windows/, "Windows"], [/Linux|CrOS/, "Linux"]], "端末");
  return `${machine} の ${find([[/Edg/, "Edge"], [/Firefox|FxiOS/, "Firefox"], [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]], "ブラウザ")}`;
}

/** ルームに入ったら呼ぶ。自分のほかの端末と、一覧を伝え合う。reload は、登録を消された後に入り直す。 */
export function startDevices(room: Room, reload: () => void): void {
  const key = localStorage.getItem("person");
  if (room.person === undefined || key === null) return;
  /** ルームにいる間に、別のタブで登録を消したか替えたら、もう書かない。 */
  const isCurrent = () => localStorage.getItem("person") === key;
  const isMine = ({ person, types }: Member) => person === room.person && types.includes(DEVICES);
  const send = ({ nodeId }: Member) => room.send(DEVICES, loadDevices(), { to: nodeId }).catch(() => {}); // 相手が去った。
  addMyDevice();
  room.on("member-join", (member) => isCurrent() && isMine(member) && void send(member));
  addEventListener("storage", (event) => {
    if (event.key === "devices" && event.newValue && isCurrent()) for (const member of room.members) if (isMine(member)) void send(member);
  });
  room.on("message", async ({ type, from, data }) => {
    if (type !== DEVICES || !isMine(from) || !isCurrent()) return;
    addDevices(data);
    const me = loadDevices().find(({ id }) => id === myDeviceId());
    if (!me?.removed) return;
    // ほかの端末で削除された。消し終えたことを伝えてから、別の人として入り直す。
    addDevices([{ ...me, gone: true }]);
    await send(from);
    if (!isCurrent()) return;
    forgetPerson();
    localStorage.setItem("person-removed", "1");
    reload();
  });
}
