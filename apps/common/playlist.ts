// ミュージックボックスの曲の一覧と、今どこを鳴らすか。設計は docs/DESIGN.md の 7.10。
// 全員が同じ一覧と「どの曲を、いつ始めたか」を持つので、曲送りの合図も、司会役の端末も要らない。

export interface Song {
  /** 曲のファイルの ID。 */
  id: string;
  name: string;
  /** 長さ（ミリ秒）。 */
  ms: number;
  /** 足した時刻。この順に並べる。 */
  at: number;
}

export interface Play {
  /** 操作するたびに 1 増やす。多いほうが新しい。 */
  n: number;
  id: string;
  /** その曲の頭を鳴らした、共通の時刻。 */
  at: number;
  /** 止めているときの、曲の中の位置（ミリ秒）。 */
  paused?: number;
}

export interface Playlist {
  songs: Song[];
  /** 外した曲の ID。遅れて届いた古い一覧から、戻ってこないようにする。 */
  gone: string[];
  play?: Play;
}

export const MAX_SONGS = 30;
const MAX_GONE = 100;
export const MAX_NAME = 60;
export const MAX_MS = 3 * 60 * 60 * 1000;
/** 曲を始めると決めてから鳴らすまで。その間に、全員へ伝わる。 */
export const LEAD = 1000;

const isId = (id: unknown) => typeof id === "string" && /^[\w/-]{1,60}$/.test(id);
const isTime = (time: unknown) => Number.isSafeInteger(time) && (time as number) >= 0;

export function isPlaylist(data: unknown): data is Playlist {
  const { songs, gone, play } = (data ?? {}) as Partial<Playlist>;
  return Array.isArray(songs) && songs.length <= MAX_SONGS && songs.every((s: Partial<Song> | null) =>
    isId(s?.id) && typeof s!.name === "string" && s!.name.length <= MAX_NAME && isTime(s!.at) && isTime(s!.ms) && s!.ms! > 0 && s!.ms! <= MAX_MS) &&
    Array.isArray(gone) && gone.length <= MAX_GONE && gone.every(isId) &&
    (play === undefined || (play !== null && isTime(play.n) && play.n <= 1e9 && isId(play.id) && isTime(play.at) &&
      (play.paused === undefined || (isTime(play.paused) && play.paused <= MAX_MS))));
}

/** 届く順番によらず、全員が同じ一覧になる。 */
export function mergePlaylists(a: Playlist, b: Playlist): Playlist {
  const gone = [...new Set([...a.gone, ...b.gone])].sort().slice(-MAX_GONE);
  const songs = new Map([...a.songs, ...b.songs].sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1)).map((s) => [s.id, s]));
  const play = !a.play || (b.play && isNewer(b.play, a.play)) ? b.play : a.play;
  return {
    songs: [...songs.values()].filter((s) => !gone.includes(s.id)).sort((x, y) => x.at - y.at || (x.id < y.id ? -1 : 1)).slice(0, MAX_SONGS),
    gone,
    ...(play && { play }),
  };
}

function isNewer(next: Play, now: Play): boolean {
  const key = ({ id, at, paused }: Play) => JSON.stringify([id, at, paused ?? null]);
  return next.n > now.n || (next.n === now.n && key(next) > key(now));
}

export interface Now {
  song: Song;
  /** 曲の中の位置（ミリ秒）。始まる前は負。 */
  position: number;
  paused: boolean;
}

/** その時刻に鳴らすもの。最後の曲の次は、最初の曲に戻る。 */
export function nowPlaying({ songs, play }: Playlist, time: number): Now | undefined {
  if (!play || songs.length === 0) return undefined;
  // 鳴らしていた曲が、同時に外されたら、最初の曲にする。
  let i = Math.max(0, songs.findIndex((s) => s.id === play.id));
  if (play.paused !== undefined) return { song: songs[i]!, position: Math.min(play.paused, songs[i]!.ms), paused: true };
  let position = time - play.at;
  if (position >= 0) position %= songs.reduce((sum, s) => sum + s.ms, 0);
  for (; position >= songs[i]!.ms; i = (i + 1) % songs.length) position -= songs[i]!.ms;
  return { song: songs[i]!, position, paused: false };
}

/** 次に鳴らす曲。 */
export function songAfter({ songs }: Playlist, id: string): Song | undefined {
  return songs[(songs.findIndex((s) => s.id === id) + 1) % songs.length];
}

const startAt = (list: Playlist, song: Song, time: number): Play => ({ n: (list.play?.n ?? 0) + 1, id: song.id, at: Math.round(time) + LEAD });
/** 一覧を変えると、先の曲の時刻がずれる。今の曲と位置を、起点として書き直す。 */
function anchor(list: Playlist, time: number): Playlist {
  const now = nowPlaying(list, time);
  if (!now || now.paused) return list;
  return { ...list, play: { n: list.play!.n + 1, id: now.song.id, at: Math.round(time - now.position) } };
}

export function addSong(list: Playlist, song: Song, time: number): Playlist {
  if (list.songs.length === 0) return { ...list, songs: [song], play: startAt(list, song, time) };
  return { ...anchor(list, time), songs: [...list.songs, song] };
}

export function removeSong(list: Playlist, id: string, time: number): Playlist {
  const now = nowPlaying(list, time);
  const next = now?.song.id === id ? songAfter(list, id) : undefined;
  let { play } = anchor(list, time);
  if (next && next.id !== id) play = { ...startAt(list, next, time), ...(now!.paused && { paused: 0 }) };
  return { songs: list.songs.filter((s) => s.id !== id), gone: [...new Set([...list.gone, id])].slice(-MAX_GONE), ...(play && { play }) };
}

export function playSong(list: Playlist, song: Song, time: number): Playlist {
  return { ...list, play: startAt(list, song, time) };
}

/** 止めるか、続きから鳴らす。 */
export function togglePause(list: Playlist, time: number): Playlist {
  const now = nowPlaying(list, time);
  if (!now) return list;
  const position = Math.max(0, Math.round(now.position));
  const play = { n: list.play!.n + 1, id: now.song.id };
  return { ...list, play: now.paused ? { ...play, at: Math.round(time) + LEAD - position } : { ...play, at: Math.round(time), paused: position } };
}
