// 曲を、全員で同じ所から聴く部品と、ルームの BGM。3D のミュージックボックス（apps/world/box.ts）も、この部品を使う。
// 曲はファイルとして送り、受け取った人も配る。足した人が抜けても、持っている人がいれば鳴らせる。

import type { IncomingFile, JoinOptions, Room } from "../../src/client/index.ts";
import { button, explain } from "./enter.ts";
import { MAX_MS, MAX_NAME, MAX_SONGS, addSong, isPlaylist, mergePlaylists, nowPlaying, playSong, removeSong, songAfter, togglePause } from "./playlist.ts";
import type { Playlist, Song } from "./playlist.ts";

const BGM = "org.example.music";
const KINDS = ["mp3", "m4a", "aac", "wav", "ogg", "opus", "flac"];
/** 3D に置いたミュージックボックスの曲に付ける MIME 型。受け取った側は、これで見分けて、送られたファイルとしては見せない。 */
const BOX_SONG = "application/x-vein-box-song";
export const isBoxSong = ({ mime }: Pick<IncomingFile, "mime">): boolean => mime === BOX_SONG;
/** これよりずれたら、位置を合わせ直す（ミリ秒）。 */
const MAX_DRIFT = 150;
/** 位置を合わせ直してから、落ち着くまで。 */
const SETTLE = 5000;
/** 鳴り出すまでの遅れとみなす上限（ミリ秒）。これより大きいずれは、計算機が混んで止まったものとみなす。 */
const MAX_LEAD = 500;

export const musicTypes: NonNullable<JoinOptions["types"]> = { [BGM]: { version: 1, check: isPlaylist } };

/** 全員で共有する一覧 1 つ。change は、自分が変えたときに、覚えて全員へ送る。 */
export interface Source {
  list: Playlist;
  change(next: Playlist): void;
}

// ---- 曲のファイル。1 つのページで開くルームは 1 つなので、ここに持つ ----

const files = new Map<string, Pick<IncomingFile, "blob">>();
const urls = new Map<string, string>();
/** 集めているか、集められなかった曲。 */
const states = new Map<string, string>();
/** このページで使っている一覧。どれにも載っていない曲の中身は捨てる。 */
export const sources = new Set<Source>();
const isUsed = (id: string) => [...sources].some(({ list }) => list.songs.some((s) => s.id === id));

/** 中身を集める。集まっていれば true。 */
function ready({ id }: Song): boolean {
  if (urls.has(id)) return true;
  const file = files.get(id);
  if (!file || states.has(id)) return false;
  const show = (text: string) => {
    states.set(id, text);
    for (const player of players) player.draw();
  };
  show("受信中");
  file.blob({ onProgress: (ratio) => show(`受信中 ${Math.floor(ratio * 100)}%`) }).then(
    (blob) => {
      states.delete(id);
      if (isUsed(id)) urls.set(id, URL.createObjectURL(blob));
      updatePlayers();
    },
    (error) => show(explain(error)),
  );
  return false;
}

// ---- 鳴らす ----

const players = new Set<Player>();
/** 一覧が変わったか、曲が届いたときに呼ぶ。 */
export const updatePlayers = (): void => players.forEach((player) => player.update());

/** 利用者が最後に触れた画面か。ブラウザは、触れるまで音を出させない。 */
let touched = false;
// 複数のタブやルームを開いていても、重ねて鳴らさない。最後に触れた画面だけで鳴らす。
let others: BroadcastChannel | undefined;
function touch(): void {
  if (touched) return;
  touched = true;
  others!.postMessage(true);
  for (const player of players) player.unlock();
}

/** 一覧 1 つを鳴らし、操作する欄を出す。 */
export class Player {
  readonly audio = new Audio();
  /** 操作する欄。 */
  readonly panel = document.createElement("div");
  /** 表示が変わったときに呼ぶ。 */
  onDraw = (): void => {};
  /** 聴きたいか。公開ルームの BGM は、見知らぬ人の曲が急に鳴らないように、押すまで鳴らさない。箱は、自分で近づいて聴くものなので鳴らす。 */
  wanted: boolean;
  readonly #room: Room;
  readonly #isBox: boolean;
  /** 曲がないときの説明。 */
  readonly #empty: string;
  #source: Source | undefined;
  #loaded: string | undefined;
  #soughtAt = 0;
  /** 位置を変えてから鳴り出すまでの遅れ（ミリ秒）。 */
  #lead = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #drawn = "";
  /** ほかの音に譲る割合。0〜1。 */
  #hushed = 0;
  readonly #title = document.createElement("p");
  readonly #songs = document.createElement("ol");
  readonly #listen: HTMLButtonElement;
  readonly #pause: HTMLButtonElement;
  readonly #skip: HTMLButtonElement;
  readonly #volume: HTMLInputElement;

