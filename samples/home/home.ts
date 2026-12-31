// 入口。初めてなら自分の名前を聞き、チャットを開く。

import { SUPERNODE, askMyName, openQuestions, savedName } from "../common/enter.ts";

const { host } = new URL(SUPERNODE);
if (!savedName(host).known) await askMyName(openQuestions().ask, host);
location.replace(`chat${location.search}`);
