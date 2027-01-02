// 以前入ったルームを、この端末に覚える。招待には鍵が入っているので、端末の外には出さない。

const PAST = "rooms";
const MAX_PAST = 20;

interface Past {
  invite: string;
  name: string;
  at: number;
  /** 3D の地形。 */
  land?: string;
}

export const readPast = (): Past[] => JSON.parse(localStorage.getItem(PAST) ?? "[]");
export const forgetPast = (invite: string) => localStorage.setItem(PAST, JSON.stringify(readPast().filter((p) => p.invite !== invite)));
export function keepPast(invite: string, name: string): void {
  const past = readPast();
  const land = past.find((p) => p.invite === invite)?.land;
  const rest = past.filter((p) => p.invite !== invite);
  localStorage.setItem(PAST, JSON.stringify([{ invite, name, at: Date.now(), land }, ...rest].slice(0, MAX_PAST)));
}
export const isPast = (invite: string) => readPast().some((p) => p.invite === invite);
/** 全員が抜けた後に最初に入っても、同じ地形にするために覚える。 */
export const pastLand = (invite: string) => readPast().find((p) => p.invite === invite)?.land;
export function keepLand(invite: string, land: string): void {
  localStorage.setItem(PAST, JSON.stringify(readPast().map((p) => (p.invite === invite ? { ...p, land } : p))));
}
