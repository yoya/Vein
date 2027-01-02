// ルームの BGM。全員で同じ曲の同じ所を聴く。上の欄の「♪ BGM」で操作する。設計は docs/DESIGN.md の 7.10。

import type { JoinOptions, Room } from "../../src/client/index.ts";
import { Player, sources, startPlayers } from "./player.ts";
import type { Source } from "./player.ts";
import { isPlaylist, mergePlaylists } from "./playlist.ts";

const BGM = "org.example.music";

export const musicTypes: NonNullable<JoinOptions["types"]> = { [BGM]: { version: 1, check: isPlaylist } };

/** 過去のメッセージからも伝わるが、多いと古いものから消える。来た人に、ID が最も小さい 1 人が渡す。 */
export function isGiver(room: Room, to: string, types: string[], type: string): boolean {
  return types.includes(type) && !room.members.some((m) => m.nodeId !== to && m.types.includes(type) && m.nodeId < room.nodeId);
}

/** 3D のミュージックボックスに近づいたら、BGM を小さくする。 */
export let hushBgm = (_level: number): void => {};

/** ルームに入ったら、すぐに呼ぶ。上の欄に置くものを返す。 */
export function startMusic(room: Room): HTMLElement {
  startPlayers(room);
  const send = (to?: string) => room.send(BGM, source.list, { to }).catch(() => {}); // 自分か相手が去った。
  const source: Source = {
    list: { songs: [], gone: [] },
    change(next) {
      source.list = next;
      void send();
    },
  };
  sources.add(source);
  const player = new Player(room, false, "BGM はまだありません。曲を追加すると、全員で同時に聴けます。");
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
