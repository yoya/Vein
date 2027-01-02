// アプリ向けの API の型。設計は docs/DESIGN.md の 9 章、使い方は docs/API.md。

import type { ErrorCode } from "../protocol/errors.ts";
import type { MicState } from "./voice.ts";

export interface Profile {
  /** 画面に出す名前。64 文字まで。 */
  name: string;
  /** アプリの名前。例 org.example.chat */
  app: string;
  /**
   * 名前に添える画像。全員に見える。渡すときはどんな大きさでもよく、64×64 までの JPEG に縮めて送る。
   * Member では、縮めたもの。本人が選んだだけなので、同じ画像でも同じ人とは限らない。
   */
  icon?: Blob;
}

export interface Member extends Profile {
  nodeId: string;
  /** その人のアプリが扱える種類。 */
  types: string[];
  /**
   * 同じ人のほかの端末や、入り直した後と同じ値になる。確かめ済みで、名前と違って偽れない。
   * 本人の鍵を使っていない人では undefined。ルームごとに違うので、別のルームの人とは比べられない。
   */
  person?: string;
}

/** 種類ごとの版と、中身の検査。check が false を返したものは、アプリに渡らない。 */
export interface TypeDefinition {
  version: number;
  check(data: unknown, version: number): boolean;
}

export interface JoinOptions {
  profile: Profile;
  /** private room で、画面に出すルーム名。64 文字まで。すでに名前のあるルームでは、使われない。 */
  roomName?: string;
  /** createPersonKey で作った本人の鍵。同じ鍵を使う端末は、同じ人として見える。知られると、なりすまされる。 */
  person?: string;
  /** アプリが独自に使う種類。名前は、自分が持つドメイン名を逆順にしたもので始める。 */
  types?: Record<string, TypeDefinition>;
  /**
   * 大人数のルームで、ほかの人に届くものを次へ渡す役を引き受けるか。
   * 省けば、スマートフォンとタブレットでは断り、ほかでは引き受ける。
   */
  forward?: boolean;
  /** 直接の経路を使わない。試験用。 */
  relayOnly?: boolean;
}

export interface Incoming {
  from: Member;
  type: string;
  version: number;
  /** JSON の値か、Uint8Array。その種類の check を通っている。形は type で見分ける。 */
  data: any;
  /** 自分が受け取った時刻。past なら、渡してくれた人が受け取ったという時刻。 */
  at: Date;
  /** 自分が参加する前か、離れている間に送られたもの。from は、もうルームにいないことがある。 */
  past: boolean;
}

export interface IncomingFile {
  /** 消されたときに、file-remove で見分けるための ID。 */
  id: string;
  from: Member;
  /** 自分だけに宛てられたもの。 */
  direct: boolean;
  name: string;
  /** 送った人の申告。中身と合っているとは限らない。 */
  mime: string;
  size: number;
  /** 画面に出してよい形式の画像か。 */
  isImage: boolean;
  /** 画像の小さなプレビュー。中身を受け取らなくても、すぐ見せられる。 */
  preview: Blob | undefined;
  /** Incoming と同じ。past のときは、中身を持っている人がもういないことがある。 */
  at: Date;
  past: boolean;
  /**
   * 中身を集める。呼ぶまでは何も受け取らない。
   * 画像以外の Blob の type は application/octet-stream になる。HTML などが、アプリの権限で動くのを防ぐため。
   * ふつうは、持っている人みんなから集め、集めた分をほかの人にも配る。
   * onlySender なら、送った人からだけ受け取り、配らない。送った人がルームにいなければ、受け取れない。
   */
  blob(options?: { onProgress?: (ratio: number) => void; onlySender?: boolean }): Promise<Blob>;
}

export interface SendFileOptions {
  /** 1 人だけに送る。 */
  to?: string;
  /** 相手に見せる名前。File なら省ける。 */
  name?: string;
  /** 相手ごとの、受け取った割合（0〜1）。受け取り始めない人の分は呼ばれない。 */
  onProgress?: (progress: { nodeId: string; ratio: number }) => void;
}

export interface RoomEvents {
  "member-join": Member;
  "member-leave": Member;
  /** 誰かが名前を変えた。member は、もう新しい名前になっている。 */
  "member-rename": { member: Member; oldName: string };
  /** 誰かがアイコンを付けたか、変えたか、外した。入った人のアイコンは、member-join で渡される。 */
  "member-icon": Member;
  /** ルーム名が付いたか、変わった。自分で変えたときと、入った直後にほかの人から伝わったときにも起きる。 */
  "room-rename": { name: string };
  /** send で送られたもの。direct は、自分だけに宛てられたもの。 */
  message: Incoming & { direct: boolean };
  /** publish で送られた、最新の値。 */
  value: Incoming;
  /** 誰かがファイルか画像を送った。 */
  file: IncomingFile;
  /** 送った人が、ファイルを消した。id は file で渡したもの。表示しているものを消す。 */
  "file-remove": { id: string };
  /** 声が届き始めた。同じ人でも、マイクを入れ直すか繋ぎ直すたびに起きる。 */
  audio: { from: Member; stream: MediaStream };
  /** マイクを入れていて、声が届いている人。自分は含まない。変わるたびに起きる。大人数のルームでは、全員に話す 4 人と、近くで話す人。 */
  speakers: Member[];
  /**
   * 自分のマイクが入ったか、切れたか、話す順番が変わった。マイクを抜かれたときにも切れる。
   * 大人数のルームで待っている人がいると、5 分で切れる。近くの人にだけ話しているときは切れない。
   */
  mic: MicState;
  /** このアプリが扱えない種類。 */
  unknown: { from: Member; type: string; version: number };
  /** 届かずに失われたメッセージの数。 */
  gap: { from: Member; count: number };
  /** public room の作成者が決まったか、替わった。nodeId は自分のこともある。 */
  "owner-change": { nodeId: string };
  reconnecting: undefined;
  reconnected: undefined;
  "security-error": { nodeId: string; detail: string };
  /** 戻れない理由で終わった。leave() では起きない。 */
  closed: { reason: ErrorCode };
}

/** 自分のマイク。 */
export interface Mic extends Readonly<MicState> {
  /**
   * 話し始める。利用者に許可を求めて、マイクを開く。大人数のルームでは、順番が来て話し始めるまで待つ。
   * 待つ間に release を呼ぶと、話さずに終わる。
   * track を渡すと、マイクの代わりにそれを送る。渡した track は、release しても止めない。
   * scope を near にすると、setNear で選んだ人にだけ話す。順番を待たず、離れた所で何組でも同時に話せる。
   * 大人数のルームでは、互いに選んでいる人の間でだけ聞こえる。
   */
  request(options?: { track?: MediaStreamTrack; scope?: "all" | "near" }): Promise<void>;
  /** 話すのをやめ、マイクを閉じる。 */
  release(): void;
}
