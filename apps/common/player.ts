// 曲のファイルを集め、全員で同じ所を鳴らす部品。ルームの BGM（music.ts）と、3D のミュージックボックス（apps/world/box.ts）が使う。
// 曲はファイルとして送り、受け取った人も配る。足した人が抜けても、持っている人がいれば鳴らせる。設計は docs/DESIGN.md の 7.10。

import type { IncomingFile, Room } from "../../src/client/index.ts";
import { isAppleLossless, lengthOf, silence } from "./audio-file.ts";
import { MAX_NAME, MAX_SONGS, addSong, nowPlaying, playSong, removeSong, songAfter, togglePause } from "./playlist.ts";
import type { Playlist, Song } from "./playlist.ts";
import { SOUNDS, button, explain, isQuiet, outer } from "./ui.ts";

/** 追加できる拡張子と、鳴らすときの MIME 型。 */
const KINDS = new Map([
  ["mp3", "audio/mpeg"], ["m4a", "audio/mp4"], ["aac", "audio/aac"], ["wav", "audio/wav"], ["ogg", "audio/ogg"], ["opus", "audio/ogg"], ["flac", "audio/flac"],
]);
const extensionOf = (name: string) => name.split(".").pop()!.toLowerCase();
const UNPLAYABLE = "このブラウザでは再生できません";
/** 3D に置いたミュージックボックスの曲に付ける MIME 型。受け取った側は、これで見分けて、送られたファイルとしては見せない。 */
const BOX_SONG = "application/x-vein-box-song";
export const isBoxSong = ({ mime }: Pick<IncomingFile, "mime">): boolean => mime === BOX_SONG;
/** これよりずれたら、位置を合わせ直す（ミリ秒）。 */
const MAX_DRIFT = 150;
/** 位置を合わせ直してから、落ち着くまで。 */
const SETTLE = 5000;
/** 曲を受け取れなかったとき、取り直すまで。持っている人が、戻っていることがある。 */
const RETRY = 10_000;
/** 鳴り出すまでの遅れとみなす上限（ミリ秒）。これより大きいずれは、計算機が混んで止まったものとみなす。 */
const MAX_LEAD = 500;

/** 全員で共有する一覧 1 つ。change は、自分が変えたときに、覚えて全員へ送る。 */
export interface Source {
  list: Playlist;
  change(next: Playlist): void;
}

// ---- 曲のファイル。1 つのページで開くルームは 1 つなので、ここに持つ ----

const files = new Map<string, Pick<IncomingFile, "blob" | "name">>();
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
      // 届いたものには音声の型が付かず、Safari は MP3 や AAC を鳴らせないことがある。
      if (isUsed(id)) urls.set(id, URL.createObjectURL(new Blob([blob], { type: KINDS.get(extensionOf(file.name)) })));
      updatePlayers();
    },
    (error) => {
      show(explain(error));
      setTimeout(() => {
        states.delete(id);
        updatePlayers();
      }, RETRY);
    },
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

/** ルームに入ったら、Player を作る前に 1 度だけ呼ぶ。 */
export function startPlayers(room: Room): void {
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
}

/** 一覧 1 つを鳴らし、操作する欄を出す。 */
export class Player {
  readonly audio = new Audio();
  /** 操作する欄。 */
  readonly panel = document.createElement("div");
  /** 表示が変わったときに呼ぶ。 */
  onDraw = (): void => {};
  /** 鳴らしてよいか。公開ルームの BGM は、見知らぬ人の曲が急に鳴らないように、「聴く」を押すまで鳴らさない。箱は、自分で近づいて聴くものなので鳴らす。 */
  #wanted: boolean;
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

