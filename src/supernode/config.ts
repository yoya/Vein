// 公開用の設定。設計は docs/DESIGN.md の 10.1、書き方は docs/OPERATION.md。
// 間違った設定のまま動き出さないよう、少しでもおかしければ起動しない。

import { BlockList, isIP, isIPv4 } from "node:net";
import { normalizeRoomName } from "../protocol/room.ts";

export interface PublicConfig {
  /** ノードから見た、このスーパーノードの URL。招待に入る。 */
  url: string;
  /** ノードから見える IPv4 アドレス。 */
  publicIp: string;
  /** WebSocket を待ち受けるアドレス。undefined なら、すべて。 */
  host: string | undefined;
  port: number;
  /** STUN / TURN の、ノードから見た名前。 */
  turnName: string;
  /** STUN / TURN を待ち受けるアドレス。 */
  turnBind: string;
  turnPort: number;
  /** 証明書と秘密鍵のファイル。なければ、TLS は手前のプロキシに任せる。 */
  tls: { cert: string; key: string } | undefined;
  /** 接続を認めるプロキシ。伝えられた元の IP アドレスを信じる。 */
  proxies: BlockList | undefined;
  nodes: number;
  /** 中継の合計の上限。 */
  relayMbps: number;
  /** public room を使わせるか。 */
  publicRooms: boolean;
  /** public room の一覧を使わせるか。 */
  publicList: boolean;
  /** 閉鎖する public room の名前。 */
  closedRooms: string[];
  /** 一覧から外す public room の名前。 */
  hiddenRooms: string[];
  /** 接続を断る IP アドレス。 */
  deniedIps: BlockList;
  /** IP ごとの上限を当てはめない IP アドレス。 */
  unlimitedIps: BlockList;
}

export class ConfigError extends Error {}

/** 番号を書かなかったときのポート。443 は別の Web サーバーが使っていることが多いので避ける。 */
export const DEFAULT_PORT = 4848;

const KEYS = ["url", "publicIp", "host", "port", "turnName", "turnBind", "turnPort", "tls", "proxies", "nodes", "relayMbps", "publicRooms", "publicList", "closedRooms", "hiddenRooms", "deniedIps", "unlimitedIps"];

