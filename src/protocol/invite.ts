// 招待情報。設計は docs/DESIGN.md の 2.4。

import { fromBase64Url, toBase64Url, utf8 } from "./bytes.ts";
import type { Bytes } from "./bytes.ts";
import { VeinError } from "./errors.ts";
import { ROOM_KEY_SIZE, normalizeRoomName } from "./room.ts";

const VERSION = 1;
const MAX_LENGTH = 2048;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type Invite =
  | { kind: "private"; supernode: string; roomKey: Bytes }
  | { kind: "public"; supernode: string; roomName: string };

/** どのアプリの URL の後ろにも付けられる `#vein=…` を作る。 */
export function formatInvite(invite: Invite): string {
  const supernode = normalizeSupernode(invite.supernode);
  if (supernode === null) throw new VeinError("invalid-invite", "スーパーノードの URL が正しくない");
  let room: { k: string } | { r: string };
  if (invite.kind === "private") {
    if (invite.roomKey.length !== ROOM_KEY_SIZE) {
      throw new VeinError("invalid-invite", "ルーム鍵の長さが正しくない");
    }
    room = { k: toBase64Url(invite.roomKey) };
  } else {
    room = { r: normalizeRoomName(invite.roomName) };
  }
  const code = toBase64Url(utf8(JSON.stringify({ v: VERSION, s: supernode, ...room })));
  if (code.length > MAX_LENGTH) throw new VeinError("invalid-invite", "招待情報が長すぎる");
  return `#vein=${code}`;
}

/** 招待 URL の全体か、`#vein=…` の部分を読む。 */
export function parseInvite(text: string): Invite {
  const code = /#(?:[^#]*&)?vein=([^&#\s]*)/.exec(text)?.[1];
  // エラーには中身を含めない。鍵が記録に残るのを防ぐため。
  const invalid = () => new VeinError("invalid-invite", "招待情報を読み取れない");
  if (!code || code.length > MAX_LENGTH) throw invalid();
  const bytes = fromBase64Url(code);
  if (!bytes) throw invalid();
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw invalid();
  }
  if (typeof data !== "object" || data === null) throw invalid();
  const { v, s, k, r } = data as Record<string, unknown>;
  if (typeof v === "number" && v > VERSION) {
    throw new VeinError("unsupported-version", "この招待には、新しい版の Vein が必要");
  }
  if (v !== VERSION || typeof s !== "string") throw invalid();
  const supernode = normalizeSupernode(s);
  if (supernode === null) throw invalid();

  if (typeof k === "string" && r === undefined) {
    const roomKey = fromBase64Url(k);
    if (roomKey?.length !== ROOM_KEY_SIZE) throw invalid();
    return { kind: "private", supernode, roomKey };
  }
  if (typeof r === "string" && k === undefined) {
    return { kind: "public", supernode, roomName: normalizeRoomName(r) };
  }
  throw invalid();
}

/** 認めるのは wss と、手元の試験用の ws だけ。使えない URL なら null。 */
function normalizeSupernode(text: string): string | null {
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  const secure = url.protocol === "wss:" || (url.protocol === "ws:" && LOCAL_HOSTS.has(url.hostname));
  // 接続先を示すときに紛らわしいもの（利用者名など）は認めない。
  if (!secure || url.username || url.password || url.search || url.hash) return null;
  return url.href;
}
