# 参考文献カタログ

次の表から、作業に必要な文献と章だけを選んで読みます。全部を読む必要はありません。

## プロジェクトの文書

| 文書 | 書いてあること | 読むとき | 直すとき |
|---|---|---|---|
| [README.md](../README.md) | 紹介、試し方、アプリからの使い方 | Vein が何かを短く知りたいとき。まず動かしたいとき | 概要、使えるもの、起動の方法、API の基本が変わったとき |
| [GORL.md](GORL.md) | 目標、達成の判定、段階、初版で目指さないこと | 次に何を作るかを決めるとき。初版の範囲かどうかを確かめるとき | 目標・範囲・段階が変わった、段階の項目を達成したとき |
| [REQUIREMENTS.md](REQUIREMENTS.md) | 使う場面、要求（F-xx、N-xx）、決定とその理由（Q-xx）、リスク | 機能を足す・変えるとき。優先順位に迷ったとき。決定の理由を知りたいとき | 要求が増えた・変わった、利用者が何かを決めた、新しいリスクが分かったとき |
| [DESIGN.md](DESIGN.md) | 実現方法。鍵、通信手順、中継、データ形式、配送、API、試験 | コードを書く・直す・レビューするとき | 実現方法が変わった、コードが設計と違う形になった、試作や測定の結果が出たとき |

このカタログは、文書を足した・消したとき、DESIGN.md の章の番号や内容が変わったときに直します。

### DESIGN.md の引き方

リポジトリの最上位で `grep -n '^##' docs/DESIGN.md` を実行して見出しの行番号を調べ、必要な章だけを読みます。

| 触るもの | 章 |
|---|---|
| ディレクトリの構成、依存ライブラリ | 1 |
| nodeId、ルーム鍵、招待 URL | 2 |
| 参加、WebSocket のメッセージ、指紋の検証、再接続、public room の管理 | 3 |
| STUN / TURN、中継の制限、認証情報 | 4 |
| WebRTC の通り道 | 5 |
| 封筒、署名、種類名、ファイル、受信時の検査 | 6 |
| 全員直接とピアリレー、確実な配送、特定のノード宛て、仮想空間の土台 | 7 |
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
