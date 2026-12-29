---
name: vein-docs
description: Vein（スーパーノード付き P2P のリアルタイム共有基盤）の目標・要求・設計と、関連する規格の参考文献カタログ。Vein の機能を設計・実装・変更・試験・レビューするとき、スーパーノード、STUN/TURN 中継、WebRTC 接続、ピアリレー、private room / public room、ルーム鍵、招待 URL、署名、データ形式、音声、アプリ向け API、サンプルアプリに触れるとき、または「なぜこの設計か」「初版に含むか」を答えるときに使う。
---

# Vein 参考文献カタログ

作業に必要な文献だけを、次の表から選んで読みます。全部を読む必要はありません。

## プロジェクトの文書

パスはリポジトリの最上位からの相対です。

| 文書 | 書いてあること | 読むとき |
|---|---|---|
| `README.md` | 概要 | Vein が何かを短く知りたいとき |
| `docs/GORL.md` | 目標、達成の判定、段階、初版で目指さないこと | 次に何を作るかを決めるとき。初版の範囲かどうかを確かめるとき |
| `docs/REQUIREMENTS.md` | 要求（F-xx、N-xx）、決定とその理由（Q-xx）、リスク | 機能を足す・変えるとき。決定の理由を知りたいとき |
| `docs/DESIGN.md` | 実現方法。鍵、通信手順、中継、データ形式、配送、API、試験 | コードを書く・直す・レビューするとき |

### DESIGN.md の引き方

`grep -n '^##' docs/DESIGN.md` で見出しの行番号を調べ、必要な章だけを読みます。

| 触るもの | 章 |
|---|---|
| ディレクトリの構成、依存ライブラリ | 1 |
| nodeId、ルーム鍵、招待 URL | 2 |
| 参加、WebSocket のメッセージ、指紋の検証、再接続 | 3 |
| STUN / TURN、中継の制限、認証情報 | 4 |
| WebRTC の通り道 | 5 |
| 封筒、署名、種類名、ファイル、受信時の検査 | 6 |
| 全員直接とピアリレー、確実な配送、特定のノード宛て | 7 |
| 音声、発言の枠、遅れの見積もり | 8 |
| アプリ向け API | 9 |
| 起動、上限、public room の設定、記録 | 10 |
| まだ確かめていないこと | 11 |
| 攻撃への備え | 12 |
| 試験 | 13 |
| 採らなかった案 | 14 |
| 要求の番号から設計の節を引く | 15 |
| 作る順序 | 16 |

## 外部の規格

設計の記述で足りないとき、または規格どおりかを確かめるときに読みます。記憶に頼らず、該当する節を確かめます。

| 文献 | 使う場面 |
|---|---|
| [RFC 8656 TURN](https://www.rfc-editor.org/rfc/rfc8656) | 中継の実装。割り当て、許可、チャネル、エラー番号 |
| [RFC 8489 STUN](https://www.rfc-editor.org/rfc/rfc8489) | メッセージの形式、認証、属性 |
| [RFC 5769 STUN の試験データ](https://www.rfc-editor.org/rfc/rfc5769) | STUN の読み書きの試験 |
| [RFC 8445 ICE](https://www.rfc-editor.org/rfc/rfc8445) | 直接か中継かの経路の選ばれ方。繋がらないときの調査 |
| [TURN REST 認証の草案](https://datatracker.ietf.org/doc/html/draft-uberti-behave-turn-rest-00) | 期限付きの認証情報の形式 |
| [RFC 8827 WebRTC の安全性](https://www.rfc-editor.org/rfc/rfc8827) | 指紋の検証、仲介者への信頼 |
| [RFC 8831 データチャネル](https://www.rfc-editor.org/rfc/rfc8831) | 届け方の設定、大きさの制限 |
| [RFC 5869 HKDF](https://www.rfc-editor.org/rfc/rfc5869) | ルーム鍵からの導出 |
| [W3C WebRTC](https://www.w3.org/TR/webrtc/) | `RTCPeerConnection` の API |
| [W3C WebCodecs](https://www.w3.org/TR/webcodecs/) | ピアリレーの音声の符号化・復号 |
| [W3C Web Cryptography Level 2](https://www.w3.org/TR/webcrypto-2/) | 署名、HMAC、HKDF の API |

ブラウザの対応状況は変わるので、使う前に MDN の互換性データで確かめます。

## 守ること

- 文書が食い違うときは、REQUIREMENTS.md の「決定済み」を優先し、食い違いを利用者に伝えます。
- 決定済みの事項（Q-xx）を変えるときは、先に利用者の了解を得ます。
- コードが設計と違う形になったら、同じ変更の中で DESIGN.md も直します。
- 封筒・署名・種類名・招待情報の形式は、変えると互換性が失われます。変える前に利用者に確かめます。
- **要試作** と書かれた点を、確かめ済みとして扱いません。確かめたら、結果を DESIGN.md の 11 章に書きます。
- 新しい文書を `docs/` に足したら、このカタログにも 1 行足します。
- 末尾が `~` のファイルはエディタの控えなので、読みません。
