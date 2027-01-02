// 3D の中に置くミュージックボックス。近くにいる人だけに、置いた所から聞こえる。設計は docs/DESIGN.md の 7.10。
// 曲と時刻のそろえ方は、ルームの BGM と同じ部品を使う。

import type { JoinOptions, Room } from "../../src/client/index.ts";
import { hushBgm, isGiver } from "../common/music.ts";
import { Player, sources, updatePlayers } from "../common/player.ts";
import type { Source } from "../common/player.ts";
import { isPlaylist, mergePlaylists, nowPlaying } from "../common/playlist.ts";
import type { Now, Playlist } from "../common/playlist.ts";
import { multiply, place } from "./matrix.ts";
import type { Parts, Shape } from "./draw.ts";
import type { Matrix, Vec } from "./matrix.ts";
import { RADIUS } from "./land.ts";
import { SIGN_SIZE, lettersWidth } from "./sign.ts";
import { BISCUIT, BLACK, CERULEAN, LEAF, LEMON, MILK, OCHRE, ORANGE, PINK, SAP, UMBER, VERMILION, WISTERIA, mix } from "./palette.ts";

const BOX = "org.example.world.box";
/** 置ける数。 */
export const MAX_BOXES = 4;
/** 受け取る数。同時に置かれたときと、片付けたものの分だけ多い。 */
const MAX_KEPT = 20;
/** この距離までは、小さくせずに聞こえる。 */
export const BOX_FULL = 2.625;
/** この距離まで近づくと、曲を選べる。キャラ（頭の幅 1.15 m）の 3 人分。 */
const BOX_REACH = 3.5;
/** 半分の大きさで聞こえる距離。 */
const BOX_HALF = 5.4375;
/** 距離に比例して小さくし、ここで聞こえなくなる。 */
export const BOX_HEARING = BOX_HALF * 2 - BOX_FULL;
/** 聞こえる所に着いたときに待たせないよう、この距離から曲を受け取り始める。 */
const BOX_READY = 20;
/** 人の中心が、箱の中心に近づける距離。 */
const LEAST = 1;
const MAX_Y = 30;

export interface Box {
  id: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** 置いた人の nodeId。この人がルームにいる間だけ出す。前の版では付かないので、なければいつも出す。 */
  by?: string;
  /** 片付けた。遅れて届いた古い知らせから、戻ってこないようにする。 */
  gone?: true;
  list: Playlist;
}

export function isBox(data: unknown): data is Box {
  const { id, x, y, z, yaw, by, gone, list } = (data ?? {}) as Partial<Box>;
  return typeof id === "string" && /^[\w-]{1,40}$/.test(id) && [x, y, z, yaw].every(Number.isFinite) &&
    Math.hypot(x!, z!) <= RADIUS + 1 && y! >= 0 && y! <= MAX_Y && (by === undefined || (typeof by === "string" && /^[\w-]{1,64}$/.test(by))) &&
    (gone === undefined || gone === true) && isPlaylist(list);
}

/** 届く順番によらず、全員が同じ箱になる。場所と置いた人は変えられず、片付けたら戻らない。 */
export function mergeBoxes(a: Box, b: Box): Box {
  const key = ({ x, y, z, yaw, by = "" }: Box) => JSON.stringify([by, x, y, z, yaw]);
  const { id, x, y, z, yaw, by } = key(a) >= key(b) ? a : b;
  const fixed = { id, x, y, z, yaw, ...(by !== undefined && { by }) };
  if (a.gone || b.gone) return { ...fixed, gone: true, list: { songs: [], gone: [] } };
  return { ...fixed, list: mergePlaylists(a.list, b.list) };
}

export const boxTypes: NonNullable<JoinOptions["types"]> = { [BOX]: { version: 1, check: isBox } };

type Placed = Box & Source;

export class Boxes {
  readonly player: Player;
  /** 聞こえる所で鳴っているか。 */
  audible = false;
  /** 出ているもの。毎コマ使うので、変わったときにだけ作り直す。 */
  placed: Placed[] = [];
  /** 操作できる所にあるもの。 */
  atHand: Placed | undefined;
  #heard: Placed | undefined;
  readonly #room: Room;
  readonly #all = new Map<string, Placed>();

