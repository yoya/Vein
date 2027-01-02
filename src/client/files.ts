// ファイルの断片を、持っている隣から集め、集めた分を配る。設計は docs/DESIGN.md の 6.3。
// 配送と同じく WebRTC には触れない。

import type { Bytes } from "../protocol/bytes.ts";
import { VeinError } from "../protocol/errors.ts";
import { CHUNK_SIZE, PIECE_SIZE, chunkSize, formatPiece, hashChunk, readPiece } from "../protocol/file.ts";
import type { Manifest } from "../protocol/file.ts";
import { formatControl } from "./control.ts";
import type { FileControl } from "./control.ts";

const SECOND = 1000;
const KEEP_BYTES = 100 * 1024 * 1024;
const MAX_ACTIVE = 3;
/** 1 人の隣に、同時に頼む断片の数。 */
const MAX_WANTS = 2;
/** 頼まれたままにしておく数。行き違いがあっても、正しい相手ならこれを超えない。 */
const MAX_QUEUE = 8;
/** 頼んだ相手から、これだけ何も届かなければ、しばらく頼まない。 */
const SILENCE = 10 * SECOND;
/** 少しずつ送って引き延ばす相手を待つ限度。 */
const CHUNK_TIME = 60 * SECOND;
const PAUSE = 30 * SECOND;
const SEEK_INTERVAL = 5 * SECOND;
/** 進まないまま、あきらめるまでの時間。持っている人がいないと分かれば、早くあきらめる。 */
const GIVE_UP = 60 * SECOND;
const GIVE_UP_LOST = 5 * SECOND;
/** 隣の誰かも集めているなら、もうすぐそこから届く。全員が送信者に繋ぎに行かないように、長めに待つ。 */
const WAIT_FOR_NEIGHBORS = 20 * SECOND;

export interface FileLink {
  /** 送れなければ false。bulk は、空きができたら flush を呼ぶ。 */
  send(channel: "ctl" | "bulk", data: string | Bytes): boolean;
}

export interface FilesOptions {
  isMember(nodeId: string): boolean;
  /** 隣ではない参加者がいるか。 */
  hasOthers?(): boolean;
  /** 隣に持っている人がいない。送信者か、いなければ誰かと、直接繋いでほしい。 */
  onStuck?(sender: string): void;
  /** 隣が、誤った断片を送ってきた。 */
  onViolation(neighbor: string): void;
  now?: () => number;
  random?: () => number;
  keepBytes?: number;
}

interface Download {
  sender: string;
  manifest: Manifest;
  missing: Set<number>;
  /** 頼んである断片。 */
  requested: Set<number>;
  active: boolean;
  /** 最後に進んだ時刻。 */
  movedAt: number;
  soughtAt: number;
  onProgress: ((ratio: number) => void) | undefined;
  promise: Promise<Bytes[]>;
  resolve(chunks: Bytes[]): void;
  reject(error: Error): void;
}

interface Entry {
  chunks: (Bytes | undefined)[];
  /** 自分が送ったファイルの元。chunks を捨てた後は、ここから読んで配る。 */
  source: Blob | undefined;
  bytes: number;
  /** このファイルを集めているか持っている隣と、その人が持つ断片。 */
  partners: Map<string, Set<number>>;
  /** 自分が送ったファイルで、相手がどこまで受け取ったか。 */
  onReceived: ((nodeId: string, ratio: number) => void) | undefined;
  download: Download | undefined;
  /** この人からだけ受け取り、ほかの人には配らない。 */
  only: string | undefined;
}

interface Receiving {
  file: string;
  chunk: number;
  buffer: Bytes;
  filled: number;
  startedAt: number;
}

interface Neighbor {
  link: FileLink;
  /** data は、元のファイルから読み終わるまで undefined。 */
  sending: { file: string; chunk: number; data: Bytes | undefined; offset: number }[];
  receiving: Receiving[];
  heardAt: number;
  pausedUntil: number;
}

export class Files {
  readonly #options: FilesOptions;
  readonly #now: () => number;
  readonly #random: () => number;
  readonly #keepBytes: number;
  readonly #files = new Map<string, Entry>();
  readonly #neighbors = new Map<string, Neighbor>();
  #bytes = 0;

  constructor(options: FilesOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#random = options.random ?? Math.random;
    this.#keepBytes = options.keepBytes ?? KEEP_BYTES;
  }

  // ---- 隣 ----

