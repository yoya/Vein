// ピアリレーのルームの音声。署名・符号化・次へ渡す処理を、画面の処理に邪魔されないよう、Worker で行う。
// 設計は docs/DESIGN.md の 8.2。

import type { Bytes } from "../protocol/bytes.ts";
import { Kind, MAX_HOPS, readEnvelope, seal, verifyEnvelope, withHops } from "../protocol/envelope.ts";
import type { Envelope } from "../protocol/envelope.ts";
import { openIdentity, readPeer } from "../protocol/identity.ts";
import type { Identity, Peer } from "../protocol/identity.ts";
import { isNext } from "./next.ts";
import { FRAME, FRAME_SIZE, SAMPLE_RATE } from "./relay-voice.ts";
import type { FromWorker, ToWorker } from "./relay-voice.ts";

const BITRATE = 32_000;
/** 1 回分の上限。32 kbps の 40 ミリ秒は、約 160 バイト。 */
const MAX_BODY = 1000;
/** 同じものかどうかを覚えておく数。これより古いものは、遅すぎるので捨てる。 */
const REMEMBERED = 64;
/** 1 人から毎秒に受け取る数。正しい送り手は 25 回。 */
const MAX_RATE = 40;
const MAX_BUFFERED = 16 * 1024;

const scope = globalThis as unknown as {
  onmessage: (event: { data: ToWorker }) => void;
  postMessage(message: FromWorker): void;
};

interface Speaker {
  latest: number;
  seen: Set<number>;
  /** 確かめている途中のもの。 */
  checking: Map<number, Promise<boolean>>;
  allowance: number;
  countedAt: number;
}

const peers = new Map<string, Promise<Peer | null>>();
const links = new Map<string, RTCDataChannel>();
const speakers = new Map<string, Speaker>();
const players = new Map<string, { play(seq: number, body: Bytes): void; close(): void }>();
let me: Promise<Identity>;
let roomId: string;
let allowed = new Set<string>();
let forward = false;
let next: string[] = [];
let seq = 0;
let stopTalking = () => {};

scope.onmessage = ({ data }) => {
  switch (data.type) {
    case "start":
      me = openIdentity(data.privateKey, data.publicKey);
      roomId = data.roomId;
      return;
    case "peer":
      return void peers.set(data.nodeId, readPeer(data.publicKey));
    case "gone":
      peers.delete(data.nodeId);
      return void speakers.delete(data.nodeId);
    case "link":
      return link(data.nodeId, data.channel);
    case "unlink":
      links.get(data.nodeId)?.close();
      return void links.delete(data.nodeId);
    case "role":
      allowed = new Set(data.speakers);
      forward = data.forward;
      next = data.peers;
      return;
    case "listen":
      players.get(data.nodeId)?.close();
      return void players.set(data.nodeId, openPlayer(data.port));
    case "unlisten":
      players.get(data.nodeId)?.close();
      return void players.delete(data.nodeId);
    case "talk":
      stopTalking();
      return void (stopTalking = talk(data.port));
    case "hush":
      stopTalking();
      stopTalking = () => {};
  }
};

function link(nodeId: string, channel: RTCDataChannel): void {
  channel.binaryType = "arraybuffer";
  channel.onmessage = ({ data }) => {
    if (typeof data === "string") scope.postMessage({ type: "violation", nodeId });
    else void receive(nodeId, new Uint8Array(data));
  };
  links.set(nodeId, channel);
}

async function receive(from: string, bytes: Bytes): Promise<void> {
  const envelope = readEnvelope(bytes);
  if (envelope === "unknown") return;
  if (envelope === "malformed" || envelope.kind !== Kind.Audio || envelope.body.length > MAX_BODY) {
    return scope.postMessage({ type: "violation", nodeId: from });
  }
  // 枠を持たない人の声は、聞かず、次へも渡さない。一覧が先に変わることもあるので、誤りとは数えない。
  const peer = await peers.get(envelope.sender);
  if (!peer || !allowed.has(envelope.sender)) return;
  if (!(await isNew(from, peer, envelope, bytes))) return;
  if (forward && envelope.hops < envelope.maxHops) send(withHops(bytes, envelope.hops + 1), from);
  players.get(envelope.sender)?.play(envelope.seq, envelope.body);
}

