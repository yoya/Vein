// 時刻に合わせた明るさと、空の色。時刻は、見ている人の端末の時計。

import type { Vec } from "./matrix.ts";
import { LEMON, ORANGE, PINK, WISTERIA, mix } from "./palette.ts";

export interface Daylight {
  sky: Vec;
  /** 光の色。景色の色に掛ける。昼は 1。 */
  tint: Vec;
  /** 暗さ。0〜1。灯りが周りを照らす強さにもなる。 */
  dark: number;
  /** 空の夜らしさ。0〜1。日が沈み、月と星が出る。 */
  night: number;
  /** 雲、太陽、月を描く濃さ。月面では 0。 */
  weather: number;
}

/** 夜空。月明かりがあるので、月面の夜空より明るい。パレットにはない色。 */
const NIGHT: Vec = [0.13, 0.18, 0.35];
/** 夜の光。何があるか見分けられるように、これより暗くしない。 */
const MOONLIGHT: Vec = [0.46, 0.53, 0.78];
const NOON: Vec = [1, 1, 1];

type Look = (sky: Vec) => Daylight;
const day: Look = (sky) => ({ sky, tint: NOON, dark: 0, night: 0, weather: 1 });
const dawn: Look = (sky) => ({ sky: mix(sky, mix(PINK, LEMON, 0.35), 0.75), tint: [0.94, 0.86, 0.88], dark: 0.3, night: 0.25, weather: 1 });
const sunset: Look = (sky) => ({ sky: mix(sky, mix(ORANGE, PINK, 0.5), 0.8), tint: [0.98, 0.8, 0.7], dark: 0.35, night: 0.25, weather: 1 });
/** 朝焼けと夕焼けの前後。色が濁らないように、金色と紫をはさむ。 */
const golden: Look = (sky) => ({ sky: mix(sky, mix(LEMON, PINK, 0.45), 0.75), tint: [1, 0.93, 0.82], dark: 0.1, night: 0.1, weather: 1 });
const dusk: Look = () => ({ sky: mix(WISTERIA, NIGHT, 0.4), tint: [0.72, 0.66, 0.86], dark: 0.7, night: 0.6, weather: 1 });
const night: Look = (sky) => ({ sky: mix(NIGHT, sky, 0.06), tint: MOONLIGHT, dark: 1, night: 1, weather: 1 });
/** 時刻ごとの見え方。間は、滑らかにつなぐ。 */
const HOURS: [number, Look][] = [[0, night], [4.5, night], [5.2, dusk], [6, dawn], [6.7, golden], [7.5, day], [16, day], [16.8, golden], [17.5, sunset], [18.3, dusk], [19, night], [24, night]];

/** hour は 0〜24。airless は、いつも夜空で、地面は明るい所（月面）。 */
export function daylight(hour: number, sky: Vec, airless = false): Daylight {
  if (airless) return { sky, tint: NOON, dark: 0, night: 1, weather: 0 };
  const next = Math.max(1, HOURS.findIndex(([at]) => at > hour));
  const [[from, before], [to, after]] = [HOURS[next - 1]!, HOURS[next]!];
  const part = (hour - from) / (to - from);
  const t = part * part * (3 - 2 * part);
  const [a, b] = [before(sky), after(sky)];
  const blend = (x: number, y: number) => x + (y - x) * t;
  return { sky: mix(a.sky, b.sky, t), tint: mix(a.tint, b.tint, t), dark: blend(a.dark, b.dark), night: blend(a.night, b.night), weather: 1 };
}

/** 端末の時刻を、0〜24 で返す。 */
export const hourOf = (now: Date): number => now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
