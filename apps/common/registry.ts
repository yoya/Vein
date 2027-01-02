// 同じ人として登録した端末の名簿。設計は docs/DESIGN.md の 2.5。
// 追加と削除は、端末ごとの鍵で署名した記録なので、誰から届いても確かめられる。同じ記録からは、どの端末でも同じ名簿になる。

import { createPersonKey, isPersonKey } from "../../src/client/index.ts";
import { fromBase64Url, toBase64Url, utf8 } from "../../src/protocol/bytes.ts";
import type { Bytes } from "../../src/protocol/bytes.ts";

/** この端末の鍵。pub は P-256 の公開鍵の x と y。 */
export interface Me {
  pub: string;
  secret: string;
}

/** 端末を追加した記録。n は追加した順番で、小さいほど先。最初の端末だけは、by が自分になる。 */
export interface Entry {
  pub: string;
  name: string;
  n: number;
  by: string;
  sig: string;
}

/** by が削除した端末の記録。端末ごとに最新の 1 つだけを持つ。keep は、そのときに残した端末。 */
export interface Removal {
  by: string;
  out: string[];
  keep: string[];
  sig: string;
}

/** 本人の鍵。without の端末には渡していない。 */
export interface PersonKey {
  key: string;
  by: string;
  without: string[];
  sig: string;
}

export interface Registry {
  /** 最初に登録した端末。 */
  root: string;
  entries: Entry[];
  removals: Removal[];
  /** 削除された端末に送るときは null。 */
  key: PersonKey | null;
  /** 更新する前の鍵。まだ更新していない端末を見つけるためだけに、しばらく残す。 */
  old: { key: string; until: number }[];
  /** 端末ごとの、最後に使った時刻。本人の申告なので、表示にだけ使う。 */
  seen: Record<string, number>;
}

/** 更新する前の鍵を残す期間。この間に一度も接続しなかった端末は、登録し直す。 */
export const OLD_KEY_LIFE = 90 * 24 * 60 * 60 * 1000;
const MAX_OLD = 10;
/** 1 通（16 KB）に収める。削除は、追加できなくなった後もできるように、余裕を残す。 */
const MAX_SIZE = 15_000;
const MAX_SIZE_TO_ADD = 10_000;
const CURVE = { kty: "EC", crv: "P-256" };
const ECDSA = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
const ECDH = { name: "ECDH", namedCurve: "P-256" };

/** 画面にそのまま出せる説明。 */
export class DeviceError extends Error {}

export const idOf = ({ pub }: { pub: string }): string => pub.slice(0, 22);

// ---- 鍵と署名 ----

