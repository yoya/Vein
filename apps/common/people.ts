// ルームにいる人の一覧。同じ人の端末は、1 人にまとめる。設計は docs/DESIGN.md の 2.5。

import { createPersonKey } from "../../src/client/index.ts";
import type { Member, Room } from "../../src/client/index.ts";
import { button, explain, iconOf, outer } from "./ui.ts";

/** 同じブラウザのほかのタブが、直接教えてくれた nodeId。登録していなくても、確かに自分だと分かる。 */
const myTabs = new Set<string>();

/** 重ねて開いたアプリで共有するもの。一番外側のページに置き、保存しない。 */
interface Shared {
  /** 端末を登録していない人の、本人の鍵。これがないと、開いたアプリの数だけ、別の人に見える。 */
  person: string;
  /** 重ねて開いたアプリの nodeId。 */
  nodes: Set<string>;
}
const shared = (): Shared => ((outer() as unknown as { veinShared?: Shared }).veinShared ??= { person: createPersonKey(), nodes: new Set() });
/** 今のページを開いている間だけ使う、本人の鍵。 */
export const visitPerson = (): string => shared().person;
/** 自分が、上の欄のタブで開いたアプリか。 */
export const isMyView = (nodeId: string): boolean => shared().nodes.has(nodeId);

/** 自分のほかの端末か、同じブラウザのほかのタブか。 */
export function isMine(room: Room, { nodeId, person }: { nodeId?: string; person?: string }): boolean {
  if (nodeId !== undefined && myTabs.has(nodeId)) return true;
  // 登録する前から開いているタブでは、自分の person がない。登録した後に開いたタブの person で分かる。
  return person !== undefined && (person === room.person || room.members.some((m) => m.person === person && myTabs.has(m.nodeId)));
}

/** 参加者を、人ごとにまとめる。端末の登録をしていない人は、1 台ごとに別の人とみなす。mine は、自分のほかの端末とタブ。 */
export function groupPeople(room: Room): { mine: Member[]; others: Member[][] } {
  const people = new Map<string, Member[]>();
  const mine: Member[] = [];
  for (const member of room.members) {
    if (isMine(room, member)) {
      mine.push(member);
      continue;
    }
    const id = member.person ?? member.nodeId;
    people.set(id, [...(people.get(id) ?? []), member]);
  }
  return { mine, others: [...people.values()] };
}

/** 2 台以上のときだけ、台数を出す。1 台でいくつかのアプリを開けるので、同じアプリの数のうち、一番多いものを台数とみなす。 */
function count(members: Member[], more = 0): string {
  const apps = new Map<string, number>();
  for (const { app } of members) apps.set(app, (apps.get(app) ?? 0) + 1);
  const devices = Math.max(0, ...apps.values()) + more;
  return devices > 1 ? `（${devices} 台）` : "";
}

/** 人数と、開くと出る一覧。ブロックと、作成者の操作もここでする。失敗の理由は report に渡す。 */
export function peopleList(room: Room, report: (problem: string) => void): HTMLElement {
  const people = document.createElement("details");
  people.innerHTML = "<summary></summary><ul></ul>";
  const blocked = new Set<string>();
  /** 自分が作成者のとき、抜けたら引き継ぐ人。 */
  let heir: string | undefined;
  /** 1 人分。その人の端末すべてに、同じことをする。 */
  const row = (person: Member[]) => {
    const item = document.createElement("li");
    const ids = person.map((m) => m.nodeId);
    const name = person[0]!.name || "名前不明";
    const isBlocked = ids.every((id) => blocked.has(id));
    const who = document.createElement("span");
    who.append(iconOf(person.find((m) => m.icon) ?? {}), `${name}${count(person)}`);
    item.append(who, " ", button(isBlocked ? "ブロックを解除" : "ブロック", () => {
      for (const id of ids) {
        if (isBlocked) room.unblock(id);
        else room.block(id);
        if (isBlocked) blocked.delete(id);
        else blocked.add(id);
      }
      show();
    }));
    if (ids.includes(room.owner!)) who.prepend("★ ");
    if (room.owner === room.nodeId) {
      const manage = (label: string, action: () => void) =>
        button(label, () => {
          try {
            action();
          } catch (error) {
            report(explain(error));
          }
          show();
        });
      item.append(
        manage(ids.includes(heir!) ? "後任に指定済み" : "後任に指定", () => {
          heir = ids[0]!;
          room.setHeir(heir);
        }),
        manage("退出させる", () => {
          // 同じ回線の人は、自分も含めて、入り直せなくなる。
          if (confirm(`${name} を退出させますか？ 同じ回線からは 1 時間参加できなくなります。`)) ids.forEach((id) => room.kick(id));
        }),
      );
    }
    return item;
  };
  const show = () => {
    const { mine, others } = groupPeople(room);
    const devices = count(mine.filter((m) => !isMyView(m.nodeId)), 1);
    people.firstElementChild!.textContent = others.length ? `自分${devices}とほか ${others.length} 人` : `まだ自分だけ${devices}`;
    people.lastElementChild!.replaceChildren(...others.map(row));
  };
  shared().nodes.add(room.nodeId);
  const tabs = new BroadcastChannel("vein-tabs");
  tabs.onmessage = ({ data }) => {
    if (myTabs.has(data)) return;
    myTabs.add(data);
    tabs.postMessage(room.nodeId); // 先に開いていたことを、相手にも伝える。
    show();
  };
  tabs.postMessage(room.nodeId);
  for (const event of ["member-join", "member-leave", "member-rename", "member-icon", "owner-change", "closed"] as const) room.on(event, show);
  show();
  return people;
}
