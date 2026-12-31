// スーパーノードに、public room の一覧を聞く。ルームには入らない。設計は docs/DESIGN.md の 3.6。

import { VeinError } from "../protocol/errors.ts";
import { formatInvite } from "../protocol/invite.ts";
import { parseServerMessage } from "../protocol/messages.ts";

const TIMEOUT = 10_000;

export interface RoomList {
  /** このスーパーノードで、public room を使えるか。 */
  open: boolean;
  /** いつもあるルームが先頭で、残りは人数の多い順。members は 0 のこともある。invite は joinRoom に渡せる。 */
  rooms: { name: string; members: number; invite: string }[];
}

/** いつもあるルームと、作った人が一覧に載せると決めた public room だけが返る。 */
export function listRooms(supernode: string): Promise<RoomList> {
  const { promise, resolve, reject } = Promise.withResolvers<RoomList>();
  const socket = new WebSocket(supernode);
  const fail = () => reject(new VeinError("unreachable", "ルームの一覧を受け取れない"));
  const timer = setTimeout(fail, TIMEOUT);
  let asked = false;
  socket.onmessage = ({ data }) => {
    const message = typeof data === "string" ? parseServerMessage(data) : null;
    if (message?.type === "hello") {
      asked = true;
      socket.send(JSON.stringify({ type: "list" }));
    } else if (message?.type === "list") {
      const rooms = message.rooms.map((room) => ({ ...room, invite: formatInvite({ kind: "public", supernode, roomName: room.name }) }));
      resolve({ open: message.open, rooms });
    } else if (message?.type === "error" && asked && message.reason === "bad-request") {
      resolve({ open: false, rooms: [] }); // 一覧を知らない、前の版。
    }
  };
  socket.onclose = fail;
  return promise.finally(() => {
    clearTimeout(timer);
    socket.close();
  });
}