export async function createMe(): Promise<Me> {
  const { privateKey } = await crypto.subtle.generateKey(ECDSA, true, ["sign", "verify"]);
  const { x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
  return { pub: x! + y!, secret: d! };
}

/** 署名と暗号化で、同じ鍵を使う。 */
function load(pub: string, secret: string | undefined, algorithm: typeof ECDSA | typeof ECDH, usages: KeyUsage[]): Promise<CryptoKey> {
  const jwk = { ...CURVE, x: pub.slice(0, 43), y: pub.slice(43), ...(secret !== undefined && { d: secret }) };
  return crypto.subtle.importKey("jwk", jwk, algorithm, false, usages);
}

/** root も署名に含めるので、別の人の名簿には使えない。 */
const entryBody = (root: string, { pub, name, n, by }: Omit<Entry, "sig">) => ["device", root, pub, name, n, by];
const removalBody = (root: string, { by, out, keep }: Omit<Removal, "sig">) => ["remove", root, by, out, keep];
const keyBody = (root: string, { key, by, without }: Omit<PersonKey, "sig">) => ["key", root, key, by, without];

async function sign(me: Me, body: unknown[]): Promise<string> {
  const key = await load(me.pub, me.secret, ECDSA, ["sign"]);
  return toBase64Url(new Uint8Array(await crypto.subtle.sign(ECDSA, key, utf8(JSON.stringify(body)))));
}

async function isSigned(signer: Entry | undefined, body: unknown[], sig: string): Promise<boolean> {
  const bytes = fromBase64Url(sig);
  if (!signer || !bytes) return false;
  try {
    return await crypto.subtle.verify(ECDSA, await load(signer.pub, undefined, ECDSA, ["verify"]), bytes, utf8(JSON.stringify(body)));
  } catch {
    return false; // 曲線の上にない公開鍵。
  }
}

// ---- 名簿 ----

const byOrder = (a: Entry, b: Entry) => a.n - b.n || (a.pub < b.pub ? -1 : 1);

/**
 * 今の端末と、削除された端末（誰に削除されたか）を求める。
 * 先に登録した端末の削除から当てはめるので、互いに削除し合うと、先に登録した端末が残る。
 * 削除された端末が追加した端末は、削除したときに残すとした分（keep）だけを認める。削除された後に、仲間を増やせない。
 */
export function resolve({ root, entries, removals }: Pick<Registry, "root" | "entries" | "removals">): { devices: Entry[]; removedBy: Map<string, string> } {
  const sorted = [...entries].sort(byOrder);
  const removed = new Map<string, Removal>();
  const isKnown = (entry: Entry): boolean => {
    if (idOf(entry) === root) return true;
    const adder = entries.find((e) => idOf(e) === entry.by);
    if (!adder || adder.n >= entry.n || !isKnown(adder)) return false;
    const removal = removed.get(entry.by);
    return !removal || removal.keep.includes(idOf(entry));
  };
  for (const entry of sorted) {
    const id = idOf(entry);
    if (removed.has(id) || !isKnown(entry)) continue;
    const removal = removals.find(({ by }) => by === id);
    for (const other of removal?.out ?? []) if (other !== id && !removed.has(other)) removed.set(other, removal!);
  }
  return {
    devices: sorted.filter((e) => isKnown(e) && !removed.has(idOf(e))),
    removedBy: new Map(sorted.filter((e) => isKnown(e) && removed.has(idOf(e))).map((e) => [idOf(e), removed.get(idOf(e))!.by])),
  };
}

export async function createRegistry(me: Me, name: string): Promise<Registry> {
  const root = idOf(me);
  const entry = { pub: me.pub, name, n: 0, by: root };
  return renewKey({ root, entries: [{ ...entry, sig: await sign(me, entryBody(root, entry)) }], removals: [], key: null, old: [], seen: {} }, me);
}

export async function addDevice(registry: Registry, me: Me, pub: string, name: string): Promise<Registry> {
  if (registry.entries.some((e) => e.pub === pub)) return registry; // 送れずに、もう一度押した。
  // 同じ機種が並んでも見分けられるように、番号を付ける。
  let unique = name.slice(0, 36);
  for (let i = 2; registry.entries.some((e) => e.name === unique); i++) unique = `${name.slice(0, 36)} ${i}`;
  const entry = { pub, name: unique, n: Math.max(...registry.entries.map(({ n }) => n)) + 1, by: idOf(me) };
  const next = { ...registry, entries: [...registry.entries, { ...entry, sig: await sign(me, entryBody(registry.root, entry)) }] };
  if (JSON.stringify(next).length > MAX_SIZE_TO_ADD) throw new DeviceError("登録できる端末の数の上限に達しました。すべての端末で登録を解除し、登録し直してください");
  return next;
}

/** 削除して、本人の鍵を新しくする。 */
export async function removeDevice(registry: Registry, me: Me, id: string): Promise<Registry> {
  const by = idOf(me);
  const outOf = (device: string) => registry.removals.find((r) => r.by === device)?.out ?? [];
  // 削除する端末が削除した分も引き継ぐ。引き継がないと、その分が戻ってしまう。
  const out = [...new Set([...outOf(by), id, ...outOf(id)])].filter((other) => other !== by).sort();
  const others = registry.removals.filter((r) => r.by !== by);
  const draft = { by, out, keep: registry.entries.map(idOf), sig: "" };
  const keep = resolve({ ...registry, removals: [...others, draft] }).devices.map(idOf);
  const removal = { by, out, keep };
  const removals = [...others, { ...removal, sig: await sign(me, removalBody(registry.root, removal)) }];
  const next = await renewKey({ ...registry, removals }, me);
  if (JSON.stringify(next).length > MAX_SIZE) throw new DeviceError("端末の記録が多すぎます。すべての端末で登録を解除し、登録し直してください");
  return next;
}

async function renewKey(registry: Registry, me: Me): Promise<Registry> {
  const key = { key: createPersonKey(), by: idOf(me), without: [...resolve(registry).removedBy.keys()].sort() };
  const signed = { ...key, sig: await sign(me, keyBody(registry.root, key)) };
  return { ...registry, key: signed, old: keepOld(signed, registry.old, [registry.key]) };
}

/** 新しくした鍵を、これまでの鍵に加える。期限は、人から届いた値でも延びない。 */
function keepOld(current: PersonKey | null, old: Registry["old"], replaced: (PersonKey | null)[], now = Date.now()): Registry["old"] {
  const all = new Map<string, number>();
  const limit = now + OLD_KEY_LIFE;
  for (const { key, until } of [...old, ...replaced.flatMap((k) => (k ? [{ key: k.key, until: limit }] : []))]) {
    if (key !== current?.key && until > now && !all.has(key)) all.set(key, Math.min(until, limit));
  }
  return [...all].map(([key, until]) => ({ key, until })).sort((a, b) => b.until - a.until).slice(0, MAX_OLD);
}

/** 届いた名簿を合わせる。署名の正しい記録だけを受け取る。me が残っていて、使える鍵がなければ、新しく作る。 */
export async function merge(mine: Registry, next: Registry, me: Me): Promise<Registry> {
  const { root } = mine;
  if (next.root !== root) return mine;
  const entries = [...mine.entries];
  const find = (id: string) => entries.find((e) => idOf(e) === id);
  for (const entry of [...next.entries].sort(byOrder)) {
    const adder = find(entry.by);
    if (!find(idOf(entry)) && adder && adder.n < entry.n && (await isSigned(adder, entryBody(root, entry), entry.sig))) entries.push(entry);
  }
  const removals = new Map(mine.removals.map((r) => [r.by, r]));
  for (const removal of next.removals) {
    const known = removals.get(removal.by);
    const isNewer = !known || removal.out.length > known.out.length || (removal.out.length === known.out.length && removal.sig > known.sig);
    if (isNewer && (await isSigned(find(removal.by), removalBody(root, removal), removal.sig))) removals.set(removal.by, removal);
  }
  const { devices, removedBy } = resolve({ root, entries, removals: [...removals.values()] });
  // 認めない端末の記録は残さない。削除された端末が、いくらでも増やせるため。
  const isKept = (id: string) => removedBy.has(id) || devices.some((e) => idOf(e) === id);
  const records = { root, entries: entries.filter((e) => isKept(idOf(e))), removals: [...removals.values()].filter((r) => isKept(r.by)) };

  // 自分も外したと偽る鍵を断るため、作った端末が without にないことも確かめる。
  const isUsable = (key: PersonKey | null) => key !== null && !key.without.includes(key.by) && [...removedBy.keys()].every((id) => key.without.includes(id));
  const given = next.key && devices.some((e) => idOf(e) === next.key!.by) && (await isSigned(find(next.key.by), keyBody(root, next.key), next.key.sig)) ? next.key : null;
  // 同時に 2 台が新しくしても、どの端末も同じほうを選ぶ。
  const [key = null] = [mine.key, given].filter(isUsable).sort((a, b) => (a!.key < b!.key ? -1 : 1));
  const old = keepOld(key, [...mine.old, ...(isUsable(given) ? next.old : [])], [mine.key, given]);

  const now = Date.now();
  const seen: Registry["seen"] = {};
  for (const id of records.entries.map(idOf)) seen[id] = Math.max(mine.seen[id] ?? 0, Math.min(next.seen[id] ?? 0, now));
  const merged = { ...records, key, old, seen };
  return !key && devices.some(({ pub }) => pub === me.pub) ? renewKey(merged, me) : merged;
}

/** 登録したときに、相手から受け取った名簿を確かめて使い始める。自分が入っていなければ undefined。 */
export async function adopt(next: Registry, me: Me): Promise<Registry | undefined> {
  const first = next.entries.find((e) => idOf(e) === next.root);
  if (!first || first.by !== next.root || !(await isSigned(first, entryBody(next.root, first), first.sig))) return undefined;
  const registry = await merge({ root: next.root, entries: [first], removals: [], key: null, old: [], seen: {} }, next, me);
  return registry.key && resolve(registry).devices.some(({ pub }) => pub === me.pub) ? registry : undefined;
}

// ---- 送る形 ----

/** 1 台だけが開ける形にする。削除された端末には、削除されたことが分かるだけの記録を送る。 */
export async function seal(registry: Registry, entry: Entry): Promise<Bytes> {
  const remover = resolve(registry).removedBy.get(idOf(entry));
  const removal = registry.removals.find(({ by }) => by === remover);
  const content: Registry = !removal ? registry : {
    root: registry.root,
    entries: registry.entries.filter((e) => [...removal.out, ...removal.keep].includes(idOf(e))),
    removals: [removal],
    key: null,
    old: [],
    seen: {},
  };
  const once = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
  const key = await sharedKey(once.privateKey, entry.pub);
  // 鍵は 1 回しか使わないので、初期値は 0 でよい。
  const box = await crypto.subtle.encrypt({ name: "AES-GCM", iv: new Uint8Array(12) }, key, utf8(JSON.stringify(content)));
  return new Uint8Array([...new Uint8Array(await crypto.subtle.exportKey("raw", once.publicKey)), ...new Uint8Array(box)]);
}

/** 自分に宛てたものでなければ undefined。 */
export async function open(box: Uint8Array, me: Me): Promise<Registry | undefined> {
  try {
    const jwk = await crypto.subtle.exportKey("jwk", await crypto.subtle.importKey("raw", new Uint8Array(box.subarray(0, 65)), ECDH, true, []));
    const key = await sharedKey(await load(me.pub, me.secret, ECDH, ["deriveBits"]), jwk.x! + jwk.y!);
    const text = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(12) }, key, new Uint8Array(box.subarray(65)));
    const content: unknown = JSON.parse(new TextDecoder().decode(text));
    return isRegistry(content) ? content : undefined;
  } catch {
    return undefined;
  }
}

