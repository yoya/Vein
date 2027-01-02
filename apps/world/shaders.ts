// 漫画風の見た目を作る GLSL。設計は docs/DESIGN.md の 7.9。

import { SHADOW_SIZE } from "./matrix.ts";

/** 形と、それに付く影。 */
export const VERTEX = `#version 300 es
layout(location=0) in vec3 at;
layout(location=1) in vec3 normal;
layout(location=2) in mat4 model;
layout(location=6) in vec4 color;
uniform mat4 view, sun;
out vec3 place, facing, lit;
out vec4 paint;
void main() {
  vec4 world = model * vec4(at, 1.0);
  // 縦横の倍率が違っても、面の向きを正しくする。
  vec3 n = normal / vec3(dot(model[0], model[0]), dot(model[1], model[1]), dot(model[2], model[2]));
  facing = mat3(model) * n;
  place = world.xyz;
  lit = (sun * world).xyz * 0.5 + 0.5;
  paint = color;
  gl_Position = view * world;
}`;

/** 手で塗ったむら。0〜1。p の x の向きに長い筋になる。 */
const SCRIBBLE = `
float speck(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float cloudy(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(speck(i), speck(i + vec2(1, 0)), f.x), mix(speck(i + vec2(0, 1)), speck(i + vec2(1, 1)), f.x), f.y);
}
float scribble(vec2 p) {
  p.y += cloudy(p * vec2(0.5, 0.15)) * 0.9;
  // 太い筋、細い筋、紙のざらつき。
  return cloudy(p * vec2(0.22, 1.0)) * 0.5 + cloudy(p * vec2(0.6, 2.6) + 9.0) * 0.25 + cloudy(p * vec2(7.0, 5.0)) * 0.25;
}`;

/** 手描きの空。雲と太陽は、見回しても同じ方角にある。 */
export const SKY_VERTEX = `#version 300 es
uniform vec3 right, up, back;
uniform vec2 wide;
out vec3 ray;
void main() {
  vec2 at = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  ray = right * at.x * wide.x + up * at.y * wide.y - back;
  gl_Position = vec4(at, 1.0, 1.0);
}`;

