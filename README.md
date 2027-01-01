# Vein

Overlay Communicator

スーパーノード付きピアツーピア通信で繋がるアプリ同士で、文字や画像、音声、その他のデータをリアルタイムで共有する基盤です。ブラウザで動くアプリに、数行で組み込めることを目指しています。

- **ピアツーピア**：データはブラウザ同士で直接やりとりします。直接繋がらない相手とは、スーパーノードが中継します。
- **読まれない**：招待制のルームの鍵は招待 URL の中だけにあり、スーパーノードにも会話の中身は読めません。公開ルームには鍵がないので、秘密の話には向きません。
- **見破る**：データには送った人の署名が付き、途中での書き換えやなりすましが分かります。
- **アプリをまたげる**：データに種類の名前が付くので、別々のアプリが同じルームで共有できます。

> **開発中です。** 1 台の PC の中ですぐに試せます。インターネットに公開する方法（`npm run serve`）は [docs/OPERATION.md](docs/OPERATION.md) にあります。
>
> | 使えるもの | これから作るもの |
> |---|---|
> | 招待制のルーム（100 人まで。30 人以上は模擬試験だけ）、誰でも入れる公開ルームとその一覧、文字、画像とファイル（20 MB まで、画像はプレビュー付き）、JSON・バイナリ、1 人宛て、最新の値の共有、過去の会話の受け渡し、音声（全員にも、近くの人にだけでも話せる）、チャット・音声共有・ホワイトボード・3D ワールドのアプリ | npm のパッケージ |

## 付属アプリを使う

Node.js 22.14 以降と、Chrome か Safari が必要です。

```bash
npm install
```

```bash
npm run apps
```

http://127.0.0.1:4848/ を開き、自分の名前を入れると、以前入ったルームと公開ルームの一覧が出ます。選ぶか、下の「非公開ルームを作る」を押すと、チャットに入ります。自分の名前を聞かれるのは最初の一度だけです。自分の名前と非公開ルームの名前は、後から上の欄で変えられます。自分の名前を押すと、スマートフォンなどほかの端末を、同じ人として登録できます。左の欄（スマートフォンでは上の「ルーム一覧 ▾」）には、参加中のルームと、参加していない公開ルームが並び、選ぶと入れます。公開ルームは名前で検索できます。公開ルームの「みんなの広場」は、いつもあります。公開・非公開のルームもそこで作れます。「招待 URL をコピー」を押し、その URL を別の窓や別のブラウザで開くと、同じルームに入れます。コードは [apps/chat/](apps/chat/) にあります。

入った後、上の欄の「声」と「白板」を押すと、同じルームを音声共有とホワイトボードで開けます。声を同じ PC の 2 つの窓で試すと、自分の声が返ってきて響くので、イヤホンを使ってください。コードは [apps/voice/](apps/voice/) と [apps/board/](apps/board/) にあります。

上の欄の「3D」か http://127.0.0.1:4848/world を開くと、同じルームの人と、動物の姿で、古い漫画のような 3D の世界を歩けます。地形は街、森、雪山、砂漠、月面から選べ、変えるとルームの全員が替わります。「画風」は自分の画面だけが変わり、白黒の漫画にもできます。姿は猫や犬など 8 種類から選べます。「近くの人と話す」を押すと、近くの人にだけ声が届き、相手のいる方向から聞こえます。文字は全員に届き、チャットとも話せます。矢印キーか WASD で歩き、ドラッグか Option + 矢印キー（Windows では Alt）で見回し、ホイールで遠近を変え、スペースで跳び、Enter で文字を打ちます。右上の地図は、押すか M キーで大きく開き、誰がどこにいるかが分かります。街の広場の時計は、自分の端末の時刻を指します。スマートフォンでは、画面の左半分をなぞると歩き、右半分をなぞると見回します。コードは [apps/world/](apps/world/) にあります。

1 つの画面にたくさんのノードを並べて試すには、上のコマンドを止めてから `npm run try:room` を実行し、http://127.0.0.1:4848/?nodes=4 を開きます。Safari では、1 ページのノードを 4 つまでにしてください。

## アプリから使う

スーパーノードを起動します。手元用なので、同じ PC からだけ繋がります。

```bash
npm run supernode
```

アプリでは、ルームを作って招待を渡し、相手はその招待で入ります。まだ npm のパッケージにはしていないので、`src/client/index.ts` を読み込みます。TypeScript を扱えるビルドツールを使ってください。

```ts
import { createRoom, joinRoom } from "./src/client/index.ts";

const profile = { name: "Alice", app: "org.example.chat" };

// ルームを作る人
const { room, invite } = await createRoom({ supernode: "ws://127.0.0.1:4848/", profile });
const url = `${location.origin}/${invite}`; // これを相手に渡す

// 招待された人は、代わりにこちらを使う
// const room = await joinRoom(location.hash, { profile });

room.on("member-join", (member) => console.log(`${member.name} が参加`));
room.on("message", ({ from, data }) => console.log(`${from.name}: ${data.text}`));

room.on("file", async ({ name, isImage, blob }) => {
  const url = URL.createObjectURL(await blob()); // 呼ぶまでは受け取らない
  if (isImage) document.body.append(Object.assign(new Image(), { src: url, alt: name }));
});

await room.send("vein.text", { text: "こんにちは" });
await room.sendFile(file); // <input type="file"> などで選んだもの
```

招待 URL を知っている人は、誰でもルームに入れます。渡す相手に気をつけてください。参加者同士は直接繋がるため、互いの IP アドレスが見えます。

1 ファイルで動く最小のコード、独自の種類のデータや 1 人だけへの送信などの例、すべての API は [docs/API.md](docs/API.md) にあります。

## 開発する

| コマンド | 内容 |
|---|---|
| `npm run check` | 型検査 |
| `npm test` | 単体試験 |
| `npm run test:browser` | ブラウザ試験。Chrome を使い、macOS では WebKit でも試す |
| `npm run test:ios` | iPhone のシミュレーターの Safari と、PC の Chrome を繋ぐ試験。Xcode が要る |

目標、要求、設計は [docs/INDEX.md](docs/INDEX.md) から辿れます。

## ライセンス

[MIT](LICENSE)