async function sharedKey(secret: CryptoKey, pub: string): Promise<CryptoKey> {
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: await load(pub, undefined, ECDH, []) }, secret, 256);
  const base = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  const info = utf8("vein apps/devices 1");
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// ---- 形の検査 ----

const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const isId = (v: unknown) => typeof v === "string" && /^[\w-]{22}$/.test(v);
const isIds = (v: unknown) => Array.isArray(v) && v.length <= 100 && v.every(isId);
const isTime = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
export const isPub = (v: unknown): v is string => typeof v === "string" && /^[\w-]{86}$/.test(v);
export const isDeviceName = (v: unknown): v is string => isText(v, 40);

export function isRegistry(data: unknown): data is Registry {
  const d = data as Registry | null;
  return typeof d === "object" && d !== null && isId(d.root) &&
    isList(d.entries, (e) => isPub(e.pub) && isDeviceName(e.name) && isTime(e.n) && isId(e.by) && isText(e.sig, 100)) &&
    isList(d.removals, (r) => isId(r.by) && isIds(r.out) && isIds(r.keep) && isText(r.sig, 100)) &&
    (d.key === null || (isPersonKey(d.key?.key) && isId(d.key.by) && isIds(d.key.without) && isText(d.key.sig, 100))) &&
    isList(d.old, (o) => isPersonKey(o.key) && isTime(o.until)) &&
    typeof d.seen === "object" && d.seen !== null && Object.values(d.seen).every(isTime);
}

function isList<T>(list: T[], check: (item: T) => boolean): boolean {
  return Array.isArray(list) && list.length <= 100 && list.every((item) => typeof item === "object" && item !== null && check(item));
}