export const SKY_FRAGMENT = `#version 300 es
precision highp float;
in vec3 ray;
uniform vec3 sky, light, paper, tint;
uniform float night, weather;
out vec4 result;
${SCRIBBLE}
const vec3 INK = vec3(0.09, 0.08, 0.1);
void main() {
  vec3 to = normalize(ray);
  vec2 at = vec2(atan(to.x, to.z), asin(clamp(to.y, -1.0, 1.0)));
  float high = smoothstep(0.02, 0.2, at.y);
  // 斜めに往復する塗り。すき間から紙が見える。暗い空では、少し明るい筋にする。
  vec2 flat1 = to.xz / (max(to.y, 0.0) + 0.45);
  float line = scribble(vec2(flat1.x + flat1.y, flat1.y - flat1.x) * vec2(9.0, 24.0));
  vec3 color = mix(sky, mix(mix(sky, paper, 0.75), sky + 0.07, night), smoothstep(0.5, 0.62, line) * high * 0.77);
  if (weather > 0.0) {
    float pen = 0.0036;
    // 星。大きさの違う点を、ばらばらに置く。
    vec2 grid = at * vec2(16.0 * cos(at.y), 16.0);
    vec2 star = floor(grid);
    float away = length(fract(grid) - 0.25 - 0.5 * vec2(speck(star), speck(star + 5.0)));
    color = mix(color, paper, step(0.72, speck(star + 9.0)) * (1.0 - smoothstep(0.03, 0.06, away / (0.6 + speck(star + 2.0)))) * smoothstep(0.6, 1.0, night) * high);
    away = acos(clamp(dot(to, light), -1.0, 1.0));
    vec3 side = normalize(cross(vec3(0, 1, 0), light));
    vec2 from = vec2(dot(to, side), dot(to, cross(light, side)));
    float turn = atan(from.y, from.x);
    // 太陽。ぐるぐると塗った丸と、線の光。
    float shine = 1.0 - smoothstep(0.3, 0.6, night);
    float disc = 0.12 + 0.006 * sin(turn * 5.0) + 0.004 * sin(turn * 9.0 + 1.0);
    vec3 sunny = mix(vec3(1.0, 0.82, 0.36), vec3(1.0, 0.94, 0.68), smoothstep(0.45, 0.6, abs(fract(away * 32.0 - turn / 6.2832) - 0.5) * 2.0)) * paper;
    if (away < disc) color = mix(color, sunny, shine);
    float beam = abs(fract(turn * 12.0 / 6.2832) - 0.5) * 6.2832 / 12.0 * away;
    float reach = 0.2 + 0.035 * sin(floor(turn * 12.0 / 6.2832) * 2.4);
    color = mix(color, INK, shine * max(1.0 - smoothstep(pen * 0.6, pen * 1.1, abs(away - disc)), away > 0.155 && away < reach ? 1.0 - smoothstep(pen * 0.6, pen * 1.1, beam) : 0.0));
    // 三日月。太陽と同じ方角の、見回して目に入る高さに出す。
    vec3 low = normalize(light * vec3(1.0, 0.5, 1.0));
    away = acos(clamp(dot(to, low), -1.0, 1.0));
    from = vec2(dot(to, side), dot(to, cross(low, side)));
    float moon = max(away - 0.1, 0.09 - length(from - vec2(0.05, 0.03)));
    color = mix(color, vec3(1.0, 0.95, 0.72), smoothstep(0.6, 0.9, night) * max(1.0 - smoothstep(-pen, pen, moon), 0.25 * exp(-max(moon, 0.0) * 14.0)));
    // 雲。丸を並べた輪郭を、揺れる線で描く。
    vec3 puffy = mix(paper * tint, sky + 0.1, night);
    for (int i = 0; i < 9; i++) {
      float n = float(i);
      float size = 0.75 + 0.5 * speck(vec2(n, 3.0));
      vec2 p = vec2(mod(at.x - n * 0.698 - 0.3 * speck(vec2(n, 1.0)) + 3.1416, 6.2832) - 3.1416, at.y - 0.2 - 0.34 * speck(vec2(n, 2.0)));
      p.x *= cos(at.y);
      p = p / size + (vec2(cloudy(at * 30.0), cloudy(at * 30.0 + 7.0)) - 0.5) * 0.02;
      float d = min(min(length(p - vec2(-0.02, 0.04)) - 0.07, length(p - vec2(0.065, 0.02)) - 0.055), min(length(p + vec2(0.1, 0.01)) - 0.045, length(p - vec2(0.135, -0.01)) - 0.042));
      d = min(d, max(abs(p.x - 0.015) - 0.115, abs(p.y + 0.025) - 0.03));
      d = max(d, -p.y - 0.045);
      if (d < 0.0) color = mix(puffy, sky, 0.35 * smoothstep(0.5, 0.7, scribble(vec2(p.x * 9.0, p.y * 60.0 + p.x * 20.0))) * smoothstep(0.03, -0.04, p.y));
      color = mix(color, INK, 1.0 - smoothstep(pen * 0.5, pen, abs(d) * size));
    }
  }
  result = vec4(color, 1.0);
}`;

/** 輪郭線。形を、画面でほぼ同じ太さになるだけ太らせる。小さいもの、遠いもの、光るものには付けない。 */
export const OUTLINE_VERTEX = `#version 300 es
layout(location=0) in vec3 at;
layout(location=1) in vec3 normal;
layout(location=2) in mat4 model;
layout(location=6) in vec4 color;
uniform mat4 view;
out vec3 place, facing;
void main() {
  vec4 world = model * vec4(at, 1.0);
  vec3 size = vec3(length(model[0]), length(model[1]), length(model[2]));
  float small = min(size.x, min(size.y, size.z));
  float far = (view * world).w;
  // 場所ごとに太さを変えて、筆で引いたように見せる。
  float wide = min(far * (0.0026 + 0.0011 * sin(dot(world.xyz, vec3(2.1, 3.7, 2.9)))), small * 0.12);
  vec3 out1 = at * 2.0 / size;
  world.xyz += (model[0].xyz * out1.x + model[1].xyz * out1.y + model[2].xyz * out1.z) * wide;
  facing = mat3(model) * (normal / (size * size));
  place = world.xyz;
  gl_Position = small < 0.09 || far > 90.0 || color.a > 0.95 ? vec4(0.0, 0.0, 2.0, 1.0) : view * world;
}`;

