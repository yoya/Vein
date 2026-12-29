import type { ErrorReason } from "./messages.ts";

export type ErrorCode =
  | "invalid-invite"
  | "unsupported-version"
  | "invalid-room-name"
  /** スーパーノードに繋がらない。 */
  | "unreachable"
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