  /** key は、自分だけ消したことを覚える名前。 */
  constructor(room: Room, key: "bgm" | "box", empty: string) {
    this.#room = room;
    this.#isBox = key === "box";
    this.#empty = empty;
    const remembers = this.#isBox || room.kind === "private";
    this.wanted = remembers && localStorage.getItem(key) !== "off";
    this.#listen = button("", () => {
      this.wanted = !this.wanted;
      if (remembers) localStorage.setItem(key, this.wanted ? "on" : "off");
      for (const [id, text] of states) if (!text.startsWith("受信中")) states.delete(id); // もう一度試す。
      this.update();
    });
    this.#pause = button("", () => this.#edit(togglePause));
    this.#skip = button("次の曲", () => this.#edit((list, time) => {
      const now = nowPlaying(list, time);
      return now ? playSong(list, songAfter(list, now.song.id)!, time) : list;
    }));
    const problem = document.createElement("p");
    problem.setAttribute("role", "alert");
    const accept = `audio/*,${KINDS.map((kind) => `.${kind}`).join()}`;
    const picker = Object.assign(document.createElement("input"), { type: "file", accept, multiple: true, hidden: true });
    const add = button("曲を足す", () => picker.click());
    picker.onchange = async () => {
      const chosen = [...picker.files!];
      const source = this.#source; // 送っている間に、別の一覧に移ることがある。
      picker.value = "";
      problem.textContent = "";
      add.disabled = true;
      for (const file of chosen) {
        try {
          if (!source || !sources.has(source)) throw "入れる先が、もうありません";
          await this.#add(source, file);
        } catch (error) {
          problem.textContent = `${file.name}：${typeof error === "string" ? error : explain(error)}`;
        }
      }
      add.disabled = false;
    };
    const volume = Object.assign(document.createElement("input"), {
      type: "range", min: "0", max: "1", step: "0.05", value: localStorage.getItem("volume") ?? "0.4",
    });
    volume.oninput = () => {
      localStorage.setItem("volume", volume.value);
      for (const player of players) player.#setVolume(volume.value);
    };
    this.#volume = volume;
    this.#setVolume(volume.value);
    const loudness = document.createElement("label");
    loudness.append("自分の音量 ", volume);
    loudness.hidden = !this.#canFade; // iPhone では、本体のボタンでだけ変えられる。
    const controls = document.createElement("div");
    controls.append(this.#listen, this.#pause, this.#skip, add);
    const note = document.createElement("small");
    note.textContent = `曲と再生する所は、全員で共通です。曲のファイルは、聴く人に送られ${this.#isBox ? "ます" : "、チャットにも出ます"}。ほかの人に送ってよい曲だけを足してください。${this.#isBox ? "置いた人" : "全員"}がルームを出ると消えます。`;
    this.panel.className = "music";
    this.panel.append(this.#title, controls, loudness, this.#songs, problem, note, picker);
    players.add(this);
    room.on("closed", () => this.follow(undefined));
    this.update();
  }

  /** 鳴らす一覧を替える。 */
  follow(source: Source | undefined): void {
    if (this.#source === source) return;
    this.#source = source;
    this.#loaded = undefined;
    this.update();
  }

  /** ほかの音に譲って、小さくする。1 なら消す。 */
  hush(level: number): void {
    if (level === this.#hushed) return;
    this.#hushed = level;
    this.#setVolume(this.#volume.value);
  }

  /** iPhone では、触れたその場で 1 度鳴らした要素だけが、後から自動で鳴らせる。 */
  unlock(): void {
    this.#loaded = undefined;
    this.audio.src = URL.createObjectURL(silence());
    this.audio.play().catch(() => {});
    this.update();
  }

  /** 時刻に合わせる。 */
  update(): void {
    clearTimeout(this.#timer);
    for (const [id, url] of urls) {
      if (isUsed(id)) continue;
      URL.revokeObjectURL(url);
      urls.delete(id);
    }
    const now = this.#now;
    this.#play(now);
    this.draw();
    if (!now || now.paused) return;
    // 次の曲を、先に集めておく。
    if (this.wanted && touched && urls.has(now.song.id)) ready(songAfter(this.#source!.list, now.song.id)!);
    const wait = now.position < 0 ? -now.position : now.song.ms - now.position;
    this.#timer = setTimeout(() => this.update(), Math.min(1000, wait));
  }

  /** 短い説明。曲がなければ空。 */
  get label(): string {
    const now = this.#now;
    if (!now) return "";
    return `♪ ${!this.wanted ? "（消音）" : touched ? "" : "（触れると鳴ります）"}${now.song.name}`;
  }

  draw(): void {
    const now = this.#now;
    const songs = this.#source?.list.songs ?? [];
    const waiting = now && !files.has(now.song.id) ? "曲のファイルを待っています" : "";
    const state = now && this.wanted && touched ? ` ${states.get(now.song.id) ?? waiting}` : "";
    this.#title.textContent = now
      ? `${now.paused ? "停止中" : "再生中"}：${now.song.name}（${clock(now.position)} / ${clock(now.song.ms)}）${state}`
      : this.#empty;
    const key = JSON.stringify([songs, now?.song.id, now?.paused, this.wanted, touched]);
    if (key === this.#drawn) return; // 毎秒作り直すと、ボタンを押せないことがある。
    this.#drawn = key;
    this.#listen.textContent = this.wanted ? "自分だけ消す" : "聴く";
    this.#listen.className = this.wanted ? "" : "main";
    this.#pause.textContent = now?.paused ? "全員で再生" : "全員で停止";
    this.#pause.disabled = this.#skip.disabled = !now;
    this.#songs.replaceChildren(...songs.map((song) => {
      const item = document.createElement("li");
      const isNow = song.id === now?.song.id;
      if (isNow) item.setAttribute("aria-current", "true");
      const choose = button(`${isNow ? "▶ " : ""}${song.name}`, () => this.#edit((list, time) => playSong(list, song, time)));
      choose.title = "この曲を、全員で頭から鳴らす";
      const remove = button("外す", () => {
        this.#edit((list, time) => removeSong(list, song.id, time));
        this.#room.removeFile(song.id).catch(() => {}); // 自分が足した曲でなければ、一覧から外すだけ。
      });
      item.append(choose, ` ${clock(song.ms)} `, remove);
      return item;
    }));
    this.onDraw();
  }

  /** 使わなくなった一覧の曲は、鳴らさない。中身を捨てた後に、集め直し続けることになる。 */
  get #now() {
    return this.#source && sources.has(this.#source) ? nowPlaying(this.#source.list, this.#room.now()) : undefined;
  }

  #edit(change: (list: Playlist, time: number) => Playlist): void {
    this.#source?.change(change(this.#source.list, this.#room.now()));
    this.update();
  }

  async #add(source: Source, file: File): Promise<void> {
    if (source.list.songs.length >= MAX_SONGS) throw `曲は ${MAX_SONGS} 曲までです`;
    if (!KINDS.includes(file.name.split(".").pop()!.toLowerCase())) throw "音声のファイルではありません";
    const ms = await lengthOf(file);
    const id = await this.#room.sendFile(this.#isBox ? new File([file], file.name, { type: BOX_SONG }) : file);
    files.set(id, { blob: async () => file });
    const name = file.name.replace(/\.[^.]*$/, "").replace(/\p{Cc}/gu, "").slice(0, MAX_NAME);
    const time = this.#room.now();
    source.change(addSong(source.list, { id, name, ms, at: Math.round(time) }, time));
    this.update();
  }

  /** iPhone では、音量を変えても 1 のまま。 */
  get #canFade(): boolean {
    return Math.abs(this.audio.volume - this.#level) < 0.01;
  }

  get #level(): number {
    return Number(this.#volume.value) * (1 - this.#hushed);
  }

  #setVolume(value: string): void {
    this.#volume.value = value;
    this.audio.volume = this.#level;
    this.audio.muted = this.#hushed > 0.5 && !this.#canFade; // 小さくできなければ、途中で切る。
  }

  #play(now: ReturnType<typeof nowPlaying>): void {
    const { audio } = this;
    if (!this.wanted || !touched || !now || now.paused || now.position < 0 || !ready(now.song)) return audio.pause();
    const { id } = now.song;
    if (this.#loaded !== id) {
      this.#loaded = id;
      this.#soughtAt = -Infinity;
      audio.src = urls.get(id)!;
    }
    const drift = audio.currentTime * 1000 - now.position;
    if (Math.abs(drift) > MAX_DRIFT && performance.now() - this.#soughtAt > SETTLE) {
      // 鳴り出すまでに時間がかかる端末では、いつも同じだけ遅れる。次からは、その分だけ先へ動かす。
      if (this.#soughtAt > 0 && Math.abs(drift) < MAX_LEAD) this.#lead = Math.min(MAX_LEAD, Math.max(0, this.#lead - drift));
      this.#soughtAt = performance.now();
      audio.currentTime = (now.position + this.#lead) / 1000;
    }
    if (!audio.paused || audio.ended) return;
    audio.play().catch((error: Error) => {
      if (error.name === "AbortError") return; // すぐに、次の曲に替わったか、止めた。
      if (error.name === "NotAllowedError") touched = false; // もう一度触れてもらう。
      else {
        states.set(id, "このブラウザでは鳴らせません");
        urls.delete(id);
      }
      this.draw();
    });
  }
}

/** 過去のメッセージからも伝わるが、多いと古いものから消える。来た人に、ID が最も小さい 1 人が渡す。 */
export function isGiver(room: Room, to: string, types: string[], type: string): boolean {
  return types.includes(type) && !room.members.some((m) => m.nodeId !== to && m.types.includes(type) && m.nodeId < room.nodeId);
}

// ---- ルームの BGM ----

/** 3D のミュージックボックスに近づいたら、BGM を小さくする。 */
export let hushBgm = (_level: number): void => {};

/** ルームに入ったら、すぐに呼ぶ。上の欄に置くものを返す。 */
export function startMusic(room: Room): HTMLElement {
  others = new BroadcastChannel("vein-bgm");
  others.onmessage = () => {
    touched = false;
    updatePlayers();
  };
  for (const type of ["click", "pointerup", "keydown"]) addEventListener(type, touch, true);
  room.on("file", (file) => {
    files.set(file.id, file);
    if (isUsed(file.id)) updatePlayers(); // 一覧が先に届いていた。
  });

  const send = (to?: string) => room.send(BGM, source.list, { to }).catch(() => {}); // 自分か相手が去った。
  const source: Source = {
    list: { songs: [], gone: [] },
    change(next) {
      source.list = next;
      void send();
    },
  };
  sources.add(source);
  const player = new Player(room, "bgm", "BGM はまだありません。曲を足すと、全員で同じ所を聴けます。");
  hushBgm = (level) => player.hush(level);
  room.on("message", ({ type, data }) => {
    if (type !== BGM) return;
    source.list = mergePlaylists(source.list, data);
    player.update();
  });
  room.on("member-join", ({ nodeId, types }) => {
    const { songs, gone } = source.list;
    if (songs.length + gone.length > 0 && isGiver(room, nodeId, types, BGM)) void send(nodeId);
  });

  const box = document.createElement("details");
  box.id = "music";
  const summary = document.createElement("summary");
  box.append(summary, player.panel);
  player.onDraw = () => (summary.textContent = player.label || "♪ BGM");
  player.onDraw();
  player.follow(source);
  return box;
}

function clock(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** 曲の長さ（ミリ秒）。鳴らせないものは、ここで分かる。 */
function lengthOf(file: Blob): Promise<number> {
  const url = URL.createObjectURL(file);
  const audio = Object.assign(new Audio(), { preload: "metadata" });
  return new Promise<number>((resolve, reject) => {
    audio.onloadedmetadata = () => {
      const ms = Math.round(audio.duration * 1000);
      if (ms > 0 && ms <= MAX_MS) resolve(ms);
      else reject("長さが分からないか、3 時間を超えています");
    };
    audio.onerror = () => reject("このブラウザでは鳴らせません");
    audio.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}

/** 0.1 秒の無音。 */
function silence(): Blob {
  const rate = 8000;
  const data = new DataView(new ArrayBuffer(44 + rate / 10));
  const text = (at: number, value: string) => [...value].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  data.setUint32(4, data.byteLength - 8, true);
  text(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, rate, true);
  data.setUint32(28, rate, true);
  data.setUint16(32, 1, true);
  data.setUint16(34, 8, true);
  text(36, "data");
  data.setUint32(40, rate / 10, true);
  new Uint8Array(data.buffer, 44).fill(128);
  return new Blob([data], { type: "audio/wav" });
}
