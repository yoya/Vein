# スーパーノードを公開する

インターネットから使えるスーパーノードを動かす手順です。手元で試すだけなら要りません（[README.md](../README.md)）。

> **iPhone の実機と PC の間で、文字と画像が届くことを、利用者が手で確かめました**（iPhone は携帯回線）。iPhone でページを読み込み直しても、前の文字が戻ることと、互いの声が聞こえること、ホワイトボードに指で描けることも確かめました。スマートフォンの画面を閉じた後の復帰、Android、多人数では、まだ確かめていません。このほか、Ubuntu 24.04 のサーバーで `npm run serve` にあたる起動をし、別の回線の PC の Chrome から、画面が開くことと、2 ノード（同じ PC の中）の間でサーバーの中継を通って文字が届くことまで見ました。

## 公開する前に

- **URL を知っている人は、誰でもルームを作れます。** 利用者を限る仕組みはまだありません。中継の通信量は運用者の負担になるので、`relayMbps` を契約に合わせてください。
- **会話の中身は読めませんが、誰がいつどのルームにいるかと、IP アドレスは見えます。** 中身も接続元も、ファイルには記録しません。
- **はじめに使えるのは、招待制のルームだけです。** 公開ルームは `publicRooms` を `true` にすると使えます。荒らしへの対処は、下の「荒らしに対処する」を見てください。一般に公開する前に、法律上の届出が要るかも確かめてください（[REQUIREMENTS.md](REQUIREMENTS.md) の Q21）。
- 1 ルームは 100 人までで、11 人以上では、参加者同士が次へ渡して届けます。30 人以上は、模擬試験でだけ確かめました。

## いちばん簡単な方法

Web サーバーを使わず、チャットの画面とスーパーノードを 1 つのコマンドで動かします。ポートは TCP 4848 が既定なので、443 番が別のサイトで使われていても動きます。443 番で使いたいときは、下の「443 番で使う」を見てください。

1. `vein.json` を作る。別のポートにするときは、`url` の番号を変える

   ```json
   {
     "url": "wss://vein.example.org:4848/",
     "publicIp": "203.0.113.5",
     "tls": { "cert": "tls/fullchain.pem", "key": "tls/privkey.pem" }
   }
   ```

2. ファイアウォールで TCP 4848 と UDP 3478 を開ける（番号は変えられる。TCP と UDP は、同じ番号でも別々に開ける）。サーバーの中と、VPS やクラウドの管理画面の両方を見る
3. 起動して、`https://vein.example.org:4848/` を開く

   ```bash
   npm run serve
   ```

`root` で動かす必要はありません（1024 番未満のポートを使わない場合）。会社などの回線には、443 番以外への接続を遮断するものもあります。

ポートの番号は招待 URL に入ります。変えると、配った招待は使えなくなります。

画面とスーパーノードが同じ場所にあるので、サーバーが乗っ取られると、ルームの鍵を盗むページを配られるおそれがあります。試すときや仲間内で使うときに向いた方法です。広く公開するときは、下の手順で画面を別のサーバーに置いてください。

### 443 番で使う

- **Apache や nginx が 443 番を使っている：** 手前に置いて、4848 番に渡してもらいます。`npm run serve` のまま使え、画面も同じ名前で開けます。`vein.json` は、`url` を番号なしの `wss://vein.example.org/` にし、`tls` の代わりに `"proxies": ["127.0.0.1", "::1"]` を書きます。Apache と nginx の設定は、下の「2. 設定」にあります。証明書は Apache や nginx が持つので、写す必要はありません。4848 番は外に開けません。
- **443 番が空いている：** `url` を `wss://vein.example.org:443/` にします。1024 番未満なので、`root` か、それに代わる権限が要ります。

どちらの場合も、UDP 3478 は外に開けます。

### 動かし続ける

サーバーの管理者でなくても、自分の権限の systemd で動かせます。`~/.config/systemd/user/vein.service` に置きます。パスは環境に合わせて書き換えます。

```ini
[Service]
WorkingDirectory=%h/vein/app
ExecStart=%h/vein/node/bin/node --disable-warning=ExperimentalWarning --experimental-strip-types samples/serve.ts
Restart=always
RestartSec=10
NoNewPrivileges=yes

[Install]
WantedBy=default.target
```