  constructor(room: Room, isBox: boolean, empty: string) {
    this.#room = room;
    this.#isBox = isBox;
    this.#empty = empty;
    this.#wanted = isBox || room.kind === "private";
    this.#listen = button("聴く", () => {
      this.#wanted = true;
      this.update();
    });
    this.#listen.className = "main";
    this.#pause = button("", () => {
      for (const [id, text] of states) if (!text.startsWith("受信中")) states.delete(id); // もう一度試す。
      this.#edit(togglePause);
    });
    this.#skip = button("次の曲", () => this.#edit((list, time) => {
      const now = nowPlaying(list, time);
      return now ? playSong(list, songAfter(list, now.song.id)!, time) : list;
    }));
    const problem = document.createElement("p");
    problem.setAttribute("role", "alert");
    const { add, picker } = this.#openPicker(problem);
    this.#volume = Object.assign(document.createElement("input"), {
      type: "range", min: "0", max: "1", step: "0.05", value: localStorage.getItem("volume") ?? "0.4",
    });
    this.#volume.oninput = () => {
      localStorage.setItem("volume", this.#volume.value);
      for (const player of players) player.#setVolume(this.#volume.value);
    };
    this.#setVolume(this.#volume.value);
    const loudness = document.createElement("label");
    loudness.append("自分の音量 ", this.#volume);
    loudness.hidden = !this.#canFade; // iPhone では、本体のボタンでだけ変えられる。
    const controls = document.createElement("div");
    controls.append(add, this.#pause, this.#skip);
    const note = document.createElement("small");
    note.textContent = `曲と再生位置は全員で共通です。曲のファイルは、聴く人に送信され${this.#isBox ? "ます" : "、チャットにも表示されます"}。ほかの人に送っても問題のない曲だけを追加してください。${this.#isBox ? "置いた人" : "全員"}がルームを退出すると削除されます。`;
    this.panel.className = "music";
    this.panel.append(this.#title, this.#listen, controls, loudness, this.#songs, problem, note, picker);
    players.add(this);
    if (!isBox) outer().addEventListener(SOUNDS, () => this.update());
    room.on("closed", () => this.follow(undefined));
    this.update();
  }

  /** 曲を追加するボタン。失敗の理由は problem に出す。 */
  #openPicker(problem: HTMLElement): { add: HTMLButtonElement; picker: HTMLInputElement } {
    const accept = `audio/*,${[...KINDS.keys()].map((kind) => `.${kind}`).join()}`;
    const picker = Object.assign(document.createElement("input"), { type: "file", accept, multiple: true, hidden: true });
    const add = button("曲を追加", () => picker.click());
    picker.onchange = async () => {
      const chosen = [...picker.files!];
      const source = this.#source; // 送っている間に、別の一覧に移ることがある。
      picker.value = "";
      problem.textContent = "";
      add.disabled = true;
      for (const file of chosen) {
        try {
          if (!source || !sources.has(source)) throw "追加先がなくなりました";
          await this.#add(source, file);
        } catch (error) {
          problem.textContent = `${file.name}：${typeof error === "string" ? error : explain(error)}`;
        }
      }
      add.disabled = false;
    };
    return { add, picker };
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
    if (this.#wanted && touched && urls.has(now.song.id)) ready(songAfter(this.#source!.list, now.song.id)!);
    const wait = now.position < 0 ? -now.position : now.song.ms - now.position;
    this.#timer = setTimeout(() => this.update(), Math.min(1000, wait));
  }

  /** 短い説明。曲がなければ空。 */
  get label(): string {
    const now = this.#now;
    if (!now) return "";
    return `♪ ${!this.#wanted ? "（「聴く」で再生）" : touched ? "" : "（画面を押すと再生）"}${now.song.name}`;
  }

  /** 鳴っているはずなのに、自分には聞こえない理由。聞こえていれば空。 */
  get trouble(): string {
    const now = this.#now;
    if (!now || now.paused || !this.#wanted) return "";
    if (!touched) return "画面を押すと聞こえます";
    if (urls.has(now.song.id)) return "";
    return !states.has(now.song.id) || states.get(now.song.id)!.startsWith("受信中") ? "受信中" : states.get(now.song.id) === UNPLAYABLE ? UNPLAYABLE : "受信できません";
  }

  draw(): void {
    const now = this.#now;
    const songs = this.#source?.list.songs ?? [];
    const waiting = now && !files.has(now.song.id) ? "曲の受信を待っています" : "";
    const state = now && this.#wanted && touched ? ` ${states.get(now.song.id) ?? waiting}` : "";
    this.#title.textContent = now
      ? `${now.paused ? "停止中" : "再生中"}：${now.song.name}（${clock(now.position)} / ${clock(now.song.ms)}）${state}`
      : this.#empty;
    const key = JSON.stringify([songs, now?.song.id, now?.paused, this.#wanted, touched]);
    if (key === this.#drawn) return; // 毎秒作り直すと、ボタンを押せないことがある。
    this.#drawn = key;
    this.#listen.hidden = this.#wanted;
    this.#pause.textContent = now?.paused ? "再生" : "停止";
    this.#pause.disabled = this.#skip.disabled = !now;
    this.#songs.replaceChildren(...songs.map((song) => {
      const item = document.createElement("li");
      const isNow = song.id === now?.song.id;
      if (isNow) item.setAttribute("aria-current", "true");
      const choose = button(`${isNow ? "▶ " : ""}${song.name}`, () => this.#edit((list, time) => playSong(list, song, time)));
      choose.title = "この曲を最初から再生";
      const remove = button("削除", () => {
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
    if (!KINDS.has(extensionOf(file.name))) throw "対応していない形式のファイルです";
    if (await isAppleLossless(file)) throw "Apple ロスレスの曲は、iPhone と Safari 以外では再生できません。MP3 か AAC に変換してください";
    const ms = await lengthOf(file);
    const id = await this.#room.sendFile(this.#isBox ? new File([file], file.name, { type: BOX_SONG }) : file);
    files.set(id, { blob: async () => file, name: file.name });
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
    const quiet = !this.#isBox && isQuiet("bgm");
    if (quiet || !this.#wanted || !touched || !now || now.paused || now.position < 0 || !ready(now.song)) return audio.pause();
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
        states.set(id, UNPLAYABLE);
        urls.delete(id);
      }
      this.draw();
    });
  }
}

function clock(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