export function readConfig(text: string): PublicConfig {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`JSON として読めない: ${(error as Error).message}`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new ConfigError("設定は { … } の形にする");
  for (const key of Object.keys(data)) {
    if (!KEYS.includes(key)) throw new ConfigError(`知らない項目: ${key}`);
  }
  const string = (key: string): string | undefined => {
    const value = data[key];
    if (value === undefined) return undefined;
    if (typeof value !== "string" || value === "") throw new ConfigError(`${key} は文字列にする`);
    return value;
  };
  const integer = (key: string, initial: number, max: number): number => {
    const value = data[key] ?? initial;
    if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > max) {
      throw new ConfigError(`${key} は 1〜${max} の整数にする`);
    }
    return value as number;
  };

  const flag = (key: string): boolean => {
    const value = data[key] ?? false;
    if (typeof value !== "boolean") throw new ConfigError(`${key} は true か false にする`);
    return value;
  };
  const names = (key: string): string[] => {
    const value = data[key] ?? [];
    if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) throw new ConfigError(`${key} は ["ルーム名"] のような一覧にする`);
    return value.map((name) => {
      try {
        return normalizeRoomName(name);
      } catch {
        throw new ConfigError(`${key} に、ルーム名として使えないものがある`);
      }
    });
  };
  if (flag("publicList") && !flag("publicRooms")) throw new ConfigError("publicList を使うには、publicRooms も true にする");

  const address = string("url");
  const url = address !== undefined && URL.canParse(address) ? new URL(address) : undefined;
  if (url?.protocol !== "wss:" || url.username || url.password || url.search || url.hash) {
    throw new ConfigError("url は wss://vein.example.org/ のような形にする");
  }
  const publicIp = string("publicIp");
  if (publicIp === undefined || !isIPv4(publicIp) || /^(0|127|22[4-9]|2[3-5]\d)\./.test(publicIp)) {
    throw new ConfigError("publicIp は、ノードから見えるこのサーバーの IPv4 アドレスにする");
  }

  const { tls, proxies } = data;
  if ((tls === undefined) === (proxies === undefined)) {
    throw new ConfigError("tls（証明書）か proxies（手前のプロキシ）の、どちらか一方を指定する");
  }
  if (tls !== undefined) {
    const { cert, key, ...rest } = (tls ?? {}) as Record<string, unknown>;
    if (typeof cert !== "string" || typeof key !== "string" || Object.keys(rest).length > 0) {
      throw new ConfigError('tls は { "cert": "ファイル", "key": "ファイル" } の形にする');
    }
  }
  // TLS を自分で受けるとき、ポートをどこにも書かなければ既定の番号にする。:443 と書いてあれば従う（URL は :443 を省いてしまうので、元の文字で見る）。
  // プロキシ任せのときの url は、プロキシの URL なのでそのまま使う。
  if (tls !== undefined && data["port"] === undefined && url.port === "" && !/^wss:\/\/[^/]*:443(\/|$)/i.test(address!)) {
    url.port = String(DEFAULT_PORT);
  }
  for (const key of ["host", "turnBind"]) {
    if (data[key] !== undefined && !isIP(string(key)!)) throw new ConfigError(`${key} は IP アドレスにする`);
  }
  const turnBind = string("turnBind") ?? "0.0.0.0";
  if (!isIPv4(turnBind)) throw new ConfigError("turnBind は IPv4 アドレスにする");

  return {
    url: url.href,
    publicIp,
    // プロキシ任せのときは暗号化されていないので、既定では外から直接受け付けない。
    host: string("host") ?? (proxies === undefined ? undefined : "127.0.0.1"),
    port: integer("port", proxies === undefined ? Number(url.port || 443) : DEFAULT_PORT, 65535),
    turnName: string("turnName") ?? url.hostname,
    turnBind,
    turnPort: integer("turnPort", 3478, 65535),
    tls: tls as PublicConfig["tls"],
    proxies: proxies === undefined ? undefined : readIps("proxies", proxies),
    nodes: integer("nodes", 300, 10_000),
    relayMbps: integer("relayMbps", 200, 10_000),
    publicRooms: flag("publicRooms"),
    publicList: flag("publicList"),
    closedRooms: names("closedRooms"),
    hiddenRooms: names("hiddenRooms"),
    deniedIps: readIps("deniedIps", data["deniedIps"] ?? []),
    unlimitedIps: readIps("unlimitedIps", data["unlimitedIps"] ?? []),
  };
}

function readIps(key: "proxies" | "deniedIps" | "unlimitedIps", value: unknown): BlockList {
  const wrong = () => new ConfigError(key + ' は ["127.0.0.1", "10.0.0.0/24"] のような、IP アドレスの一覧にする');
  if (!Array.isArray(value) || (key === "proxies" && value.length === 0)) throw wrong();
  const list = new BlockList();
  for (const item of value) {
    const [ip, bits, ...rest] = String(item).split("/");
    const version = isIP(ip!);
    const max = version === 6 ? 128 : 32;
    if (version === 0 || rest.length > 0) throw wrong();
    if (bits === undefined) list.addAddress(ip!, `ipv${version as 4 | 6}`);
    // /0 は「誰でも元の IP アドレスを名乗れる」か「全員を断る」「誰にも上限がない」ことになるので、認めない。
    else if (/^\d{1,3}$/.test(bits) && Number(bits) >= 1 && Number(bits) <= max) {
      list.addSubnet(ip!, Number(bits), `ipv${version as 4 | 6}`);
    } else throw wrong();
  }
  return list;
}

/** 家庭内などでしか使えないアドレスか。手元の試験には使えるが、公開には使えない。 */
export function isPrivateIp(ip: string): boolean {
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip);
}
