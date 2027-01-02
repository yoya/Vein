# Vein の使い方

ブラウザのアプリに、リアルタイムの共有を組み込むための文書です。最小のコード、場面ごとの例、すべての API の順に説明します。

Vein は開発中です。npm のパッケージはまだなく、手元の PC の中だけで試せます。

## 1. 最小のコード

Node.js 22.14 以降が必要です。リポジトリの最上位で、最初に 1 回だけ実行します。

```bash
npm install
```

`apps/hello/index.html` を作り、次の内容を書きます。

```html
<!doctype html>
<meta charset="utf-8">
<p><a id="invite" target="_blank"></a></p>
<ul id="log"></ul>
<form><input name="text" required> <button>送る</button></form>
<script type="module">
import { createRoom, joinRoom } from "/src/client/index.ts";

const profile = { name: "名無し", app: "org.example.hello" };
let room;
if (location.hash) {
  // 招待リンクから開いた人
  room = await joinRoom(location.hash, { profile });
} else {
  // ルームを作る人
  const created = await createRoom({ supernode: "ws://127.0.0.1:4848/", profile });
  room = created.room;
  const link = document.querySelector("#invite");
  link.href = created.invite;
  link.textContent = "このリンクを相手に渡す";
}

function show(line) {
  const item = document.createElement("li");
  item.textContent = line; // 届いた文字を、HTML として扱わない
  document.querySelector("#log").append(item);
}
room.on("message", ({ from, data }) => show(`${from.name}: ${data.text}`));

document.querySelector("form").onsubmit = async (event) => {
  event.preventDefault();
  const { text } = event.target.elements;
  await room.send("vein.text", { text: text.value });
  show(`自分: ${text.value}`);
  text.value = "";
};
</script>
```

次のコマンドで、スーパーノードとページの配信が始まります。

```bash
npm run apps
```

http://127.0.0.1:4848/apps/hello/ を開き、出てきたリンクを別の窓で開くと、2 つの窓の間で文字を送れます。

名前の入力、参加者の一覧、画像、再接続の表示まで備えた例は [apps/chat/](../apps/chat/) にあります。

### 知っておくこと

- **招待を知っている人は、誰でも入れます。** 招待には、ルームの鍵が入っています。鍵は `#` の後ろにあるので、ページを配るサーバーには送られません。
- **参加者には、互いの IP アドレスが見えます。** 直接繋がるためです。招待を開いただけで繋がないよう、実際のアプリでは、入る前に利用者に確かめてください。
- **名前は本人の申告です。** 同じ名前の人が 2 人いることもあります。人を見分けるときは `nodeId` を使います。同じ人の複数の端末や、入り直した人を見分けるには、`person` を使います（2 章の「同じ人だと示す」）。
- **届いたデータは、相手が自由に作れます。** 画面には `textContent` で出し、`innerHTML` に入れないでください。
- **後から入った人にも、それまでの会話が見えます。** 参加者が 1000 通か 1 か月まで持ち、互いに渡します。入る前の画面で、利用者に知らせてください。全員が抜けると消えます。

## 2. 場面ごとの例

2 章の例では、`room` は入った後のルーム、`file` は `<input type="file">` などで選んだファイル、`nodeId` は相手の ID です。TypeScript でもそのまま使えます。

### 参加者を表示する

```ts
const list = document.createElement("ul");
document.body.append(list);

const show = () => {
  list.replaceChildren(...room.members.map((member) => {
    const item = document.createElement("li");
    item.textContent = member.name || "名前不明";
    return item;
  }));
};
room.on("member-join", show); // 先にいた人についても起きる
room.on("member-leave", show);
show();
```

### 過去の分を、時刻の順に並べる

参加する前や、離れている間のメッセージは、`past` が `true` で届きます。新しいメッセージより後に届くこともあるので、`at` の順に並べます。

```ts
const lines = [{ at: new Date(), text: "ルームに入った" }];
room.on("message", ({ from, data, at, past }) => {
  lines.push({ at, text: `${from.name}: ${data.text}${past ? "（過去）" : ""}` });
  lines.sort((a, b) => a.at.getTime() - b.at.getTime());
});
```

- `from` は、もうルームにいない人のことがあります。
- `at` は、渡してくれた人が受け取ったという時刻です。本人の発言は書き換えられませんが、時刻と順番は、渡す人が偽れます。
- 1 人宛てのものと、`publish` で送ったものは残りません。