  constructor(room: Room) {
    this.#room = room;
    this.player = new Player(room, true, "まだ曲がありません。曲を追加すると、近くにいる人に聞こえます。");
    room.on("message", ({ type, data }) => type === BOX && this.#set(data));
    room.on("member-join", ({ nodeId, types }) => {
      if (isGiver(room, nodeId, types, BOX)) for (const box of this.#all.values()) this.#send(box, nodeId);
      this.#refresh();
    });
    room.on("member-leave", () => this.#refresh());
    room.on("closed", () => this.#refresh());
  }

  /** 置いた人がいない間は、消えたことにする。再接続の間だけいなく見えることもあるので、gone にはしない。入り直すと nodeId が変わり、もう戻らない。 */
  #isHere({ by, gone }: Box): boolean {
    return !gone && (by === undefined || by === this.#room.nodeId || this.#room.members.some((m) => m.nodeId === by));
  }

  /** 出ている箱だけを、曲を使うものとして数える。 */
  #refresh(): void {
    this.placed = [...this.#all.values()].filter((box) => this.#isHere(box));
    for (const box of this.#all.values()) sources.delete(box);
    for (const box of this.placed) sources.add(box);
    updatePlayers();
  }

  put(x: number, y: number, z: number, yaw: number): void {
    const round = (value: number) => Math.round(value * 100) / 100;
    const box: Box = { id: crypto.randomUUID(), x: round(x), y: round(y), z: round(z), yaw: round(yaw), by: this.#room.nodeId, list: { songs: [], gone: [] } };
    this.#set(box);
    this.#send(box);
  }

  remove(box: Box): void {
    for (const { id } of box.list.songs) this.#room.removeFile(id).catch(() => {}); // 自分が足した曲だけ消せる。
    this.#set({ ...box, gone: true });
    this.#send(box);
  }

  /** 1 台だけを鳴らす。操作できる所にあればそれ、なければ、鳴っている中で一番近いもの。曲を受け取る距離になければ undefined。 */
  listen(x: number, y: number, z: number): Placed | undefined {
    const away = (box: Box) => Math.hypot(box.x - x, box.y - y, box.z - z);
    const near = this.placed.filter((box) => away(box) < BOX_READY).sort((a, b) => away(a) - away(b));
    this.atHand = near[0] && away(near[0]) < BOX_REACH ? near[0] : undefined;
    const heard = this.atHand ?? near.find((box) => this.#isPlaying(box)) ?? near[0];
    const far = heard ? away(heard) : BOX_READY;
    this.player.follow(heard);
    this.#heard = heard;
    this.audible = heard !== undefined && far < BOX_HEARING && this.#isPlaying(heard);
    hushBgm(this.audible ? Math.min(1, (1 - far / BOX_HEARING) * 1.5) : 0);
    return heard;
  }

  /** 箱の中には入れない。 */
  pushOut(x: number, y: number, z: number): { x: number; z: number } {
    for (const box of this.placed) {
      const [dx, dz] = [x - box.x, z - box.z];
      const far = Math.hypot(dx, dz) || 0.001;
      if (far < LEAST && Math.abs(y - box.y) < 1.6) [x, z] = [box.x + ((dx || 0.001) / far) * LEAST, box.z + (dz / far) * LEAST];
    }
    return { x, z };
  }

  /** glass には、半透明のものを入れる。eye は、見ている人の目の場所。曲名の看板を、そちらへ向ける。 */
  draw(parts: Parts, glass: Parts, seconds: number, eye: Vec): void {
    for (const box of this.placed) {
      const now = nowPlaying(box.list, this.#room.now());
      drawBox(parts, box, now?.paused === false ? seconds : undefined);
      if (now) drawSign(parts, box, signText(now, box === this.#heard ? this.player.trouble : ""), this.#ownerOf(box), eye);
      if (now?.paused !== false) continue;
      drawNotes(parts, box, seconds, eye);
      drawRing(glass, box, seconds, eye);
    }
  }

  /** 置いた人。前の版が置いた箱では分からない。 */
  #ownerOf({ by }: Box): { name: string; icon?: Blob } | undefined {
    if (by === this.#room.nodeId) return { name: this.#room.myName, icon: this.#room.icon };
    return this.#room.members.find((m) => m.nodeId === by);
  }

  #isPlaying({ list }: Box): boolean {
    return nowPlaying(list, this.#room.now())?.paused === false;
  }

  /** 受け取ったものを、持っているものと合わせる。 */
  #set(next: Box): void {
    let box = this.#all.get(next.id);
    if (box) Object.assign(box, mergeBoxes(box, next));
    else {
      if (this.#all.size >= MAX_KEPT) {
        const old = [...this.#all.values()].find((b) => !this.#isHere(b));
        if (!old) return; // 際限なく置かせない。
        this.#all.delete(old.id);
      }
      const placed: Placed = {
        ...next,
        change: (list) => {
          placed.list = list;
          this.#send(placed);
        },
      };
      this.#all.set(next.id, (box = placed));
    }
    this.#refresh();
  }

  #send({ id }: Box, to?: string): void {
    const { x, y, z, yaw, by, gone, list } = this.#all.get(id)!;
    this.#room.send(BOX, { id, x, y, z, yaw, ...(by !== undefined && { by }), ...(gone && { gone }), list }, { to }).catch(() => {}); // 自分か相手が去った。
  }
}

const WOOD = mix(UMBER, VERMILION, 0.3);
const CREAM = mix(MILK, BISCUIT, 0.4);
const GOLD = mix(LEMON, OCHRE, 0.4);
const LIGHTS: Vec[] = [PINK, LEMON, LEAF];
/** 音符の色。回るものと湧くものが、交互に並ぶ。 */
const NOTES: Vec[] = [VERMILION, LEMON, CERULEAN, ORANGE, SAP, WISTERIA];
/** 半分の大きさで聞こえる所を回る、音符の数。 */
const RING = 12;
/** 筒を、正面に向ける。 */
const FRONT = Math.PI / 2;

/** 看板に書く文字。trouble は、自分には聞こえない理由。曲の名前は、足すときに拡張子を省いてある。 */
export const signText = ({ song, paused }: Now, trouble = "") => `${paused ? "停止中：" : trouble ? `${trouble}：` : "♪ "}${song.name || "曲名なし"}`;

/** 看板の中心の高さ。箱の前に立つ人の名札と、重なりにくくする。 */
const HIGH = 2.65;
/** 看板の上の、置いた人のアイコンと名前の中心の高さ。 */
const OWNER = 3.32;
/** 名前の文字の、曲名に対する大きさ。 */
const NAME = 0.7;
/** 箱の上の、曲名の看板と、置いた人のアイコンと名前。アイコンを付けていない人では、名前だけを出す。どこからでも読めるように、各自の画面で、見ている人のほうへ向ける。 */
function drawSign(parts: Parts, { x, y, z }: Box, text: string, owner: { name: string; icon?: Blob } | undefined, eye: Vec): void {
  const base = place([x, y, z], [1, 1, 1], Math.atan2(eye[0] - x, eye[2] - z));
  const put = (shape: Shape, at: Vec, size: Vec, color: Vec, glow = 0, pitch = 0) => parts.add(shape, multiply(base, place(at, size, 0, pitch)), color, glow);
  const [width, height] = SIGN_SIZE;
  put("tube", [0, 1.9, 0], [0.12, 0.9, 0.12], BLACK);
  put("box", [0, HIGH, 0], [width + 0.2, height + 0.2, 0.1], WOOD);
  put("box", [0, HIGH, 0.02], [width + 0.04, height + 0.04, 0.1], CREAM, 0.6);
  parts.signs.push({ picture: text, matrix: multiply(base, place([0, HIGH, 0.08], [width, height, 1])) });
  if (!owner) return;
  const name = owner.name || "名前不明";
  const letters = lettersWidth(name) * NAME;
  // アイコンと名前を合わせて、真ん中に置く。
  const icon = owner.icon ? 0.55 : 0;
  const left = -(icon + letters) / 2;
  const middle = left + icon + letters / 2;
  // 名前の板は、左の端をアイコンの後ろに入れる。
  const plate = letters + 0.16 + icon / 2;
  put("box", [middle - icon / 4, OWNER, 0], [plate + 0.08, 0.46, 0.1], WOOD);
  put("box", [middle - icon / 4, OWNER, 0.02], [plate, 0.38, 0.1], CREAM, 0.6);
  if (owner.icon) {
    const at = left + 0.21;
    put("tube", [at, OWNER, 0.04], [0.49, 0.1, 0.49], WOOD, 0, FRONT);
    put("tube", [at, OWNER, 0.06], [0.42, 0.1, 0.42], CREAM, 0.6, FRONT);
    parts.signs.push({ picture: owner.icon, matrix: multiply(base, place([at, OWNER, 0.12], [0.42, 0.42, 1])) });
  }
  parts.signs.push({ picture: name, matrix: multiply(base, place([middle, OWNER, 0.08], [width * NAME, height * NAME, 1])) });
}

/** 昔のジュークボックスの形。seconds があれば鳴っていて、灯りが流れる。 */
function drawBox(parts: Parts, { x, y, z, yaw }: Box, seconds: number | undefined): void {
  const base = place([x, y, z], [1, 1, 1], yaw);
  const put = (shape: Shape, at: Vec, size: Vec, color: Vec, glow = 0, pitch = 0) =>
    parts.add(shape, multiply(base, place(at, size, 0, pitch)), color, glow);
  put("box", [0, 0.06, 0], [1.1, 0.12, 0.7], BLACK);
  put("box", [0, 0.56, 0], [1, 0.9, 0.6], WOOD);
  put("tube", [0, 1.01, 0], [1, 0.6, 1], WOOD, 0, FRONT);
  // 丸い窓と、虹のような灯り。
  LIGHTS.forEach((color, i) => {
    const flow = seconds === undefined ? 0.15 : 0.55 + 0.45 * Math.sin(seconds * 4 - i * 1.4);
    const size = 0.9 - i * 0.14;
    put("tube", [0, 1.01, 0.02 * (i + 1)], [size, 0.6, size], color, flow, FRONT);
  });
  put("tube", [0, 1.01, 0.08], [0.48, 0.6, 0.48], BLACK, 0, FRONT);
  put("tube", [0, 1.01, 0.1], [0.16, 0.6, 0.16], GOLD, 0.3, FRONT);
  // 曲を選ぶ台と、音の出る格子。
  put("box", [0, 0.56, 0.36], [0.84, 0.1, 0.16], CREAM, 0.2);
  for (const at of [-0.27, -0.09, 0.09, 0.27]) put("box", [at, 0.3, 0.31], [0.09, 0.32, 0.04], GOLD, 0.2);
}

/** 1 個の音符。pair なら、2 つ繋がった形。 */
function drawNote(parts: Parts, note: Matrix, color: Vec, pair: boolean): void {
  const put = (shape: Shape, at: Vec, scale: Vec) => parts.add(shape, multiply(note, place(at, scale)), color, 0.8);
  for (const at of pair ? [-0.17, 0.17] : [0]) {
    put("ball", [at, 0, 0], [0.28, 0.21, 0.16]);
    put("box", [at + 0.11, 0.25, 0], [0.06, 0.5, 0.06]);
  }
  if (pair) put("box", [0.11, 0.48, 0], [0.4, 0.11, 0.06]);
  else put("box", [0.2, 0.43, 0], [0.2, 0.11, 0.06]);
}

/** 半分の大きさで聞こえる所を、半透明の音符が回る。 */
function drawRing(glass: Parts, { x, y, z }: Box, seconds: number, eye: Vec): void {
  for (let i = 0; i < RING; i++) {
    const angle = (i / RING) * Math.PI * 2 + seconds * 0.3;
    const at: Vec = [x + Math.sin(angle) * BOX_HALF, y + 1.1 + Math.sin(angle * 3 - seconds) * 0.3, z + Math.cos(angle) * BOX_HALF];
    const note = place(at, [1.3, 1.3, 1.3], Math.atan2(eye[0] - at[0], eye[2] - at[2]), 0, Math.sin(seconds * 2 + i) * 0.2);
    drawNote(glass, note, NOTES[i % NOTES.length]!, i % 2 === 1);
  }
}

/** 音符。半分は、100% の大きさで聞こえる範囲の端を、光の尾を引いてらせんに回り、半分は、看板の上から湧いて広がる。見ている人のほうを向く。 */
function drawNotes(parts: Parts, { x, y, z }: Box, seconds: number, eye: Vec): void {
  const facing = Math.atan2(eye[0] - x, eye[2] - z);
  NOTES.forEach((color, i) => {
    const spins = i % 2 === 0;
    const turn = Math.floor(i / 2) / 3; // 同じ動きの 3 個を、等しくずらす。
    // 音符が通る道。up は、昇った割合。回るほうは、上まで 2 周半する。
    const path = (up: number): Vec => {
      const angle = (turn * 4 + up * 5) * Math.PI;
      if (spins) return [x + Math.sin(angle) * BOX_FULL, y + 0.4 + up * 3.2, z + Math.cos(angle) * BOX_FULL];
      const side = (turn - 1 / 3) * (1.6 + up * 3) + Math.sin(seconds * 2 + i) * 0.15;
      return [x + Math.cos(facing) * side, y + 3.8 + up * 1.8, z - Math.sin(facing) * side];
    };
    const up = (seconds * (spins ? 0.16 : 0.24) + turn) % 1;
    const size = Math.min(1, Math.sin(up * Math.PI) * 2.5) * (spins ? 0.95 : 1.15);
    const note = place(path(up), [size, size, size], facing, 0, Math.sin(seconds * 2 + i) * 0.2);
    drawNote(parts, note, color, i % 4 > 1);
    if (!spins) return;
    for (let n = 1; n <= 9; n++) {
      const [dot, back] = [0.2 * size * (1 - n / 10), up - 0.01 - n * 0.013];
      if (back > 0) parts.add("ball", place(path(back), [dot, dot, dot]), color, 1);
    }
  });
}
