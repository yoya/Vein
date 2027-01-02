// 同じ人として登録した端末の名簿を保存し、ほかの端末と伝え合う。設計は docs/DESIGN.md の 2.5。
// 名簿を預けるサーバーはない。同じ人の端末が同じルームに参加したときに、直接送る。

import type { JoinOptions, Member, Room } from "../../src/client/index.ts";
import { idOf, isPub, isRegistry, merge, open, resolve, seal } from "./registry.ts";
import type { Me, Registry } from "./registry.ts";

export interface Saved {
  me: Me;
  registry: Registry;
}

export const DEVICES = "org.example.devices.sealed";
const KEY = "device-registry";
/** 端末ごとの鍵がなかった版の保存。person は、登録し直すまで使い続ける。 */
const LEGACY = ["person", "devices", "device-id"];

export const deviceTypes: NonNullable<JoinOptions["types"]> = {
  [DEVICES]: { version: 1, check: (data) => data instanceof Uint8Array && data.length > 65 },
};

export function loadDevices(): Saved | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
    return saved && isPub(saved.me.pub) && typeof saved.me.secret === "string" && isRegistry(saved.registry) ? saved : undefined;
  } catch {
    return undefined;
  }
}

/** 読んでから書くまでの間に、ほかのタブが書かないようにする。undefined を返すと、書かない。 */
export async function updateDevices(change: (saved: Saved | undefined) => Promise<Saved | undefined>): Promise<Saved | undefined> {
  return navigator.locks.request(KEY, async () => {
    const next = await change(loadDevices());
    if (!next) return undefined;
    localStorage.setItem(KEY, JSON.stringify(next));
    for (const key of [...LEGACY, "person-removed"]) localStorage.removeItem(key);
    return next;
  });
}

/** この端末を、今使ったことにする。 */
export function touch({ me, registry }: Saved): Saved {
  return { me, registry: { ...registry, seen: { ...registry.seen, [idOf(me)]: Date.now() } } };
}

/** この端末を削除した端末。削除されていなければ undefined。 */
export function removerOf({ me, registry }: Saved): { id: string; name: string; isLater: boolean } | undefined {
  const id = resolve(registry).removedBy.get(idOf(me));
  const find = (wanted: string) => registry.entries.find((e) => idOf(e) === wanted);
  const remover = id === undefined ? undefined : find(id);
  return remover && { id: id!, name: remover.name, isLater: remover.n > (find(idOf(me))?.n ?? 0) };
}

/** ルームに入るときに使う、本人の鍵。登録していないか、削除されていれば undefined。 */
export function myPerson(): string | undefined {
  const saved = loadDevices();
  if (!saved) return localStorage.getItem("person") ?? undefined;
  return removerOf(saved) ? undefined : saved.registry.key?.key;
}

export function forgetDevices(): void {
  for (const key of [KEY, ...LEGACY]) localStorage.removeItem(key);
}

export function deviceName(agent = navigator.userAgent, touchPoints = navigator.maxTouchPoints): string {
  const find = (names: [RegExp, string][], other: string) => names.find(([pattern]) => pattern.test(agent))?.[1] ?? other;
  const isPad = /Macintosh/.test(agent) && touchPoints > 1; // iPad の Safari は、Mac と名乗る。
  const machine = isPad ? "iPad" : find([[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Macintosh/, "Mac"], [/Windows/, "Windows"], [/Linux|CrOS/, "Linux"]], "端末");
  return `${machine} の ${find([[/Edg/, "Edge"], [/Firefox|FxiOS/, "Firefox"], [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]], "ブラウザ")}`;
}

/** ルームに入ったら呼ぶ。自分のほかの端末に、名簿と新しい鍵を送る。joined は、入るときに使った鍵。reload で入り直す。 */
export async function startDevices(room: Room, joined: string | undefined, reload: () => void): Promise<void> {
  if (joined === undefined || room.person === undefined) return;
  const recordsOf = ({ registry: { entries, removals, key } }: Saved) => JSON.stringify([entries, removals, key]);
  let told = "";

  /** 更新する前の鍵で入っている端末にも送る。どの端末かは分からないので、全部の端末の分を送り、開けるものだけを開いてもらう。 */
  const tell = async (saved: Saved, members: Member[]) => {
    const { me, registry } = saved;
    const now = Date.now();
    const keys = [registry.key?.key, ...registry.old.filter(({ until }) => until > now).map(({ key }) => key)].filter((key) => key !== undefined);
    const people = await Promise.all(keys.map((key) => room.personOf(key)));
    // 自分を削除した端末を、削除し返したとき。その端末の言うとおりにした端末は、知らない鍵を使っているので、全員に送る。ほかの人には開けない。
    const isDisputed = registry.removals.some(({ out }) => out.includes(idOf(me)));
    const mine = members.filter(({ person, types }) => types.includes(DEVICES) && person !== undefined && (isDisputed || people.includes(person)));
    if (mine.length === 0) return;
    const boxes = await Promise.all(registry.entries.filter(({ pub }) => pub !== me.pub).map((entry) => seal(registry, entry)));
    // 送る間に、相手が退出することがある。
    await Promise.all(mine.flatMap(({ nodeId }) => boxes.map((box) => room.send(DEVICES, box, { to: nodeId }).catch(() => {}))));
  };

  /** 鍵が変わったか、削除されたか、登録を解除したなら、入り直す。名簿だけが変わっていたら、ほかの端末に送る。 */
  const settle = () => {
    const saved = loadDevices();
    const remover = saved && removerOf(saved);
    if (remover && !remover.isLater) {
      forgetDevices();
      localStorage.setItem("person-removed", "1");
    }
    // 先に送って届くのを待つと、画面を閉じた端末がいる間、前の鍵のまま、削除した端末と同じ人に見えてしまう。入り直した後に送る。
    if (myPerson() !== joined) return reload();
    if (!saved || remover || recordsOf(saved) === told) return;
    told = recordsOf(saved);
    void tell(saved, room.members);
  };

  room.on("member-join", (member) => {
    const saved = loadDevices();
    if (saved && !removerOf(saved)) void tell(saved, [member]);
  });
  room.on("message", async ({ type, data }) => {
    const saved = type === DEVICES ? loadDevices() : undefined;
    const next = saved && (await open(data, saved.me));
    if (!next) return;
    await updateDevices(async (now) => now && { me: now.me, registry: await merge(now.registry, next, now.me) });
    settle();
  });
  addEventListener("storage", ({ key }) => (key === KEY || key === null) && settle());
  // 止まっていたタブには、storage の知らせが届かないことがある。
  for (const event of ["visibilitychange", "pageshow"]) addEventListener(event, settle);
  await updateDevices(async (now) => now && touch(now));
  settle();
}
