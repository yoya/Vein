// 相手のノードに送る、接続の準備のメッセージ。署名してから、スーパーノードに運んでもらう。

/**
 * n は接続番号。offer を出す側が、やり直すたびに増やす。
 * extra は、スーパーノードの割り当てではなく、自分の都合で繋ぎたいという印。
 */
export type Signal =
  | { n: number; kind: "offer"; sdp: string; extra?: boolean }
  /** offer は、応えた offer のハッシュ。別の offer への使い回しを防ぐ。 */
  | { n: number; kind: "answer"; sdp: string; offer: string }
  | { n: number; kind: "candidate"; candidate: string; mid: string | null; line: number | null }
  /** offer を出す側に、接続のやり直しを頼む。n は、最後に受け取った offer の番号。 */
  | { n: number; kind: "retry"; extra?: boolean };

/** 形式が正しくなければ null。 */
export function parseSignal(body: string): Signal | null {
  let s: Record<string, unknown>;
  try {
    s = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof s !== "object" || s === null || !Number.isSafeInteger(s.n) || (s.n as number) < 0) return null;
  const valid =
    s.kind === "retry" ||
    (s.kind === "offer" && typeof s.sdp === "string") ||
    (s.kind === "answer" && typeof s.sdp === "string" && typeof s.offer === "string") ||
    (s.kind === "candidate" &&
      typeof s.candidate === "string" &&
      (s.mid === null || typeof s.mid === "string") &&
      (s.line === null || Number.isInteger(s.line)));
  return valid ? (s as Signal) : null;
}