export const OUTLINE_FRAGMENT = `#version 300 es
precision highp float;
in vec3 place, facing;
uniform vec3 eye, sky;
out vec4 result;
void main() {
  // こちらを向く面は捨て、裏側だけを残す。
  if (dot(facing, eye - place) > 0.0) discard;
  float fog = 1.0 - exp(-pow(distance(eye, place) / 70.0, 2.0));
  result = vec4(mix(vec3(0.09, 0.08, 0.1), sky, fog), 1.0);
}`;

/**
 * 光るもの（glow が 0.85 より大きいもの）のにじみ。こちらを向いた四角に、外ほど薄い光を重ねる。
 * 画面全体をぼかす方法より軽く、輪郭のなめらかさ（antialias）もそのまま使える。
 */
export const BLOOM_VERTEX = `#version 300 es
layout(location=2) in mat4 model;
layout(location=6) in vec4 color;
uniform mat4 view;
uniform vec3 eye, right, up;
out vec2 at;
out vec3 tint;
out float clear, high;
void main() {
  at = vec2(gl_VertexID == 1 || gl_VertexID == 2 || gl_VertexID == 4, gl_VertexID == 2 || gl_VertexID == 4 || gl_VertexID == 5) * 2.0 - 1.0;
  float size = max(length(model[0]), max(length(model[1]), length(model[2])));
  float wide = size * 0.5 + min(size * 2.2, 2.5);
  vec3 center = model[3].xyz + normalize(eye - model[3].xyz) * size * 0.6;
  tint = min(color.rgb, vec3(1.0));
  clear = exp(-pow(distance(eye, center) / 130.0, 2.0));
  vec3 corner = center + (right * at.x + up * at.y) * wide;
  high = corner.y;
  gl_Position = color.a > 0.85 ? view * vec4(corner, 1.0) : vec4(0.0, 0.0, 2.0, 1.0);
}`;

export const BLOOM_FRAGMENT = `#version 300 es
precision highp float;
in vec2 at;
in vec3 tint;
in float clear, high;
uniform float dark;
out vec4 result;
void main() {
  float near = max(0.0, 1.0 - length(at));
  // 中心は少し明るく、外へ向かって、そのものの色で薄れる。
  // 地面に当たる所で、直線に切れないようにする。
  float cover = near * near * (0.7 + 0.25 * dark) * clear * smoothstep(0.0, 0.6, high);
  result = vec4(mix(tint, vec3(1.0, 0.98, 0.86), smoothstep(0.6, 1.0, near) * 0.6) * cover, cover);
}`;

/** 看板の文字。板の前に置いた四角に、文字の絵を貼る。 */
export const SIGN_VERTEX = `#version 300 es
uniform mat4 view, model;
out vec2 at;
out vec3 place;
void main() {
  at = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec4 world = model * vec4(at.x - 0.5, 0.5 - at.y, 0.0, 1.0);
  place = world.xyz;
  gl_Position = view * world;
}`;

export const SIGN_FRAGMENT = `#version 300 es
precision highp float;
in vec2 at;
in vec3 place;
uniform vec3 eye;
uniform sampler2D letters;
out vec4 result;
void main() {
  // 霞む所では、文字も薄くする。
  result = texture(letters, at) * exp(-pow(distance(eye, place) / 130.0, 2.0));
}`;

