// 音声を扱う 1 つのノード。ページの中でも、Worker の中でも、同じものが動く。

import { Kind, readEnvelope, seal, verifyEnvelope, withHops } from "/src/protocol/envelope.ts";
import { createIdentity, readPeer } from "/src/protocol/identity.ts";

export const RATE = 48000;
const ROOM = "AAAAAAAAAAAAAAAAAAAAAA";

/** ページと Worker の時計を揃える。 */
const now = () => performance.timeOrigin + performance.now();

export class VoiceNode {
  #peers = new Map();
  #links = [];
  #seen = new Set();
  /** 確かめている途中のもの。 */
  #checking = new Map();
  #decoders = new Map();
  #closers = [];
  #measuring = false;
  /** 測った結果。captured と arrived は、送り手と連番ごとの時刻。 */
  #report = { captured: new Map(), arrived: new Map(), sent: new Map(), parts: {}, checks: 0, failures: [] };

  async init() {
    this.me = await createIdentity();
    return { id: this.me.nodeId, publicKey: this.me.publicKey };
  }

  async meet(peers) {
    for (const { id, publicKey } of peers) this.#peers.set(id, await readPeer(publicKey));
  }

  /** 隣と繋ぐ。片道の遅れ、揺らぎ、欠落を加える。 */
  link(channel, net) {
    channel.binaryType = "arraybuffer";
    const send = (bytes) => {
      if (Math.random() * 100 < net.loss) return;
      const at = now();
      setTimeout(() => {
        this.#took("タイマー", at);
        if (channel.readyState === "open") channel.send(bytes);
      }, net.delay + Math.random() * net.jitter);
    };
    channel.onmessage = ({ data }) => this.#receive(new Uint8Array(data), send);
    this.#links.push(send);
    return new Promise((resolve) => (channel.readyState === "open" ? resolve() : (channel.onopen = () => resolve())));
  }

  /** port から届く音を、符号化して送る。 */
  talk(port, frame) {
    let count = 0;
    const captured = new Map();
    const encoder = new AudioEncoder({
      error: (error) => this.#report.failures.push(String(error)),
      output: async (chunk) => {
        const body = new Uint8Array(chunk.byteLength);
        chunk.copyTo(body);
        const seq = Math.round(chunk.timestamp / 1000 / frame);
        const key = `${this.me.nodeId} ${seq}`;
        this.#took("符号化", captured.get(seq));
        const at = now();
        const envelope = await seal(this.me, ROOM, { kind: Kind.Audio, maxHops: 8, seq, type: "", typeVersion: 1, format: 0, body });
        this.#took("署名", at);
        if (this.#measuring) {
          this.#report.captured.set(key, captured.get(seq));
          this.#report.sent.set(key, envelope.length);
        }
        captured.delete(seq);
        this.#send(envelope);
      },
    });
    encoder.configure({ codec: "opus", sampleRate: RATE, numberOfChannels: 1, bitrate: 32000, opus: { frameDuration: frame * 1000 } });
    port.onmessage = ({ data }) => {
      const seq = ++count;
      captured.set(seq, now());
      const audio = new AudioData({ format: "f32", sampleRate: RATE, numberOfChannels: 1, numberOfFrames: data.length, timestamp: seq * frame * 1000, data });
      encoder.encode(audio);
      audio.close();
    };
    this.#closers.push(() => encoder.close());
  }

  /** talker の声を復号して、port に渡す。 */
  listen(talker, port, frame) {
    // 復号したものの時刻は、途中が欠けると当てにならない。渡した順に出てくることを使う。
    const order = [];
    const decoder = new AudioDecoder({
      error: (error) => this.#report.failures.push(String(error)),
      output: (data) => {
        const { seq, at } = order.shift();
        this.#took("復号", at);
        const pcm = new Float32Array(data.numberOfFrames);
        data.copyTo(pcm, { planeIndex: 0, format: "f32-planar" });
        port.postMessage({ seq, pcm });
        data.close();
      },
    });
    decoder.configure({ codec: "opus", sampleRate: RATE, numberOfChannels: 1 });
    this.#decoders.set(talker, (seq, body) => {
      order.push({ seq, at: now() });
      decoder.decode(new EncodedAudioChunk({ type: "key", timestamp: seq * frame * 1000, data: body }));
    });
    this.#closers.push(() => decoder.close());
  }

  start() {
    this.#report.parts = {};
    this.#report.checks = 0;
    this.#measuring = true;
  }

  stop() {
    this.#measuring = false;
  }

  report() {
    return this.#report;
  }

  close() {
    for (const close of this.#closers) close();
  }

  async #receive(bytes, from) {
    const envelope = readEnvelope(bytes);
    const peer = this.#peers.get(envelope.sender);
    const key = `${envelope.sender} ${envelope.seq}`;
    if (!peer) return;
    // 同じものは、何人もから続けて届く。1 通目が正しければ、残りは確かめずに捨てる。偽物だったときだけ、次を確かめる。
    while (this.#checking.has(key)) await this.#checking.get(key);
    if (this.#seen.has(key)) return;
    const at = now();
    const checked = verifyEnvelope(peer, ROOM, bytes);
    this.#checking.set(key, checked);
    if (this.#measuring) this.#report.checks++;
    const valid = await checked;
    this.#took("確認", at);
    this.#checking.delete(key);
    if (!valid) return;
    this.#seen.add(key);
    if (this.#decoders.has(envelope.sender)) {
      this.#report.arrived.set(key, now());
      this.#decoders.get(envelope.sender)(envelope.seq, envelope.body);
    }
    if (envelope.hops < envelope.maxHops) this.#send(withHops(bytes, envelope.hops + 1), from);
  }

  #send(bytes, except) {
    for (const link of this.#links) if (link !== except) link(bytes);
  }

  #took(part, from) {
    if (this.#measuring) (this.#report.parts[part] ??= []).push(now() - from);
  }
}

// Worker として起動されたとき。ページから届く {id, name, args} を呼び出しとみなす。
if (globalThis.WorkerGlobalScope && globalThis instanceof WorkerGlobalScope) {
  const node = new VoiceNode();
  onmessage = async ({ data: { id, name, args } }) => {
    try {
      postMessage({ id, value: await node[name](...args) });
    } catch (error) {
      postMessage({ id, error: String(error) });
    }
  };
}

/** Worker の中のノード。VoiceNode と同じように呼べる。 */
export function openWorkerNode() {
  const worker = new Worker("/node.js", { type: "module" });
  const calls = new Map();
  let count = 0;
  let broken;
  worker.onmessage = ({ data: { id, value, error } }) => {
    const { resolve, reject } = calls.get(id);
    calls.delete(id);
    if (error) reject(new Error(error));
    else resolve(value);
  };
  worker.onerror = (event) => {
    broken = new Error(`Worker が動かない: ${event.message}`);
    for (const { reject } of calls.values()) reject(broken);
  };
  return new Proxy({}, {
    get: (_, name) => name === "then" ? undefined : name === "terminate" ? () => worker.terminate() : (...args) =>
      new Promise((resolve, reject) => {
        if (broken) return reject(broken);
        calls.set(++count, { resolve, reject });
        const moved = args.filter((a) => a instanceof MessagePort || a instanceof RTCDataChannel);
        worker.postMessage({ id: count, name, args }, moved);
      }),
  });
}