```bash
systemctl --user enable --now vein.service   # 始める。サーバーの再起動後も動く
systemctl --user disable --now vein.service  # 止める
journalctl --user -u vein.service            # 記録を見る
```

記録は、`hub:` で始まる行に残ります。誰かが「混み合っています」で入れないときは、`refuse` を探します。

```bash
journalctl --user -u vein.service | grep refuse
```

```
hub: join c12 room=3 public members=2 ip=203.0.113.x
hub: refuse c15 rate-limited public-connections=20/20 public ip=203.0.113.x
hub: close c12 lost room=3 public members=2 after=840s ip=203.0.113.x
```

| 理由 | 意味 |
|---|---|
| `public-connections` | 同じ回線から、公開ルームに同時に繋いでいる数が上限に達した。開いたままのタブも数える |
| `connections` | 同じ回線からの接続すべての数が上限に達した |
| `joins`、`public-joins` | 同じ回線から 1 分間に入った回数が上限を超えた |
| `room-full` | ルームか、スーパーノード全体の人数が上限に達した |
| `lost` | 相手から切れた。ページを閉じた、回線が切れたなど |
| `timeout` | 応答がなくなったので切った |

`c12` は接続の番号、`room=3` はルームの番号で、起動し直すと 1 に戻ります。ルーム名と IP アドレスの全体は残しません。

ログアウトした後も動かすには、最初に 1 回だけ `sudo loginctl enable-linger 利用者名` が要ります。

新しい版に入れ替えるときは、今の `app` を写しておき、ファイルを上書きして `systemctl --user restart vein.service` を実行します。`vein.json` は上書きしません。開いているページは自動で繋ぎ直しますが、画面の新しい機能は、読み込み直すまで使えません。大人数のルームに対応する前の版から入れ替えたときは、開いていたページを読み込み直してもらいます。古い画面は、11 人以上のルームでの繋ぎ方を知りません。

### 証明書

証明書は名前に対して出るもので、ポートは関係ありません。同じ名前の証明書がすでにあれば、そのまま使えます。`*.example.org` のものは `vein.example.org` にも使えます。

Let's Encrypt の秘密鍵は、ふつう `root` しか読めません。更新のたびに、Vein を動かす利用者が読める場所へ写します。次の内容を `/etc/letsencrypt/renewal-hooks/deploy/vein` に置いて実行できるようにし、最初の 1 回だけ手で実行します。`USER`、`DIR`、`NAME` は、環境に合わせて書き換えます。

```sh
#!/bin/sh
set -e
USER=vein                              # Vein を動かす利用者
DIR=/opt/vein/tls                      # vein.json に書いた場所
NAME=vein.example.org                  # /etc/letsencrypt/live/ の下の名前
install -d -o "$USER" -m 700 "$DIR"
install -o "$USER" -m 600 "/etc/letsencrypt/live/$NAME/fullchain.pem" "/etc/letsencrypt/live/$NAME/privkey.pem" "$DIR/"
```

写したものは、1 時間以内に自動で読み直します。起動し直す必要はありません。

**`*.example.org` の鍵を写すと、Vein が乗っ取られたときに、同じ名前のすべてのサイトになりすまされるおそれがあります。** 長く動かすなら、`vein.example.org` だけの証明書を別に取ることをお勧めします。

## 1. 用意するもの

| もの | 条件 |
|---|---|
| サーバー | 公開の IPv4 アドレスがあり、Node.js 22.14 以降が動く |
| ドメイン名 | サーバーの IPv4 アドレスを指す。以下では `vein.example.org` |
| 開けるポート | TCP 4848 か、`url` に書いたポート（接続の管理。プロキシを使うなら、その 443）と UDP 3478（STUN / TURN）。プロキシや CDN を使っても、UDP はサーバーに直接届くようにする |

サーバーにリポジトリを置き、最上位で実行します。

```bash
npm ci --omit=dev
```

## 2. 設定

`vein.json` を作ります。TLS の受け方で 2 通りあります。設定に少しでもおかしな点があると、理由を示して起動しません。

**手前のプロキシに TLS を任せる場合**

```json
{
  "url": "wss://vein.example.org/",
  "publicIp": "203.0.113.5",
  "proxies": ["127.0.0.1", "::1"]
}
```

