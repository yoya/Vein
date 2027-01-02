// 3D で使う色。絵の具にありそうな 8 色と、パステルの 8 色（利用者の決定）。
// ほかの色が要るときは、新しい色を作らずに、このうちの 2 色を混ぜる。例外は、雪の地面と、月面の夜空だけ。
// 広い面はパステル、目を引かせたいものは絵の具の色にする。

import type { Vec } from "./matrix.ts";

const color = (hex: number): Vec => [(hex >> 16) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];

// 絵の具
/** アイボリーブラック */
export const BLACK = color(0x25212a);
/** バーントアンバー */
export const UMBER = color(0x7d4b30);
/** イエローオーカー */
export const OCHRE = color(0xcc963f);
/** バーミリオン */
export const VERMILION = color(0xd6452f);
/** カドミウムオレンジ */
export const ORANGE = color(0xee8528);
/** サップグリーン */
export const SAP = color(0x56923f);
/** ビリジアン */
export const VIRIDIAN = color(0x1f7357);
/** セルリアンブルー */
export const CERULEAN = color(0x3489ae);

// パステル
export const MILK = color(0xf7f4ee);
export const BISCUIT = color(0xefd3a4);
export const LEMON = color(0xf9df86);
/** さくら */
export const PINK = color(0xf5b8ba);
/** わかば */
export const LEAF = color(0xafd78f);
/** そら */
export const SKY = color(0xabd6f0);
/** ふじ */
export const WISTERIA = color(0xaba2cf);
/** くもり */
export const CLOUD = color(0xb6bcc9);

export const PALETTE = [BLACK, UMBER, OCHRE, VERMILION, ORANGE, SAP, VIRIDIAN, CERULEAN, MILK, BISCUIT, LEMON, PINK, LEAF, SKY, WISTERIA, CLOUD];

/** 2 色を混ぜる。t は b の割合。 */
export const mix = (a: Vec, b: Vec, t: number): Vec => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** 雪の地面。青みを残して白くするため、ここだけは 3 色を混ぜる。 */
export const SNOWFIELD = mix(mix(CLOUD, SKY, 0.45), MILK, 0.45);
