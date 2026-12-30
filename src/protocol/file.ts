// ファイルの目録と、断片を分けて送る形。設計は docs/DESIGN.md の 6.3。

import { frame, fromBase64Url, toBase64Url } from "./bytes.ts";
import type { Bytes } from "./bytes.ts";
import { isDisplayName } from "./room.ts";

export const CHUNK_SIZE = 256 * 1024;
export const MAX_FILE_SIZE = 20 * 1024 * 1024;
export const MAX_CHUNKS = MAX_FILE_SIZE / CHUNK_SIZE;
export const MAX_FILE_NAME = 200;
/** プレビューの上限。いちばん長い目録に入れても、1 通（16 KB）に収まる。 */
export const MAX_PREVIEW = 7000;
const FILE_ID_SIZE = 16;
const HEADER_SIZE = FILE_ID_SIZE + 2 + 4;
/** 1 回に送る中身。頭と合わせて 16 KB にする。 */
export const PIECE_SIZE = 16 * 1024 - HEADER_SIZE;

export interface Manifest {
  name: string;
  mime: string;
  size: number;
  /** 断片ごとの SHA-256。 */
  chunks: string[];
  /** 乱数。目録を受け取っていない人が、中身の見当を付けて持ち主を探れないようにする。 */
  salt: string;
  /** 画像の小さなプレビュー（JPEG）。中身を受け取る前に見せる。 */
  preview?: string;
}

export function isMime(mime: string): boolean {
  return mime.length <= 100 && /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(mime);
}

/** 正しくなければ null。 */
export function readManifest(data: unknown): Manifest | null {
  if (typeof data !== "object" || data === null) return null;
  const { name, mime, size, chunks, salt, preview } = data as Record<string, unknown>;
  if (typeof name !== "string" || !isDisplayName(name, MAX_FILE_NAME)) return null;
  if (typeof mime !== "string" || !isMime(mime)) return null;
  if (!Number.isInteger(size) || (size as number) < 1 || (size as number) > MAX_FILE_SIZE) return null;
  if (!Array.isArray(chunks) || chunks.length !== Math.ceil((size as number) / CHUNK_SIZE)) return null;
  if (!chunks.every((c) => isBytes(c, 32)) || !isBytes(salt, 16)) return null;
  if (preview !== undefined && !isPreview(preview)) return null;
  return { name, mime, size: size as number, chunks, salt: salt as string, ...(preview !== undefined && { preview }) };
}

function isPreview(value: unknown): value is string {
  if (typeof value !== "string" || value.length > Math.ceil((MAX_PREVIEW * 4) / 3)) return false;
  const bytes = fromBase64Url(value);
  return bytes?.[0] === 0xff && bytes[1] === 0xd8; // JPEG の始まり
}

export function chunkSize(size: number, chunk: number): number {
  return Math.min(CHUNK_SIZE, size - chunk * CHUNK_SIZE);
}

/** 目録の本文から決まる番号。目録を受け取った人だけが知り、断片を頼むときに示す。 */
export async function fileId(body: Bytes): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", frame("vein/1 file", body));
  return toBase64Url(new Uint8Array(hash, 0, FILE_ID_SIZE));
}

export function isFileId(value: unknown): value is string {
  return isBytes(value, FILE_ID_SIZE);
}

export async function hashChunk(chunk: Bytes): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", chunk)));
}

export interface Piece {
  file: string;
  chunk: number;
  /** 断片の中の位置。 */
  offset: number;
  data: Bytes;
}

export function formatPiece({ file, chunk, offset, data }: Piece): Bytes {
  const bytes = new Uint8Array(HEADER_SIZE + data.length);
  const view = new DataView(bytes.buffer);
  bytes.set(fromBase64Url(file)!);
  view.setUint16(FILE_ID_SIZE, chunk);
  view.setUint32(FILE_ID_SIZE + 2, offset);
  bytes.set(data, HEADER_SIZE);
  return bytes;
}

export function readPiece(bytes: Bytes): Piece | null {
  if (bytes.length <= HEADER_SIZE || bytes.length > HEADER_SIZE + PIECE_SIZE) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return {
    file: toBase64Url(bytes.subarray(0, FILE_ID_SIZE)),
    chunk: view.getUint16(FILE_ID_SIZE),
    offset: view.getUint32(FILE_ID_SIZE + 2),
    data: bytes.subarray(HEADER_SIZE),
  };
}

function isBytes(value: unknown, size: number): boolean {
  return typeof value === "string" && value.length <= 2 * size && fromBase64Url(value)?.length === size;
}