プロキシには、`X-Forwarded-For` で元の IP アドレスを伝えるものを使います。Caddy なら、証明書の取得と更新も含めて、設定は次だけで済む見込みです（**推定**。Caddy では試していません）。

```
vein.example.org {
  reverse_proxy 127.0.0.1:4848
}
```

すでに Apache（2.4.47 以降）が 443 番を使っているなら、Vein 用の名前を 1 つ足します。`X-Forwarded-For` は Apache が自動で付けます。

```apache
# a2enmod ssl proxy proxy_http
<VirtualHost *:443>
  ServerName vein.example.org
  SSLEngine on
  SSLCertificateFile /etc/letsencrypt/live/vein.example.org/fullchain.pem
  SSLCertificateKeyFile /etc/letsencrypt/live/vein.example.org/privkey.pem
  ProxyPass / http://127.0.0.1:4848/ upgrade=websocket
</VirtualHost>
```

**Apache は、参加者 1 人につき処理の枠を 1 つ使い続けます。** 使い切ると、同じ Apache の他のサイトも応答しなくなります。Vein の `nodes` は、Apache の `MaxRequestWorkers`（多くの環境で 150）より十分に小さくしてください。150 なら 50 が目安です（**推定**）。

nginx なら次のようにします（**推定**。nginx では試していません）。nginx は `X-Forwarded-For` を自動では付けないので、必ず書きます。

```nginx
server {
  listen 443 ssl;
  server_name vein.example.org;
  ssl_certificate     /etc/letsencrypt/live/vein.example.org/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/vein.example.org/privkey.pem;
  location / {
    proxy_pass http://127.0.0.1:4848;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }
}
```

**証明書を直接渡す場合**

```json
{
  "url": "wss://vein.example.org:4848/",
  "publicIp": "203.0.113.5",
  "tls": { "cert": "/etc/vein/fullchain.pem", "key": "/etc/vein/privkey.pem" }
}
```

証明書のファイルは 1 時間ごとに見直し、変わっていれば止めずに切り替えます。秘密鍵を読めるようにする方法は、上の「証明書」にあります。

| 項目 | 内容 | 書かないとき |
|---|---|---|
| `url` | ノードから見た URL。招待に入る | 必須 |
| `publicIp` | ノードから見えるサーバーの IPv4 アドレス | 必須 |
| `tls` / `proxies` | どちらか一方。`proxies` は IP アドレスか `10.0.0.0/24` の形の一覧 | どちらかが必須 |
| `host`、`port` | WebSocket を待ち受けるアドレスとポート | `tls` ならすべてのアドレスで、ポートは `url` と同じ。`url` にも番号がなければ、どちらも 4848。`proxies` なら 127.0.0.1 の 4848 |
| `turnName` | STUN / TURN の名前。`url` の名前が CDN を指すときに、サーバーを直接指す名前を書く | `url` の名前 |
| `turnBind`、`turnPort` | STUN / TURN を待ち受けるアドレスと UDP ポート | `0.0.0.0` の 3478 |
| `nodes` | 同時に参加できる人数の合計 | 300 |
| `relayMbps` | 中継の合計の上限 | 200 |
| `publicRooms` | 公開ルームを使わせるか | `false` |
| `publicList` | 公開ルームの一覧を使わせるか。`publicRooms` も要る。`true` にすると、「みんなの広場」がいつも一覧に出る。なくすには `hiddenRooms` か `closedRooms` に書く | `false` |
| `closedRooms` | 閉鎖する公開ルームの名前。例 `["広場"]` | なし |
| `hiddenRooms` | 一覧から外す公開ルームの名前。入ることはできる | なし |
| `deniedIps` | 接続を断る IP アドレス。例 `["198.51.100.7", "2001:db8:1:2::/64"]` | なし |
| `unlimitedIps` | IP ごとの上限を当てはめない IP アドレス。書き方は `deniedIps` と同じ | なし |

`proxies` には、自分が管理するプロキシだけを書きます。ここに書いた相手が伝える IP アドレスを信じて、IP ごとの上限を数えるためです。

### 制限

`unlimitedIps` に書いた IP アドレスには、次の上限を当てはめません。会社や学校、イベントの会場など、大勢が 1 つの IP アドレスを共有する場所で使います。そこにいる全員に効くので、信頼できる回線だけを書きます。保存すると 5 秒ほどで反映されます。