### 画像とファイルを送る

```ts
room.on("file", ({ from, name, size, preview, blob }) => {
  // 画像の小さなプレビューは、すぐ見せられる
  if (preview) document.body.append(Object.assign(new Image(), { src: URL.createObjectURL(preview), alt: name }));
  const get = document.createElement("button");
  get.textContent = `${name}（${size} バイト）を受け取る`;
  get.onclick = async () => { // 中身は、blob() を呼ぶまで受け取らない
    try {
      const data = await blob({ onProgress: (ratio) => console.log(`${name} ${Math.round(ratio * 100)}%`) });
      get.replaceWith(Object.assign(document.createElement("a"), { href: URL.createObjectURL(data), download: name, textContent: name }));
    } catch {
      console.log(`${from.name} の ${name} を受け取れない`);
    }
  };
  document.body.append(get);
});

await room.sendFile(file, {
  onProgress: ({ nodeId, ratio }) => console.log(`${nodeId} が ${Math.round(ratio * 100)}% 受け取った`),
});
```

### 声で話す

マイクは、HTTPS か `localhost` のページでだけ使えます。`request()` を呼ぶと、ブラウザが利用者に許可を求めます。

```ts
const talk = document.createElement("button");
talk.textContent = "話す";
document.body.append(talk);
talk.onclick = async () => {
  try {
    if (room.mic.on || room.mic.waiting > 0) room.mic.release();
    else await room.mic.request();
  } catch (error) {
    if (error instanceof VeinError) console.log(`話せない: ${error.code}`);
  }
};
room.on("mic", ({ on, waiting }) => {
  talk.textContent = on ? "止める" : waiting > 0 ? `順番待ち ${waiting} 番目` : "話す";
});

room.on("audio", ({ from, stream }) => {
  const player = Object.assign(new Audio(), { srcObject: stream });
  player.play().catch(() => console.log(`画面に触れると、${from.name} の声が出ます`));
});
room.on("speakers", (members) => console.log("話せる状態の人:", members.map((m) => m.name).join()));
```

- 声は、人ごとに別の `stream` で届きます。混ざっていないので、音量や方向を人ごとに変えられます。例は [apps/voice/](../apps/voice/) にあります。
- 近くの人にだけ話すには、`setNear` で相手を選び、`room.mic.request({ scope: "near" })` を呼びます。順番を待たず、離れた所で何組でも同時に話せます。11 人以上のルームでは、**互いに選んでいる人** の間でだけ聞こえます。話している間も、`setNear` で相手を替えられます。例は [apps/world/](../apps/world/) にあります。
- `speakers` は、マイクを入れている人の一覧です。今まさに声を出しているかは、`stream` の大きさを調べます。
- マイクを切った人の声は、`stream` を持ち続けていても鳴りません。
- 11 人以上のルームでは、同時に話せるのは 4 人までです。いっぱいのときに `request()` を呼ぶと、順番が来て話し始めるまで待ちます。待つのをやめるには `release()` を呼びます。待っている人がいると、5 分を超えて話している人のマイクが自動で切れます。
- 11 人以上のルームの声には、Chrome 130 以降か Safari 26 以降が必要です。対応していないブラウザでは声が聞こえず、`request()` は `mic-unavailable` で失敗します。

### 独自のデータを送る

種類の名前と、中身が正しいかを調べる関数を、入るときに渡します。名前は、自分が持つドメイン名を逆順にしたもので始めます。

```ts
const board = await joinRoom(location.hash, {
  profile: { name: "Alice", app: "org.example.board" },
  types: {
    "org.example.board.line": {
      version: 1,
      check: (d: any) => Array.isArray(d?.points) && d.points.length <= 500 && d.points.every(Number.isFinite),
    },
    "org.example.board.cursor": { version: 1, check: (d: any) => Number.isFinite(d?.x) && Number.isFinite(d?.y) },
  },
});

board.on("message", ({ from, type, data }) => {
  if (type === "org.example.board.line") console.log(`${from.name} の線`, data.points);
});
board.on("value", ({ from, type, data }) => {
  if (type === "org.example.board.cursor") console.log(`${from.name} の位置`, data.x, data.y);
});

// 1 つも欠けてはいけないもの
await board.send("org.example.board.line", { points: [0, 0, 10, 10] });
// 最新の値だけが届けばよいもの
addEventListener("pointermove", (event) => {
  board.publish("org.example.board.cursor", { x: event.clientX, y: event.clientY });
});
```