/** 漫画風の塗り。 */
export const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec3 place, facing, lit;
in vec4 paint;
uniform vec3 eye, sky, light, paper, tint;
uniform float cell, sketch, dark;
uniform vec4 lamps[8];
uniform sampler2D shade;
out vec4 result;
/** 影でない割合。GPU の比べる機能（sampler2DShadow）は、iPhone のシミュレーターで、すべて影になるので使わない。 */
float open(vec2 at, float depth) {
  vec2 cell = at * ${SHADOW_SIZE}.0 - 0.5;
  ivec2 first = ivec2(floor(cell));
  vec2 part = fract(cell);
  float sum = 0.0;
  for (int i = 0; i < 9; i++) {
    ivec2 next = ivec2(i % 3, i / 3);
    // 3×3 画素の重み。端は、画素の中の位置に合わせて、滑らかに変える。
    vec2 weight = mix(mix(1.0 - part, part, vec2(equal(next, ivec2(2)))), vec2(1.0), vec2(equal(next, ivec2(1))));
    float seen = texelFetch(shade, clamp(first + next, ivec2(0), ivec2(${SHADOW_SIZE - 1})), 0).r;
    sum += weight.x * weight.y * step(depth, seen);
  }
  return sum / 4.0;
}
${SCRIBBLE}
/** 斜めに並ぶ網点。cover は、塗る割合。 */
float dots(float cover) {
  vec2 p = mat2(0.7071, -0.7071, 0.7071, 0.7071) * gl_FragCoord.xy / cell;
  float soft = 0.7 / cell;
  float r = sqrt(cover / 3.1416);
  return cover < 0.02 ? 0.0 : 1.0 - smoothstep(r - soft, r + soft, length(fract(p) - 0.5));
}
/** 時刻の光と、灯りの光。昼は 1。 */
vec3 lighting() {
  float near = 0.0;
  if (dark > 0.0) for (int i = 0; i < 8; i++) near = max(near, 1.0 - smoothstep(lamps[i].w * 0.25, lamps[i].w, distance(place, lamps[i].xyz)));
  // 動くものと人は、景色より明るくして、紛れないようにする。
  vec3 base = mix(tint, vec3(1.0), sketch < 0.5 ? 0.45 : 0.0);
  vec3 lit1 = mix(base, max(base, vec3(1.0, 0.92, 0.76)), near * 0.85 * dark);
  // 自分で光るものは、暗くしない。
  return mix(lit1, vec3(1.0), smoothstep(0.2, 0.6, paint.a));
}
vec3 comic(float sun) {
  // 光は 3 段。自分で光るものには、影を付けない。
  float shadow = paint.a > 0.5 ? 0.0 : sun > 0.5 ? 0.0 : sun > 0.15 ? 0.3 : 0.62;
  // 暗いときは、影を薄くする。重なると、形が見えなくなる。
  shadow *= 1.0 - 0.5 * dark;
  // 背景の塗りむら。遠くで細かくなりすぎる前に、薄くする。
  vec2 p = abs(facing.y) > 0.6 * length(facing) ? place.xz : vec2(place.x + place.z, place.y * 1.5);
  p = vec2(p.x + p.y, p.y - p.x) * vec2(1.1, 3.4);
  float blank = smoothstep(0.5, 0.64, scribble(p)) * sketch * clamp(1.3 - 1.6 * length(fwidth(p)), 0.0, 1.0);
  float gray = dot(paint.rgb, vec3(0.3, 0.59, 0.11));
  vec3 ink = clamp(mix(vec3(gray), paint.rgb, 1.25), 0.0, 1.0);
  // 人には網点を使わない。顔に点が重なると、表情が見えにくい。
  if (sketch < 0.5) return ink * mix(vec3(1.0), vec3(0.74, 0.7, 0.8), step(0.5, shadow / (1.0 - 0.5 * dark))) * paper;
  return mix(ink, ink * vec3(0.5, 0.46, 0.58), dots(shadow)) * paper + blank * 0.3 * (1.0 - ink) * paper;
}
void main() {
  vec3 n = normalize(facing);
  float sun = max(dot(n, light), 0.0);
  if (sun > 0.0 && all(greaterThan(lit, vec3(0.0))) && all(lessThan(lit, vec3(1.0)))) {
    float bias = 0.0008 + 0.002 * (1.0 - sun);
    sun *= open(lit.xy, lit.z - bias);
  }
  float fog = 1.0 - exp(-pow(distance(eye, place) / 130.0, 2.0));
  result = vec4(mix(comic(sun) * lighting(), sky, fog), 1.0);
}`;

export const SHADOW_FRAGMENT = `#version 300 es
precision mediump float;
void main() {}`;
