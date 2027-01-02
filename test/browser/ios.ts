// iPhone のシミュレーターの Safari と、PC の Chrome を、同じルームで繋いで試す。npm run test:ios
// --open を付けると、Chrome を起動せず、PC 側の URL を出して、好きなブラウザで開かれるのを待つ。
// 使い捨てのシミュレーターを作り、終わったら消す。普段使っているものには触れない。

import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { listenLocal } from "../../src/supernode/listen.ts";
import type { Supernode } from "../../src/supernode/listen.ts";
import { servePages } from "./serve.ts";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DEVICE = process.env.IOS_DEVICE ?? "iPhone 18 Pro";
/** 用意と試験の、それぞれの期限。 */
const DEADLINE = 300_000;
const manual = process.argv.includes("--open");

const run = promisify(execFile);
const simctl = async (...args: string[]) => (await run("xcrun", ["simctl", ...args], { timeout: DEADLINE })).stdout.trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 離れたブラウザのページ。指示を 1 つずつ渡し、結果を待つ。 */
class Remote {
  readonly name: string;
  #id = 0;
  #command: { id: number; code: string; done: (result: { value?: any; error?: string }) => void } | undefined;
  #waiting: ServerResponse | undefined;
  #page: string | undefined;
  #tab: string | undefined;

  constructor(name: string) {
    this.name = name;
  }

  /** ページの中で式を動かす。t は remote.html の道具。 */
  async run(code: string): Promise<any> {
    const { value, error } = await new Promise<{ value?: any; error?: string }>((done) => {
      this.#command = { id: ++this.#id, code, done };
      this.#give();
    });
    if (error) throw new Error(`${this.name}: ${error}（${code}）`);
    return value;
  }

  async until(what: string, code: string, ms = 30_000): Promise<void> {
    const end = Date.now() + ms;
    while (!(await this.run(code))) {
      if (Date.now() > end) throw new Error(`${this.name}: ${ms / 1000} 秒以内に起きない: ${what}\n${await this.run("t.text('body')")}`);
      await sleep(50);
    }
  }

