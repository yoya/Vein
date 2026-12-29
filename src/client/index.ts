// アプリから使うもの。

export { Room, createRoom, describeInvite, joinRoom } from "./room.ts";
export type { Incoming, JoinOptions, Member, Profile, RoomEvents, TypeDefinition } from "./room.ts";
export { VeinError } from "../protocol/errors.ts";
export type { ErrorCode } from "../protocol/errors.ts";
