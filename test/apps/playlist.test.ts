import assert from "node:assert/strict";
import { test } from "node:test";
import { LEAD, MAX_SONGS, addSong, isPlaylist, mergePlaylists, nowPlaying, playSong, removeSong, togglePause } from "../../apps/common/playlist.ts";
import type { Playlist, Song } from "../../apps/common/playlist.ts";

const song = (id: string, ms: number, at = 0): Song => ({ id, name: `曲 ${id}`, ms, at });
const [a, b, c] = [song("a", 10_000, 1), song("b", 20_000, 2), song("c", 5_000, 3)];
const empty: Playlist = { songs: [], gone: [] };
const at = (list: Playlist, time: number) => {
  const now = nowPlaying(list, time)!;
  return [now.song.id, now.position];
};

test("曲は順に鳴り、最後の次は最初に戻る。何周しても、計算だけで決まる", () => {
  const list: Playlist = { songs: [a, b, c], gone: [], play: { n: 1, id: "b", at: 1000 } };
  assert.deepEqual(at(list, 500), ["b", -500]);
  assert.deepEqual(at(list, 1000), ["b", 0]);
  assert.deepEqual(at(list, 21_000), ["c", 0]);
  assert.deepEqual(at(list, 26_000), ["a", 0]);
  assert.deepEqual(at(list, 1000 + 35_000 * 1000 + 24_999), ["c", 4999]);
  assert.equal(nowPlaying(empty, 0), undefined);
});

test("曲を足すか外しても、今の曲の位置は変わらない", () => {
  let list = addSong(empty, a, 0);
  assert.deepEqual(at(list, LEAD), ["a", 0]);
  list = addSong(list, b, LEAD + 3000);
  // 2 周目の途中で足しても、外しても、続きから鳴る。
  const time = LEAD + 30_000 + 12_000;
  assert.deepEqual(at(list, time), ["b", 2000]);
  assert.deepEqual(at(addSong(list, c, time), time), ["b", 2000]);
  assert.deepEqual(at(removeSong(list, "a", time), time), ["b", 2000]);
});

test("鳴っている曲を外すと次の曲を頭から、最後の 1 曲を外すと何も鳴らさない", () => {
  const list: Playlist = { songs: [a, b], gone: [], play: { n: 1, id: "b", at: 0 } };
  const next = removeSong(list, "b", 5000);
  assert.deepEqual(at(next, 5000 + LEAD), ["a", 0]);
  const none = removeSong(next, "a", 7000);
  assert.equal(nowPlaying(none, 8000), undefined);
  assert.deepEqual(at(addSong(none, c, 9000), 9000 + LEAD), ["c", 0]);
  assert.ok(isPlaylist(none));
});

test("止めた位置から続きを鳴らす", () => {
  const list: Playlist = { songs: [a, b], gone: [], play: { n: 1, id: "a", at: 0 } };
  const paused = togglePause(list, 4000);
  assert.deepEqual(nowPlaying(paused, 99_000), { song: a, position: 4000, paused: true });
  assert.deepEqual(at(addSong(paused, c, 50_000), 99_000), ["a", 4000]);
  assert.deepEqual(at(togglePause(paused, 99_000), 99_000 + LEAD), ["a", 4000]);
  assert.deepEqual(nowPlaying(removeSong(paused, "a", 99_000), 120_000), { song: b, position: 0, paused: true });
});

test("同時に操作しても、どの順に届いても、全員が同じ一覧になる", () => {
  const base = addSong(empty, a, 0);
  const lists = [addSong(base, b, 3000), addSong(base, c, 3001), removeSong(base, "a", 3002), playSong(base, a, 3003), togglePause(base, 3004)];
  const orders = [[0, 1, 2, 3, 4], [4, 3, 2, 1, 0], [2, 0, 4, 1, 3], [3, 1, 0, 2, 4, 2, 0]];
  const results = orders.map((order) => order.reduce((now, i) => mergePlaylists(now, lists[i]!), base));
  for (const result of results) assert.deepEqual(result, results[0]);
  assert.deepEqual(results[0]!.songs.map((s) => s.id), ["b", "c"]);
  // 古い一覧が遅れて届いても、外した曲は戻らない。
  assert.deepEqual(mergePlaylists(results[0]!, base), results[0]);
});

test("一覧は上限いっぱいでも 1 通に収まり、形の違うものは受け取らない", () => {
  const id = (i: number) => `${"A".repeat(22)}/${100_000 + i}`;
  const full: Playlist = {
    songs: Array.from({ length: MAX_SONGS }, (_, i) => ({ id: id(i), name: "あ".repeat(60), ms: 10_000_000, at: 2_000_000_000_000 })),
    gone: Array.from({ length: 100 }, (_, i) => id(1000 + i)),
    play: { n: 1e9, id: id(0), at: 2_000_000_000_000, paused: 10_000_000 },
  };
  assert.ok(isPlaylist(full));
  assert.ok(new TextEncoder().encode(JSON.stringify(full)).length < 14_500);
  const good = { songs: [a], gone: [], play: { n: 1, id: "a", at: 0 } };
  assert.ok(isPlaylist(good));
  for (const bad of [null, {}, { ...good, songs: [null] }, { ...good, songs: [{ ...a, ms: 0 }] }, { ...good, songs: [{ ...a, name: "あ".repeat(61) }] },
    { ...good, gone: [1] }, { ...good, play: null }, { ...good, play: { n: 1, id: "a", at: -1 } }, { ...good, play: { n: NaN, id: "a", at: 0 } }, { ...good, songs: Array(31).fill(a) }]) {
    assert.ok(!isPlaylist(bad), JSON.stringify(bad));
  }
});
