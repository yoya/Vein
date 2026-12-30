import type { ErrorReason } from "./messages.ts";

export type ErrorCode =
  | "invalid-invite"
  | "unsupported-version"
  | "invalid-room-name"
  /** スーパーノードに繋がらない。 */
  | "unreachable"
  /** 1 通に収まらない大きさ。 */
  | "too-large"
  /** 使えない種類名か、中身。 */
  | "invalid-data"
  /** 宛先が、ルームの参加者ではない。 */
  | "not-member"
  /** 届いたことを確かめる前に、宛先が去った。 */
  | "member-left"
  /** ファイルを集め終える前に、残りを持つ人がいなくなった。 */
  | "file-lost"
  /** 送った人が、ファイルを消した。 */
  | "file-removed"
  /** 送信待ちが多すぎる。 */
  | "busy"
  /** 利用者かブラウザが、マイクの使用を断った。 */
  | "mic-denied"
  /** マイクがないか、ほかのアプリが使っているか、安全でないページ。 */
  | "mic-unavailable"
  /** 自分がルームを離れた後。 */
  | "left"
  /** この版では、まだ使えない。 */
  | "not-supported"
  /** public room の作成者ではない。 */
  | "not-owner"
  /** スーパーノードに断られた。 */
  | ErrorReason;

/** アプリが code で見分けられるエラー。 */
export class VeinError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "VeinError";
    this.code = code;
  }
}
