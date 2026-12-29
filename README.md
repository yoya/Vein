# Vein

Overlay Communicator

スーパーノード付きピアツーピア通信で繋がるアプリ同士で、文字や画像、音声、その他のデータをリアルタイムで共有する基盤です。ブラウザで動くアプリに、数行で組み込めることを目指しています。

- **ピアツーピア**：データはブラウザ同士で直接やりとりします。直接繋がらない相手とは、スーパーノードが中継します。
- **読まれない**：ルームの鍵は招待 URL の中だけにあり、スーパーノードにも会話の中身は読めません。
- **見破る**：データには送った人の署名が付き、途中での書き換えやなりすましが分かります。
- **アプリをまたげる**：データに種類の名前が付くので、別々のアプリが同じルームで共有できます。

> **開発中です。** 今は 1 台の PC の中で試せる段階で、インターネットへの公開にはまだ対応していません。
>
> | 使えるもの | これから作るもの |
> |---|---|
> | 招待制のルーム（10 人まで）、文字、画像とファイル（20 MB まで）、JSON・バイナリ、1 人宛て、最新の値の共有 | 音声、誰でも入れるルーム、100 人までのルーム、サンプルアプリ |

## 試す

Node.js 22.14 以降と、Chrome か Safari が必要です。

```bash
npm install
```

```bash
npm run try:room
```

http://127.0.0.1:8786/?nodes=4 を開くと、4 つのノードが 1 つのルームに集まります。枠の 1 つずつが別のノードで、互いに文字や画像を送れます。

別の窓や別のブラウザから同じルームに入るには、画面の「同じルームを別の窓で開く」のリンクを使います。Safari では、1 ページのノードを 4 つまでにしてください。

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
const { room, invite } = await createRoom({ supernode: "ws://127.0.0.1:8787/", profile });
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

独自の種類のデータや、1 人だけへの送信など、すべての API は [設計の 9 章](docs/DESIGN.md#9-アプリ向け-apif-21) にあります。

## 開発する

| コマンド | 内容 |
|---|---|
| `npm run check` | 型検査 |
| `npm test` | 単体試験 |
| `npm run test:browser` | ブラウザ試験。Chrome を使い、macOS では WebKit でも試す |

目標、要求、設計は [docs/INDEX.md](docs/INDEX.md) から辿れます。

## ライセンス

[MIT](LICENSE)