  next(response: ServerResponse, query: URLSearchParams): void {
    // 開き直したときは、先に応答したタブだけを使う。
    this.#tab ??= query.get("tab") ?? "";
    if (this.#tab !== (query.get("tab") ?? "")) return;
    const page = query.get("page")!;
    if (this.#page && this.#page !== page) this.#command?.done({ error: `ブラウザがページを捨てて、読み直した（${query.get("how")}）` });
    this.#page = page;
    this.#waiting = response;
    this.#give();
  }

  done(result: { id: number; value?: any; error?: string }): void {
    if (this.#command?.id !== result.id) return;
    const { done } = this.#command;
    this.#command = undefined;
    done(result);
  }

  #give(): void {
    if (!this.#command || !this.#waiting) return;
    this.#waiting.end(JSON.stringify({ id: this.#command.id, code: this.#command.code }));
    this.#waiting = undefined;
  }
}

const pc = new Remote("pc");
const iphone = new Remote("iphone");
const both = [pc, iphone];
const closers: (() => unknown)[] = [];
let udid = "";

/** Safari 本体は止めない。終わる準備を促す iOS に答えられず、終了させられることがある。 */
const PAGE = /\/com\.apple\.WebKit\.(WebContent|Networking)( |$)/;

/** シミュレーターの Safari の、ページと通信を受け持つプロセス。 */
async function pageProcesses(): Promise<{ pid: number; name: string }[]> {
  const { stdout } = await run("ps", ["-axo", "pid=,ppid=,command="], { maxBuffer: 1 << 24 });
  const all = stdout.split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter((m) => m !== null);
  const root = all.find((m) => m[3]!.includes("launchd_sim") && m[3]!.includes(udid))?.[1];
  return all.filter((m) => m[2] === root && PAGE.test(m[3]!)).map((m) => ({ pid: Number(m[1]), name: PAGE.exec(m[3]!)![1]! }));
}

/** 消えたプロセスの名前を返す。 */
function resume(stopped: { pid: number; name: string }[]): string[] {
  return stopped.filter(({ pid }) => {
    try {
      return !process.kill(pid, "SIGCONT");
    } catch {
      return true;
    }
  }).map((p) => p.name);
}

let current = "";
async function step(name: string, action: () => Promise<string | void>): Promise<void> {
  current = name;
  const from = Date.now();
  const note = await action();
  console.log(`  成功 ${((Date.now() - from) / 1000).toFixed(1)}s ${name}${note ? ` — ${note}` : ""}`);
}

/** 画面を閉じたときのように、Safari を裏に回して止め、during が終わったら開く。動き出した時刻を返す。 */
async function away(during: () => Promise<void>): Promise<number> {
  const before = await iphone.run("t.hidden");
  await simctl("launch", udid, "com.apple.Preferences");
  await iphone.until("画面が閉じられたと分かる", `t.hidden > ${before} && document.hidden`);
  // シミュレーターは裏のブラウザを止めないので、実機の代わりに止める。
  const stopped = await pageProcesses();
  if (stopped.length < 2) throw new Error(`Safari のプロセスが見つからない: ${stopped.map((p) => p.name)}`);
  let opening: Promise<string> | undefined;
  let killed: string[] = [];
  try {
    for (const { pid } of stopped) process.kill(pid, "SIGSTOP");
    await during();
    opening = simctl("launch", udid, "com.apple.mobilesafari");
  } finally {
    killed = resume(stopped);
  }
  // ページが捨てられると、試験にならない。Vein の失敗と見分けられるようにする。
  if (killed.length > 0) throw new Error(`止めている間に、iOS が Safari の ${killed} を終了させた。計算機が混んでいないときに、やり直す`);
  const from = Date.now();
  await opening;
  return from;
}

async function test(supernode: Supernode): Promise<void> {
  /** 2 台で同じアプリを開き、同じルームに入る。 */
  const enter = async (sample: string, summary = "自分とほか 1 人") => {
    const query = `/${sample}?supernode=${encodeURIComponent(supernode.url)}&name=`;
    await pc.run(`t.open(${JSON.stringify(`${query}PC`)})`);
    await pc.until("名前の欄が出る", "!!t.find('dialog[open]')");
    await pc.run("t.enter()");
    const hash = await pc.run("t.frame.contentWindow.location.hash");
    await iphone.run(`t.open(${JSON.stringify(`${query}iPhone${hash}`)})`);
    await iphone.until("名前の欄が出る", "!!t.find('dialog[open]')");
    await iphone.run("t.enter()");
    for (const r of both) await r.until("互いに見える", `t.text('summary') === '${summary}'`);
  };
  /** 画面に出ている、その言葉で始まる文字。 */
  const said = async (r: Remote, word: string): Promise<string> =>
    await r.run(`[...t.frame.contentDocument.querySelectorAll("#log p")].map((p) => p.innerText).filter((s) => s.startsWith("${word}")).join(" ")`);

  await step("チャット：文字と画像が互いに届く", async () => {
    await enter("chat");
    await pc.run("t.say('PC から')");
    await iphone.until("文字が届く", "t.text('#log').includes('PC から')");
    await iphone.run("t.say('iPhone から')");
    await pc.until("文字が届く", "t.text('#log').includes('iPhone から')");
    for (const [from, to] of [[pc, iphone], [iphone, pc]] as const) {
      await from.run(`(async () => {
        const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 200 });
        canvas.getContext("2d").fillRect(0, 0, 100, 100);
        const files = new DataTransfer();
        files.items.add(new File([await new Promise((r) => canvas.toBlob(r))], "${from.name}.png", { type: "image/png" }));
        t.find("[name=file]").files = files.files;
        t.find("[name=file]").dispatchEvent(new Event("change"));
      })()`);
      await to.until("画像が届く", `t.find("#log img[alt='${from.name}.png']")?.naturalWidth === 320`);
    }
    check((await iphone.run("t.find('body').scrollWidth <= innerWidth")) === true, "iPhone で横にはみ出した");
  });

  await step("画面を 5 秒閉じて開いても、続きが届く", async () => {
    const from = await away(async () => {
      for (const n of [1, 2, 3]) await pc.run(`t.say('短${n}')`);
      await sleep(5000);
    });
    await iphone.until("閉じている間の文字が届く", "t.text('#log').includes('短3')");
    const took = Date.now() - from;
    await iphone.until("画面が開かれたと分かる", "!document.hidden");
    check((await said(iphone, "短")) === "短1 短2 短3", `順番か数が違う: ${await said(iphone, "短")}`);
    return `開いてから ${(took / 1000).toFixed(1)} 秒`;
  });

  await step("退出とみなされるまで閉じていても、開くだけで戻る", async () => {
    let gone = 0;
    const from = await away(async () => {
      const from = Date.now();
      // 返事がないと気付くまでの約 1 分を待たずに、切れたことにする。長く止めると、iOS が Safari を終了させやすい。
      supernode.disconnectAll();
      for (const n of [1, 2]) await pc.run(`t.say('長${n}')`);
      await pc.until("退出とみなす", "t.text('summary') === 'まだ自分だけ'", 60_000);
      await pc.run("t.say('長3')");
      // 直接の接続も切れたと、互いに気付く長さまで待つ。
      await sleep(Math.max(0, from + 20_000 - Date.now()));
      gone = Date.now() - from;
    });
    await iphone.until("閉じている間の文字が届く", "t.text('#log').includes('長3')", 20_000);
    const took = Date.now() - from;
    await iphone.until("画面が開かれたと分かる", "!document.hidden");
    await iphone.run("t.say('ただいま')");
    await pc.until("戻った人の文字が届く", "t.text('#log').includes('ただいま')");
    await sleep(1000); // 遅れて重複が届かないかを見る。
    check((await said(iphone, "長")) === "長1 長2 長3", `順番か数が違う: ${await said(iphone, "長")}`);
    check((await said(pc, "ただいま")) === "ただいま", "重複した");
    for (const r of both) await r.until("互いに見える", "t.text('summary') === '自分とほか 1 人'");
    return `${Math.round(gone / 1000)} 秒閉じ、開いてから ${(took / 1000).toFixed(1)} 秒`;
  });

  const CROWD = 10;
  const everyone = `自分とほか ${CROWD + 1} 人`;
  /** PC のページの中に 10 人を足し、iPhone も含めて 12 人にする。 */
  const gather = async (sample: string) => {
    await enter(sample);
    await pc.run(`t.gather(t.frame.contentWindow.location.hash, ${CROWD})`);
    for (const r of both) await r.until("12 人がそろう", `t.text('summary') === '${everyone}'`, 30_000);
  };

  await step("12 人のルーム：文字とファイルが、繋がっていない人との間でも届く", async () => {
    await gather("chat");
    let links = CROWD;
    // 切り替わった後に、余分な接続を切るまで待つ。
    for (let i = 0; i < 60 && links > 6; i++) {
      await sleep(500);
      links = await pc.run("t.linkedTo('iPhone')");
    }
    check(links <= 6, `iPhone が、${links} 人と繋がったまま`);
    await iphone.run("t.say('iPhone から全員へ')");
    await pc.until("全員に届く", "t.crowd.every((c) => c.texts.includes('iPhone から全員へ'))");
    await pc.run("Promise.all(t.crowd.map(({ room }, i) => room.send('vein.text', { text: `から${i}` })))");
    const wanted = [...Array(CROWD).keys()].map((i) => `から${i}`).join(" ");
    await iphone.until("全員の文字が届く", `${JSON.stringify(wanted)}.split(" ").every((s) => t.text('#log').includes(s))`);
    await pc.run(`t.crowd[${CROWD - 1}].room.sendFile(new File([new Uint8Array(600_000)], "資料.zip"))`);
    await iphone.until("ファイルの知らせが届く", "t.text('#log').includes('資料.zip')");
    // 保存してよいかを尋ねる画面には触れられないので、保存はしない。
    await iphone.run("(t.frame.contentWindow.HTMLAnchorElement.prototype.click = () => {}, 1)");
    await iphone.run("[...t.frame.contentDocument.querySelectorAll('#log button')].find((b) => b.innerText.includes('ダウンロード')).click()");
    await iphone.until("ファイルを受け取る", "!!t.find(\"#log a[download='資料.zip']\")", 30_000);
    return `iPhone と繋がった相手は、${CROWD} 人のうち ${links} 人`;
  });

  await step("12 人のルーム：画面を閉じて退出とみなされても、開くだけで戻る", async () => {
    const from = await away(async () => {
      supernode.disconnectAll();
      await pc.run("t.crowd[0].room.send('vein.text', { text: '群1' })");
      await pc.until("退出とみなす", `t.text('summary') === '自分とほか ${CROWD} 人'`, 60_000);
      await pc.run("t.crowd[0].room.send('vein.text', { text: '群2' })");
      await pc.run("t.crowd[0].room.send('vein.text', { text: '群3' })");
    });
    await iphone.until("閉じている間の文字が届く", "t.text('#log').includes('群3')", 30_000);
    const took = Date.now() - from;
    await iphone.until("全員がまた見える", `t.text('summary') === '${everyone}'`, 30_000);
    await iphone.run("t.say('また来た')");
    await pc.until("戻った人の文字が、全員に届く", "t.crowd.every((c) => c.texts.includes('また来た'))");
    await sleep(1000); // 遅れて重複が届かないかを見る。
    check((await said(iphone, "群")) === "群1 群2 群3", `順番か数が違う: ${await said(iphone, "群")}`);
    check(await pc.run("t.crowd.every((c) => c.texts.filter((s) => s === 'また来た').length === 1)"), "重複した");
    return `開いてから ${(took / 1000).toFixed(1)} 秒`;
  });

  await step("12 人のルーム：話している人が iPhone でも分かり、iPhone も順番を待てる（音そのものは調べない）", async () => {
    await gather("voice");
    for (const i of [0, 1, 2, 3]) await pc.run(`t.speak(t.crowd[${i}].room)`);
    await iphone.until("話している 4 人が分かる", "t.frame.contentDocument.querySelectorAll('#people li.on').length === 4", 30_000);
    await iphone.until("いっぱいと分かる", "t.text('#talk') === '話す（順番を待つ）'");
    // マイクの許可を求める画面には触れられないので、無音を渡す。
    await iphone.run(`(() => {
      const w = t.frame.contentWindow;
      Object.defineProperty(w.navigator, "mediaDevices", { value: {
        getUserMedia: async () => new w.AudioContext().createMediaStreamDestination().stream,
      } });
      t.find("#talk").click();
    })()`);
    await iphone.until("順番を待つ", "t.text('#talk').startsWith('順番待ち 1 番目')");
    await pc.run("t.crowd[0].room.mic.release()");
    await iphone.until("順番が来る", "t.text('#talk') === '話すのをやめる'");
    await pc.until("iPhone が話していると分かる", "[...t.frame.contentDocument.querySelectorAll('#people li.on')].some((li) => li.innerText.includes('iPhone'))");
    await pc.run("t.crowd.splice(0).forEach(({ room }) => room.leave())");
  });

  await step("ホワイトボード：線が互いに届き、全部消せる", async () => {
    await enter("board");
    await pc.run("t.draw([200, 200], [600, 200])");
    await iphone.until("PC の線が届く", "t.inked(400, 200)");
    await iphone.run("t.draw([200, 400], [600, 400])");
    await pc.until("iPhone の線が届く", "t.inked(400, 400)");
    await iphone.run("(t.frame.contentWindow.confirm = () => true, t.find('#tools button').click())");
    await pc.until("消える", "!t.inked(400, 200) && !t.inked(400, 400)");
  });

  await step("音声共有：PC の声が iPhone に届き、止めると消える", async () => {
    await enter("voice");
    // 本物のマイクの代わりに、合成した音を渡す。
    await pc.run(`(() => {
      const w = t.frame.contentWindow;
      w.navigator.mediaDevices.getUserMedia = async () => {
        const context = new w.AudioContext();
        const out = context.createMediaStreamDestination();
        const tone = new w.OscillatorNode(context, { frequency: 600 });
        tone.connect(new w.GainNode(context, { gain: 0.3 })).connect(out);
        tone.start();
        return out.stream;
      };
      t.find("#talk").click();
    })()`);
    await iphone.until("声が届く", "!!t.find('#people li.on')");
    await pc.run("t.find('#talk').click()");
    await iphone.until("止まる", "!t.find('#people li.on')");
  });

  // 後の試験の人数が変わるので、最後に行う。
  await step("端末の登録：PC で出した URL を iPhone で開くと、チャットで同じ人にまとまる", async () => {
    await pc.run(`t.open(${JSON.stringify(`/device?supernode=${encodeURIComponent(supernode.url)}`)})`);
    await pc.run(`(() => {
      Object.defineProperty(t.frame.contentWindow.navigator.clipboard, "writeText", { value: async (text) => (t.copied = text) });
      t.find("#step button").click();
    })()`);
    await pc.until("QR コードが出る", "!!t.find('canvas')");
    await pc.run("t.find('#step button').click()");
    await pc.until("URL をコピーする", "!!t.copied");
    const { pathname, hash } = new URL(await pc.run("t.copied"));
    await iphone.run(`t.open(${JSON.stringify(pathname + hash)})`);
    await iphone.run("t.find('#step button').click()");
    await iphone.until("数字が出る", "!!t.find('#code')");
    await pc.until("数字の欄が出る", "!!t.find('form')");
    await pc.run(`(t.find("form input").value = ${JSON.stringify(await iphone.run("t.text('#code')"))}, t.find("form").requestSubmit())`);
    for (const r of both) await r.until("登録が終わる", "t.text('#about').startsWith('登録が完了しました')");
    await enter("chat", "まだ自分だけ（2 台）");
    await iphone.run("t.say('iPhone の自分から')");
    await pc.until("自分の発言として届く", "[...t.frame.contentDocument.querySelectorAll('#log .mine')].some((li) => li.innerText.includes('iPhone の自分から'))");
  });
}

function check(value: boolean, what: string): void {
  if (!value) throw new Error(what);
}

async function main(): Promise<void> {
  // 切れてから退出とみなすまでを、60 秒から 3 秒に縮める。
  const supernode = await listenLocal({ port: 0, turnPort: 0, limits: { rejoinGrace: 3000 } });
  closers.push(() => supernode.close());
  const server = await servePages(0, { "/remote": new URL("./remote.html", import.meta.url) }, async (request, response) => {
    const url = new URL(request.url!, "http://localhost");
    const remote = both.find((r) => r.name === url.searchParams.get("role"));
    if (remote && url.pathname === "/next") {
      remote.next(response, url.searchParams);
    } else if (remote && url.pathname === "/done") {
      let body = "";
      for await (const chunk of request) body += chunk;
      response.end();
      remote.done(JSON.parse(body));
    } else {
      response.writeHead(404).end();
    }
  });
  closers.push(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const boot = async () => {
    udid = await simctl("create", "Vein 試験（自動で消えます）", DEVICE);
    closers.push(async () => {
      await simctl("shutdown", udid).catch(() => {});
      await simctl("delete", udid);
    });
    await simctl("boot", udid);
    await simctl("bootstatus", udid);
    const ready = iphone.run("true");
    // 作ったばかりの Safari は、最初のページを読み込み始めたまま止まることがある。
    for (let tab = 1; ; tab++) {
      await simctl("openurl", udid, `${origin}/remote?role=iphone&tab=${tab}`);
      if (await Promise.race([ready, sleep(15_000)])) break;
    }
  };
  const openPc = async () => {
    if (manual) {
      console.log(`PC のブラウザで開く: ${origin}/remote?role=pc`);
    } else {
      const profile = await mkdtemp(join(tmpdir(), "vein-ios-"));
      const chrome = spawn(CHROME, ["--headless=new", `--user-data-dir=${profile}`, "--no-first-run", "--mute-audio",
        "--autoplay-policy=no-user-gesture-required", `${origin}/remote?role=pc`], { stdio: "ignore" });
      closers.push(async () => {
        const exited = new Promise((resolve) => chrome.once("exit", resolve));
        if (chrome.exitCode === null && chrome.kill()) await exited;
        await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      });
    }
    await pc.run("1");
  };
  const limit = async (what: string, action: Promise<void>) => {
    const late = sleep(DEADLINE).then(() => { throw new Error(`${what}が ${DEADLINE / 1000} 秒で終わらない（計算機が混んでいると起きる）。途中のもの: ${current}`); });
    await Promise.race([action, late]);
  };
  await limit("用意", step(`${DEVICE} のシミュレーターと、PC のブラウザを用意する`, async () => {
    const [, browser] = await Promise.all([boot(), openPc().then(() => pc.run("navigator.userAgent.match(/Chrome.[0-9]+|Version.[0-9.]+/)?.[0]"))]);
    return `${browser}、${await iphone.run("navigator.userAgent.match(/Version.[0-9.]+/)?.[0]")}`;
  }));
  await limit("試験", test(supernode));
}

let failure: unknown;
await Promise.race([
  main(),
  new Promise((_, reject) => process.once("SIGINT", () => reject(new Error("中断した")))),
]).catch((error) => (failure = error));
if (failure) console.log(`  失敗 ${failure instanceof Error ? failure.message : failure}`);
// 止めたままのプロセスがあると、シミュレーターを終えられない。
if (udid) resume(await pageProcesses());
for (const close of closers.reverse()) await Promise.resolve(close()).catch((error: unknown) => console.log(`  後片付けの失敗: ${error}`));
process.exit(failure ? 1 : 0);