### 1 人だけに送る

```ts
room.on("message", ({ from, data, direct }) => {
  if (direct) console.log(`${from.name} から自分だけに: ${data.text}`);
});

await room.send("vein.text", { text: "あなただけに" }, { to: nodeId });
console.log("相手が受け取った");
```

### 途中から入った人に、今の状態を渡す

1000 通を超えることのある絵や、`publish` で送った値などは、過去の分だけでは今の状態になりません。そのときは、先にいた人が送ります。実際の例は [apps/board/](../apps/board/) にあります。全員が送らないよう、`nodeId` が最も小さい人だけが送ります。

```ts
const state = { text: "今の状態" };
room.on("member-join", ({ nodeId: newcomer }) => {
  const others = room.members.map((m) => m.nodeId).filter((id) => id !== newcomer);
  if (others.some((id) => id < room.nodeId)) return;
  room.send("vein.text", state, { to: newcomer }).catch(() => {}); // 届く前に去ることもある
});
```

自分が入ったときにも、先にいた人の `member-join` が起きるので、新しく入った人が古い人に送ることもあります。受け取った側は、自分がすでに状態を持っていれば無視してください。

### 同じ人だと示す

`nodeId` は入るたびに変わります。入り直した後や、スマートフォンと PC のように別の端末でも同じ人だと示すには、本人の鍵を作って保存し、入るときに渡します。

```js
const person = localStorage.getItem("person") ?? createPersonKey();
localStorage.setItem("person", person);
const room = await joinRoom(invite, { profile, person });

const isMyDevice = (member) => member.person !== undefined && member.person === room.person;
```

- 別の端末で同じ人になるには、同じ鍵が要ります。鍵を安全に渡す例は [apps/device/](../apps/device/) にあります。
- 鍵を知られると、なりすまされます。URL やルームの発言に入れないでください。
- 端末を失くしたときは、新しい鍵に替えて、残りの端末に配ります。前の鍵のまま参加している端末は、`await room.personOf(前の鍵)` と `member.person` を比べると見つかります。失くした端末も前の鍵を持つので、端末ごとの鍵で相手を確かめてから渡してください。例は [apps/common/registry.ts](../apps/common/registry.ts) にあります。
- `person` の値はルームごとに違います。別のルームにいる人と同じ人かどうかは分かりません。
- 同じルームに入り直すと、前と同じ人だと、ほかの参加者に分かります。

### 切れたときと、うまくいかないとき

再接続は自動です。アプリは表示を変えるだけで済みます。スーパーノードと切れている間も、すでに繋がっている人とは送り合えます。

```ts
room.on("reconnecting", () => console.log("再接続中"));
room.on("reconnected", () => console.log("戻った"));
room.on("gap", ({ from, count }) => console.log(`${from.name} からの ${count} 通が失われた`));
room.on("security-error", ({ detail }) => console.log(`警告: ${detail}`));
room.on("closed", ({ reason }) => console.log(`終わった: ${reason}`)); // 自動では戻らない

try {
  await joinRoom("https://example.org/", { profile: { name: "Alice", app: "org.example.chat" } });
} catch (error) {
  if (error instanceof VeinError && error.code === "invalid-invite") console.log("招待 URL が正しくない");
}
```

### 入る前に、招待の中身を見せる

```ts
const { supernode, exposesIpToStrangers } = describeInvite(location.hash);
console.log(`接続先は ${new URL(supernode).host}`);
if (exposesIpToStrangers) console.log("見知らぬ人に IP アドレスが見える");
```

## 3. すべての API

### ルームに入る

| 関数 | 内容 |
|---|---|
| `createRoom({ supernode, …入るときの指定 })` | ルームを作って入り、`{ room, invite }` を返す。`invite` は `#vein=…` の形で、どのページの URL の後ろにも付けられる |
| `createRoom({ supernode, kind: "public", roomName, list, … })` | 公開ルームを作る。ルーム名を知っていれば誰でも入れ、同じ名前のルームがあればそこに入る。`list` を `true` にすると `listRooms` に載る。省けば載らない。見知らぬ人に IP アドレスが見え、スーパーノードの運用者は会話を見ることができる |
| `listRooms(supernode)` | ルームに入らずに `{ open, rooms }` を返す。先頭は、誰もいなくても載る「みんなの広場」で、`members` は 0 のこともある。`open` は公開ルームを使えるか。`rooms` の各項目は `{ name, members, invite }` で、`invite` を `joinRoom` に渡せる |
| `joinRoom(invite, 入るときの指定)` | 招待 URL の全体か `#vein=…` の部分を渡して入り、`Room` を返す |
| `describeInvite(invite)` | 接続せずに `{ kind, supernode, roomName, exposesIpToStrangers }` を返す。`roomName` は公開ルームだけ |
| `createPersonKey()` | 本人の鍵（文字列）を作る。端末に保存し、次からも同じものを渡す |
| `isPersonKey(値)` | 本人の鍵の形をしているか。ほかの端末から受け取ったときに確かめる |

