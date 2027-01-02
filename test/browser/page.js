// ブラウザの中で動く試験。1 つのページの中で、必要な数のノードを動かす。

import { Mesh } from "/src/client/mesh.ts";
import { fromBase64Url } from "/src/protocol/bytes.ts";
import { VeinError, createPersonKey, createRoom, describeInvite, joinRoom, listRooms } from "/src/client/index.ts";
import { createIdentity, readPeer } from "/src/protocol/identity.ts";
import { createRoomKey, openPrivateRoom } from "/src/protocol/room.ts";
import { formatInvite } from "/src/protocol/invite.ts";
import { addDevice, createMe, createRegistry, idOf, removeDevice, resolve } from "/apps/common/registry.ts";

const config = await (await fetch("/config")).json();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const control = (name) => fetch(`/control/${name}`, { method: "POST" });

function check(value, what) {
  if (!value) throw new Error(what);
}

/** 最後に待ったこと。終わらない試験が、どこで止まったかを知るため。 */
let lastWait = "";
async function until(what, condition, ms = 15000) {
  lastWait = what;
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`${ms / 1000} 秒以内に起きない: ${what}`);
    await sleep(20);
  }
}

// 試験の窓が隠れていても、画面を開いているものとして動かす。
Object.defineProperty(document, "visibilityState", { get: () => "visible" });

const connections = [];
/** 中継の利用者名から、ノードの公開鍵を引く。どの接続がどのノードのものかを知るため。 */
const owners = new Map();
const Native = RTCPeerConnection;
globalThis.RTCPeerConnection = class extends Native {
  constructor(config) {
    super(config);
    this.owner = owners.get(config.iceServers[0].username);
    this.channels = [];
    connections.push(this);
  }
  createDataChannel(...args) {
    const channel = super.createDataChannel(...args);
    this.channels.push(channel);
    return channel;
  }
};

const NativeSocket = WebSocket;
const sockets = [];
/** config.strict のスーパーノードに繋げないようにする。ほかの試験は、同じページで並行に動いている。 */
let offline = false;
globalThis.WebSocket = class extends NativeSocket {
  constructor(url) {
    super(offline && url === config.strict ? config.nobody : url);
    sockets.push(this);
    this.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      if (message.type === "welcome") owners.set(message.turn.username, this.publicKey);
    });
  }
  send(text) {
    const message = JSON.parse(text);
    if (message.type === "join") this.publicKey = message.publicKey;
    super.send(text);
  }
};

const all = [];
async function join(supernode, roomKey, options = {}) {
  const log = [];
  const data = [];
  const mesh = await Mesh.join({
    supernode, identity: await createIdentity(), room: await openPrivateRoom(roomKey), ...options,
    onMemberJoin: (peer) => log.push(`join ${peer.nodeId}`),
    onMemberLeave: (id) => log.push(`leave ${id}`),
    onLinkOpen: (id) => log.push(`open ${id}`),
    onLinkLost: (id) => log.push(`lost ${id}`),
    onReconnecting: () => log.push("reconnecting"),
    onReconnected: () => log.push("reconnected"),
    onSecurityError: (detail) => log.push(`security ${detail}`),
    onClosed: (reason) => log.push(`closed ${reason}`),
    onData: (from, channel, value) => data.push({ from, channel, value }),
  });
  all.push(mesh);
  const count = (prefix) => log.filter((l) => l.startsWith(prefix)).length;
  return { mesh, log, data, count, id: mesh.nodeId };
}

const joinMany = (n, supernode, options) => {
  const key = createRoomKey();
  return Promise.all(Array.from({ length: n }, () => join(supernode, key, options)));
};
const connected = (nodes) =>
  until(`${nodes.length} ノードが全員と繋がる`, () =>
    nodes.every((a) => nodes.every((b) => a === b || a.mesh.isOpen(b.id))));

/** 全員が全員に、4 つの通り道のすべてで送り、送り手どおりに届くことを確かめる。 */
async function exchange(nodes) {
  for (const node of nodes) node.data.length = 0;
  for (const a of nodes) {
    for (const b of nodes) {
      if (a === b) continue;
      check(a.mesh.send(b.id, "ctl", `c${a.id}`), "ctl を送れない");
      check(a.mesh.send(b.id, "msg", `m${a.id}`), "msg を送れない");
      check(a.mesh.send(b.id, "bulk", new Uint8Array(16384).fill(7)), "bulk を送れない");
      check(a.mesh.send(b.id, "rt", `r${a.id}`), "rt を送れない");
    }
  }
  const expected = (nodes.length - 1) * 4;
  await until("全員に届く", () => nodes.every((n) => n.data.length >= expected));
  for (const node of nodes) {
    check(node.data.length === expected, "余分に届いた");
    for (const { from, channel, value } of node.data) {
      if (channel === "bulk") check(value.byteLength === 16384 && new Uint8Array(value)[9] === 7, "bulk の中身が違う");
      else check(value === channel[0] + from, "送り手が違う");
    }
  }
}

/** ブラウザをまたぐルーム。WebKit は 1 人、残りは Chrome。実際の使い方と同じく、WebKit は 1 ページに 1 ノード。 */
async function cross(total, key, options) {
  if (!config.both) return "ブラウザが 1 種類なので省略";
  const mine = config.engine === "webkit" ? 1 : total - 1;
  const nodes = await Promise.all(Array.from({ length: mine }, () => join(config.main, fromBase64Url(key), options)));
  const others = (n) => n.mesh.members.filter((id) => n.mesh.isOpen(id));
  await until(`${total} ノードが全員と繋がる`, () => nodes.every((n) => others(n).length === total - 1), 25000);
  for (const n of nodes) for (const id of others(n)) n.mesh.send(id, "msg", n.id);
  await until("全員から届く", () => nodes.every((n) => n.data.length === total - 1));
  check(nodes.every((n) => n.data.every((d) => d.value === d.from)), "送り手が違う");
  const path = await nodes[0].mesh.path(nodes[0].mesh.members.at(-1));
  check(!options.relayOnly || path === "relay - relay", `経路が違う: ${path}`);
  await sleep(1500); // 送ったものが相手に届く前に、閉じてしまわないように。
  check(nodes.every((n) => n.count("security") === 0), "誤ってすり替えと判断した");
  return path;
}

const TYPES = {
  "org.example.point": { version: 2, check: (d) => typeof d?.x === "number" },
  "org.example.bytes": { version: 1, check: (d) => d instanceof Uint8Array },
};

/** アプリ向けの API で、同じルームに入る。 */
async function openRooms(names, types = TYPES, { supernode = config.main, ...more } = {}) {
  const rooms = [];
  let invite;
  for (const name of names) {
    const options = { profile: { name, app: "org.example.test" }, types, ...more };
    if (invite) rooms.push(await joinRoom(`https://example.org/app/${invite}`, options));
    else {
      const created = await createRoom({ supernode, ...options });
      invite = created.invite;
      rooms.push(created.room);
    }
    const room = rooms.at(-1);
    room.log = [];
    for (const e of ["member-join", "member-leave", "message", "value", "unknown", "gap", "security-error", "room-rename", "file", "file-remove"]) {
      room.on(e, (value) => room.log.push({ e, value }));
    }
    room.got = (e) => room.log.filter((l) => l.e === e).map((l) => l.value);
    all.push(room);
  }
  await until("全員の名前が分かる", () => rooms.every((r) => r.members.length === names.length - 1));
  return { rooms, invite };
}
const codeOf = (promise) => promise.then(() => "成功", (e) => e.code);

/** 圧縮や偶然の一致が起きないデータ。 */
function noise(size) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
  return bytes;
}
const digest = async (blob) => new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())).join();
const path = async (room) => (await room.stats()).map((s) => s.path).join();

/** 別のページを、同じ窓の中の枠で開く。同じブラウザのタブどうしの知らせを止め、別の端末のように扱う。戻すには RealChannel を使う。 */
async function openFrame(url) {
  const frame = document.createElement("iframe");
  // 窓からはみ出すと、WebKit が描画を 10 秒に 1 回まで間引く。
  frame.style = "position: fixed; top: 0; left: 0; width: 400px; height: 600px";
  frame.src = url;
  document.body.append(frame);
  const separate = ({ target }) => {
    if (!target.contentWindow) return;
    const page = target.contentWindow;
    page.RealChannel = page.BroadcastChannel;
    page.BroadcastChannel = class { postMessage() {} };
    page.document.addEventListener("load", separate, true); // アプリが中に開く、ほかのルームの枠。
  };
  frame.addEventListener("load", separate);
  await new Promise((resolve) => (frame.onload = resolve));
  const find = (selector) => frame.contentDocument.querySelector(selector);
  const text = (selector) => find(selector)?.innerText ?? "";
  return { frame, find, text, page: frame.contentWindow };
}
async function openChat(name, hash = "", page = `/chat?supernode=${encodeURIComponent(config.main)}&`) {
  const chat = await openFrame(`${page}name=${name}${hash}`);
  // 試験では、ファイルを本当には保存しない。
  chat.saved = [];
  const hook = () => (chat.page.HTMLAnchorElement.prototype.click = function () { chat.saved.push(this.download); });
  hook();
  chat.frame.addEventListener("load", hook); // 一覧で選ぶと、読み込み直される。
  await until("名前の欄が出る", () => chat.find("dialog[open]"));
  return chat;
}
/** 無音に近い WAV。長さは秒。 */
const wav = (page, name, seconds) => {
  const rate = 8000;
  const data = new DataView(new ArrayBuffer(44 + rate * seconds));
  const text = (at, value) => [...value].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF"), text(8, "WAVEfmt "), text(36, "data");
  for (const [at, value] of [[4, data.byteLength - 8], [16, 16], [24, rate], [28, rate], [40, rate * seconds]]) data.setUint32(at, value, true);
  for (const [at, value] of [[20, 1], [22, 1], [32, 1], [34, 8]]) data.setUint16(at, value, true);
  for (let i = 44; i < data.byteLength; i++) data.setUint8(i, 128 + (i % 20 < 10 ? 1 : 0));
  return new page.File([data], name, { type: "audio/wav" });
};
/** 曲名などの情報が付いていない、無音の MP3。1 フレームは 1152 サンプル。 */
const mp3 = (page, name, seconds) => {
  const frame = new Uint8Array(417);
  frame.set([0xff, 0xfb, 0x90, 0xc4]);
  return new page.File(Array(Math.ceil((seconds * 44100) / 1152)).fill(frame), name, { type: "audio/mpeg" });
};
/** ファイルを選ぶ欄に入れる。 */
function choose(page, picker, files) {
  const data = new page.DataTransfer();
  for (const file of files) data.items.add(file);
  picker.files = data.files;
  picker.dispatchEvent(new page.Event("change"));
}
/** 聞かれたことに答えて入る。空の欄は、ルーム名だけのはず。一覧が出たら、非公開ルームを作る。 */
const enter = (chat, roomName = "試験") => until("入る", () => {
  if (!chat.find("dialog")) {
    chat.find("#rooms.lobby > div > button:last-child")?.click();
    return chat.find("#me");
  }
  if (!chat.find("dialog[open]")) return false; // 開く前に押すと、ただのフォームとして送られ、ページが移る。
  const input = chat.find("dialog input:enabled");
  if (input && !input.value) input.value = roomName;
  chat.find("dialog button:enabled")?.click();
});

/** 入っている自分の名前。ボタンの説明に出る。 */
const myName = (app) => app.find("#me")?.title.split(" として")[0];

/** 枠の中での保存を、枠の中だけに閉じ込め、本人の鍵を差し替える。保存先は、並んで動くほかの試験と共通なので。 */
function usePerson({ page }, person = null) {
  const stored = { person, devices: null, "device-id": null, "person-removed": null, "device-registry": null };
  const { getItem } = page.Storage.prototype;
  page.Storage.prototype.removeItem = (key) => void (stored[key] = null);
  page.Storage.prototype.getItem = function (key) { return key in stored ? stored[key] : getItem.call(this, key); };
  page.Storage.prototype.setItem = (key, value) => void (stored[key] = value);
  return stored;
}

/** 1 つを使い回す。多く作ると、重くなる。 */
let context;
function openAudio() {
  context ??= new AudioContext();
  context.resume();
  return context;
}
/** 決まった高さの音。 */
function tone(frequency) {
  openAudio();
  const oscillator = new OscillatorNode(context, { frequency });
  const volume = new GainNode(context, { gain: 0.3 });
  const out = context.createMediaStreamDestination();
  oscillator.connect(volume).connect(out);
  oscillator.start();
  return { track: out.stream.getAudioTracks()[0], volume };
}
/** 本物のマイクの代わりに、合成した音を渡す。 */
function fakeMicrophone({ page }, getUserMedia) {
  Object.defineProperty(page.navigator, "mediaDevices", { value: { getUserMedia } });
}
/** 届いた音を調べる。 */
function listen(stream) {
  // Chrome は、audio 要素にも繋がないと、相手の音声を AudioContext に流さない。
  const element = Object.assign(new Audio(), { srcObject: stream, muted: true });
  element.play().catch(() => {});
  openAudio();
  const analyser = new AnalyserNode(context, { fftSize: 2048 });
  context.createMediaStreamSource(stream).connect(analyser);
  const bins = new Float32Array(analyser.frequencyBinCount);
  const wave = new Float32Array(256);
  const level = (frequency) => {
    analyser.getFloatFrequencyData(bins);
    return bins[Math.round((frequency * analyser.fftSize) / context.sampleRate)];
  };
  return {
    hears: (frequency) => level(frequency) > -50,
    silent: () => (analyser.getFloatFrequencyData(bins), Math.max(...bins) < -70),
    loud: () => (analyser.getFloatTimeDomainData(wave), wave.some((v) => Math.abs(v) > 0.05)),
  };
}
/** 届いた声を、送った人の名前ごとに調べられるようにする。 */
function hearAll(room) {
  room.ears = {};
  room.audioCount = 0;
  room.on("audio", ({ from, stream }) => {
    room.audioCount++;
    room.ears[from.name] = listen(stream);
  });
  room.speaking = "";
  room.on("speakers", (list) => (room.speaking = list.map((m) => m.name).sort().join()));
  return room;
}

