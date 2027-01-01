// 接続してきた相手の IP アドレス。上限を、相手ごとに数えるために使う。

import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import type { BlockList } from "node:net";

/**
 * プロキシを使うときは、プロキシが X-Forwarded-For で伝えた元のアドレス。
 * プロキシ以外からの接続と、元のアドレスが分からない接続は null。
 */
export function clientIp(request: IncomingMessage, proxies: BlockList | undefined): string | null {
  const from = plain(request.socket.remoteAddress ?? "");
  if (!proxies) return from;
  const trusted = (ip: string) => proxies.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
  if (!isIP(from) || !trusted(from)) return null;
  // 左の方は、接続してきた人が自由に書ける。右から見て、最初の「プロキシでないもの」を使う。
  const forwarded = [request.headers["x-forwarded-for"] ?? ""].flat().join(",").split(",").reverse();
  for (const item of forwarded) {
    const ip = plain(item.trim());
    if (!isIP(ip)) return null;
    if (!trusted(ip)) return ip;
  }
  return null;
}

/** 1 人が使える範囲を 1 つにまとめる。IPv6 では、1 つの回線に /64 が丸ごと割り当てられる。 */
export function limitKey(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const [head, tail] = ip.split("%")[0]!.split("::") as [string, string?];
  const left = head === "" ? [] : head.split(":");
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array<string>(Math.max(0, zeros)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

/** 記録に残す形。人を特定しにくいよう、末尾を隠す。 */
export function maskIp(ip: string): string {
  return isIP(ip) === 6 ? `${limitKey(ip).split(":").slice(0, 3).join(":")}::x` : ip.replace(/\d+$/, "x");
}

/** IPv6 の形で書かれた IPv4 を、IPv4 に戻す。 */
function plain(ip: string): string {
  return /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1] ?? ip;
}