| 入るときの指定 | 内容 |
|---|---|
| `profile.name` | 画面に出す名前。64 文字まで |
| `profile.app` | アプリの名前。例 `org.example.chat` |
| `profile.icon` | 名前に添える画像（`Blob`）。省ける。真ん中を切り取り、64×64 までの JPEG に縮めて、全員に送る |
| `types` | 独自の種類。`{ 種類名: { version, check } }`。`check(data, version)` が `true` を返したものだけを送り、受け取る。`version` は、受け取るときは送った側の版 |
| `forward` | 11 人以上のルームで、ほかの人の分を次へ渡す役を引き受けるか。省くと、スマートフォンとタブレットでは断り、ほかでは引き受ける |
| `roomName` | 画面に出すルーム名。64 文字まで。すでに名前のあるルームでは使われない。全員が抜けると名前も消えるので、前の名前を覚えておいて渡すとよい |
| `person` | `createPersonKey` で作った本人の鍵。同じ鍵を渡した端末は、ほかの人に同じ人として見える |
| `relayOnly` | `true` なら、直接の経路を使わずスーパーノードに中継させる。試験用 |

種類名とアプリの名前は、英数字で始まり、英数字と `.`、`_`、`-` からなる 64 文字までです。`vein.` で始まる種類名は使えません。

`createRoom` と `joinRoom` の `await` の直後に、別の `await` を挟まずに `room.on` を呼んでください。挟むと、その間に起きたイベントを受け取れません。

### Room