/** 初めて届いた、本人のものか。 */
async function isNew(from: string, peer: Peer, { sender, seq }: Envelope, bytes: Bytes): Promise<boolean> {
  let speaker = speakers.get(sender);
  if (!speaker) {
    speaker = { latest: 0, seen: new Set(), checking: new Map(), allowance: MAX_RATE, countedAt: 0 };
    speakers.set(sender, speaker);
  }
  const { seen, checking } = speaker;
  // 同じものは、何人もから続けて届く。1 通目が正しければ、残りは確かめずに捨てる。偽物だったときだけ、次を確かめる。
  for (let busy = checking.get(seq); busy; busy = checking.get(seq)) await busy;
  if (seen.has(seq) || seq <= speaker.latest - REMEMBERED) return false;
  const now = performance.now();
  speaker.allowance = Math.min(MAX_RATE, speaker.allowance + ((now - speaker.countedAt) / 1000) * MAX_RATE);
  speaker.countedAt = now;
  if (speaker.allowance < 1) return false;
  speaker.allowance--;
  const checked = verifyEnvelope(peer, roomId, bytes);
  checking.set(seq, checked);
  const valid = await checked;
  checking.delete(seq);
  if (!valid) {
    speaker.allowance++; // 偽物のせいで、本人の声を捨てない。
    scope.postMessage({ type: "violation", nodeId: from });
    return false;
  }
  seen.add(seq);
  speaker.latest = Math.max(speaker.latest, seq);
  for (const old of seen) if (old <= speaker.latest - REMEMBERED) seen.delete(old);
  return true;
}

/** from があれば、その人から受け取ったものを次へ渡す。 */
function send(bytes: Bytes, from?: string): void {
  for (const [nodeId, channel] of links) {
    if (from !== undefined && (nodeId === from || !isNext(nodeId, next, links.size))) continue;
    // たまった声は、届いても遅すぎる。
    if (channel.readyState === "open" && channel.bufferedAmount < MAX_BUFFERED) channel.send(bytes);
  }
}

/** port から届く音を送る。戻り値を呼ぶと止める。 */
function talk(port: MessagePort): () => void {
  const encoder = new AudioEncoder({
    error: (error) => console.error("vein: 音声の符号化の誤り", error),
    output: async (chunk) => {
      const body = new Uint8Array(chunk.byteLength);
      chunk.copyTo(body);
      const number = Math.round(chunk.timestamp / 1000 / FRAME);
      send(await seal(await me, roomId, { kind: Kind.Audio, maxHops: MAX_HOPS, seq: number, type: "", typeVersion: 1, format: 0, body }));
    },
  });
  encoder.configure({
    codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate: BITRATE, opus: { frameDuration: FRAME * 1000 },
  });
  port.onmessage = ({ data }) => {
    const timestamp = ++seq * FRAME * 1000;
    const audio = new AudioData({ format: "f32", sampleRate: SAMPLE_RATE, numberOfChannels: 1, numberOfFrames: FRAME_SIZE, timestamp, data });
    if (encoder.state === "configured") encoder.encode(audio);
    audio.close();
  };
  return () => {
    port.close();
    if (encoder.state !== "closed") encoder.close();
  };
}

function openPlayer(port: MessagePort) {
  // 復号したものの時刻は、途中が欠けると当てにならない。渡した順に出てくることを使う。
  let order: number[] = [];
  let decoder: AudioDecoder;
  const open = () => {
    order = [];
    decoder = new AudioDecoder({
      error: () => {}, // 次に届いたときに、開き直す。
      output: (data) => {
        const pcm = new Float32Array(data.numberOfFrames);
        data.copyTo(pcm, { planeIndex: 0, format: "f32-planar" });
        port.postMessage({ seq: order.shift(), pcm }, [pcm.buffer]);
        data.close();
      },
    });
    decoder.configure({ codec: "opus", sampleRate: SAMPLE_RATE, numberOfChannels: 1 });
  };
  open();
  return {
    play(seq: number, body: Bytes) {
      // 正しい署名の付いた、壊れた音声が届くこともある。
      if (decoder.state === "closed") open();
      order.push(seq);
      decoder.decode(new EncodedAudioChunk({ type: "key", timestamp: seq * FRAME * 1000, data: body }));
    },
    close() {
      port.postMessage("stop");
      if (decoder.state !== "closed") decoder.close();
    },
  };
}