const tests = {
  async "アプリのホワイトボード：線・途中の線・消去・引き継ぎが全員で同じになり、チャットとも同じルームで動く"() {
    const page = (name, folder = "board", hash = "") =>
      openFrame(`/${folder}?supernode=${encodeURIComponent(config.main)}&name=${name}${hash}`);
    const start = async (frame) => {
      await until("名前の欄が出る", () => frame.find("dialog[open]"));
      await enter(frame);
      if (!frame.find("canvas")) return frame;
      frame.page.confirm = () => true;
      frame.find("canvas").setPointerCapture = () => {}; // 作り物の操作では、捕まえられない。
      return frame;
    };
    const pointer = (frame, type, x, y) => {
      const canvas = frame.find("canvas");
      const box = canvas.getBoundingClientRect();
      const at = { clientX: box.left + (x / 1600) * box.width, clientY: box.top + (y / 1000) * box.height };
      canvas.dispatchEvent(new frame.page.PointerEvent(`pointer${type}`, { pointerId: 1, ...at }));
    };
    const draw = (frame, ...points) => {
      pointer(frame, "down", ...points[0]);
      for (const p of points.slice(1)) pointer(frame, "move", ...p);
      pointer(frame, "up", ...points.at(-1));
    };
    const pick = (frame, i) => frame.frame.contentDocument.querySelectorAll("#tools input")[i].click();
    /** その場所の色。何もなければ空。 */
    const color = (frame, x, y) => {
      const [r, g, b, a] = frame.find("canvas").getContext("2d").getImageData(x, y, 1, 1).data;
      return a < 200 ? "" : r > 180 ? "赤" : b > 180 ? "青" : "黒";
    };
    const a = await start(await page("Alice"));
    const hash = a.page.location.hash;
    draw(a, [100, 100], [300, 100]);
    const b = await start(await page("Bob", "board", hash));
    await until("後から入っても見える", () => color(b, 200, 100) === "黒");
    pick(b, 1);
    draw(b, [100, 200], [300, 200]);
    pick(b, 2);
    draw(b, [500, 500]);
    await until("線と点が届く", () => color(a, 200, 200) === "赤" && color(a, 500, 500) === "青");

    // 元に戻す・やり直すは、自分が引いた線だけ。長くて 2 本に分かれた線も、1 回で戻る。
    check(a.find("#redo").disabled && !a.find("#undo").disabled, "使えないボタンが使える");
    draw(a, ...Array.from({ length: 500 }, (_, i) => [100 + i * 2, 450]));
    await until("長い線が届く", () => color(b, 200, 450) === "黒" && color(b, 1050, 450) === "黒");
    a.find("#undo").click();
    await until("全員の画面で、1 回で戻る", () => [a, b].every((f) => color(f, 200, 450) === "" && color(f, 1050, 450) === "" && color(f, 200, 200) === "赤"));
    a.find("#undo").click();
    await until("前の線も戻る", () => [a, b].every((f) => color(f, 200, 100) === ""));
    check(a.find("#undo").disabled, "ほかの人の線を戻せる");
    const d = await start(await page("Dan", "board", hash));
    await until("後から来た人には、戻した線が出ない", () => color(d, 200, 200) === "赤" && color(d, 200, 100) === "" && color(d, 200, 450) === "");
    const press = (init) => a.page.document.body.dispatchEvent(new a.page.KeyboardEvent("keydown", { ctrlKey: true, bubbles: true, ...init }));
    press({ key: "Z", shiftKey: true });
    a.find("#redo").click();
    await until("やり直せる", () => [a, b, d].every((f) => color(f, 200, 100) === "黒" && color(f, 200, 450) === "黒" && color(f, 1050, 450) === "黒"));
    press({ key: "z" });
    await until("キーでも戻る", () => [a, b, d].every((f) => color(f, 200, 450) === "" && color(f, 200, 100) === "黒"));
    draw(a, [700, 100], [900, 100]);
    check(a.find("#redo").disabled, "描いた後もやり直せる");
    d.frame.remove();

    pointer(b, "down", 100, 300);
    pointer(b, "move", 300, 300);
    await until("引いている途中も見える", () => color(a, 200, 300) === "青");
    a.find("#clear").click();
    await until("消える", () => ["100", "200"].every((y) => color(b, 200, Number(y)) === ""));
    pointer(b, "up", 300, 300);
    check(a.find("#undo").disabled && a.find("#redo").disabled, "消した線を戻せる");
    await until("消した後に引き終えた線は残る", () => color(a, 200, 300) === "青" && color(b, 200, 300) === "青");

    // 履歴に残る 500 通より多く、線を引く。最初の線は、履歴からは消える。
    const room = await joinRoom(hash, {
      profile: { name: "Many", app: "org.example.board" },
      types: { "org.example.board.sheet": { version: 1, check: () => true } },
    });
    all.push(room);
    const stroke = (i) => ({ id: `many${i}`, n: 100 + i, color: "#dd3333", points: [i, 600, i, 900] });
    for (let i = 0; i < 560; i++) {
      await room.send("org.example.board.sheet", { page: 1, strokes: [stroke(i * 2)] });
      if (i % 50 === 0) await sleep(20);
    }
    await until("全部の線が届く", () => color(a, 0, 700) === "赤" && color(b, 1118, 700) === "赤");
    // 前の紙の線は、後から届いても出ない。壊れたものも無視する。
    await room.send("org.example.board.sheet", { page: 0, strokes: [{ ...stroke(1), points: [1300, 100, 1500, 100] }] });
    await room.send("org.example.board.sheet", { page: 1, strokes: [{ ...stroke(3), points: [1300, 200, 9999, 200] }] });
    await room.send("org.example.board.sheet", { page: 1, strokes: [{ ...stroke(5), points: [1300, 300, 1500, 300] }] });
    await until("続きが届く", () => color(a, 1400, 300) === "赤");
    check(color(a, 1400, 100) === "" && color(a, 1400, 200) === "", "出してはいけない線が出た");
    room.leave();
    const c = await start(await page("Carol", "board", hash));
    await until("消えた履歴の分も引き継がれる", () => color(c, 0, 700) === "赤" && color(c, 200, 300) === "青");

    // 別のアプリと、同じルームに入る。
    const chat = await start(await page("Dave", "chat", hash));
    await until("互いに見える", () => chat.text("summary") === "自分とほか 3 人");
    chat.find("[name=text]").value = "こんにちは";
    chat.find("#compose").requestSubmit();
    await until("チャットの文字が、ホワイトボードに出る", () => [a, b, c].every((f) => f.text("#text") === "Dave: こんにちは"));
    draw(a, [1300, 500], [1500, 500]);
    await until("チャットの人がいても描ける", () => color(c, 1400, 500) === "黒");
    check(!chat.text("#log").includes("sheet") && chat.find("#compose"), "チャットが、知らない種類で乱れた");
    check(a.find("body").scrollWidth <= 400, "横にはみ出した");
    const link = [...a.frame.contentDocument.querySelectorAll("nav a")].map((l) => l.href);
    check(link.length === 4 && link.every((l) => l.endsWith(hash)), "ほかのアプリへのリンクが違う");
    for (const f of [a, b, c, chat]) f.frame.remove();
  },

  async "音声：話者ごとに別々に届き、止める・後から入る・ブロックする・繋ぎ直すと、そのとおりになる"() {
    const { rooms: [a, b, c], invite } = await openRooms(["A", "B", "C"]);
    for (const room of [a, b, c]) hearAll(room);
    const mic = [];
    a.on("mic", ({ on }) => mic.push(on));
    await Promise.all([a.mic.request({ track: tone(600).track }), b.mic.request({ track: tone(1500).track })]);
    await until("2 人の声が届く", () => c.speaking === "A,B" && c.ears.A.hears(600) && c.ears.B.hears(1500));
    check(!c.ears.A.hears(1500) && !c.ears.B.hears(600), "声が混ざった");
    await until("話す人同士にも届く", () => a.speaking === "B" && a.ears.B.hears(1500) && b.ears.A?.hears(600));

    const late = hearAll(await joinRoom(invite, { profile: { name: "Late", app: "org.example.test" } }));
    all.push(late);
    await until("後から来た人にも届く", () => late.speaking === "A,B" && late.ears.A.hears(600) && late.ears.B.hears(1500));

    c.block(a.nodeId);
    await until("ブロックすると止まる", () => c.speaking === "B" && c.ears.A.silent());
    c.unblock(a.nodeId);
    await until("解除すると戻る", () => c.speaking === "A,B" && c.ears.A.hears(600));

    // A の接続をすべて切る。
    for (const connection of connections) {
      const owner = await readPeer(fromBase64Url(connection.owner));
      if (owner.nodeId === a.nodeId) connection.channels[0].close();
    }
    await until("切れたら、話していないとみなす", () => c.speaking === "B");
    await until("繋ぎ直すと戻る", () => c.speaking === "A,B" && c.ears.A.hears(600) && a.speaking === "B" && a.ears.B.hears(1500));

    a.mic.release();
    await until("止めると届かない", () => [b, c, late].every((r) => !r.speaking.includes("A") && r.ears.A.silent()));
    check(mic.join() === "true,false" && !a.mic.on, `自分のマイクの知らせが違う: ${mic}`);
    const { track } = tone(600);
    await a.mic.request({ track });
    await until("もう一度話せる", () => c.speaking === "A,B" && c.ears.A.hears(600));
    a.leave();
    await until("去ると止まる", () => c.speaking === "B");
    check(track.readyState === "live", "アプリが渡した音声を止めた");
    check(await codeOf(a.mic.request({ track })) === "left", "離れた後に話せた");
  },

  async "音声：マイクが切れていると言いながら送られた音は、鳴らさない"() {
    const { rooms: [a, b] } = await openRooms(["A", "B"]);
    hearAll(b);
    for (const connection of connections) {
      const owner = await readPeer(fromBase64Url(connection.owner));
      if (owner.nodeId !== a.nodeId) continue;
      const [ctl] = connection.channels;
      const send = ctl.send.bind(ctl);
      ctl.send = (data) => data.includes('"mic"') || send(data);
    }
    await a.mic.request({ track: tone(600).track });
    const [connection] = await Promise.all(connections.map(async (c) =>
      (await readPeer(fromBase64Url(c.owner))).nodeId === b.nodeId && c)).then((list) => list.filter(Boolean));
    const received = async () => [...(await connection.getStats()).values()].find((s) => s.type === "inbound-rtp")?.packetsReceived ?? 0;
    for (let i = 0; i < 100 && (await received()) < 20; i++) await sleep(50);
    check((await received()) >= 20, "音が送られていない");
    check(b.speaking === "" && b.audioCount === 0, "話していると知らせた");
    check(connection.getReceivers().every((r) => !r.track.enabled), "鳴る状態になっている");
  },

  async "音声：中継だけでも届き、遅れは 0.3 秒以内"() {
    const { rooms: [a, b] } = await openRooms(["A", "B"], TYPES, { relayOnly: true });
    hearAll(b);
    const { track, volume } = tone(600);
    await a.mic.request({ track });
    await until("届く", () => b.ears.A?.hears(600));
    check((await path(a)) === "relay - relay", "中継を通っていない");
    const delays = [];
    for (let i = 0; i < 7; i++) {
      volume.gain.value = 0;
      await until("静かになる", () => !b.ears.A.loud());
      await sleep(300);
      const at = performance.now();
      volume.gain.value = 0.3;
      while (!b.ears.A.loud() && performance.now() - at < 3000) await sleep(2);
      delays.push(performance.now() - at);
    }
    const median = delays.sort((x, y) => x - y)[3];
    check(median < 300, `遅い: ${delays.map(Math.round)}`);
    return `中央値 ${Math.round(median)} ミリ秒（${Math.round(delays[0])}〜${Math.round(delays[6])}）`;
  },

  async "音声：10 人が同時に話しても、全員に全員の声が別々に届く"() {
    if (config.engine === "webkit") return "Chrome だけで試す（WebKit は 1 ページに多くの接続を置けない）";
    const names = [..."ABCDEFGHIJ"];
    const { rooms } = await openRooms(names);
    rooms.forEach(hearAll);
    const pitch = (i) => 500 + i * 300;
    await Promise.all(rooms.map((room, i) => room.mic.request({ track: tone(pitch(i)).track })));
    const others = (i) => names.filter((_, j) => j !== i);
    await until("全員に届く", () => rooms.every((room, i) => others(i).every((name) =>
      room.ears[name]?.hears(pitch(names.indexOf(name))))), 25000);
    check(rooms.every((room, i) => room.speaking === others(i).join()), "話している人の一覧が違う");
    for (const room of rooms) room.leave();
  },

  async "ピアリレー：人数が増えると切り替わり、文字・1 人宛て・ファイルが、繋がっていない人にも届く"() {
    const names = [..."ABCDEFGHIJKL"].slice(0, config.engine === "webkit" ? 5 : 12);
    const texts = (room) => room.got("message").filter((m) => m.type === "vein.text").map((m) => m.data.text);
    // Chrome では、既定の人数（11 人）で切り替わることを確かめる。
    const supernode = config.engine === "webkit" ? config.crowded : config.main;
    const { rooms, invite } = await openRooms(names.slice(0, 3), TYPES, { supernode });
    await rooms[0].send("vein.text", { text: "少人数" });
    const sending = (async () => {
      for (let i = 0; i < 30; i++) {
        await rooms[0].send("vein.text", { text: `途中 ${i}` });
        await sleep(100);
      }
    })();
    for (const name of names.slice(3)) {
      const room = await joinRoom(invite, { profile: { name, app: "org.example.test" }, types: TYPES });
      room.log = [];
      for (const e of ["message", "value", "gap", "security-error"]) room.on(e, (value) => room.log.push({ e, value }));
      room.got = (e) => room.log.filter((l) => l.e === e).map((l) => l.value);
      rooms.push(room);
      all.push(room);
    }
    await sending;
    await until("全員の名前が分かる", () => rooms.every((r) => r.members.length === names.length - 1));
    const all31 = ["少人数", ...[...Array(30).keys()].map((i) => `途中 ${i}`)];
    // 後から入った人には、入る前の分が、後から届くことがある。
    await until("切り替わる間も欠けず、重ならない", () => rooms.slice(1).every((r) => [...texts(r)].sort().join() === [...all31].sort().join()));
    check(rooms.slice(1, 3).every((r) => texts(r).join() === all31.join()), "順番が違う");
    const open = async (room) => (await room.stats()).filter((s) => s.path).map((s) => s.nodeId);
    const links = async () => Promise.all(rooms.map(async (r) => (await open(r)).length));
    let counts = await links();
    for (let i = 0; i < 50 && counts.some((n) => n > 6); i++) {
      await sleep(400);
      counts = await links();
    }
    check(counts.every((n) => n <= 6), `繋がる相手が多すぎる: ${counts}`);

    await Promise.all(rooms.map((r) => r.send("vein.text", { text: `から ${r.nodeId}` })));
    await until("全員の文字が全員に届く", () => rooms.every((r) => rooms.every((o) => o === r || texts(r).includes(`から ${o.nodeId}`))));
    const near = await open(rooms[0]);
    // WebKit は、1 ページに多くの接続を置くと、まとめて止まる。全員が繋がる人数でしか試せない。
    const far = config.engine === "webkit" ? rooms[4] : rooms.find((r) => r !== rooms[0] && !near.includes(r.nodeId));
    check(far, "全員と繋がったまま");
    await rooms[0].send("vein.text", { text: "内緒" }, { to: far.nodeId });
    check(rooms.every((r) => texts(r).includes("内緒") === (r === far)), "1 人宛てが違う人に届いた");

    rooms[0].setNear([far.nodeId]);
    for (let i = 0; i < 100 && !(await open(rooms[0])).includes(far.nodeId); i++) await sleep(100);
    rooms[0].publish("org.example.point", { x: 1 }, { scope: "near" });
    rooms[0].publish("org.example.point", { x: 2 });
    await until("粗い値は全員に届く", () => rooms.slice(1).every((r) => r.got("value").some((v) => v.data.x === 2)));
    await until("近くの人だけの値も届く", () => far.got("value").some((v) => v.data.x === 1));
    check(rooms.every((r) => r === far || !r.got("value").some((v) => v.data.x === 1)), "近くの人だけの値が、ほかの人に届いた");
    check((await codeOf(Promise.resolve().then(() => rooms[0].setNear(["いない"])))) === "not-member", "いない人を選べた");

    const file = new Blob([noise(700_000)], { type: "image/png" });
    const wanted = await digest(file);
    const received = rooms.slice(1).map((r) => new Promise((resolve, reject) => r.on("file", (f) => f.blob().then(resolve, reject))));
    await rooms[0].sendFile(file, { name: "a.png" });
    for (const blob of await Promise.all(received)) check((await digest(blob)) === wanted, "ファイルの中身が違う");

    for (const r of rooms.splice(1, names.length - 2)) r.leave();
    await until("減ったことが分かる", () => rooms.every((r) => r.members.length === 1));
    for (let i = 0; i < 100 && (await links()).some((n) => n !== 1); i++) await sleep(100);
    check((await links()).every((n) => n === 1), "少人数に戻っても、全員と繋がらない");
    await rooms[0].send("vein.text", { text: "戻った" });
    await until("戻っても届く", () => texts(rooms[1]).includes("戻った"));
    check(rooms.every((r) => r.got("gap").length + r.got("security-error").length === 0), "欠けたか、誤って疑った");
    for (const r of rooms) r.leave();
    return `繋がった相手の数 ${counts}`;
  },

  async "ピアリレー：声が枠の順に届き、枠が空くと次の人が話せて、少人数に戻っても続く"() {
    const names = [..."ABCDEFGHIJ"].slice(0, config.engine === "webkit" ? 5 : 8);
    const { rooms, invite } = await openRooms(names.slice(0, 3), TYPES, { supernode: config.crowded });
    const [a, b, c] = rooms;
    const mics = {};
    const watch = (room, name) => {
      hearAll(room);
      mics[name] = [];
      room.on("mic", ({ on, waiting }) => mics[name].push(on ? "話" : waiting ? `待${waiting}` : "切"));
    };
    rooms.forEach((r, i) => watch(r, names[i]));
    const pitches = { A: 600, B: 1500, C: 2400 };
    const tones = Object.fromEntries(Object.entries(pitches).map(([name, pitch]) => [name, tone(pitch)]));
    // 少人数では、全員が同時に話せる。
    for (const [room, name] of [[a, "A"], [b, "B"], [c, "C"]]) await room.mic.request({ track: tones[name].track });
    await until("少人数で届く", () => a.speaking === "B,C" && c.ears.A?.hears(600) && c.ears.B?.hears(1500));

    for (const name of names.slice(3)) {
      const room = await joinRoom(invite, { profile: { name, app: "org.example.test" }, types: TYPES });
      rooms.push(room);
      all.push(room);
      watch(room, name);
    }
    const quiet = rooms.slice(3);
    const heard = (room, name) => room.ears[name]?.hears(pitches[name]);
    await until("先に話し始めた 2 人の声が、全員に届く", () => quiet.every((r) => r.speaking === "A,B" && heard(r, "A") && heard(r, "B")), 9000);
    check(quiet.every((r) => !r.ears.A.hears(1500) && !r.ears.B.hears(600)), "声が混ざった");
    check(!c.mic.on && c.mic.waiting === 1 && c.mic.full && mics.C.join() === "話,待1", `枠のない人の知らせが違う: ${mics.C}`);
    await until("話す人同士にも届く", () => heard(a, "B") && heard(b, "A"));

    await sleep(3000); // 余分な接続が切れ、鳴らす時刻が落ち着くまで。
    const last = rooms.at(-1);
    const delays = [];
    for (let i = 0; i < 5; i++) {
      tones.A.volume.gain.value = 0;
      for (let quiet = 0; quiet < 50; quiet = last.ears.A.loud() ? 0 : quiet + 1) await sleep(10);
      const at = performance.now();
      tones.A.volume.gain.value = 0.3;
      while (!last.ears.A.loud() && performance.now() - at < 3000) await sleep(2);
      delays.push(performance.now() - at);
    }
    delays.sort((x, y) => x - y);

    let started = false;
    const d = rooms[3];
    const request = d.mic.request({ track: tone(3300).track }).then(() => (started = true));
    await until("2 番目に並ぶ", () => d.mic.waiting === 2);
    a.mic.release();
    await until("次の人が話せる", () => c.mic.on && d.mic.waiting === 1 && quiet.every((r) => r.speaking === "B,C" && heard(r, "C") && r.ears.A.silent()));
    check(!started, "順番が来る前に、話し始めたことになった");
    d.mic.release();
    await request;
    check(!d.mic.on && d.mic.waiting === 0, "やめたのに並んでいる");
    last.block(b.nodeId);
    await until("ブロックすると止まる", () => last.speaking === "C" && last.ears.B.silent());

    for (const r of rooms.splice(2)) r.leave();
    await until("少人数に戻っても届く", () => a.speaking === "B" && heard(a, "B"));
    await a.mic.request({ track: tones.A.track });
    await until("また話せる", () => b.speaking === "A" && heard(b, "A") && !a.mic.full);
    for (const r of rooms) r.leave();
    return `遅れ ${delays.map(Math.round)} ミリ秒`;
  },

  async "ピアリレー：近くの人にだけ話す声は、互いに選んだ人の間でだけ聞こえ、枠を使わず何組でも同時に話せる"() {
    const names = [..."ABCDE"];
    const { rooms } = await openRooms(names, TYPES, { supernode: config.crowded });
    const [a, b, c, d, e] = rooms.map(hearAll);
    const id = (...list) => list.map((r) => r.nodeId);
    await until("ピアリレーに切り替わる", () => rooms.every((r) => !r.mic.full));
    // E は誰も選んでいない。A から声が来ても、鳴らさない。
    a.setNear(id(b, e));
    b.setNear(id(a));
    c.setNear(id(d));
    d.setNear(id(c));
    const pitch = { A: 600, B: 1500, C: 2400, E: 3300 };
    const tracks = Object.fromEntries(Object.entries(pitch).map(([name, f]) => [name, tone(f).track]));
    for (const [room, name] of [[a, "A"], [b, "B"], [c, "C"]]) await room.mic.request({ track: tracks[name], scope: "near" });
    await until("2 組が、枠の 2 人を超えて同時に話せる", () => b.ears.A?.hears(600) && a.ears.B?.hears(1500) && d.ears.C?.hears(2400));
    await sleep(500);
    check([a, b, c, d, e].map((r) => r.speaking).join("|") === "B|A||C|", `聞こえる人が違う: ${rooms.map((r) => r.speaking).join("|")}`);
    check(!e.mic.full, "枠を使った");
    await e.mic.request({ track: tracks.E });
    await until("全員に話す声は、選んでいない人にも届く", () => [a, b, c, d].every((r) => r.ears.E?.hears(3300)));
    a.setNear(id(e));
    await until("選ばなくなると、互いに聞こえなくなる", () => b.speaking === "E" && a.speaking === "E" && b.ears.A.silent());
    await a.mic.request({ scope: "all" });
    await until("そのまま、全員に話すように替えられる", () => [b, c, d, e].every((r) => r.ears.A?.hears(600)));
    for (const r of rooms) r.leave();
  },

  async "ピアリレー：Chrome の 7 人と WebKit の 1 人の間で、文字と声が互いに届く"() {
    if (!config.both) return "ブラウザが 1 種類なので省略";
    const webkit = config.engine === "webkit";
    const [mine, theirs] = webkit ? [600, 1500] : [1500, 600];
    const invite = formatInvite({ kind: "private", supernode: config.mixed, roomKey: fromBase64Url(config.crossKeys[3]) });
    const rooms = [];
    for (let i = 0; i < (webkit ? 1 : 7); i++) {
      const room = hearAll(await joinRoom(invite, { profile: { name: `${config.engine}${i}`, app: "org.example.test" } }));
      room.texts = new Set();
      room.on("message", ({ data }) => room.texts.add(data.text));
      rooms.push(room);
      all.push(room);
    }
    await until("8 人そろう", () => rooms.every((r) => r.members.length === 7), 25000);
    await rooms[0].send("vein.text", { text: config.engine });
    await until("相手の文字が、全員に届く", () => rooms.every((r) => r.texts.has(webkit ? "chrome" : "webkit")));
    await rooms[0].mic.request({ track: tone(mine).track });
    await until("相手の声が、全員に届く", () => rooms.every((r) => Object.values(r.ears).some((e) => e.hears(theirs))), 25000);
    const count = (await rooms[0].stats()).filter((s) => s.path).length;
    await sleep(3000); // 相手が確かめ終えるまで。
    return `繋がった相手は ${count} 人`;
  },

  async "音声：Chrome と WebKit の間で、互いに届く"() {
    if (!config.both) return "ブラウザが 1 種類なので省略";
    const [mine, theirs] = config.engine === "webkit" ? [600, 1500] : [1500, 600];
    const invite = formatInvite({ kind: "private", supernode: config.main, roomKey: fromBase64Url(config.crossKeys[2]) });
    const room = hearAll(await joinRoom(invite, { profile: { name: config.engine, app: "org.example.test" } }));
    all.push(room);
    await room.mic.request({ track: tone(mine).track });
    await until("相手の声が届く", () => Object.values(room.ears).some((e) => e.hears(theirs)), 25000);
    await sleep(2000); // 相手が確かめ終えるまで。
    return path(room);
  },

  async "アプリの音声共有：人数の多いルームでは、順番を待って話せる"() {
    const { rooms, invite } = await openRooms(["A", "B", "C", "D"], TYPES, { supernode: config.crowded });
    const page = await openFrame(`/voice?name=Eve${invite.slice(invite.indexOf("#"))}`);
    await until("名前の欄が出る", () => page.find("dialog[open]"));
    await enter(page);
    await until("入った", () => rooms.every((r) => r.members.length === 4));
    fakeMicrophone(page, async () => new MediaStream([tone(900).track]));
    for (const room of rooms.slice(0, 2)) await room.mic.request({ track: tone(600).track });
    await until("いっぱいと分かる", () => page.text("#talk") === "話す（順番を待つ）");
    page.find("#talk").click();
    await until("順番が分かる", () => page.text("#talk").startsWith("順番待ち 1 番目"));
    page.find("#talk").click();
    await until("やめられる", () => page.text("#talk") === "話す（順番を待つ）");
    page.find("#talk").click();
    await until("また待つ", () => page.text("#talk").startsWith("順番待ち 1 番目"));
    rooms[0].mic.release();
    await until("順番が来る", () => page.text("#talk") === "話すのをやめる" && rooms[3].members.length === 4);
    check(page.find("body").scrollWidth <= 400, "横にはみ出した");
    page.frame.remove();
    for (const room of rooms) room.leave();
  },

  async "公開用：書き出したアプリの声が、ピアリレーでも届く"() {
    if (!config.publicUrl) return "省略（試験用の証明書を使えない）";
    const { rooms, invite } = await openRooms([..."ABCDEFGHIJ"], TYPES, { supernode: config.publicUrl });
    rooms.forEach(hearAll);
    const page = await openFrame(`/built/voice?name=K${invite.slice(invite.indexOf("#"))}`);
    await until("名前の欄が出る", () => page.find("dialog[open]"));
    await enter(page);
    await until("入った", () => rooms.every((r) => r.members.length === 10));
    fakeMicrophone(page, async () => new MediaStream([tone(900).track]));
    page.find("#talk").click();
    await until("声が全員に届く", () => rooms.every((r) => r.ears.K?.hears(900)));
    page.frame.remove();
    for (const room of rooms) room.leave();
  },

  async "アプリの音声共有：話す、話者が分かる、音量を変える、止める"() {
    const page = (name) => openFrame(`/voice?supernode=${encodeURIComponent(config.main)}&name=${name}`);
    const a = await page("Alice");
    await until("名前の欄が出る", () => a.find("dialog[open]"));
    await enter(a);
    const b = await openFrame(`/voice?name=Bob${a.page.location.hash}`);
    await until("名前の欄が出る", () => b.find("dialog[open]"));
    await enter(b);
    await until("互いに見える", () => a.text("#people").includes("Bob") && b.text("#people").includes("Alice"));
    let answer = async () => { throw new DOMException("", "NotAllowedError"); };
    fakeMicrophone(a, () => answer());
    a.find("#talk").click();
    await until("断られたことが分かる", () => a.text("#note").includes("許可されていません"));
    check(a.text("#talk") === "話す", "話していることになった");
    const { track } = tone(600);
    answer = async () => new MediaStream([track]);
    a.find("#talk").click();
    await until("話している", () => a.text("#talk") === "話すのをやめる");
    await until("相手に出る", () => b.find("#people li.on"));
    await until("声に合わせて光る", () => b.find("#people li.loud"));
    const slider = b.find("#people input");
    slider.value = "0";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    a.find("#talk").click();
    await until("止めたことが分かる", () => a.text("#talk") === "話す" && !b.find("#people li.on"));
    check(track.readyState === "ended", "マイクを開いたままにした");
    check(b.find("#people input").value === "0", "音量が戻った");
    check(b.find("body").scrollWidth <= 400, "横にはみ出した");
    for (const c of [a, b]) c.frame.remove();
  },

  async "アプリの 3D：歩くと相手に伝わり、近づくと声が聞こえ、文字が吹き出しに出る"() {
    const TYPE = "org.example.world.pose";
    const pose = (x, z) => ({ x, y: 0, z, yaw: 0, hue: 10, act: "" });
    const types = { [TYPE]: { version: 1, check: (p) => typeof p?.x === "number" } };
    const { rooms: [b, far], invite } = await openRooms(["Bob", "Far"], types);
    const at = { b: pose(0, 40), far: pose(0, -50) };
    const sending = setInterval(() => (b.publish(TYPE, at.b), far.publish(TYPE, at.far)), 200);
    const a = await openFrame(`/world?name=Alice${invite.slice(invite.indexOf("#"))}`);
    await until("名前の欄が出る", () => a.find("dialog[open]"));
    await enter(a);
    const names = () => [...a.frame.contentDocument.querySelectorAll("#labels b")].map((e) => e.textContent).join();
    await until("人が現れる", () => /Bob/.test(names()) && /Far/.test(names()));
    check(a.text("#near") === "近くに誰もいません", `遠い人を選んだ: ${a.text("#near")}`);
    const last = () => b.got("value").filter((v) => v.type === TYPE && v.from.name === "Alice").at(-1)?.data;
    await until("位置が届く", last);
    await until("遠い人の名前は、画面に出さない", () => {
      const label = [...a.frame.contentDocument.querySelectorAll("#labels > div")].find((e) => e.textContent === "Far");
      return label.hidden && label.getClientRects().length === 0;
    });
    // 地図の、人がいるはずの場所の色。全体の地図の端は、中心から 66 m。
    const map = a.find("#map canvas");
    const colorAt = ({ x, z }) => {
      const at = (v) => Math.round((map.width / 2) * (1 + v / 66));
      return map.getContext("2d").getImageData(at(x), at(z), 1, 1).data.slice(0, 3).join();
    };
    a.find("#map").click();
    await until("開いた地図に、自分と遠い人が出る", () => a.find("#map").getAttribute("aria-expanded") === "true" && colorAt(last()) === "255,212,59" && colorAt(at.far) === "255,255,255");
    const before = last();
    const press = (type, code, altKey = false) => a.find("#scene").dispatchEvent(new a.page.KeyboardEvent(type, { code, altKey, bubbles: true }));
    press("keydown", "KeyS");
    await until("歩くと相手に伝わる", () => Math.hypot(last().x - before.x, last().z - before.z) > 2);
    press("keyup", "KeyS");
    // Option + 矢印は、歩かずに見回す。見ている向きは、次に歩く向きで確かめる。
    await sleep(1300); // 遠くの人には、毎秒 1 回しか届かない。
    const stood = last();
    press("keydown", "AltLeft");
    press("keydown", "ArrowRight", true);
    await sleep(800);
    press("keyup", "ArrowRight");
    press("keyup", "AltLeft");
    await sleep(1300);
    check(Math.hypot(last().x - stood.x, last().z - stood.z) < 0.05, "見回したら歩いた");
    press("keydown", "ArrowDown");
    await until("矢印だけなら歩く", () => Math.hypot(last().x - stood.x, last().z - stood.z) > 1);
    press("keyup", "ArrowDown");
    const turned = Math.atan2(Math.sin(last().yaw - stood.yaw), Math.cos(last().yaw - stood.yaw)); // → で、カメラが右へ回り込む向きが正。
    check(turned > 0.8 && turned < 2.6, `見る向きが変わっていない: ${turned}`);

    const { x, z } = last();
    at.b = pose(x * 1.1, z * 1.1);
    await until("近づいた人だけを選ぶ", () => a.text("#near") === "近くに 1 人");
    at.b = pose(x * 1.8, z * 1.8);
    await until("近くの人は、地図で色が変わる", () => colorAt(at.b) === "31,157,99");
    a.find("#scene").dispatchEvent(new a.page.KeyboardEvent("keydown", { code: "KeyM", bubbles: true }));
    check(a.find("#map").getAttribute("aria-expanded") === "false", "M キーで地図を閉じられない");
    at.b = pose(x * 1.1, z * 1.1);
    b.setNear(b.members.filter((m) => m.name === "Alice").map((m) => m.nodeId));
    hearAll(b);
    hearAll(far);
    fakeMicrophone(a, async () => new MediaStream([tone(600).track]));
    a.find("#talk").click();
    await until("近くの人に声が届く", () => b.ears.Alice?.hears(600) && a.text("#talk") === "話すのをやめる");
    await b.mic.request({ track: tone(1500).track, scope: "near" });
    await until("話している人が分かる", () => a.find("#labels .talking b")?.textContent === "Bob");
    check(far.speaking === "", "遠くの人に声が届いた");

    await b.send("vein.text", { text: "こんにちは" });
    await until("吹き出しと記録に出る", () => a.find("#labels .talking p")?.textContent === "こんにちは" && a.text("#log").includes("Bob: こんにちは"));
    a.find("#say input").value = "やあ";
    a.find("#say button").click();
    await until("文字を送れる", () => far.got("message").some((m) => m.data.text === "やあ"));
    check(a.page.document.querySelectorAll("#tools select, #tools input").length === 1, "個別の設定が、下の欄に残った");
    a.find("#me").click();
    const animal = a.find("dialog .profile select");
    check(animal.options.length === 7, "動物を選べない");
    for (const { value } of animal.options) {
      animal.value = value;
      animal.dispatchEvent(new a.page.Event("change"));
      await until(`${value} になったことが伝わる`, () => last().animal === value);
    }
    const color = a.find("dialog .profile [type=range]");
    color.value = "123";
    color.dispatchEvent(new a.page.Event("input"));
    await until("服の色が伝わる", () => last().hue === 123);
    a.find("dialog").close();
    a.find("#moves").value = "dance";
    a.find("#moves").dispatchEvent(new a.page.Event("change"));
    await until("踊りが伝わる", () => last().act === "dance");
    far.leave();
    await until("去った人が消える", () => !/Far/.test(names()));
    check(a.find("body").scrollWidth <= 400, "横にはみ出した");
    // 指は、キャラの周りからなぞると歩き、ほかは見回す。キャラは、画面の真ん中に映る。
    const ground = a.find("#scene");
    ground.setPointerCapture = () => {}; // 作ったイベントの指は、捕まえられない。
    const { width, height, left, top } = ground.getBoundingClientRect();
    const finger = (type, x, y) => ground.dispatchEvent(new a.page.PointerEvent(`pointer${type}`, { pointerId: 9, pointerType: "touch", clientX: left + x, clientY: top + y, bubbles: true }));
    await sleep(1300);
    const still = last();
    finger("down", 10, height / 2);
    finger("move", 10 + 250, height / 2);
    await sleep(1300);
    check(a.find("#stick").hidden && Math.hypot(last().x - still.x, last().z - still.z) < 0.05, "キャラから離れた所をなぞったら歩いた");
    finger("up", 260, height / 2);
    finger("down", width / 2 + 30, height / 2);
    finger("move", width / 2 + 30, height / 2 + 300);
    await until("キャラの周りからなぞると歩く", () => Math.hypot(last().x - still.x, last().z - still.z) > 1);
    finger("up", width / 2 + 30, height / 2 + 300);
    check(a.find("#stick").hidden, "指を離しても、棒が残る");
    const swung = Math.atan2(Math.sin(still.yaw - last().yaw), Math.cos(still.yaw - last().yaw));
    check(Math.abs(swung) > 0.8, `指で見る向きが変わっていない: ${swung}`);
    clearInterval(sending);
    a.frame.remove();
    b.leave();
  },

  async "アプリの 3D のミュージックボックス：置いた近くの人だけに、同じ所が聞こえ、BGM は小さくなり、片付けると止まる"() {
    const TYPE = "org.example.world.box";
    const { rooms: [plain], invite } = await openRooms(["Plain"], { [TYPE]: { version: 1, check: () => true } });
    const open = async (name, to = invite) => {
      const world = await openFrame(`/world?name=${name}${to.slice(to.indexOf("#"))}`);
      const { page } = world;
      await until("名前の欄が出る", () => world.find("dialog[open]"));
      const { Audio, PannerNode } = page;
      const made = [];
      page.Audio = function (...args) {
        made.push(new Audio(...args));
        return made.at(-1);
      };
      page.PannerNode = function (...args) {
        return (world.place = new PannerNode(...args)); // 声がなければ、箱の分だけ。
      };
      page.Math.random = () => 0.1; // 全員を同じ所に立たせる。
      // 看板の文字は絵になるので、書いたときに控える。
      world.signs = [];
      const { prototype } = page.CanvasRenderingContext2D;
      const { fillText } = prototype;
      prototype.fillText = function (text, ...at) {
        if (!this.canvas.isConnected) world.signs.push(text);
        return fillText.call(this, text, ...at);
      };
      await enter(world);
      await until("3D が動き出す", () => world.text("#near"));
      [world.bgm, world.box] = made;
      page.document.body.click();
      return world;
    };
    const a = await open("Ann");
    const b = await open("Ben");
    const chat = await openChat("Cat", invite);
    await enter(chat);
    // 遠くに、曲の入ったものがある。
    const far = { id: "far", x: 0, y: 0, z: -57, yaw: 0, list: { songs: [{ id: "x/1", name: "遠い曲", ms: 60_000, at: 1 }], gone: [], play: { n: 1, id: "x/1", at: 1 } } };
    await plain.send(TYPE, far);
    choose(a.page, a.find("#music [type=file]"), [wav(a.page, "背景.wav", 40)]);
    await until("BGM が鳴る", () => !a.bgm.paused && !b.bgm.paused);
    const loud = b.bgm.volume;
    check(a.text("#box") === "♪ 置く" && a.box.paused, "遠いものを操作できるか、聞こえた");

    a.find("#box").click();
    // 置いてすぐに選んでも、入る。
    choose(a.page, a.find("#box-panel [type=file]"), [wav(a.page, "箱の曲.wav", 60)]);
    await until("近くの人にも、同じ所が聞こえる", () =>
      !a.box.paused && !b.box.paused && a.box.currentTime > 1 && a.box.duration === 60 && b.box.duration === 60 && Math.abs(a.box.currentTime - b.box.currentTime) < 0.3);
    check(a.text("#box") === "♪ 曲を選ぶ" && !a.find("#box-panel").hidden, "操作する欄が出ない");
    check(b.bgm.volume < loud && a.bgm.volume < b.bgm.volume + 0.01, `BGM が小さくならない：${a.bgm.volume} と ${b.bgm.volume}`);
    /** その距離での、聞こえる大きさ。100% なら 1。 */
    const loudness = ({ place }) => {
      const far = Math.hypot(place.positionX.value, place.positionY.value, place.positionZ.value);
      return 1 - Math.max(0, far - place.refDistance) / (place.maxDistance - place.refDistance);
    };
    check(a.place.distanceModel === "linear" && a.place.refDistance === 3.9375 && Math.abs(a.place.maxDistance - 9.1125) < 0.001, "小さくなり方が違う");
    await until("曲名の看板が、拡張子なしで出る", () => [a, b].every((w) => w.signs.includes("♪ 箱の曲")));
    await until("看板の上に、置いた人の名前が出る", () => [a, b].every((w) => w.signs.includes("Ann")));
    check(![...a.signs, ...b.signs].some((text) => text.includes(".wav")), "看板に拡張子が出た");
    await until("置いた人のそばでは、ほぼ 100%", () => loudness(a) > 0.97); // 2.05 m 先に置く。
    await until("BGM の曲はチャットに出る", () => chat.text("#log").includes("背景.wav"));
    check(!chat.text("#log").includes("箱の曲") && !a.text("#log").includes("箱の曲") && !b.text("#log").includes("箱の曲"), "箱の曲が、送られたファイルとして出た");
    const box = plain.got("message").filter((m) => m.type === TYPE).at(-1).data;
    await plain.send(TYPE, { ...box, list: { ...box.list, play: { ...box.list.play, n: box.list.play.n + 1, paused: 1000 } } });
    await until("止めると、看板でも分かる", () => a.box.paused && [a, b].every((w) => w.signs.at(-1) === "停止中：箱の曲"));
    check(box.list.songs.length === 1 && Math.hypot(box.x, box.z) < 10, "置いた所が違う");

    a.page.confirm = () => true;
    a.find("#box-remove").click();
    await until("片付けると止まり、BGM が戻る", () => a.box.paused && b.box.paused && b.bgm.volume === loud && a.text("#box") === "♪ 置く" && a.find("#box-panel").hidden);
    await plain.send(TYPE, box); // 遅れて届いた、古い知らせ。
    await sleep(500);
    check(a.text("#box") === "♪ 置く" && b.box.paused, "片付けたものが戻った");

    // 置いた人が去ると、ほかの人の所からも消える。遅れて届いても、出ない。
    b.find("#box").click();
    choose(b.page, b.find("#box-panel [type=file]"), [mp3(b.page, "置き土産.mp3", 60)]);
    await until("ほかの人にも聞こえる", () => !a.box.paused && !b.box.paused);
    const left = plain.got("message").filter((m) => m.type === TYPE).at(-1).data;
    check(plain.members.find((m) => m.name === "Ben").nodeId === left.by, "置いた人が違う");
    b.frame.remove();
    await until("置いた人が去ると消える", () => a.box.paused && a.text("#box") === "♪ 置く" && a.bgm.volume === loud);
    await plain.send(TYPE, left);
    await sleep(500);
    check(a.box.paused, "去った人の箱が戻った");
    for (const x of [a, chat]) x.frame.remove();

    // 公開ルームでも、「聴く」を押さずに聞こえる。BGM は押すまで鳴らない。
    const { invite: open2 } = await openRooms(["Plain"], TYPES, { kind: "public", roomName: `箱 ${Math.random()}` });
    const c = await open("Cat", open2);
    choose(c.page, c.find("#music [type=file]"), [wav(c.page, "背景.wav", 40)]);
    c.find("#box").click();
    choose(c.page, c.find("#box-panel [type=file]"), [wav(c.page, "箱の曲.wav", 60)]);
    await until("公開ルームでも箱は鳴る", () => !c.box.paused && c.box.duration === 60);
    check(c.bgm.paused && c.find("#music p").textContent.includes("背景"), "公開ルームの BGM が、押す前に鳴った");
    c.frame.remove();
  },

  async "アプリの 3D の曲が届かないとき：多くの曲を追加しても、受け取りに失敗しても聞こえ、曲のない箱は邪魔をしない"() {
    const TYPE = "org.example.world.box";
    const { rooms: [plain], invite } = await openRooms(["Plain"], { [TYPE]: { version: 1, check: () => true } });
    const open = async (name, prepare) => {
      const world = await openFrame(`/world?name=${name}${invite.slice(invite.indexOf("#"))}`);
      const { page } = world;
      await until("名前の欄が出る", () => world.find("dialog[open]"));
      const { Audio } = page;
      const made = [];
      page.Audio = function (...args) {
        made.push(new Audio(...args));
        return made.at(-1);
      };
      world.signs = [];
      const { prototype } = page.CanvasRenderingContext2D;
      const { fillText } = prototype;
      prototype.fillText = function (text, ...at) {
        if (!this.canvas.isConnected) world.signs.push(text);
        return fillText.call(this, text, ...at);
      };
      await enter(world);
      await until("3D が動き出す", () => world.text("#near"));
      world.box = made[1];
      world.restore = prepare?.(page);
      page.document.body.click();
      return world;
    };
    const a = await open("Ann");
    a.find("#box").click();
    // 全部で 100 MB を超える。最初の曲も、後から来た人に届くこと。
    const big = (name) => new a.page.File([wav(a.page, name, 60), new Uint8Array(19 * 1024 * 1024)], name);
    choose(a.page, a.find("#box-panel [type=file]"), [1, 2, 3, 4, 5, 6].map((n) => big(`曲${n}.wav`)));
    await until("全部入る", () => a.page.document.querySelectorAll("#box-panel li").length === 6, 60_000);
    const b = await open("Ben");
    await until("後から来た人にも聞こえる", () => !b.box.paused && b.box.currentTime > 0.5, 25_000);

    // 受け取りに失敗しても、しばらくして取り直す。集めた断片をまとめる所で、失敗させる。
    const c = await open("Cat", (page) => {
      const { Blob } = page;
      page.Blob = function (parts, options) {
        if (options?.type === "application/octet-stream") throw new Error("失敗させる");
        return new Blob(parts, options);
      };
      return () => (page.Blob = Blob);
    });
    await until("失敗が分かる", () => c.signs.some((text) => text.startsWith("受信できません：")), 20_000);
    c.restore();
    await until("取り直して聞こえる", () => !c.box.paused && c.box.currentTime > 0.5, 40_000);

    // 曲のない箱のほうが近くても、離れていれば、鳴っている箱が聞こえる。
    const mine = plain.got("message").filter((m) => m.type === TYPE).at(-1).data;
    const at = (far) => ({ x: mine.x + Math.sin(mine.yaw) * far, y: mine.y, z: mine.z + Math.cos(mine.yaw) * far });
    await plain.send(TYPE, { ...mine, ...at(10), id: "playing", by: undefined });
    await plain.send(TYPE, { ...at(6), id: "empty", yaw: 0, list: { songs: [], gone: [] } });
    await until("手元の箱を操作できる", () => a.text("#box") === "♪ 曲を選ぶ");
    await plain.send(TYPE, { ...mine, gone: true, list: { songs: [], gone: [] } });
    await until("手元の箱が消える", () => a.text("#box") === "♪ 置く");
    await sleep(500);
    check(!a.box.paused, "曲のない箱のほうが近いと、鳴っている箱が聞こえない");
    for (const x of [a, b, c]) x.frame.remove();
  },

  async "アプリのタブ：同じルームの別のアプリに切り替えても、前のアプリは動き続け、音は重ならない"() {
    const a = await openChat("Ann");
    await enter(a);
    const { hash } = a.page.location;
    const b = await openChat("Ben", hash);
    await enter(b);
    await until("2 人になる", () => a.text("summary") === "自分とほか 1 人");
    const views = () => [...a.page.document.querySelectorAll("iframe")];
    const shown = () => a.find("iframe.shown");
    const tabs = (doc) => [...doc.querySelectorAll("nav a")];
    // openChat は、リンクの click() を止めている。
    const press = (doc, label) => tabs(doc).find((x) => x.textContent === label).dispatchEvent(new a.page.MouseEvent("click", { bubbles: true, cancelable: true }));
    const say = (doc, text) => {
      doc.querySelector("[name=text]").value = text;
      doc.querySelector("#compose").requestSubmit();
    };
    const current = (doc) => doc.querySelector("nav [aria-current]")?.textContent;
    const quiet = (element) => element.dataset.quiet.split(" ").filter(Boolean).join();
    const own = a.page.document;
    check(tabs(own).map((x) => x.textContent).join() === "3DChat,Chat,Voice,Canvas" && current(own) === "Chat", "タブの並びか、今のタブが違う");
    a.page.kept = true;
    press(own, "Canvas");
    await until("Canvas が重なる", () => shown()?.contentDocument?.querySelector("canvas") && current(shown().contentDocument) === "Canvas" && shown().contentDocument.querySelector("#me"));
    check(!shown().contentDocument.querySelector("dialog"), "名前などを、また聞いた");
    check(a.page.kept && a.page.location.pathname === "/board" && a.page.location.hash === hash, "読み込み直されたか、URL が違う");
    check(quiet(own.documentElement) === "bgm" && quiet(shown()) === "", "BGM を鳴らすアプリが違う");
    say(b.page.document, "まだいる？");
    await until("隠れたチャットにも届く", () => own.querySelector("#log").textContent.includes("まだいる？"));
    press(shown().contentDocument, "3DChat");
    await until("3D が重なる", () => shown()?.contentDocument?.querySelector("#scene") && shown().contentDocument.querySelector("#me"));
    press(shown().contentDocument, "Voice");
    await until("Voice が重なる", () => shown()?.contentDocument?.querySelector("#talk") && shown().contentDocument.querySelector("#me"));
    check(views().length === 3 && views().map(quiet).join("/") === "bgm,voice/bgm,voice/", `声を鳴らすアプリが違う: ${views().map(quiet).join("/")}`);
    await until("相手には 1 人に見え、自分にも数えない", () => b.text("summary") === "自分とほか 1 人" && own.querySelector("header summary").textContent === "自分とほか 1 人");
    check(!own.querySelector("#log").textContent.includes("別の端末"), "自分の別の画面を、知らせた");
    const listed = () => [...shown().contentDocument.querySelectorAll("#people li")].filter((x) => x.style.display !== "none").map((x) => x.querySelector("b").textContent).join();
    await until("Voice の一覧には、相手が 1 回だけ出る", () => listed() === "Ben" && shown().contentDocument.querySelectorAll("#people li").length === 4);
    press(shown().contentDocument, "Canvas");
    check(views().length === 3 && shown() === views()[0] && views().map(quiet).join("/") === "voice/bgm,voice/bgm", "開いてあるアプリに戻らないか、声が替わった");
    press(shown().contentDocument, "Chat");
    check(!shown() && a.page.location.pathname === "/chat" && quiet(own.documentElement) === "voice", "最初のアプリに戻らない");
    own.querySelector("#rooms [aria-current] ~ button").click();
    await until("退出すると、全部のアプリが抜ける", () => b.text("summary") === "まだ自分だけ");
    for (const x of [a, b]) x.frame.remove();
  },

  async "アプリの 3D の地形：ルームを作るときに選び、後から入った人にも、1 人で読み込み直しても、入り直しても同じ"() {
    const supernode = `supernode=${encodeURIComponent(config.main)}`;
    const create = async (page, land, label = "非公開ルームを作る") => {
      const app = await openFrame(`${page}?${supernode}&name=Alice`);
      await until("一覧が出る", () => {
        if (app.find("dialog[open]")) app.find("dialog button:enabled")?.click(); // 名前を決める。
        return app.find("#rooms.lobby") && !app.find("dialog");
      });
      const button = () => [...app.page.document.querySelectorAll("#rooms.lobby button")].find((b) => b.textContent === label);
      await until("作れる", () => button() && !button().hidden);
      button().click();
      check(app.find("dialog select").options.length === 5, "地形を選べない");
      app.find("dialog input").value = roomName;
      app.find("dialog select").value = land;
      app.find("dialog form").requestSubmit();
      await until("入る", () => {
        if (app.find("dialog[open]")) app.find("dialog button:enabled")?.click();
        return app.find("#me") && !app.find("dialog");
      });
      return app;
    };
    const roomName = `地形 ${crypto.randomUUID()}`;
    const sees = (app, name) => app.find("#map")?.ariaLabel === `${name}の地図`;

    // チャットから作ったルームでも、3D で開いた人に伝わる。
    const chat = await create("/chat", "moon");
    check(chat.find("#log").children.length === 0, "地形の知らせが、会話に出た");
    const { hash } = chat.page.location;
    const world = await openFrame(`/world?${supernode}&name=Bob${hash}`);
    await enter(world);
    await until("後から入った人にも伝わる", () => sees(world, "月面"));
    check(!world.find("#land") && !world.find("#style"), "地形か画風の欄が残った");
    chat.frame.remove();
    await until("1 人に戻る", () => world.text("summary") === "まだ自分だけ");
    world.page.location.reload();
    await new Promise((resolve) => (world.frame.onload = resolve));
    await until("読み込み直しても残る", () => sees(world, "月面"));
    world.frame.remove();
    sessionStorage.clear();
    const again = await openFrame(`/world?${supernode}${hash}`);
    await until("全員が抜けた後に入り直しても残る", () => {
      if (again.find("dialog[open]")) {
        const input = again.find("dialog input:enabled");
        if (input && !input.value) input.value = "月";
        again.find("dialog button:enabled")?.click();
      }
      return sees(again, "月面") && !again.find("dialog");
    });
    again.frame.remove();

    // 同じ名前の公開ルームに誰かいれば、後から選んだほうは使わない。
    const first = await create("/world", "snow", "公開ルームを作る");
    await until("選んだ地形になる", () => sees(first, "雪山"));
    const second = await create("/world", "town", "公開ルームを作る");
    await until("先にいた人の地形になる", () => sees(second, "雪山"));
    check(sees(first, "雪山"), "先にいた人の地形が変わった");
    for (const { frame } of [first, second]) frame.remove();
  },

  async "アプリのチャット：招待で入り、文字と画像を送り、ブロックし、読み込み直しても戻れる"() {
    const a = await openChat("Alice");
    await enter(a);
    let copied;
    // 試験を動かす人のクリップボードは書き換えない。
    Object.defineProperty(a.page.navigator.clipboard, "writeText", { value: async (text) => (copied = text) });
    [...a.page.document.querySelectorAll("header button")].find((b) => b.textContent.includes("招待")).click();
    await until("招待 URL をコピーする", () => copied);
    check(!copied.includes("Alice"), "招待 URL に自分の名前が入った");
    const b = await openChat("Bob", new URL(copied).hash);
    await sleep(500);
    check(a.text("summary") === "まだ自分だけ", "招待を開いただけで、確かめる前に入った");
    await enter(b);
    await until("互いに見える", () => [a, b].every((c) => c.text("summary") === "自分とほか 1 人"));

    const say = (chat, text) => {
      chat.find("[name=text]").value = text;
      chat.find("#compose").requestSubmit();
    };
    say(a, "<i>こんにちは</i>");
    await until("文字が届く", () => b.text("#log").includes("<i>こんにちは</i>"));
    check(!b.find("#log i"), "届いた文字を HTML として扱った");

    const canvas = Object.assign(document.createElement("canvas"), { width: 1200, height: 800 });
    canvas.getContext("2d").fillRect(0, 0, 100, 100);
    const files = new DataTransfer();
    files.items.add(new File([await new Promise((resolve) => canvas.toBlob(resolve))], "絵.png", { type: "image/png" }));
    b.find("[name=file]").files = files.files;
    b.find("[name=file]").dispatchEvent(new Event("change"));
    await until("プレビューがすぐ届く", () => a.find("#log img[alt='絵.png']")?.naturalWidth === 320);
    await sleep(500);
    check(!b.text("#log").includes("人に届きました"), "求められる前に、元の画像を渡した");
    check(!a.text("#log").includes("絵.png"), "サムネールがあるのに、名前を出した");
    a.find("#log small button").click();
    await until("求めると、元の画像が届く", () => a.find("#log img[alt='絵.png']")?.naturalWidth === 1200);
    await until("続けて保存する", () => a.saved.join() === "絵.png" && a.text("#log small") === "もう一度保存");
    await until("届いたことが分かる", () => b.text("#log").includes("1 人に届きました"));

    b.find("header li button").click();
    say(a, "見えない");
    await sleep(500);
    b.find("header li button").click();
    say(a, "見える");
    await until("解除すると届く", () => b.text("#log").includes("見える"));
    check(!b.text("#log").includes("見えない"), "ブロックした人の文字が出た");

    b.page.location.reload();
    await new Promise((resolve) => (b.frame.onload = resolve));
    await until("聞かれずに戻る", () => b.text("summary") === "自分とほか 1 人" && a.text("summary") === "自分とほか 1 人");
    await until("前の文字も戻る", () => b.text("#log").includes("こんにちは"));
    say(b, "ただいま");
    await until("戻った後も届く", () => a.text("#log").includes("ただいま"));
    const seen = b.text("#log");
    check(seen.split("こんにちは").length === 2, "重複した");
    check(seen.indexOf("こんにちは") < seen.indexOf("Alice が参加しています"), "前の文字が、入った知らせより後に出た");
    // 元の画像は、読み込み直した人しか持っていなかった。プレビューだけが残る。
    await until("前の画像のプレビューも戻る", () => b.find("#log img[alt='絵.png']")?.naturalWidth === 320);
    b.find("#log small button").click();
    await until("元の画像は受け取れないと分かる", () => b.text("#log").includes("ファイルを持っている人が退出したため"));
    check(b.find("#log img[alt='絵.png']"), "失敗したら、プレビューも消えた");
    // 名前を変える。
    const rename = (name) => {
      b.find("dialog input").value = name;
      b.find("dialog form").requestSubmit();
    };
    b.find("#me").click();
    rename("\u202e");
    await until("使えない名前を断る", () => b.text("dialog [role=alert]").includes("使えない文字"));
    rename("Robert");
    await until("自分の名前が変わる", () => myName(b) === "Robert" && !b.find("dialog"));
    await until("相手にも伝わる", () => a.text("#log").includes("Bob が Robert に名前を変更しました"));
    a.find("summary").click();
    check(a.text("header ul").includes("Robert"), "一覧の名前が古い");
    a.find("summary").click();
    // ルーム名を付ける。
    check(a.text("#room") === "試験", "作るときのルーム名と違う");
    a.find("#room").click();
    a.find("dialog input").value = "\u202e";
    a.find("dialog form").requestSubmit();
    await until("使えないルーム名を断る", () => a.text("dialog [role=alert]").includes("使えない文字"));
    a.find("dialog input").value = "<b>作戦会議</b>";
    a.find("dialog form").requestSubmit();
    await until("ルーム名が全員に出る", () => [a, b].every((c) => c.text("#room") === "<b>作戦会議</b>" && c.page.document.title.startsWith("<b>作戦会議</b> - ") && c.text("#log").includes("ルーム名は「<b>作戦会議</b>」です")));
    say(b, "改名した");
    await until("新しい名前で届く", () => /Robert[^]*改名した/.test(a.text("#log")));
    // 新しいタブで開いたときのように、タブごとの記憶だけをなくす。知っている接続先なら、聞かれずに入る。
    sessionStorage.clear();
    const again = await openFrame(`/chat?supernode=${encodeURIComponent(config.main)}${new URL(copied).hash}`);
    await until("聞かれずに入る", () => myName(again) === "Robert" && a.text("summary") === "自分とほか 2 人");
    await until("後から入っても、ルーム名が分かる", () => again.text("#room") === "<b>作戦会議</b>");
    again.frame.remove();
    // 初めての接続先では、名前を入れておくが、確かめるまで入らない。
    localStorage.removeItem(`name@${new URL(config.main).host}`);
    sessionStorage.clear();
    const first = await openChat("", new URL(copied).hash, "/chat?");
    check(first.find("dialog input").value === "Robert", "前の名前が入っていない");
    await sleep(500);
    check(first.find("dialog"), "確かめる前に入った");
    first.frame.remove();
    check(a.find("header").scrollWidth <= 400 && a.find("#compose").scrollWidth <= 400, "横にはみ出した");
    for (const c of [a, b]) c.frame.remove();
  },

  async "API：public room を作り、一覧から入り、文字が届く"() {
    const name = `広場 ${crypto.randomUUID()}`;
    const options = (who) => ({ supernode: config.main, profile: { name: who, app: "org.example.t" } });
    const made = await createRoom({ ...options("A"), kind: "public", roomName: name, list: true });
    check(made.room.listed && made.room.kind === "public" && made.room.roomName === name, "一覧に載らない");
    const hidden = await createRoom({ ...options("A"), kind: "public", roomName: `${name}2` });
    const { open, rooms } = await listRooms(config.main);
    const found = rooms.filter((r) => r.name.startsWith(name));
    check(open && found.length === 1 && found[0].members === 1 && found[0].invite === made.invite, `一覧が違う: ${JSON.stringify(found)}`);
    check(describeInvite(made.invite).exposesIpToStrangers, "見知らぬ人に見えることを示さない");
    const b = await joinRoom(found[0].invite, options("B"));
    const got = [];
    b.on("message", (m) => got.push(m.data.text));
    await made.room.send("vein.text", { text: "やあ" });
    await until("文字が届く", () => got.join() === "やあ");
    check((await codeOf(b.setRoomName("別"))) === "not-supported", "名前が変わった");
    for (const room of [made.room, hidden.room, b]) room.leave();
  },

  async "API：public room の作成者が退出させ、引き継ぐ人を決められる"() {
    const roomName = `管理 ${crypto.randomUUID()}`;
    const options = (name) => ({ supernode: config.main, kind: "public", roomName, profile: { name, app: "org.example.t" } });
    const [a, b, c] = [(await createRoom(options("A"))).room, (await createRoom(options("B"))).room, (await createRoom(options("C"))).room];
    await until("互いに見える", () => [a, b, c].every((r) => r.members.length === 2));
    check([a, b, c].every((r) => r.owner === a.nodeId), "作成者が違う");
    const codeOfCall = (call) => { try { call(); return "成功"; } catch (e) { return e.code; } };
    check(codeOfCall(() => b.kick(a.nodeId)) === "not-owner", "作成者でない人が使えた");
    check(codeOfCall(() => a.kick(a.nodeId)) === "not-member", "自分を退出させた");
    const closed = [];
    b.on("closed", ({ reason }) => closed.push(reason));
    a.kick(b.nodeId);
    await until("退出させられる", () => closed.join() === "banned" && a.members.length === 1 && c.members.length === 1);
    const d = (await createRoom(options("D"))).room;
    await until("D が見える", () => a.members.length === 2 && d.members.length === 2);
    const changes = [];
    c.on("owner-change", ({ nodeId }) => changes.push(nodeId));
    a.setHeir(d.nodeId);
    a.leave();
    await until("引き継ぐ", () => changes.join() === d.nodeId && d.owner === d.nodeId);
    for (const room of [c, d]) room.leave();
  },

  async "アプリの左の欄：公開ルームを作り、一覧から選んで入り、切り替え、出る。別のスーパーノードの分は、参加者から伝わる"() {
    const name = `公園 ${crypto.randomUUID().slice(0, 8)}`;
    // 参加中と公開ルーム。間にある「以前入ったルーム」は除く。
    const lists = (c) => [...c.page.document.querySelectorAll("#rooms ul")].filter((_, i) => i !== 1);
    const pick = (c, i, label) => [...lists(c)[i].querySelectorAll("li button")].find((b) => b.textContent === label);
    const inner = (c) => c.page.document.querySelector("iframe.shown")?.contentDocument;
    const say = (doc, text) => {
      doc.querySelector("[name=text]").value = text;
      doc.querySelector("#compose").requestSubmit();
    };
    const a = await openChat("Ann");
    await enter(a);
    // 試験の枠は localStorage を共有する。別の人として、入る前の確かめから始める。
    const forget = () => localStorage.removeItem("rooms");
    const [create, createPrivate] = [...a.page.document.querySelectorAll("#rooms > div > button")];
    await until("いつもあるルームが、先頭に出る", () => lists(a)[1].querySelector("button")?.textContent === "みんなの広場");
    await until("公開ルームを作れる", () => !create.hidden);
    create.click();
    a.find("dialog input").value = name;
    a.find("dialog [type=checkbox]").checked = true;
    a.find("dialog form").requestSubmit();
    await until("公開ルームに入る前に確かめる", () => inner(a)?.querySelector("dialog[open]")?.textContent.includes("知らない人"));
    check(inner(a).querySelector("dialog label").hidden, "公開ルームに入るときに、名前をまた聞いた");
    inner(a).querySelector("dialog button").click();
    await until("参加中が 2 つになる", () => lists(a)[0].children.length === 2 && pick(a, 0, name) && !inner(a).querySelector("dialog"));
    check(!pick(a, 1, name), "参加中のものが、下にも出た");
    // 同じルームを別のタブで 3D で開く。一度入ったルームなので、注意はもう出さない。
    const tab = await openFrame(`/world${inner(a).location.hash}`);
    await until("確かめずに 3D に入る", () => tab.find("#me"));
    check(!tab.find("dialog"), "3D で開いたら、注意がまた出た");
    tab.frame.remove();

    const b = await openChat("Ben");
    await enter(b);
    await until("参加していない公開ルームに出る", () => pick(b, 1, name));
    const search = (text) => {
      b.find("#rooms input").value = text;
      b.find("#rooms input").dispatchEvent(new Event("input"));
      return [...lists(b)[1].querySelectorAll("button")].map((x) => x.textContent);
    };
    check(search("広場　ﾐﾝﾅ").join() === "みんなの広場", "かなや全角の違いで、探せない");
    check(search(name.slice(3).toUpperCase()).join() === name, "名前の一部で、探せない");
    check(search("どこにもない").length === 0 && b.find("#rooms p").textContent.startsWith("見つかりません"), "見つからないと分からない");
    check(search(" ").includes(name), "空の検索で、全部に戻らない");
    forget();
    pick(b, 1, name).click();
    await until("確かめる", () => inner(b)?.querySelector("dialog[open]"));
    inner(b).querySelector("dialog button").click();
    await until("上に移る", () => pick(b, 0, name) && !pick(b, 1, name) && !inner(b).querySelector("dialog"));
    say(inner(b), "公園の話");
    await until("公開ルームで文字が届く", () => inner(a).querySelector("#log").textContent.includes("公園の話"));
    check(!a.text("#log").includes("公園の話"), "別のルームにも出た");
    // 作成者の一覧にだけ、退出させるボタンが出る。
    const kick = (c) => [...inner(c).querySelectorAll("header li button")].find((x) => x.textContent === "退出させる");
    await until("作成者に出る", () => kick(a));
    check(!kick(b) && inner(b).querySelector("header li").textContent.startsWith("★"), "作成者でない人にも出たか、作成者が分からない");
    lists(a)[0].querySelector("button").click();
    check(!inner(a), "最初のルームに戻らない");
    // 見ていない間に届いた分だけを、未読として数える。
    const badge = (c) => lists(c)[0].querySelector(".badge")?.textContent;
    const toggle = a.page.document.querySelector("#rooms > button");
    check(!badge(a), "読んだものが、未読になった");
    say(inner(b), "見ていない話");
    say(inner(b), "続き");
    await until("未読が付く", () => badge(a) === "2" && toggle.textContent === "ルーム一覧 ▾2");
    check(!badge(b), "自分の発言が、未読になった");
    pick(a, 0, name).click();
    check(!badge(a) && inner(a).querySelector("#log").textContent.includes("見ていない話"), "開いても、未読が消えない");
    // 狭い画面では、ボタンで開くメニューになる。
    a.frame.width = 390;
    const shown = () => a.page.getComputedStyle(a.page.document.querySelector("#rooms > div")).visibility === "visible";
    check(!shown(), "はじめから開いている");
    toggle.click();
    check(shown(), "開かない");
    a.page.document.querySelector("#rooms").click();
    check(!shown(), "外を押しても閉じない");
    toggle.click();
    pick(a, 0, name).click();
    check(!shown(), "選んでも閉じない");
    lists(a)[0].querySelector("button").click();
    a.find("#me").click();
    a.find("dialog input").value = "Anna";
    a.find("dialog form").requestSubmit();
    await until("ほかのルームの名前も変わる", () => inner(b).querySelector("header li").textContent.includes("Anna"));

    // 非公開ルームを作る。名前も聞かれず、一覧にも出ない。
    createPrivate.click();
    check(!a.find("dialog [type=checkbox]"), "一覧に載せる欄が出た");
    a.find("dialog input").value = "内緒";
    a.find("dialog form").requestSubmit();
    await until("非公開ルームに入る", () => pick(a, 0, "内緒") && inner(a)?.querySelector("#room")?.textContent === "内緒");
    check(!inner(a).querySelector("dialog") && inner(a).defaultView.location.hash.startsWith("#vein="), "何かを聞かれたか、招待がない");
    const secret = await joinRoom(inner(a).defaultView.location.hash, { profile: { name: "客", app: "org.example.t" } });
    all.push(secret);
    await until("招待で入れる", () => secret.roomName === "内緒" && secret.kind === "private");
    check(!(await listRooms(config.main)).rooms.some((r) => r.name === "内緒"), "一覧に載った");
    secret.leave();
    [...lists(a)[0].querySelectorAll("li")].find((li) => li.textContent.includes("内緒")).lastElementChild.click();

    // a が別のスーパーノードの private room にも入ると、そこの人に、公開ルームが伝わる。
    const { room, invite } = await createRoom({ supernode: config.mixed, profile: { name: "Host", app: "org.example.t" }, types: { "org.example.rooms": { version: 1, check: Array.isArray } } });
    const heard = [];
    room.on("value", ({ data }) => heard.push(...data.map((r) => describeInvite(r.invite).roomName)));
    const c = await openChat("Cat", invite.slice(invite.indexOf("#")));
    await enter(c);
    const park = await listRooms(config.main);
    const known = park.rooms.filter((r) => r.name === name).map(({ invite, members }) => ({ invite, members }));
    // 最新の値は、繋がっている人にだけ届く。繋がるまで繰り返す。
    const telling = setInterval(() => room.publish("org.example.rooms", known), 500);
    await until("参加者から伝わる", () => lists(c)[1].textContent.includes("Host から") && pick(c, 1, name));
    clearInterval(telling);
    forget();
    pick(c, 1, name).click();
    await until("確かめる", () => inner(c)?.querySelector("dialog[open]"));
    inner(c).querySelector("dialog button").click();
    await until("入った人が、別のスーパーノードの人に教える", () => heard.includes(name));

    a.page.location.reload();
    await new Promise((resolve) => (a.frame.onload = resolve));
    await until("読み込み直しても、両方に戻る", () => a.find("#rooms") && lists(a)[0].children.length === 2 && !lists(a)[0].textContent.includes("接続前"));
    [...lists(a)[0].children].find((li) => li.textContent.includes(name)).querySelector("button:last-child").click();
    await until("出る", () => lists(a)[0].children.length === 1 && lists(b)[0].textContent.includes("1 人"));
    pick(b, 0, name).click();
    pick(c, 0, name).click();
    await until("一番長くいる人が引き継ぐ", () => kick(b));
    b.page.document.querySelector("iframe.shown").contentWindow.confirm = () => true;
    kick(b).click();
    await until("退出させられたことが分かる", () => inner(c).querySelector("header [role=status]").textContent.includes("退出させられた"));
    room.leave();
    for (const chat of [a, b, c]) chat.frame.remove();
  },

  async "本人の鍵：同じ鍵の端末は同じ人に見え、名乗るだけでは同じ人にならない。アプリでは 1 人にまとまる"() {
    const person = createPersonKey();
    const { rooms: [plain], invite } = await openRooms(["Plain"]);
    const join = (name, more) => joinRoom(invite, { profile: { name, app: "org.example.test" }, types: TYPES, ...more });
    const [phone, other] = await Promise.all([join("Phone", { person }), join("Phone", { person: createPersonKey() })]);
    all.push(phone, other);
    check((await codeOf(join("Bad", { person: "x" }))) === "invalid-data", "壊れた鍵で入れた");
    const chat = await openChat("Pc", invite);
    usePerson(chat, person);
    await enter(chat);
    await until("そろう", () => [plain, phone, other].every((r) => r.members.length === 3) && chat.text("summary") === "自分（2 台）とほか 2 人");
    const seen = (name) => plain.members.filter((m) => m.name === name).map((m) => m.person);
    check(seen("Pc")[0] && seen("Pc")[0] === phone.person, "同じ鍵なのに、同じ人に見えない");
    check(seen("Phone").includes(phone.person) && seen("Phone").includes(other.person) && phone.person !== other.person, "名前が同じだけの人と見分けられない");
    check(plain.person === undefined && phone.members.find((m) => m.name === "Plain").person === undefined, "鍵のない人に ID が付いた");
    await phone.send("vein.text", { text: "電話から" });
    await until("自分の発言として出る", () => chat.text("#log .mine").includes("電話から"));
    await other.send("vein.text", { text: "別の人から" });
    await until("別の人の発言が出る", () => chat.text("#log").includes("別の人から"));
    // 電話には画像がない。PC で付けると、同じ人の発言だけに出る。
    const canvas = Object.assign(document.createElement("canvas"), { width: 64, height: 64 });
    canvas.getContext("2d").fillRect(0, 0, 64, 64);
    const files = new DataTransfer();
    files.items.add(new File([await new Promise((resolve) => canvas.toBlob(resolve))], "a.png", { type: "image/png" }));
    chat.find("#me").click();
    chat.find("dialog [type=file]").files = files.files;
    chat.find("dialog [type=file]").dispatchEvent(new Event("change"));
    await until("電話の発言にも出る", () => chat.find("#log .mine b > .icon"));
    check(!chat.find("#log li:not(.mine) .icon"), "別の人の発言に出た");
    localStorage.removeItem("icon");
    chat.frame.remove();
  },

  async "アプリの参加者の一覧：同じブラウザのタブは、登録していなくても自分にまとめ、ブロックを出さない"() {
    const { rooms: [plain], invite } = await openRooms(["Ann"]);
    const open = async () => {
      const chat = await openChat("Ann", invite);
      chat.page.BroadcastChannel = chat.page.RealChannel;
      return chat;
    };
    const a = await open();
    const b = await open();
    await enter(a);
    await enter(b);
    const c = await open();
    usePerson(c, createPersonKey()); // 後から登録したタブ。
    await enter(c);
    // 名前が同じだけの Ann は、ほかの人のまま。
    await until("自分にまとまる", () => [a, b, c].every((x) => x.text("summary") === "自分（3 台）とほか 1 人"));
    check([a, b, c].every((x) => x.page.document.querySelectorAll("header details li").length === 1), "自分が一覧に出た");
    b.find("[name=text]").value = "別のタブから";
    b.find("#compose").requestSubmit();
    await until("自分の発言として出る", () => a.text("#log .mine").includes("別のタブから"));
    await plain.send("vein.text", { text: "別の人から" });
    await until("別の人の発言が出る", () => [...a.page.document.querySelectorAll("#log li:not(.mine)")].some((li) => li.textContent.includes("別の人から")));
    b.frame.remove();
    await until("閉じたタブは数えない", () => a.text("summary") === "自分（2 台）とほか 1 人");
    for (const x of [a, c]) x.frame.remove();
  },

  async "アプリの端末の登録：数字を確かめてから鍵と名前と見た目を渡し、3 台目がいれば中止する"() {
    const page = `/device?supernode=${encodeURIComponent(config.main)}`;
    const press = (d, label) => [...d.page.document.querySelectorAll("button")].find((b) => b.textContent.includes(label)).click();
    const named = `name@${new URL(config.main).host}`;
    const look = { name: "ゆい", [named]: "ゆい", icon: "/9j/AAAA", animal: "fox", hue: "200" };
    const begin = async () => {
      const first = await openFrame(page);
      const stored = Object.assign(usePerson(first), look);
      let url;
      Object.defineProperty(first.page.navigator.clipboard, "writeText", { value: async (text) => (url = text) });
      press(first, "端末を追加");
      await until("QR コードが出る", () => first.find("canvas"));
      press(first, "URL をコピー");
      await until("URL をコピーする", () => url);
      return { first, stored, hash: new URL(url).hash };
    };
    const { first, stored, hash } = await begin();
    const second = await openFrame(`${page}${hash}`);
    const received = Object.assign(usePerson(second), { name: "前の名前", [named]: null, icon: null, animal: "cat", hue: "5" });
    await sleep(500);
    check(!first.find("form"), "続けるを押す前に、入った");
    press(second, "続ける");
    await until("数字が出る", () => second.find("#code") && first.find("form"));
    const code = second.text("#code");
    const answer = (value) => {
      first.find("input").value = value;
      first.find("form").requestSubmit();
    };
    answer(code === "000000" ? "000001" : "000000");
    await until("違う数字を断る", () => first.text("[role=alert]").includes("番号が違います"));
    check(!stored["device-registry"] && !received["device-registry"], "数字を確かめる前に、鍵を渡した");
    check(received.name === "前の名前" && received.animal === "cat", "数字を確かめる前に、名前か見た目を渡した");
    answer(code);
    await until("登録が終わる", () => [first, second].every((d) => d.text("#about").startsWith("登録が完了しました")));
    const [giver, taker] = [stored, received].map((s) => JSON.parse(s["device-registry"]));
    check(giver.registry.key.key === taker.registry.key.key, "同じ鍵にならない");
    check(giver.me.secret !== taker.me.secret && !JSON.stringify(taker).includes(giver.me.secret), "端末ごとの鍵が分かれていない");
    check([giver, taker].every(({ registry }) => resolve(registry).devices.length === 2), "互いの一覧に載らない");
    check(Object.entries(look).every(([key, value]) => received[key] === value), `名前か見た目が違う: ${JSON.stringify({ ...received, "device-registry": "" })}`);
    // 終わった画面を読み込み直しても、使い終わった招待でやり直さない。
    second.page.location.reload();
    await until("始めの画面に戻る", () => second.text("#step").includes("端末を追加"));
    await sleep(1500); // 元の端末は、最後の知らせを待って 1 秒後に離れる。
    const late = await openFrame(`${page}${hash}`);
    press(late, "続ける");
    await until("使い終わった URL だと分かる", () => late.text("[role=alert]").includes("QR コードを表示した端末に接続できません"));
    for (const d of [first, second, late]) d.frame.remove();

    const again = await begin();
    const options = { profile: { name: "盗み見", app: "org.example.test" } };
    all.push(await joinRoom(again.hash, options), await joinRoom(again.hash, options));
    await until("中止する", () => again.first.text("[role=alert]").includes("ほかの端末からも接続があった"));
    check(!again.first.find("form") && !again.stored["device-registry"], "中止した後も、鍵を渡せる");
    again.first.frame.remove();
  },

  async "アプリの端末の削除：本人の鍵が新しくなり、残した端末だけに伝わる。失くした端末は別の人になる"() {
    const { invite: hash } = await openRooms(["Plain"]);
    const [pc, phone, tablet] = await Promise.all([createMe(), createMe(), createMe()]);
    let registry = await createRegistry(pc, "PC");
    registry = await addDevice(registry, pc, phone.pub, "電話");
    registry = await addDevice(registry, pc, tablet.pub, "タブレット");
    const devices = [];
    for (const me of [pc, phone, tablet]) {
      const chat = await openChat("Ann", hash);
      const stored = usePerson(chat);
      stored["device-registry"] = JSON.stringify({ me, registry });
      await enter(chat);
      devices.push({ chat, stored, read: () => JSON.parse(stored["device-registry"]) });
    }
    const [a, b, c] = devices;
    await until("3 台が 1 人にまとまる", () => devices.every(({ chat }) => chat.text("summary") === "自分（3 台）とほか 1 人"));
    // 鍵の違う人にも届く形で見ても、開けるものは送らない。
    const other = await joinRoom(hash, {
      profile: { name: "Other", app: "org.example.test" }, person: createPersonKey(), types: { "org.example.devices.sealed": { version: 1, check: () => true } },
    });
    all.push(other);
    const leaked = [];
    other.on("message", ({ type }) => type === "org.example.devices.sealed" && leaked.push(type));

    // 登録の画面は別のタブなので、storage イベントで伝わる。タブレットは、削除した後に開く。
    c.chat.frame.remove();
    await until("タブレットが抜ける", () => a.chat.text("summary") === "自分（2 台）とほか 2 人");
    a.stored["device-registry"] = JSON.stringify({ me: pc, registry: await removeDevice(a.read().registry, pc, idOf(phone)) });
    const { key } = a.read().registry;
    check(key.key !== registry.key.key, "鍵が新しくならない");
    const reloaded = new Promise((resolve) => a.chat.frame.addEventListener("load", resolve, { once: true }));
    a.chat.page.dispatchEvent(new a.chat.page.StorageEvent("storage", { key: "device-registry", newValue: a.stored["device-registry"] }));
    await reloaded;
    // 枠を読み込み直すと、保存の差し替えも消えるので、開き直して確かめる。
    a.chat.frame.remove();
    const reopen = async ({ stored }) => {
      const chat = await openChat("Ann", hash);
      Object.assign(usePerson(chat), stored);
      const kept = usePerson(chat);
      Object.assign(kept, stored);
      await enter(chat);
      return { chat, stored: kept, read: () => JSON.parse(kept["device-registry"]) };
    };
    const a2 = await reopen(a);
    await until("失くした端末が、登録を消す", () => b.stored["device-registry"] === null && b.stored["person-removed"]);
    b.chat.frame.remove();
    const c2 = await reopen(c);
    await until("前の鍵のままの端末に、新しい鍵が伝わる", () => c2.read().registry.key.key === key.key);
    const lost = await reopen({ stored: { ...b.stored, "device-registry": JSON.stringify({ me: phone, registry }) } });
    await until("つながっていなかった失くした端末にも、削除が伝わる", () => lost.stored["device-registry"] === null);
    c2.chat.frame.remove();
    lost.chat.frame.remove();
    const c3 = await reopen(c2);
    await until("残した 2 台がまとまる", () => [a2, c3].every(({ chat }) => chat.text("summary") === "自分（2 台）とほか 2 人"));
    check(leaked.length === 0, "違う人に名簿を送った");
    for (const { chat } of [a2, c3]) chat.frame.remove();
  },

  async "アプリの端末の一覧：端末を削除でき、後から登録した端末に削除されたら、取り消せる"() {
    const [pc, phone] = await Promise.all([createMe(), createMe()]);
    const registry = await addDevice(await createRegistry(pc, "PC"), pc, phone.pub, "<b>電話</b>");
    const page = `/device?supernode=${encodeURIComponent(config.main)}`;
    const show = async (value, person) => {
      // 始めの画面は、読み込んだときの保存で決まる。storage イベントで、差し替えた保存から描き直す。
      const d = await openFrame(page);
      const stored = usePerson(d, person);
      d.page.confirm = () => true;
      if (value) stored["device-registry"] = JSON.stringify(value);
      d.find("#step").append(d.page.document.createElement("ul"));
      d.page.dispatchEvent(new d.page.StorageEvent("storage", { key: "device-registry" }));
      return { ...d, stored, press: (label) => [...d.page.document.querySelectorAll("button")].find((x) => x.textContent.includes(label)).click() };
    };
    const a = await show({ me: pc, registry });
    await until("一覧が出る", () => a.page.document.querySelectorAll("li").length === 2);
    check(a.text("ul").includes("（この端末）") && a.text("ul").includes("<b>電話</b>"), "一覧の中身が違う");
    a.press("削除");
    await until("すぐに一覧から消える", () => a.page.document.querySelectorAll("li").length === 1);
    check(JSON.parse(a.stored["device-registry"]).registry.key.key !== registry.key.key, "鍵が新しくならない");

    const b = await show({ me: pc, registry: await removeDevice(registry, phone, idOf(pc)) });
    await until("誰に削除されたかが出る", () => b.text("#about").includes("「<b>電話</b>」から削除されました"));
    b.press("」を削除");
    await until("登録が元に戻る", () => b.page.document.querySelectorAll("li").length === 1 && b.text("ul").includes("PC"));

    const old = await show(undefined, createPersonKey());
    await until("登録し直しを案内する", () => old.text("#about").includes("登録方法が新しくなりました"));
    for (const { frame } of [a, b, old]) frame.remove();
  },

  async "アプリのミュージックボックス：時計がずれた端末でも同じ所を鳴らし、足した人が抜けても続き、外すと止まる"() {
    const { invite } = await openRooms(["Plain"]);
    /** alone なら、ほかの画面に触れても鳴り止まない、別の端末のように扱う。 */
    const open = async (name, skew, alone = true, to = invite) => {
      const chat = await openChat(name, to);
      const { page } = chat;
      const { Audio } = page;
      if (!alone) page.BroadcastChannel = page.RealChannel;
      const made = [];
      page.Audio = function (...args) {
        const audio = new Audio(...args);
        made.push(audio);
        return audio;
      };
      const now = page.Date.now;
      page.Date.now = () => now() + skew;
      await enter(chat);
      chat.audio = made[0]; // 最初に作るのが、鳴らすためのもの。
      chat.touch = () => page.document.body.click();
      chat.press = (label) => [...chat.page.document.querySelectorAll("#music button")].find((b) => b.textContent === label).click();
      chat.songs = () => [...chat.page.document.querySelectorAll("#music li button:first-child")].map((b) => b.textContent);
      return chat;
    };
    const a = await open("Ann", 0);
    const b = await open("Ben", 3_600_000);
    choose(a.page, a.find("#music [type=file]"), [wav(a.page, "一曲目.wav", 60), wav(a.page, "二曲目.wav", 50), new a.page.File(["x"], "悪い.exe")]);
    await until("一覧が伝わる", () => b.songs().join() === "▶ 一曲目,二曲目");
    await until("違う種類は断る", () => a.find("#music [role=alert]").textContent.includes("対応していない形式のファイルです"));
    check(a.audio.paused && b.audio.paused, "画面に触れる前に鳴った");

    a.touch();
    b.touch();
    /** 2 つの画面の、鳴らしている位置のずれ（秒）。 */
    const gap = () => Math.abs(a.audio.currentTime - b.audio.currentTime);
    const together = (least) => !a.audio.paused && !b.audio.paused && Math.min(a.audio.currentTime, b.audio.currentTime) > least && a.audio.duration === b.audio.duration && gap() < 0.3;
    await until("同じ所を鳴らす", () => together(1));
    await sleep(2000);
    // 計算機が混んでいると、WebKit は音を 1 秒ほど止めることがある。その後に、正しい所へ追いつけばよい。
    const due = () => a.find("#music p").textContent.match(/（(\d+):(\d+)/).slice(1).reduce((min, s) => min * 60 + Number(s), 0);
    await until("同じ所を鳴らし続ける", () => together(3) && Math.abs(a.audio.currentTime - due()) < 1.5);

    b.press("次の曲");
    await until("両方が次の曲に替わる", () => together(0.2) && a.audio.duration === 50 && a.songs()[1] === "▶ 二曲目");
    check(["曲を追加", "停止", "次の曲"].every((label, i) => b.page.document.querySelectorAll("#music .music > div button")[i].textContent === label), "ボタンの並びが違う");
    b.press("停止");
    await until("両方が止まる", () => a.audio.paused && b.audio.paused && a.find("#music p").textContent.startsWith("停止中"));
    const stopped = a.audio.currentTime;
    a.press("再生");
    await until("続きから鳴る", () => together(stopped - 0.2));

    // 足した人が抜けても続く。後から来た人は、残った人から受け取る。
    a.frame.remove();
    const c = await open("Cat", -3_600_000, false);
    c.touch();
    await until("後から来た人も同じ所を鳴らす", () => !c.audio.paused && c.audio.currentTime > 0.5 && c.audio.duration === b.audio.duration && Math.abs(c.audio.currentTime - b.audio.currentTime) < 0.3);
    // 同じ人が別のタブで開いたら、触れたほうだけで鳴らす。
    const d = await open("Cat", 0, false);
    d.touch();
    await until("触れたほうだけで鳴る", () => c.audio.paused && !d.audio.paused);
    c.touch();
    await until("元に戻る", () => !c.audio.paused && d.audio.paused);
    // 音量を 0 にすると、自分だけ聞こえなくなり、曲は進み続ける。
    const volume = b.find("#music [type=range]");
    const turn = (value) => {
      volume.value = value;
      volume.dispatchEvent(new b.page.Event("input"));
    };
    turn("0");
    check(b.audio.volume === 0 && !b.audio.paused && c.audio.volume > 0 && !c.audio.paused, "音量を 0 にしても、自分だけが消えない");
    turn("0.4");
    for (const left of [1, 0]) {
      [...c.page.document.querySelectorAll("#music li button")].find((x) => x.textContent === "削除").click();
      await until("一覧から消える", () => b.songs().length === left && c.songs().length === left);
    }
    await until("鳴り止む", () => b.audio.paused && c.audio.paused);

    // 公開ルームでは、触れただけでは鳴らさない。
    const { invite: open2 } = await openRooms(["Plain"], TYPES, { kind: "public", roomName: `BGM ${Math.random()}` });
    const e = await open("Eve", 0, true, open2);
    check([...e.page.document.querySelectorAll("#music button")].some((x) => x.textContent === "聴く" && !x.hidden), "公開ルームで、押す前から聴くことになっている");
    e.press("聴く");
    check([...e.page.document.querySelectorAll("#music button")].every((x) => x.textContent !== "聴く" || x.hidden), "押した後も「聴く」が残る");
  },

  async "アプリの URL：/ で名前を一度だけ聞き、そのままチャットに入る。前の URL の招待でも入れる"() {
    localStorage.removeItem(`name@${new URL(config.main).host}`);
    sessionStorage.clear();
    const query = `?supernode=${encodeURIComponent(config.main)}`;
    const first = await openFrame(`/${query}`);
    await until("名前を聞く", () => first.text("dialog label").trim() === "名前");
    first.find("dialog input").value = "Alice";
    first.find("dialog form").requestSubmit();
    await until("続けて、一覧が出る", () => first.find("#rooms.lobby") && !first.find("dialog") && first.text("#rooms").includes("みんなの広場"));
    await enter(first);
    await until("その名前で入る", () => myName(first) === "Alice" && first.page.location.pathname === "/");
    const again = await openFrame(`/${query}`);
    await until("次からは聞かない", () => again.find("#rooms.lobby") && !again.find("dialog"));
    again.frame.remove();
    for (const [path, now] of [["/world", "/"], ["/samples/chat/", "/chat"]]) {
      const old = await openFrame(`${path}${query}${first.page.location.hash}`);
      await until(`${path} の招待でも、同じルームに入る`, () => old.page.location.pathname === now && old.text("summary") === "自分とほか 1 人");
      old.frame.remove();
      await until("出る", () => first.text("summary") === "まだ自分だけ");
    }
    first.frame.remove();
  },

  async "アプリのアイコン：選ぶと名前の左に出て、変える・外す・入り直すが伝わり、どの画面でも見える"() {
    const a = await openChat("Ann");
    await enter(a);
    const { hash } = a.page.location;
    const b = await openChat("Ben", hash);
    await enter(b);
    await until("互いに見える", () => [a, b].every((c) => c.text("summary") === "自分とほか 1 人"));
    check(!b.find(".icon") && !a.find("#me .icon"), "選ぶ前から出た");
    const choose = (chat, file) => {
      const files = new DataTransfer();
      files.items.add(file);
      chat.find("dialog [type=file]").files = files.files;
      chat.find("dialog [type=file]").dispatchEvent(new Event("change"));
    };
    /** 左の半分と右の半分の色。 */
    const colors = (image) => {
      const context = Object.assign(document.createElement("canvas"), { width: 64, height: 64 }).getContext("2d");
      context.drawImage(image, 0, 0, 64, 64);
      return [10, 54].map((x) => [...context.getImageData(x, 32, 1, 1).data].map((v) => (v > 128 ? 1 : 0)).slice(0, 3).join(""));
    };
    a.find("[name=text]").value = "選ぶ前";
    a.find("#compose").requestSubmit();
    await until("画像なしで届く", () => b.text("#log").includes("選ぶ前"));
    a.find("#me").click();
    choose(a, new File(["絵ではない"], "a.png", { type: "image/png" }));
    await until("読めない画像を断る", () => a.text("dialog").includes("画像を読み込めません"));
    // 横長の絵の、真ん中の正方形だけを使う。左から、青、赤、緑、青。
    const wide = Object.assign(document.createElement("canvas"), { width: 1600, height: 800 });
    const paint = wide.getContext("2d");
    ["#00f", "#f00", "#0f0", "#00f"].forEach((color, i) => {
      paint.fillStyle = color;
      paint.fillRect(i * 400, 0, 400, 800);
    });
    choose(a, new File([await new Promise((resolve) => wide.toBlob(resolve))], "b.png", { type: "image/png" }));
    await until("相手の一覧に出る", () => b.find("header li span > .icon:first-child")?.naturalWidth === 64);
    const seen = colors(b.find("header li .icon")).join();
    check(seen === "100,010", `真ん中を切り取っていない: ${seen}`);
    check(a.find("#me > .icon:first-child") && a.find("dialog .my-icon .icon") && myName(a) === "Ann", "自分の名前に出ない");
    a.find("dialog").close();
    await until("選ぶ前の発言にも出る", () => b.find("#log b > .icon:first-child") && a.find("#log .mine b > .icon:first-child"));

    a.find("[name=text]").value = "こんにちは";
    a.find("#compose").requestSubmit();
    await until("発言の名前の左に出る", () => b.text("#log").includes("こんにちは") && [...b.page.document.querySelectorAll("#log b")].every((x) => x.querySelectorAll(":scope > .icon:first-child").length === 1));
    check(a.find("#log .mine b > .icon"), "自分の発言に出ない");
    check(b.find("#log b > .icon").getBoundingClientRect().height < 30, "アイコンが大きい");

    // 後から入った人と、ほかの画面。
    const voice = await openFrame(`/voice${hash}`);
    await until("声の画面", () => [...voice.page.document.querySelectorAll("#people b")].some((x) => x.textContent === "Ann" && x.querySelector(".icon")));
    voice.frame.remove();
    const late = await joinRoom(hash, { profile: { name: "Late", app: "org.example.test", icon: await new Promise((resolve) => wide.toBlob(resolve)) } });
    const changes = [];
    late.on("member-icon", (member) => changes.push(member));
    await until("API でも、後から来た人に届く", () => late.members.find((m) => m.name === "Ann")?.icon?.type === "image/jpeg");
    check(late.icon.size <= 2000, `大きい: ${late.icon.size}`);
    await until("API で渡したものが届く", () => [...b.page.document.querySelectorAll("header li")].some((x) => x.textContent.includes("Late") && x.querySelector(".icon")));
    const error = await late.setIcon(new Blob(["x"])).catch((e) => e);
    check(error?.code === "invalid-data" && late.icon, `誤りの扱いが違う: ${error?.code}`);
    await late.setName("Later");
    await sleep(300);
    check(changes.length === 0, "名前だけを変えたのに、アイコンが変わったと知らせた");

    a.page.location.reload();
    await new Promise((resolve) => (a.frame.onload = resolve));
    await until("読み込み直しても残る", () => a.find("#me > .icon"));
    // 枠どうしは保存先が同じなので、Ben の名前で戻る。アイコンがあるのは、この人だけ。
    await until("入り直した人のアイコンが届く", () => late.members.length === 2 && late.members.some((m) => m.icon));
    a.find("#me").click();
    [...a.page.document.querySelectorAll("dialog button")].find((x) => x.textContent === "画像を削除").click();
    await until("外すと、相手からも消える", () => changes.length === 1 && !changes[0].icon);
    await until("自分からも消える", () => !a.find("#me .icon") && localStorage.getItem("icon") === null);
    late.leave();
    for (const c of [a, b]) c.frame.remove();
  },

  async "アプリのチャット：1 人だけのときに読み込み直しても、ルーム名が残る"() {
    const known = await openChat("Alice");
    await enter(known);
    // 次からは、名前を聞かない。作るときに、ルーム名だけを聞く。
    const lobby = `/chat?supernode=${encodeURIComponent(config.main)}`;
    const a = await openFrame(lobby);
    const answer = (value) => {
      a.find("dialog input").value = value;
      a.find("dialog form").requestSubmit();
    };
    await until("一覧が出る", () => a.find("#rooms.lobby"));
    a.find("#rooms > div > button:last-child").click();
    check(a.text("dialog label").trim() === "ルーム名", "名前をまた聞いた");
    answer("\u202e");
    await until("使えないルーム名を断る", () => a.text("dialog [role=alert]").includes("使えない文字"));
    answer("作戦会議");
    await until("ルーム名が付く", () => a.text("#room") === "作戦会議" && myName(a) === "Alice" && !a.find("dialog"));
    a.page.location.reload();
    await new Promise((resolve) => (a.frame.onload = resolve));
    await until("読み込み直しても残る", () => a.text("#room") === "作戦会議");
    check(!a.find("dialog"), "読み込み直したら、また聞いた");
    const { hash } = a.page.location;
    for (const c of [known, a]) c.frame.remove();
    // 招待なしで開くと、以前入ったルームから選べる。
    const list = await openFrame(lobby);
    const row = (c) => [...c.page.document.querySelectorAll("#rooms ul")][1].querySelector("li");
    await until("以前入ったルームに出る", () => list.find("#rooms.lobby") && row(list)?.textContent.startsWith("作戦会議"));
    sessionStorage.removeItem(`room@${hash}`);
    row(list).querySelector("button").click();
    await until("誰もいなくても、前の名前で入り直す", () => list.text("#room") === "作戦会議" && list.page.location.hash === hash && !list.find("dialog"));
    // 最後のルームから出ると、一覧に戻る。
    list.page.document.querySelector("#rooms li button:last-child").click();
    await until("一覧に戻る", () => list.find("#rooms.lobby") && row(list)?.textContent.startsWith("作戦会議"));
    row(list).querySelector("button:last-child").click();
    check(!row(list)?.textContent.startsWith("作戦会議") && !localStorage.getItem("rooms").includes(hash), "一覧から消しても、招待が残った");
    list.frame.remove();
    // 全員が抜けたルームに、招待で最初に入る。
    sessionStorage.removeItem(`room@${hash}`);
    const back = await openFrame(`/chat${hash}`);
    await until("名前は聞かず、ルーム名を聞く", () => myName(back) === "Alice" && back.text("dialog label").startsWith("ルーム名"));
    back.find("dialog input").value = "二回目";
    back.find("dialog form").requestSubmit();
    await until("付く", () => back.text("#room") === "二回目" && !back.find("dialog"));
    back.frame.remove();
  },

  async "アプリのチャット：ファイルは送った人が持ち、求めた人にだけ直接渡す。実行ファイルは送れず、届いても受け取れない"() {
    const { rooms: [sender], invite } = await openRooms(["送る人"]);
    const hash = invite.slice(invite.indexOf("#"));
    const a = await openChat("Ann", hash, "/chat?");
    await enter(a);
    const b = await openChat("Ben", hash, "/chat?");
    await enter(b);
    await until("互いに見える", () => sender.members.length === 2 && b.text("summary") === "自分とほか 2 人");
    const button = (chat, word) => [...chat.frame.contentDocument.querySelectorAll("#log button")].find((x) => x.innerText.includes(word));

    const zip = new File([noise(900_000)], "資料.zip", { type: "text/html" });
    const progress = [];
    await sender.sendFile(zip, { onProgress: ({ ratio }) => progress.push(ratio) });
    await until("知らせが届く", () => button(a, "ダウンロード") && button(b, "ダウンロード"));
    await sleep(1000);
    check(!progress.length, "求められる前に渡した");
    button(a, "ダウンロード").click();
    await until("受け取る", () => a.find("#log a[download='資料.zip']"));
    check(a.saved.join() === "資料.zip", "続けて保存しない");
    await until("渡したことが分かる", () => progress.at(-1) === 1);
    check(!b.find("#log a"), "求めていない人に渡した");
    const saved = await (await a.page.fetch(a.find("#log a[download]").href)).blob();
    check(await digest(saved) === await digest(zip), "中身が違う");
    check(saved.type === "application/octet-stream", `種類の申告を信じた: ${saved.type}`);

    sender.leave();
    await until("送った人が去る", () => b.text("summary") === "自分とほか 1 人");
    button(b, "ダウンロード").click();
    await until("ほかの人からは届かない", () => b.text("#log").includes("資料.zip ファイルを持っている人が退出したため"));

    const pick = (chat, name) => {
      const files = new DataTransfer();
      files.items.add(new File(["中身"], name));
      chat.find("[name=file]").files = files.files;
      chat.find("[name=file]").dispatchEvent(new Event("change"));
    };
    for (const name of ["動く.exe", "メモ.txt.sh", "名前だけ", "頁.html"]) {
      const before = b.text("#log");
      pick(a, name);
      await until("断る", () => a.text("#log li:last-child").includes("この形式のファイルは送信できません"));
      check(a.text("#log li:last-child").includes(name) && b.text("#log") === before, `${name} を送った`);
    }
    pick(a, "メモ.TXT");
    await until("テキストは届く", () => b.text("#log li:last-child").includes("メモ.TXT") && button(b, "ダウンロード"));
    // 画像を送って消す。
    const canvas = Object.assign(document.createElement("canvas"), { width: 600, height: 400 });
    canvas.getContext("2d").fillRect(0, 0, 100, 100);
    const files = new DataTransfer();
    files.items.add(new File([await new Promise((resolve) => canvas.toBlob(resolve))], "絵.png", { type: "image/png" }));
    a.find("[name=file]").files = files.files;
    a.find("[name=file]").dispatchEvent(new Event("change"));
    await until("サムネールが届く", () => b.find("#log img") && a.find("#log li:last-child button"));
    check(![...b.frame.contentDocument.querySelectorAll("#log button")].some((x) => x.innerText === "削除"), "人のファイルを消せる");
    a.find("#log li:last-child button").click();
    await until("相手のサムネールも消える", () => !b.find("#log img") && b.text("#log").includes("送信者がファイルを削除しました"));
    check(!a.find("#log img") && a.text("#log").includes("ファイルを削除しました"), "自分の画面に残った");
    check(b.text("#log").includes("メモ.TXT"), "ほかのファイルまで消えた");
    const late = await openChat("Late", hash, "/chat?");
    if (late.find("dialog")) await enter(late);
    await until("後から入る", () => late.text("#log").includes("メモ.TXT"));
    await sleep(1000);
    check(!late.find("#log img"), "消した画像が、後から入った人に見えた");
    late.frame.remove();
    await until("去る", () => b.text("summary") === "自分とほか 1 人");
    // 別のアプリは、何でも送ってくる。
    const other = await joinRoom(invite, { profile: { name: "別のアプリ", app: "org.example.other" } });
    all.push(other);
    await until("入る", () => other.members.length === 2);
    await other.sendFile(new File(["中身"], "罠.exe", { type: "image/png" }));
    await until("受け取れないと分かる", () => b.text("#log").includes("罠.exe：この形式のファイルは受信できません"));
    for (const c of [a, b]) c.frame.remove();
  },

  async "公開用：TLS で起動したスーパーノードと、書き出したアプリで、文字が届く"() {
    if (!config.publicUrl) return "省略（試験用の証明書を使えない）";
    const a = await openChat("Alice", "", "/built/chat?");
    check(a.text("dialog p").includes(new URL(config.publicUrl).host), "接続先が違う");
    await enter(a);
    const b = await openChat("Bob", a.page.location.hash, "/built/chat?");
    await enter(b);
    await until("互いに見える", () => [a, b].every((c) => c.text("summary") === "自分とほか 1 人"));
    const voice = await openFrame("/built/voice?name=Carol" + a.page.location.hash);
    await until("音声共有も開ける", () => voice.find("dialog[open]"));
    await enter(voice);
    fakeMicrophone(voice, async () => new MediaStream([tone(600).track]));
    voice.find("#talk").click();
    await until("マイクを使える", () => voice.text("#talk") === "話すのをやめる");
    voice.frame.remove();
    const world = await openFrame("/built/?name=Dan" + a.page.location.hash);
    await until("3D も開ける", () => world.find("dialog[open]"));
    await enter(world);
    await until("3D を描ける", () => world.find("#scene").width !== 300 && world.text("#near") !== "");
    check(!world.text("#log").includes("表示できません"), world.text("#log"));
    world.frame.remove();
    a.find("[name=text]").value = "公開";
    a.find("#compose").requestSubmit();
    await until("届く", () => b.text("#log").includes("公開"));
    for (const c of [a, b]) c.frame.remove();
    // 中継も、公開用の設定で働くこと。
    const { rooms: [c, d] } = await openRooms(["C", "D"], TYPES, { supernode: config.publicUrl, relayOnly: true });
    await c.send("vein.text", { text: "中継" });
    await until("中継で届く", () => d.got("message").length === 1);
    return path(c);
  },

  async "文書：最小のコードが、そのまま動く"() {
    const a = await openFrame("/hello");
    await until("リンクが出る", () => a.find("#invite").href);
    const b = await openFrame(`/hello${new URL(a.find("#invite").href).hash}`);
    await until("届く", () => {
      if (b.find("form").onsubmit && !b.text("#log").includes("自分: やあ")) {
        b.find("[name=text]").value = "やあ";
        b.find("form").requestSubmit();
      }
      return a.text("#log").includes("名無し: やあ");
    });
    for (const c of [a, b]) c.frame.remove();
  },

  async "文書：README と API.md の例が、誤りなく動く"() {
    const original = console.error;
    const errors = [];
    console.error = (...args) => {
      errors.push(args.map(String).join(" "));
      original(...args);
    };
    const opened = [];
    const names = ["room", "file", "nodeId", "location", "VeinError", "createRoom", "joinRoom", "describeInvite"];
    const AsyncFunction = (async () => {}).constructor;
    let count = 0;
    for (const doc of ["/README.md", "/API.md"]) {
      const text = await (await fetch(doc)).text();
      for (const [, block] of text.matchAll(/```ts\n(.*?)```/gs)) {
        const code = block.replace(/^import .*$/gm, "").replaceAll("ws://127.0.0.1:4848/", config.main)
          .replaceAll("(d: any)", "(d)");
        const { rooms, invite } = await openRooms(["A", "B"]);
        const example = new AsyncFunction(...names, `{\n${code}\n}`);
        const here = { hash: invite, origin: location.origin };
        // 送る側と受ける側の両方を動かすため、2 人とも同じ例を動かす。
        await Promise.all(rooms.map((room, i) => example(
          room, new File([noise(1000)], "絵.png", { type: "image/png" }), rooms[1 - i].nodeId, here, VeinError,
          async (options) => {
            const created = await createRoom(options);
            opened.push(created.room);
            return created;
          },
          async (...args) => {
            const joined = await joinRoom(...args);
            opened.push(joined);
            return joined;
          },
          describeInvite,
        )));
        await sleep(300);
        for (const room of [...rooms, ...opened.splice(0)]) room.leave();
        count++;
      }
    }
    console.error = original;
    const mine = errors.filter((e) => e.startsWith("vein:"));
    check(mine.length === 0, mine.join());
    return `${count} 個`;
  },

  async "ファイル：5 MB が全員に届き、進み具合が分かり、文字は待たされない"() {
    const { rooms: [a, b, c] } = await openRooms(["A", "B", "C"]);
    const files = [];
    for (const r of [b, c]) r.on("file", (f) => files.push(f));
    const original = new File([noise(5_000_000)], "写真.png", { type: "image/png" });
    const progress = new Map();
    const started = performance.now();
    await a.sendFile(original, { onProgress: ({ nodeId, ratio }) => progress.set(nodeId, ratio) });
    await until("知らせが届く", () => files.length === 2);
    const [f] = files;
    check(f.name === "写真.png" && f.size === 5_000_000 && f.isImage && !f.direct && f.from.name === "A", "知らせの中身が違う");
    const seen = [];
    const blobs = Promise.all(files.map((x) => x.blob({ onProgress: (r) => seen.push(r) })));
    const asked = performance.now();
    await a.send("vein.text", { text: "割り込み" });
    await until("文字が届く", () => b.got("message").length === 1 && c.got("message").length === 1);
    const text = performance.now() - asked;
    for (const blob of await blobs) {
      check(blob.type === "image/png" && (await digest(blob)) === (await digest(original)), "中身が違う");
    }
    check(text < 500, `文字に ${text.toFixed(0)}ms かかった`);
    check(seen.at(-1) === 1 && seen.length === 40, "受信の進み具合が違う");
    await until("送信の進み具合が分かる", () => progress.get(b.nodeId) === 1 && progress.get(c.nodeId) === 1);
    return `${((performance.now() - started) / 1000).toFixed(1)} 秒、文字は ${text.toFixed(0)}ms`;
  },

  async "ファイル：送った人が去っても、ほかの人が持っていれば届く。誰も持たなければ失敗が分かる"() {
    const { rooms: [a, b, c] } = await openRooms(["A", "B", "C"]);
    const [forB, forC] = [[], []];
    b.on("file", (f) => forB.push(f));
    c.on("file", (f) => forC.push(f));
    const page = new File(["<script>1</script>"], "a.html", { type: "text/html" });
    const kept = new File([noise(600_000)], "kept.bin");
    await a.sendFile(page);
    await a.sendFile(kept);
    await a.sendFile(new File([noise(600_000)], "lost.bin"));
    await a.sendFile(new File([noise(10)], "secret.bin"), { to: b.nodeId });
    await until("知らせが届く", () => forB.length === 4 && forC.length === 3);
    check(forB[3].direct && forC.every((f) => f.name !== "secret.bin"), "1 人宛てが、ほかの人に届いた");
    const html = await forB[0].blob();
    check(html.type === "application/octet-stream" && !forB[0].isImage && forB[0].mime === "text/html", "HTML として開ける");
    await forB[1].blob();
    a.leave();
    await until("退出が伝わる", () => c.members.length === 1);
    check((await digest(await forC[1].blob())) === (await digest(kept)), "中身が違う");
    check((await codeOf(forC[2].blob())) === "file-lost", "失敗が分からない");
    check((await codeOf(b.sendFile(new File([new Uint8Array(21 * 1024 * 1024)], "x")))) === "too-large", "大きすぎても送れた");
    check((await codeOf(b.sendFile(new File([], "x")))) === "invalid-data", "空でも送れた");
    check((await codeOf(b.sendFile(new Blob(["x"])))) === "invalid-data", "名前がなくても送れた");
  },

  async "ファイル：中継だけでも届き、その間も最新の値と文字が失われない"() {
    const { rooms: [a, b] } = await openRooms(["A", "B"], TYPES, { relayOnly: true });
    check((await path(a)) === "relay - relay", "中継を通っていない");
    const files = [];
    b.on("file", (f) => files.push(f));
    const original = new File([noise(1_500_000)], "x.bin");
    await a.sendFile(original);
    await until("知らせが届く", () => files.length === 1);
    const started = performance.now();
    let sent = 0;
    const timer = setInterval(() => a.publish("org.example.point", { x: ++sent }), 100);
    const blob = await files[0].blob();
    clearInterval(timer);
    const seconds = (performance.now() - started) / 1000;
    check((await digest(blob)) === (await digest(original)), "中身が違う");
    await sleep(300);
    // 上限（毎秒 500 KB）の 6 割で送る。最初の 300 KB は、すぐに送れる。
    check(seconds > (1_500_000 - 300_000) / 300_000 - 0.2, `中継の上限に近づきすぎた（${seconds.toFixed(1)} 秒）`);
    const received = b.got("value").length;
    check(received >= sent * 0.95, `最新の値が ${sent} 回中 ${received} 回しか届かない`);
    return `${seconds.toFixed(1)} 秒、最新の値は ${sent} 回中 ${received} 回`;
  },

  async "API：招待で入り、名前が分かり、文字・JSON・バイナリ・1 人宛て・最新の値が届く"() {
    const { rooms: [a, b, c], invite } = await openRooms(["Alice", "ボブ", "Carol"]);
    check(describeInvite(invite).kind === "private" && !describeInvite(invite).exposesIpToStrangers, "招待の説明が違う");
    check(b.members.map((m) => m.name).sort().join() === "Alice,Carol", "名前が違う");
    check(b.members[0].types.includes("org.example.point"), "扱える種類が分からない");
    await a.send("vein.text", { text: "こんにちは" });
    await a.send("org.example.point", { x: 1 });
    await a.send("org.example.bytes", new Uint8Array([1, 2, 3]));
    await a.send("vein.text", { text: "あなただけに" }, { to: b.nodeId });
    check(b.got("message").some((m) => m.direct), "受け取りを待つ前に終わった");
    a.publish("org.example.point", { x: 9 });
    await until("届く", () => c.got("message").length >= 3 && c.got("value").length === 1 && b.got("message").length === 4);
    await sleep(300);
    check(c.got("message").length === 3, "1 人宛てが、ほかの人に届いた");
    const [t, p, d] = c.got("message");
    check(t.from.name === "Alice" && t.data.text === "こんにちは" && !t.direct, "文字が違う");
    check(p.data.x === 1 && p.version === 2, "JSON が違う");
    check(d.data instanceof Uint8Array && d.data.join() === "1,2,3", "バイナリが違う");
    c.block(a.nodeId);
    await a.send("vein.text", { text: "見えない" });
    await until("ほかの人には届く", () => b.got("message").length === 5);
    check(c.got("message").length === 3, "ブロックした人から届いた");
    a.leave();
    await until("退出が伝わる", () => b.got("member-leave").length === 1);
    check(b.got("member-leave")[0].name === "Alice", "退出した人が違う");
  },

  async "API：ルーム名が全員でそろい、決めた人が去っても、後から入った人に伝わる"() {
    const { rooms: [a, b, c], invite } = await openRooms(["Alice", "Bob", "Carol"]);
    check(a.roomName === undefined, "付ける前から名前がある");
    check((await codeOf(a.setRoomName("a\nb"))) === "invalid-room-name", "使えない名前を断らない");
    await a.setRoomName(" 会議 ");
    await until("伝わる", () => [a, b, c].every((r) => r.roomName === "会議"));
    check([a, b, c].every((r) => r.got("room-rename").map((e) => e.name).join() === "会議"), "知らせる回数が違う");
    await Promise.all([a.setRoomName("赤"), b.setRoomName("青"), c.setName("Caroline")]);
    await until("同時に変えても、同じ名前にそろう", () => a.roomName !== "会議" && [b, c].every((r) => r.roomName === a.roomName));
    await until("自分の名前も失われない", () => a.members.some((m) => m.name === "Caroline"));
    const { roomName } = a;
    await sleep(3500); // ほかの人の紹介にも載るまで。
    a.leave();
    b.leave();
    await until("去る", () => c.members.length === 0);
    const options = { profile: { name: "Dave", app: "org.example.test" }, roomName: "古い名前" };
    const d = await joinRoom(invite, options);
    all.push(d);
    await until("後から入っても、決めた名前になる", () => d.roomName === roomName);
    await sleep(3500);
    check(c.roomName === roomName, "後から来た人の古い名前に負けた");
  },

  async "API：送ったファイルを消すと、相手にも伝わり、集めている途中でも止まり、後から来た人には届かない"() {
    const { rooms: [a, b, c], invite } = await openRooms(["Alice", "Bob", "Carol"]);
    const image = new File([noise(3_000_000)], "a.bin");
    const id = await a.sendFile(image);
    const keep = await a.sendFile(new File(["残す"], "keep.txt"));
    const secret = await a.sendFile(new File(["b だけに"], "b.txt"), { to: b.nodeId });
    await until("届く", () => b.got("file").length === 3 && c.got("file").length === 2);
    const [first, , direct] = b.got("file");
    check(first.id === id && direct.id === secret && c.got("file")[1].id === keep, "ID が違う");
    check((await codeOf(b.removeFile(id))) === "invalid-data", "人のファイルを消せた");
    check((await codeOf(b.send("vein.remove", { seq: 1 }))) === "invalid-data", "消す知らせを、アプリが直接送れた");
    c.block(a.nodeId);
    const loading = codeOf(first.blob());
    await a.removeFile(id);
    await a.removeFile(secret);
    check((await loading) === "file-removed", "集めるのをやめない");
    check((await codeOf(first.blob())) === "file-removed", "消した後に集められる");
    check((await codeOf(a.removeFile(id))) === "invalid-data", "2 度消せた");
    await until("伝わる", () => b.got("file-remove").map((e) => e.id).join() === [id, secret].join() && c.got("file-remove").map((e) => e.id).join() === id);
    check(b.got("unknown").length === 0, "消す知らせが、アプリに渡った");
    a.leave();
    const d = await joinRoom(invite, { profile: { name: "Dave", app: "org.example.test" } });
    all.push(d);
    const seen = [];
    d.on("file", (file) => seen.push(file.name));
    await until("後から入った人に、残したものが届く", () => seen.length > 0);
    await sleep(1000);
    check(seen.join() === "keep.txt", `後から入った人に届いた: ${seen}`);
  },

  async "API：知らない種類は知らせるだけ、誤りは理由の分かる例外になる"() {
    const { rooms: [a] , invite } = await openRooms(["A"]);
    const b = await joinRoom(invite, { profile: { name: "B", app: "org.example.other" } });
    all.push(b);
    const unknown = [];
    b.on("unknown", (u) => unknown.push(u));
    await until("相手が分かる", () => a.members.length === 1);
    await a.send("org.example.point", { x: 1 });
    await until("知らない種類が分かる", () => unknown.length === 1);
    check(unknown[0].type === "org.example.point" && unknown[0].version === 2, "種類が違う");
    const codes = [
      await codeOf(a.send("org.example.nope", 1)),
      await codeOf(a.send("org.example.point", { x: "1" })),
      await codeOf(a.send("vein.text", { text: "" })),
      await codeOf(a.send("vein.text", { text: "あ".repeat(3000) })),
      await codeOf(a.send("org.example.bytes", new Uint8Array(17000))),
      await codeOf(a.send("vein.text", { text: "x" }, { to: "AAAAAAAAAAAAAAAAAAAAAA" })),
      await codeOf(joinRoom("#vein=x", { profile: { name: "x", app: "x" } })),
      await codeOf(joinRoom(invite, { profile: { name: "a\nb", app: "x" } })),
      await codeOf(createRoom({ supernode: config.main, kind: "public", profile: { name: "x", app: "x" } })), // 名前がない
    ];
    a.leave();
    codes.push(await codeOf(a.send("vein.text", { text: "x" })));
    const expected = "invalid-data,invalid-data,invalid-data,invalid-data,too-large,not-member,invalid-invite,invalid-data,invalid-room-name,left";
    check(codes.join() === expected, `理由が違う: ${codes}`);
  },

  async "API：大量に送っても、途中で接続が切れても、欠けず順番どおりに届く"() {
    const { rooms: [a, b] } = await openRooms(["A", "B"]);
    let target;
    for (const c of connections) {
      if (c.connectionState === "connected" && (await readPeer(fromBase64Url(c.owner))).nodeId === a.nodeId) target = c;
    }
    check(target, "切る接続が見つからない");
    const body = new Uint8Array(10_000);
    const count = 400; // 約 4 MB。送信待ちの上限を超える。
    const sending = (async () => {
      for (let i = 0; i < count; i++) {
        new DataView(body.buffer).setUint32(0, i);
        await a.send("org.example.bytes", body);
      }
    })();
    await until("届き始める", () => b.got("message").length > 20);
    check(b.got("message").length < count, "切る前に送り終えた");
    target.close();
    await sending;
    await until("全部届く", () => b.got("message").length >= count, 25000);
    const order = b.got("message").map((m) => new DataView(m.data.buffer, m.data.byteOffset).getUint32(0));
    check(order.length === count && order.every((n, i) => n === i), "欠けたか、順番が違う");
    check(b.got("gap").length === 0 && b.got("member-leave").length === 0, "失われたと通知された");
  },

  async "1 ページの全ノードが直接繋がり、すべての通り道で届く"() {
    // WebKit は、1 ページに 6 ノード（接続 30 本）を置くと、多くが繋がらないまま止まる。
    const nodes = await joinMany(config.engine === "webkit" ? 4 : 10, config.main);
    await connected(nodes);
    await exchange(nodes);
    for (const n of nodes) check(n.count("open") === nodes.length - 1 && n.count("security") === 0, "余分な接続がある");
    return await nodes[0].mesh.path(nodes[1].id);
  },

  async "中継だけでも全員が繋がる"() {
    const nodes = await joinMany(4, config.main, { relayOnly: true });
    await connected(nodes);
    await exchange(nodes);
    const path = await nodes[0].mesh.path(nodes[1].id);
    check(path === "relay - relay", `経路が違う: ${path}`);
  },

  async "退出がすぐ伝わり、残りの接続は続く"() {
    const nodes = await joinMany(3, config.main);
    await connected(nodes);
    const [gone, ...rest] = nodes;
    gone.mesh.leave();
    await until("退出が伝わる", () => rest.every((n) => n.log.includes(`leave ${gone.id}`)), 2000);
    await exchange(rest);
    check(rest.every((n) => n.mesh.members.length === 1), "名簿に残っている");
  },

  async "片側だけ接続が切れても、作り直す"() {
    const nodes = await joinMany(2, config.main);
    await connected(nodes);
    // close() した側には何も通知されない。両方の向きで試す。
    for (const node of nodes) {
      const opens = nodes.map((n) => n.count("open"));
      const own = [];
      for (const c of connections) {
        if (c.connectionState === "connected" && (await readPeer(fromBase64Url(c.owner)))?.nodeId === node.id) own.push(c);
      }
      check(own.length === 1, "試験の準備に失敗");
      own[0].close();
      await until("両側で開き直す", () => nodes.every((n, i) => n.count("open") > opens[i]));
      await connected(nodes);
      await exchange(nodes);
    }
    check(nodes.every((n) => n.count("leave") === 0 && n.count("security") === 0), "退出として扱われた");
  },

  async "スーパーノードとの接続が切れても、ノード間は続く"() {
    const nodes = await joinMany(3, config.flaky);
    await connected(nodes);
    await control("disconnect");
    await until("切断に気付く", () => nodes.every((n) => n.log.includes("reconnecting")));
    await exchange(nodes);
    await until("戻る", () => nodes.every((n) => n.log.includes("reconnected")));
    await exchange(nodes);
    // スーパーノードが再起動して、名簿を失った場合。
    await control("restart");
    await until("再起動の後に戻る", () => nodes.every((n) => n.count("reconnected") === 2));
    await exchange(nodes);
    await sleep(500);
    for (const n of nodes) {
      check(n.count("lost") + n.count("leave") === 0 && n.count("open") === 2 && n.count("join") === 2, `接続が保たれない: ${n.log}`);
    }
  },

  async "後から入っても、去った人の文字と、残った人が持つ画像を受け取れる"() {
    const { rooms: [a, b], invite } = await openRooms(["Alice", "Bob"]);
    await a.send("vein.text", { text: "1" });
    await until("届く", () => b.got("message").length === 1);
    const image = new File([noise(300_000)], "絵.png", { type: "image/png" });
    const files = [];
    b.on("file", (file) => files.push(file));
    await a.sendFile(image);
    await until("画像の知らせが届く", () => files.length === 1);
    await files[0].blob();
    await b.send("vein.text", { text: "2" });
    await until("届く", () => a.got("message").length === 1);
    a.leave();
    await until("去る", () => b.members.length === 0);
    await b.send("vein.text", { text: "3" }); // 1 人のときに送ったもの。
    const late = await joinRoom(invite, { profile: { name: "Late", app: "org.example.test" } });
    all.push(late);
    const got = [];
    late.on("message", ({ from, data, past, at }) => got.push({ name: from.name, text: data.text, past, at }));
    late.on("file", (file) => got.push(file));
    const started = performance.now();
    await until("過去の分が届く", () => got.length === 4);
    const seconds = (performance.now() - started) / 1000;
    check(got.map((g) => g.text ?? g.name).join() === "1,絵.png,2,3", `順番が違う: ${got.map((g) => g.text ?? g.name)}`);
    check(got.map((g) => g.from?.name ?? g.name).join() === "Alice,Alice,Bob,Bob", "名前が違う");
    check(got.every((g, i) => g.past && g.at <= new Date() && (i === 0 || g.at >= got[i - 1].at)), "時刻が違う");
    check(await digest(await got[1].blob()) === await digest(image), "画像の中身が違う");
    await b.send("vein.text", { text: "4" });
    await until("新しい分も届く", () => got.length === 5);
    check(got[4].text === "4" && !got[4].past, "新しいものを、過去の分とした");
    check(b.got("message").length === 1, "いた人に、重複して届いた");
    return `${seconds.toFixed(1)} 秒`;
  },

  async "切れたことに気付けない接続も、画面を開くとすぐに作り直す"() {
    const nodes = await joinMany(3, config.main);
    await connected(nodes);
    // 片方の端末が止まったときのように、繋がったまま何も届かなくする。
    for (const c of connections) {
      const owner = await readPeer(fromBase64Url(c.owner));
      if (!nodes.some((n) => n.id === owner.nodeId)) continue;
      for (const channel of c.channels) if (channel.readyState === "open") channel.send = () => {};
    }
    const started = performance.now();
    document.dispatchEvent(new Event("visibilitychange"));
    await until("気付く", () => nodes.every((n) => n.count("lost") === 2));
    await until("作り直す", () => nodes.every((n) => n.count("open") === 4));
    await exchange(nodes);
    const seconds = (performance.now() - started) / 1000;
    // 生きている接続は、確かめても切らない。
    document.dispatchEvent(new Event("visibilitychange"));
    await sleep(5000);
    check(nodes.every((n) => n.count("lost") === 2 && n.count("leave") === 0), "生きている接続を切った");
    return `${seconds.toFixed(1)} 秒`;
  },

  async "去ったとみなされた後に戻っても、同じ人として、重複も欠けもなく続く"() {
    const { rooms: [phone, b, c] } = await openRooms(["Phone", "B", "C"], TYPES, { supernode: config.strict });
    const say = async (n) => {
      await phone.send("vein.text", { text: `p${n}` });
      await b.send("vein.text", { text: `b${n}` });
    };
    const heard = (room, from) => room.got("message").filter((m) => m.from.name === from).map((m) => m.data.text).join();
    await say(1);
    await say(2);
    await until("届く", () => heard(b, "Phone") === "p1,p2" && heard(phone, "B") === "b1,b2");
    offline = true;
    for (const s of sockets) {
      if (s.publicKey && (await readPeer(fromBase64Url(s.publicKey)))?.nodeId === phone.nodeId) s.close();
    }
    await until("去ったとみなされる", () => [b, c].every((r) => r.got("member-leave").length === 1));
    await say(3);
    offline = false;
    const started = performance.now();
    document.dispatchEvent(new Event("visibilitychange"));
    await until("戻る", () => [b, c].every((r) => r.members.some((m) => m.name === "Phone")));
    await say(4);
    const all = (x) => [1, 2, 3, 4].map((n) => x + n).join();
    await until("続きが届く", () => heard(b, "Phone") === all("p") && heard(c, "Phone") === all("p") && heard(phone, "B") === all("b"));
    const seconds = (performance.now() - started) / 1000;
    await sleep(1000);
    check(heard(c, "Phone") === all("p") && heard(phone, "B") === all("b"), "重複した");
    check([phone, b, c].every((r) => r.got("gap").length === 0), "失われたと通知された");
    return `${seconds.toFixed(1)} 秒`;
  },

  async "間に入るだけのスーパーノードなら繋がる（攻撃の試験の前提）"() {
    const nodes = await joinMany(2, config.evil.none);
    await connected(nodes);
    await exchange(nodes);
  },

  async "指紋を書き換えられたら、繋がらずに通知する"() {
    const nodes = await joinMany(2, config.evil.fingerprint);
    await until("気付く", () => nodes.some((n) => n.count("security") > 0));
    await sleep(3000);
    check(nodes.every((n) => n.count("open") === 0), "繋がってしまった");
  },

  async "ルーム鍵を知らない偽の参加者とは、繋がらずに通知する"() {
    for (const attack of ["impostor", "swap-key"]) {
      const nodes = await joinMany(2, config.evil[attack]);
      await until(`気付く（${attack}）`, () => nodes.every((n) => n.count("security") > 0));
      await sleep(1500);
      check(nodes.every((n) => n.count("open") + n.count("join") === 0), `参加者として扱った（${attack}）`);
    }
  },

  async "前の offer を使い回されても、接続は乱れない"() {
    const nodes = await joinMany(2, config.evil.replay);
    await connected(nodes);
    await sleep(2500);
    await exchange(nodes);
    check(nodes.every((n) => n.count("open") === 1 && n.count("lost") === 0), "接続が作り直された");
  },

  async "繋がらないスーパーノードは、理由の分かる例外になる"() {
    const error = await join(config.nobody, createRoomKey()).then(() => null, (e) => e);
    check(error?.code === "unreachable", `理由が違う: ${error?.code}`);
  },

  "10 人のルームで、Chrome の 9 人と WebKit の 1 人が繋がる": () => cross(10, config.crossKeys[0], {}),
  "Chrome の 2 人と WebKit の 1 人が、中継だけで繋がる": () => cross(3, config.crossKeys[1], { relayOnly: true }),
};