| 項目 | 内容 |
|---|---|
| `nodeId` | 自分の ID。入るたびに変わる |
| `members` | 自分以外の参加者の一覧。各項目は `{ nodeId, name, app, types, person, icon }`。`icon` は、その人が選んだ小さな JPEG（`Blob`）か `undefined`。`person` は、同じ人なら同じ値になる、確かめ済みの ID。本人の鍵を渡していない人では `undefined` |
| `person` | 自分の `person`。鍵を渡していなければ `undefined` |
| `personOf(鍵)` | その本人の鍵を使う人の、このルームでの `person`。鍵を替えたときに、前の鍵のままの端末を見つけるために使う |
| `send(type, data, { to }?)` | 確実に、順番どおりに届ける。全員に送るときは、送り始めたら終わる。`to` に ID を渡すと 1 人だけに送り、相手が受け取るまで待つ |
| `publish(type, data, { scope }?)` | 最新の値だけを届ける。間の値は飛ばされることがある。毎秒 10 回までに間引くので、何度呼んでもよい。途中から入った人には、次に `publish` するまで届かない。`scope` を `"near"` にすると、`setNear` で選んだ人だけに送る。全員への分とは別に、毎秒 10 回まで送れる |
| `setNear(ids)` | 近くにいる人を 8 人まで選ぶ。次に呼ぶまで、その人たちと直接繋がり続ける。大人数のルームで、近くの人にだけ、細かい動きや声を送るときに使う |
| `setName(name)` | 自分の名前を変える。ほかの人には `member-rename` で伝わる |
| `myName` | 自分の名前。`setName` で変えると、変わる |
| `icon`、`setIcon(blob)` | 自分のアイコン（縮めた後のもの）と、それを変える関数。`undefined` を渡すと外す。画像として読めなければ `invalid-data` で失敗する。ほかの人には `member-icon` で伝わる |
| `kind`、`listed` | `"private"` か `"public"`。公開ルームの一覧に載っているか |
| `isFirst` | 入ったとき、ほかに誰もいなかったか。ルームを作ったときと、全員が抜けたルームに入ったときに `true` |
| `now()` | ルームで共通の時刻（1970 年からのミリ秒）。スーパーノードの時計に合わせるので、端末の時計がずれていてもそろう。曲や動きを、全員で同時に進めるときに使う。入った直後の 1 秒ほどは、少しずれることがある。前の版のスーパーノードでは、端末の時計になる |
| `roomName` | 画面に出すルーム名。まだなければ `undefined` |
| `setRoomName(name)` | ルーム名を変える。参加者なら誰でも変えられ、`room-rename` で全員に伝わる。消すことはできない。公開ルームでは変えられない |
| `sendFile(blob, { to, name, onProgress }?)` | ファイルを知らせる。画像なら、小さなプレビューも作って一緒に送る。相手が受け取り始めてから中身を送るので、送り終わるまでページを開いておく。`name` は `File` なら省ける。終わると、`removeFile` に使う ID を返す |
| `removeFile(id)` | 自分が送ったファイルを消す。相手には `file-remove` で伝わる |
| `mic.request({ track, scope }?)` | 話し始める。マイクを開き、許可されて送り始めたら終わる。11 人以上のルームでは、順番が来るまで待つ。`track` を渡すと、マイクの代わりにその音声を送る。`scope` を `"near"` にすると、`setNear` で選んだ人にだけ、順番を待たずに話す |
| `mic.release()` | 話すのをやめてマイクを閉じる。順番を待っていれば、待つのをやめる |
| `mic.on`、`mic.waiting`、`mic.full` | 声を送っているか。話す順番（1 なら次、待っていなければ 0）。話している人がいっぱいか |
| `block(nodeId)`、`unblock(nodeId)` | その人から届くものを、アプリに渡さない。相手には分からない。入り直すと別の ID になるので、効かなくなる |
| `owner` | 公開ルームの作成者の ID。招待制のルームと「みんなの広場」では `undefined` |
| `kick(nodeId)` | 公開ルームの作成者だけ。退出させる。相手には `closed`（`banned`）で伝わり、同じ IP アドレスからは 1 時間入れない。同じ回線のほかの人も入れなくなる。回線を変えた人は防げない |
| `setHeir(nodeId)` | 公開ルームの作成者だけ。自分が抜けたときに引き継ぐ人を決める。決めなければ、一番長くいる人になる |
| `on(イベント名, 関数)` | イベントを受け取る。戻り値の関数を呼ぶと、受け取るのをやめる |
| `leave()` | ルームを離れる。ページを閉じたときは自動で離れる |
| `stats()` | 調査用。相手ごとの経路 `{ nodeId, path }` の一覧。`path` に `relay` があれば、中継を通っている。直接繋がっていない相手は `undefined` |

自分が送ったものは、自分には届きません。

`data` は、JSON にできる値か `Uint8Array` です。最初から使える種類は `vein.text`（`{ text }`）だけです。

### イベント

| 名前 | 渡される値 | 起きるとき |
|---|---|---|
| `member-join` | 参加者 | 誰かが入り、名前が分かった。先にいた人についても起きる。しばらく待っても名前が分からなければ、`name` は空 |
| `member-leave` | 参加者 | 誰かが去った。通信が切れたままの人は、約 1 分後 |
| `member-rename` | `{ member, oldName }` | 誰かが名前を変えた。`member.name` は、もう新しい名前になっている |
| `member-icon` | 参加者 | 誰かがアイコンを付けたか、変えたか、外した。入ったときのアイコンは、`member-join` で渡される |
| `room-rename` | `{ name }` | ルーム名が付いたか、変わった。自分で変えたときと、入った直後にほかの人から伝わったときにも起きる |
| `message` | `{ from, type, version, data, direct, at, past }` | `send` で送られたものが届いた。`direct` は、自分だけに宛てられたとき `true`。`past` は、参加する前か、離れている間に送られたとき `true`。`at` は受け取った時刻（`Date`） |
| `value` | `{ from, type, version, data }` | `publish` で送られたものが届いた |
| `file` | `{ id, from, name, mime, size, isImage, preview, direct, at, past, blob }` | `sendFile` で送られた。`past` のときは、中身を持っている人がもういないことがある |
| `file-remove` | `{ id }` | 送った人が、ファイルを消した。`id` は `file` で渡したもの。画面に出しているプレビューや画像を消す |
| `audio` | `{ from, stream }` | 声が届き始めた。同じ人でも、マイクを入れ直すか繋ぎ直すたびに、新しく起きる |
| `speakers` | 参加者の配列 | マイクを入れている、自分以外の人が変わった |
| `mic` | `{ on, waiting, full }` | 自分のマイクが入ったか、切れたか、話す順番か空きが変わった。マイクを抜かれたときにも切れる |
| `unknown` | `{ from, type, version }` | `types` にない種類が届いた。別のアプリが同じルームにいると起きる。ふつうは無視してよい |
| `gap` | `{ from, count }` | 続きとして補えなかったメッセージの数。2 分を超えて離れていたときなど。その後、過去の分として届くことがある |
| `owner-change` | `{ nodeId }` | 公開ルームの作成者が替わった。自分のこともある |
| `reconnecting`、`reconnected` | なし | スーパーノードと切れた、戻った |
| `security-error` | `{ nodeId, detail }` | なりすましや改ざんの疑いがある。その相手とは繋がない |
| `closed` | `{ reason }` | 自動では戻れない理由で終わった。`leave()` では起きない |