| IP ごとの上限（`unlimitedIps` で外せる） | 値 |
|---|---|
| 同時接続。一覧を見る接続と、開いたままのタブも数える | 20 本。うち公開ルームも 20 本まで |
| ルームに入る回数 | 毎分 30 回 |
| 一覧に載せられる公開ルーム | 3 つ |

次の制限は、`unlimitedIps` に書いても残ります。

| そのほかの制限 | 値 |
|---|---|
| 1 ルームの人数 | 非公開 100 人、公開 50 人 |
| スーパーノード全体の人数 | 300 人（`nodes`） |
| スーパーノード全体の接続 | 2000 本 |
| 1 つの接続からのメッセージ | 平均毎秒 50 通、一度に 400 通 |
| 中継の量（1 人 / 1 ルーム） | 非公開 4 / 40 Mbps、公開 1 / 10 Mbps |
| 中継の量（全体） | 200 Mbps（`relayMbps`） |
| STUN / TURN の、認証前の応答 | 1 つの IP に毎秒 50 回、一度に 1000 回。UDP は送信元を偽れ、外すと他人への攻撃に使われるおそれがあるため |
| 退出させられた人の回線 | 1 時間、そのルームに入れない |
| `deniedIps` | 両方に書いた IP アドレスは断る |

### 荒らしに対処する

`closedRooms`、`hiddenRooms`、`deniedIps`、`unlimitedIps` は、設定ファイルを保存すると、5 秒ほどで反映されます。起動し直す必要はありません。閉鎖したルームと拒否した IP アドレスの人は、すぐに切断されます。書き間違えると、前の設定のまま動き続け、記録に理由が出ます。

参加者の IP アドレスは、記録にも画面にも出しません。拒否する IP アドレスは、相手と直接繋がった人のブラウザなどで調べることになります。すべて止めるには、`publicRooms` を `false` にして起動し直します。

## 3. 起動する

```bash
npm run supernode -- --config vein.json
```

止まっても自動で起動し直すよう、systemd などから動かします。起動し直しても、直接繋がっている人同士の通信は続きます。中継を使っている人同士はいったん切れ、管理の接続と一緒に自動で繋ぎ直します。

```ini
[Unit]
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=/opt/vein
ExecStart=/usr/bin/node --experimental-strip-types src/supernode/main.ts --config vein.json
Restart=always
DynamicUser=yes
# 443 番を直接使うときだけ要る
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
```

`DynamicUser` を使うときは、証明書を読めるように権限を付けてください。

## 4. サンプルを公開する

サンプルを、公開したスーパーノード用に書き出します。`--supernode` には、起動したときに表示される URL を、番号も含めてそのまま渡します。

```bash
npm run build:samples -- --supernode wss://vein.example.org/
```

`dist/` の中身を HTTPS の静的なサーバーに置き、トップページを開きます。`/voice` で `voice.html` を返すよう、拡張子を省ける設定が要ります。nginx なら `try_files $uri $uri.html $uri/index.html =404;` です（**推定**）。スーパーノードとは別の場所に置いてください。スーパーノードが乗っ取られても、鍵を盗むページを配られないようにするためです。

## 5. 確かめる

1. PC で `/` を開き、ルームを作る
2. スマートフォンを Wi-Fi から外し、モバイル回線で招待 URL を開く
3. 文字と画像を送り合う
4. スマートフォンの画面を閉じ、2 分以内に開いて、続きが届くことを見る

| 起きること | 見るところ |
|---|---|
| 外から画面が開かない | サーバーの中で `curl https://vein.example.org:4848/` を試す。中で応答があり、外からは待っても応答がなければ、途中のファイアウォールが止めている。止めているのがサーバーの中か（`sudo nft list ruleset`）、VPS の管理画面かを順に見る |
| 「スーパーノードに繋がりません」 | `url` のポートが開いているか、証明書の名前と期限が正しいか、`url` が招待の接続先と同じか |
| 起動した画面に「プロキシ以外からの接続か…」と出る | `proxies` にプロキシのアドレスが入っているか、`X-Forwarded-For` を付けているか |
| 入れるが、相手が現れない | UDP 3478 が開いているか、`publicIp` が正しいか |
| 会社や学校の回線からだけ繋がらない | UDP を遮断する回線には、まだ対応していない |