/** WebKit には音の出力が要る。画面と一緒に音の出力も眠っていると、音声が全く進まない。 */
async function audioRuns() {
  const probe = new AudioContext();
  probe.resume();
  for (let i = 0; i < 40 && probe.currentTime === 0; i++) await sleep(50);
  const runs = probe.currentTime > 0;
  await probe.close();
  return runs;
}

/** 1 つの試験の上限（ミリ秒）。1 つが終わらないと、ほかの試験の結果も届かなくなる。 */
const LIMIT = 70_000;
const HEAVY = /ピアリレー|人数の多い|10 人が同時/;
/** 重い試験だけを数えて分け、同じページに重ならないようにする。 */
const mine = (heavy) => Object.entries(tests)
  .filter(([name]) => HEAVY.test(name) === heavy)
  .filter(([name], i) => i % config.shards === config.shard && name.includes(config.only));
/** アプリは、名前などの保存先をページの中で共有する。書き換え合わないよう、1 つずつ動かす。 */
let lastApp = Promise.resolve();
const runAll = (list) => Promise.all(list.map(async ([name, run]) => {
  if (name.includes("アプリ")) {
    const before = lastApp;
    const { promise, resolve } = Promise.withResolvers();
    lastApp = promise;
    await before;
    return runOne(name, run).finally(resolve);
  }
  return runOne(name, run);
}));
async function runOne(name, run) {
  const at = performance.now();
  try {
    const note = await Promise.race([
      run(),
      sleep(LIMIT).then(() => { throw new Error(`${LIMIT / 1000} 秒で終わらない。最後に待ったこと：${lastWait}`); }),
    ]);
    return { name, ok: true, note, seconds: (performance.now() - at) / 1000 };
  } catch (error) {
    if (/声/.test(name) && !(await audioRuns())) error = "この PC の音の出力が止まっているので、試せない。画面をつけて、やり直す";
    return { name, ok: false, note: String(error), seconds: (performance.now() - at) / 1000 };
  }
}
const results = await runAll(mine(false));
for (const mesh of all.splice(0)) mesh.leave();
await fetch("/light-done", { method: "POST" });
results.push(...(await runAll(mine(true))));
for (const mesh of all) mesh.leave();
await fetch("/result", { method: "POST", body: JSON.stringify(results) });