  linkOpened(nodeId: string, link: FileLink): void {
    this.linkLost(nodeId);
    this.#neighbors.set(nodeId, { link, sending: [], receiving: [], heardAt: 0, pausedUntil: 0 });
    for (const [file, entry] of this.#files) if (entry.download?.active) this.#tell(nodeId, "seek", file, entry);
  }

  linkLost(nodeId: string): void {
    const neighbor = this.#neighbors.get(nodeId);
    if (!neighbor) return;
    this.#neighbors.delete(nodeId);
    for (const entry of this.#files.values()) entry.partners.delete(nodeId);
    this.#cancel(neighbor);
    this.#requestAll();
  }

  // ---- アプリから ----

  /** 自分のファイルを配れるようにする。source があれば、持ちすぎて chunks を捨てた後も配り続ける。 */
  share(file: string, chunks: Bytes[], onReceived?: (nodeId: string, ratio: number) => void, source?: Blob): void {
    const bytes = chunks.reduce((n, c) => n + c.length, 0);
    this.#files.set(file, { chunks, source, bytes, partners: new Map(), onReceived, download: undefined, only: undefined });
    this.#bytes += bytes;
    this.#evict(file);
  }

  /** 全部の断片を集める。onlySender なら、送信者からだけ受け取り、自分は持たない。 */
  fetch(
    file: string, manifest: Manifest, sender: string, onProgress?: (ratio: number) => void, onlySender = false,
  ): Promise<Bytes[]> {
    const known = this.#files.get(file);
    if (known) return known.download?.promise ?? Promise.all(known.chunks.map((chunk, i) => chunk ?? readChunk(known.source!, i)));
    const { promise, resolve, reject } = Promise.withResolvers<Bytes[]>();
    const download: Download = {
      sender,
      manifest,
      missing: new Set(manifest.chunks.keys()),
      requested: new Set(),
      active: false,
      movedAt: 0,
      soughtAt: 0,
      onProgress,
      promise,
      resolve,
      reject,
    };
    const chunks = manifest.chunks.map(() => undefined);
    const only = onlySender ? sender : undefined;
    this.#files.set(file, { chunks, source: undefined, bytes: 0, partners: new Map(), onReceived: undefined, download, only });
    this.#activate();
    return promise;
  }

  /** 送った人が消した。集めるのをやめ、配らない。 */
  remove(file: string): void {
    const entry = this.#files.get(file);
    if (entry?.download) this.#fail(file, entry.download, new VeinError("file-removed", "送った人がファイルを消した"));
    else if (entry) this.#drop(file);
  }

  stop(): void {
    for (const { download } of this.#files.values()) download?.reject(new VeinError("left", "ルームを離れた"));
    this.#files.clear();
    this.#neighbors.clear();
  }

  /** 0.5 秒ごとに呼ぶ。 */
  tick(): void {
    const now = this.#now();
    for (const [nodeId, neighbor] of this.#neighbors) {
      this.flush(nodeId);
      const silent = neighbor.receiving.length > 0 && neighbor.heardAt + SILENCE <= now;
      if (silent || neighbor.receiving.some((r) => r.startedAt + CHUNK_TIME <= now)) {
        this.#cancel(neighbor);
        neighbor.pausedUntil = now + PAUSE;
      }
    }
    for (const [file, entry] of [...this.#files]) {
      const { download } = entry;
      if (!download?.active) continue;
      const partners = [...entry.partners.values()];
      const available = [...download.missing].every((c) => partners.some((p) => p.has(c)));
      const gone = !available && !this.#options.isMember(download.sender);
      let patience = GIVE_UP;
      if (gone && entry.only !== undefined) patience = 0; // ほかの人からは受け取らない。
      else if (gone && !this.#options.hasOthers?.()) patience = GIVE_UP_LOST;
      if (download.movedAt + patience <= now) {
        this.#fail(file, download);
      } else if (download.movedAt + SEEK_INTERVAL <= now && download.soughtAt + SEEK_INTERVAL <= now) {
        this.#seek(file, entry);
        const wait = partners.length > 0 ? WAIT_FOR_NEIGHBORS : SEEK_INTERVAL;
        if (!available && download.movedAt + wait <= now) this.#options.onStuck?.(download.sender);
      }
    }
    this.#requestAll();
  }

  // ---- 隣から ----

  receive(from: string, control: FileControl): void {
    const neighbor = this.#neighbors.get(from);
    const entry = this.#files.get(control.file);
    if (!neighbor) return;
    if (control.type === "want") {
      const { file, chunk } = control;
      const refuse = () => neighbor.link.send("ctl", formatControl({ type: "none", file, chunk }));
      const data = entry && entry.only === undefined ? entry.chunks[chunk] : undefined;
      const source = chunk < (entry?.chunks.length ?? 0) ? entry!.source : undefined;
      if ((!data && !source) || neighbor.sending.length >= MAX_QUEUE) return void refuse();
      const sending: Neighbor["sending"][number] = { file, chunk, data, offset: 0 };
      neighbor.sending.push(sending);
      if (data) return this.flush(from);
      readChunk(source!, chunk).then(
        (read) => {
          sending.data = read;
          if (this.#neighbors.get(from) === neighbor) this.flush(from);
        },
        () => {
          // 元のファイルが、消されたか、書き換えられた。
          neighbor.sending.splice(neighbor.sending.indexOf(sending), 1);
          if (this.#neighbors.get(from) !== neighbor) return;
          refuse();
          this.flush(from);
        },
      );
      return;
    }
    if (!entry || (entry.only ?? from) !== from) return;
    if (control.type === "none") {
      entry.partners.get(from)?.delete(control.chunk);
      const index = neighbor.receiving.findIndex((r) => r.file === control.file && r.chunk === control.chunk);
      if (index >= 0) {
        neighbor.receiving.splice(index, 1);
        entry.download?.requested.delete(control.chunk);
      }
      this.#requestAll();
      return;
    }
    const held = entry.partners.get(from) ?? new Set();
    entry.partners.set(from, held);
    const before = held.size;
    for (const chunk of control.chunks) if (chunk < entry.chunks.length) held.add(chunk);
    if (held.size > before) entry.onReceived?.(from, held.size / entry.chunks.length);
    if (control.type === "seek") this.#tell(from, "holds", control.file, entry);
    this.#request(from);
  }

  async receivePiece(from: string, bytes: Bytes): Promise<void> {
    const neighbor = this.#neighbors.get(from);
    if (!neighbor) return;
    const piece = readPiece(bytes);
    if (!piece) return this.#options.onViolation(from);
    const index = neighbor.receiving.findIndex((r) => r.file === piece.file && r.chunk === piece.chunk);
    const receiving = neighbor.receiving[index];
    if (!receiving) return; // 待つのをやめた後に届いた。
    const { buffer } = receiving;
    if (
      piece.offset !== receiving.filled ||
      piece.data.length !== Math.min(PIECE_SIZE, buffer.length - receiving.filled)
    ) {
      // やめてからもう一度頼んだときは、前の続きが届くことがある。
      if (receiving.filled > 0) this.#options.onViolation(from);
      return;
    }
    buffer.set(piece.data, piece.offset);
    receiving.filled += piece.data.length;
    neighbor.heardAt = this.#now();
    if (receiving.filled < buffer.length) return;

    neighbor.receiving.splice(index, 1);
    this.#request(from); // ハッシュを確かめる間に、次を頼んでおく。
    const entry = this.#files.get(piece.file);
    const download = entry?.download;
    if (!entry || !download) return;
    const matches = (await hashChunk(buffer)) === download.manifest.chunks[piece.chunk];
    if (entry.download !== download || !download.missing.has(piece.chunk)) return;
    download.requested.delete(piece.chunk);
    if (!matches) {
      entry.partners.get(from)?.delete(piece.chunk);
      this.#options.onViolation(from);
      return this.#requestAll();
    }
    download.missing.delete(piece.chunk);
    download.movedAt = this.#now();
    entry.chunks[piece.chunk] = buffer;
    entry.bytes += buffer.length;
    this.#bytes += buffer.length;
    this.#evict(piece.file);
    const news = formatControl({ type: "holds", file: piece.file, chunks: [piece.chunk] });
    for (const nodeId of entry.partners.keys()) this.#neighbors.get(nodeId)?.link.send("ctl", news);
    download.onProgress?.(1 - download.missing.size / entry.chunks.length);
    if (download.missing.size === 0) {
      entry.download = undefined;
      download.resolve(entry.chunks as Bytes[]);
      if (entry.only !== undefined) this.#drop(piece.file);
      this.#activate();
    }
  }

  /** 頼まれている断片を、送れるだけ送る。 */
  flush(nodeId: string): void {
    const neighbor = this.#neighbors.get(nodeId);
    for (let next = neighbor?.sending[0]; neighbor && next; next = neighbor.sending[0]) {
      const { file, chunk, offset, data } = next;
      if (!data) return; // 読み終わったら、また呼ばれる。
      const part = data.subarray(offset, offset + PIECE_SIZE);
      if (!neighbor.link.send("bulk", formatPiece({ file, chunk, offset, data: part }))) return;
      next.offset += part.length;
      if (next.offset === data.length) neighbor.sending.shift();
    }
  }

  // ---- 集める ----

  /** 同時に集める数を抑え、残りは順番を待たせる。 */
  #activate(): void {
    const entries = [...this.#files].filter(([, e]) => e.download);
    let free = MAX_ACTIVE - entries.filter(([, e]) => e.download!.active).length;
    for (const [file, entry] of entries) {
      if (free <= 0) return;
      if (entry.download!.active) continue;
      entry.download!.active = true;
      entry.download!.movedAt = this.#now();
      this.#seek(file, entry);
      free--;
    }
  }

  #seek(file: string, entry: Entry): void {
    entry.download!.soughtAt = this.#now();
    const { only } = entry;
    // ほかの隣から届くことはないので、待たずに送信者と繋ぐ。
    if (only !== undefined && !this.#neighbors.has(only) && this.#options.isMember(only)) this.#options.onStuck?.(only);
    for (const nodeId of this.#neighbors.keys()) this.#tell(nodeId, "seek", file, entry);
  }

  #tell(nodeId: string, type: "seek" | "holds", file: string, entry: Entry): void {
    if ((entry.only ?? nodeId) !== nodeId) return;
    const chunks = [...entry.chunks.keys()].filter((c) => entry.chunks[c] || entry.source);
    this.#neighbors.get(nodeId)?.link.send("ctl", formatControl({ type, file, chunks }));
  }

  #requestAll(): void {
    for (const nodeId of this.#neighbors.keys()) this.#request(nodeId);
  }

  #request(nodeId: string): void {
    const neighbor = this.#neighbors.get(nodeId);
    const now = this.#now();
    if (!neighbor || neighbor.pausedUntil > now) return;
    for (const [file, entry] of this.#files) {
      const { download } = entry;
      const held = entry.partners.get(nodeId);
      if (!download?.active || !held) continue;
      while (neighbor.receiving.length < MAX_WANTS) {
        // 全員が同じ順に集めると、互いに分け合えず、送信者だけに頼ることになる。
        const wanted = [...held].filter((c) => download.missing.has(c) && !download.requested.has(c));
        const chunk = wanted[Math.floor(this.#random() * wanted.length)];
        if (chunk === undefined) break;
        if (!neighbor.link.send("ctl", formatControl({ type: "want", file, chunk }))) return;
        if (neighbor.receiving.length === 0) neighbor.heardAt = now;
        download.requested.add(chunk);
        const buffer = new Uint8Array(chunkSize(download.manifest.size, chunk));
        neighbor.receiving.push({ file, chunk, buffer, filled: 0, startedAt: now });
      }
    }
  }

  #cancel(neighbor: Neighbor): void {
    for (const { file, chunk } of neighbor.receiving.splice(0)) {
      this.#files.get(file)?.download?.requested.delete(chunk);
    }
  }

  #fail(file: string, download: Download, error = new VeinError("file-lost", "ファイルの残りを持っている人がいない")): void {
    for (const neighbor of this.#neighbors.values()) {
      neighbor.receiving = neighbor.receiving.filter((r) => r.file !== file);
    }
    this.#drop(file);
    download.reject(error);
    this.#activate();
  }

  /** 持ちすぎたら、古いものから捨てる。自分が送ったものは、元のファイルから読んで配り続ける。集めている途中のものは残す。 */
  #evict(keep: string): void {
    for (const [file, entry] of this.#files) {
      if (this.#bytes <= this.#keepBytes) return;
      if (file === keep || entry.download) continue;
      if (!entry.source) this.#drop(file);
      else {
        this.#bytes -= entry.bytes;
        entry.bytes = 0;
        entry.chunks = entry.chunks.map(() => undefined);
      }
    }
  }

  #drop(file: string): void {
    this.#bytes -= this.#files.get(file)!.bytes;
    this.#files.delete(file);
  }
}

async function readChunk(source: Blob, chunk: number): Promise<Bytes> {
  return new Uint8Array(await source.slice(chunk * CHUNK_SIZE, (chunk + 1) * CHUNK_SIZE).arrayBuffer());
}