`file` の `blob({ onProgress, onlySender }?)` を呼ぶと、中身を集めて `Blob` を返します。失敗したら、もう一度呼べます。ふつうは、持っている人みんなから集め、集めた分をほかの人にも配ります。`onlySender` を `true` にすると、送った人からだけ受け取り、自分は配りません。送った人がルームを去るかページを読み込み直すと、受け取れなくなります。

`preview` は、画像の小さなプレビュー（長い辺が 320 ピクセルまでの JPEG の `Blob`）です。画像でないか、作れなかったときは `undefined` です。過去の分としても届くので、送った人が去った後でも見せられます。プレビューが元の画像と同じ絵とは限りません。

`removeFile` で消すと、プレビューも中身も、後から来た人には届かなくなります。集めている途中の `blob()` は `file-removed` で失敗します。ただし、相手がすでに受け取った中身と保存したものは消せず、前の版の Vein を使う相手にも効きません。ルームに入り直すと別の ID になるので、入り直す前に送ったものも消せません。

`isImage` は、PNG・JPEG・WebP・GIF のとき `true` です。それ以外の `Blob` は、HTML などがアプリの権限で動かないよう、ただのデータ（`application/octet-stream`）として渡します。`mime` は相手の申告なので、信用しないでください。

### エラー

失敗すると、`code` で見分けられる `VeinError` を投げます。`closed` の `reason` も同じ値です。

| `code` | 意味 |
|---|---|
| `invalid-invite` | 招待を読み取れない |
| `unsupported-version`、`version` | 相手かスーパーノードと、Vein の版が合わない |
| `unreachable` | スーパーノードに繋がらない |
| `room-full` | 満員 |
| `rate-limited` | 短い間に繰り返しすぎた |
| `denied`、`bad-request` | スーパーノードに断られた |
| `replaced` | 同じノードが別の接続で入り直した |
| `invalid-room-name` | ルーム名が長すぎるか、使えない文字がある |
| `invalid-data` | 種類が `types` にない、`check` を通らない、名前に使えない文字がある、空のファイルなど |
| `too-large` | 1 通かファイルが大きすぎる |
| `not-member` | `to` の相手がルームにいない |
| `member-left` | 届いたことを確かめる前に、`to` の相手が去った |
| `file-lost` | ファイルの残りを持つ人がいなくなった |
| `file-removed` | 送った人がファイルを消した |
| `busy` | 1 人宛ての送信待ちが多すぎる |
| `mic-denied` | マイクの使用を断られた |
| `mic-unavailable` | マイクがない、ほかのアプリが使っている、HTTPS でも `localhost` でもないページ |
| `left` | ルームを離れた後に使った |
| `not-supported` | 使えない操作（公開ルームの名前の変更） |
| `not-owner` | 公開ルームの作成者ではないのに、`kick` か `setHeir` を使った |
| `banned` | 退出させられたか、この IP アドレスが拒否されている |
| `closed` | 運用者がルームを閉鎖した |
| `public-off` | このスーパーノードでは公開ルームを使えない |

### 上限

| 項目 | 上限 |
|---|---|
| 1 ルームの人数 | 100 人。スマートフォンなど、次へ渡さない人ばかりなら 10 人 |
| 同時に話せる人数 | 10 人までのルームでは全員。11 人以上では 4 人 |
| `vein.text` の文字 | UTF-8 で 8 KB（日本語で約 2,700 文字） |
| 1 通の大きさ | 署名などを含めて 16 KB。大きいものは `sendFile` で送る |
| 1 ファイル | 20 MB |
| 途切れた間のメッセージを補える時間 | 2 分 |
