// 箱・球・筒・円錐を並べるだけの、小さな 3D の描画。WebGL2 を直接使う。影は、太陽から見た奥行きの絵を先に描いて付ける。
// 漫画風では、影を網点にし、少し太らせた裏側を墨で塗って輪郭線にする。背景には、手で塗ったようなむらを付ける。
// 座標は、x が右、y が上、z が手前。長さの単位はメートル。

export type Vec = readonly [number, number, number];
/** 4×4 の行列。列ごとに並べる。 */
export type Matrix = Float32Array;
export type Shape = "box" | "ball" | "tube" | "cone";

const SHAPES: Shape[] = ["box", "ball", "tube", "cone"];
/** 1 個分の数。行列 16、色 3、自分で光る強さ 1。 */
const STRIDE = 20;
const SUN: Vec = normalize([0.55, 0.75, 0.35]);
const SHADOW_SIZE = 2048;
/** 影を付ける範囲の半径。 */
const SHADOW_RANGE = 32;
const FOV = 1;

/** 画風。並びは、シェーダーの style の値。 */
export const STYLES = ["plain", "comic", "mono"] as const;
export type Style = (typeof STYLES)[number];
/** 紙の色。漫画風では、全体にこの色が掛かる。 */
const PAPER: Vec = [1, 0.965, 0.87];
/** 網点の間隔。CSS の画素。 */
const DOT = 4.5;

export function multiply(a: Matrix, b: Matrix): Matrix {
  const out = new Float32Array(16);
  for (let c = 0; c < 16; c += 4) {
    const [x, y, z, w] = [b[c]!, b[c + 1]!, b[c + 2]!, b[c + 3]!];
    for (let r = 0; r < 4; r++) out[c + r] = a[r]! * x + a[4 + r]! * y + a[8 + r]! * z + a[12 + r]! * w;
  }
  return out;
}

/** 大きさを変え、z・x・y 軸の順に回し、動かす行列。 */
export function place([x, y, z]: Vec, [sx, sy, sz]: Vec = [1, 1, 1], yaw = 0, pitch = 0, roll = 0): Matrix {
  const [a, b] = [Math.cos(yaw), Math.sin(yaw)];
  const [c, d] = [Math.cos(pitch), Math.sin(pitch)];
  const [e, f] = [Math.cos(roll), Math.sin(roll)];
  return new Float32Array([
    (a * e + b * d * f) * sx, c * f * sx, (a * d * f - b * e) * sx, 0,
    (b * d * e - a * f) * sy, c * e * sy, (b * f + a * d * e) * sy, 0,
    b * c * sz, -d * sz, a * c * sz, 0,
    x, y, z, 1,
  ]);
}

/** 描くものの集まり。どの形も、幅・高さ・奥行きが 1 で、中心が原点。 */
export class Parts {
  readonly data = new Map(SHAPES.map((shape) => [shape, { numbers: new Float32Array(STRIDE * 64), count: 0 }]));

  clear(): void {
    for (const list of this.data.values()) list.count = 0;
  }

  /** glow は、影の中でも見える明るさ。0〜1。 */
  add(shape: Shape, matrix: Matrix, color: Vec, glow = 0): void {
    const list = this.data.get(shape)!;
    const at = list.count++ * STRIDE;
    if (at === list.numbers.length) {
      const larger = new Float32Array(at * 2);
      larger.set(list.numbers);
      list.numbers = larger;
    }
    list.numbers.set(matrix, at);
    list.numbers[at + 16] = color[0];
    list.numbers[at + 17] = color[1];
    list.numbers[at + 18] = color[2];
    list.numbers[at + 19] = glow;
  }
}

export interface Camera {
  eye: Vec;
  target: Vec;
}

const VERTEX = `#version 300 es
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
const SKY_VERTEX = `#version 300 es
uniform vec3 right, up, back;
uniform vec2 wide;
out vec3 ray;
void main() {
  vec2 at = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  ray = right * at.x * wide.x + up * at.y * wide.y - back;
  gl_Position = vec4(at, 1.0, 1.0);
}`;
const SKY_FRAGMENT = `#version 300 es
precision highp float;
in vec3 ray;
uniform vec3 sky, light, paper;
out vec4 result;
${SCRIBBLE}
const vec3 INK = vec3(0.09, 0.08, 0.1);
void main() {
  vec3 to = normalize(ray);
  vec2 at = vec2(atan(to.x, to.z), asin(clamp(to.y, -1.0, 1.0)));
  float high = smoothstep(0.02, 0.2, at.y);
  // 斜めに往復する塗り。すき間から紙が見える。暗い空では、少し明るい筋にする。
  bool night = sky.g < 0.4;
  vec2 flat1 = to.xz / (max(to.y, 0.0) + 0.45);
  float line = scribble(vec2(flat1.x + flat1.y, flat1.y - flat1.x) * vec2(9.0, 24.0));
  vec3 color = mix(sky, night ? sky + 0.07 : mix(sky, paper, 0.75), smoothstep(0.5, 0.62, line) * high * (night ? 0.8 : 0.75));
  if (!night) {
    float pen = 0.0036;
    // 太陽。ぐるぐると塗った丸と、線の光。
    float away = acos(clamp(dot(to, light), -1.0, 1.0));
    vec3 side = normalize(cross(vec3(0, 1, 0), light));
    float turn = atan(dot(to, cross(light, side)), dot(to, side));
    float disc = 0.12 + 0.006 * sin(turn * 5.0) + 0.004 * sin(turn * 9.0 + 1.0);
    if (away < disc) color = mix(vec3(1.0, 0.82, 0.36), vec3(1.0, 0.94, 0.68), smoothstep(0.45, 0.6, abs(fract(away * 32.0 - turn / 6.2832) - 0.5) * 2.0)) * paper;
    float beam = abs(fract(turn * 12.0 / 6.2832) - 0.5) * 6.2832 / 12.0 * away;
    float reach = 0.2 + 0.035 * sin(floor(turn * 12.0 / 6.2832) * 2.4);
    color = mix(color, INK, max(1.0 - smoothstep(pen * 0.6, pen * 1.1, abs(away - disc)), away > 0.155 && away < reach ? 1.0 - smoothstep(pen * 0.6, pen * 1.1, beam) : 0.0));
    // 雲。丸を並べた輪郭を、揺れる線で描く。
    for (int i = 0; i < 9; i++) {
      float n = float(i);
      float size = 0.75 + 0.5 * speck(vec2(n, 3.0));
      vec2 p = vec2(mod(at.x - n * 0.698 - 0.3 * speck(vec2(n, 1.0)) + 3.1416, 6.2832) - 3.1416, at.y - 0.2 - 0.34 * speck(vec2(n, 2.0)));
      p.x *= cos(at.y);
      p = p / size + (vec2(cloudy(at * 30.0), cloudy(at * 30.0 + 7.0)) - 0.5) * 0.02;
      float d = min(min(length(p - vec2(-0.02, 0.04)) - 0.07, length(p - vec2(0.065, 0.02)) - 0.055), min(length(p + vec2(0.1, 0.01)) - 0.045, length(p - vec2(0.135, -0.01)) - 0.042));
      d = min(d, max(abs(p.x - 0.015) - 0.115, abs(p.y + 0.025) - 0.03));
      d = max(d, -p.y - 0.045);
      if (d < 0.0) color = mix(paper, sky, 0.35 * smoothstep(0.5, 0.7, scribble(vec2(p.x * 9.0, p.y * 60.0 + p.x * 20.0))) * smoothstep(0.03, -0.04, p.y));
      color = mix(color, INK, 1.0 - smoothstep(pen * 0.5, pen, abs(d) * size));
    }
  }
  result = vec4(color, 1.0);
}`;
/** 輪郭線。形を、画面でほぼ同じ太さになるだけ太らせる。小さいもの、遠いもの、光るものには付けない。 */
const OUTLINE_VERTEX = `#version 300 es
layout(location=0) in vec3 at;
layout(location=1) in vec3 normal;
layout(location=2) in mat4 model;
layout(location=6) in vec4 color;
uniform mat4 view;
uniform float bloom;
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
  gl_Position = small < 0.09 || far > 90.0 || color.a * bloom > 0.95 ? vec4(0.0, 0.0, 2.0, 1.0) : view * world;
}`;
const OUTLINE_FRAGMENT = `#version 300 es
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
const BLOOM_VERTEX = `#version 300 es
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
const BLOOM_FRAGMENT = `#version 300 es
precision highp float;
in vec2 at;
in vec3 tint;
in float clear, high;
out vec4 result;
void main() {
  float near = max(0.0, 1.0 - length(at));
  // 中心は少し明るく、外へ向かって、そのものの色で薄れる。
  // 地面に当たる所で、直線に切れないようにする。
  float cover = near * near * 0.7 * clear * smoothstep(0.0, 0.6, high);
  result = vec4(mix(tint, vec3(1.0, 0.98, 0.86), smoothstep(0.6, 1.0, near) * 0.6) * cover, cover);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec3 place, facing, lit;
in vec4 paint;
uniform vec3 eye, sky, light, paper;
uniform float cell, sketch;
uniform int style;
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
vec3 comic(float sun) {
  // 光は 3 段。自分で光るものには、影を付けない。
  float dark = paint.a > 0.5 ? 0.0 : sun > 0.5 ? 0.0 : sun > 0.15 ? 0.3 : 0.62;
  // 背景の塗りむら。遠くで細かくなりすぎる前に、薄くする。
  vec2 p = abs(facing.y) > 0.6 * length(facing) ? place.xz : vec2(place.x + place.z, place.y * 1.5);
  p = vec2(p.x + p.y, p.y - p.x) * vec2(1.1, 3.4);
  float blank = smoothstep(0.5, 0.64, scribble(p)) * sketch * clamp(1.3 - 1.6 * length(fwidth(p)), 0.0, 1.0);
  if (style == 1) {
    float gray = dot(paint.rgb, vec3(0.3, 0.59, 0.11));
    vec3 ink = clamp(mix(vec3(gray), paint.rgb, 1.25), 0.0, 1.0);
    // 人には網点を使わない。顔に点が重なると、表情が見えにくい。
    if (sketch < 0.5) return ink * mix(vec3(1.0), vec3(0.74, 0.7, 0.8), step(0.5, dark)) * paper;
    return mix(ink, ink * vec3(0.5, 0.46, 0.58), dots(dark)) * paper + blank * 0.3 * (1.0 - ink) * paper;
  }
  // 白黒。色の濃さも網点にする。明るい所は紙のまま、暗い所は墨で塗りつぶす。
  float gray = dot(paint.rgb, vec3(0.3, 0.59, 0.11));
  if (sketch < 0.5) return vec3((gray < 0.2 ? 0.1 : mix(0.5, 0.97, smoothstep(0.2, 0.7, gray))) * (dark > 0.5 ? 0.82 : 1.0)) * paper;
  float cover = floor((1.0 - gray * (1.0 - dark * 0.55)) * 7.0) / 7.0 * 0.95 - 0.16;
  vec3 tone = mix(vec3(0.97), vec3(0.09, 0.08, 0.1), cover > 0.6 ? 1.0 : dots(max(cover, 0.0)));
  // 明るい所には鉛筆の筋、暗い所には塗り残し。
  return mix(tone, vec3(0.62), blank * 0.3) * paper;
}
void main() {
  vec3 n = normalize(facing);
  float sun = max(dot(n, light), 0.0);
  if (sun > 0.0 && all(greaterThan(lit, vec3(0.0))) && all(lessThan(lit, vec3(1.0)))) {
    float bias = 0.0008 + 0.002 * (1.0 - sun);
    sun *= open(lit.xy, lit.z - bias);
  }
  vec3 ambient = mix(vec3(0.46, 0.48, 0.46), vec3(0.56, 0.60, 0.64), n.y * 0.5 + 0.5);
  vec3 color = paint.rgb * mix(ambient + sun * vec3(0.52, 0.47, 0.38), vec3(1.15), paint.a);
  if (style > 0) color = comic(sun);
  float fog = 1.0 - exp(-pow(distance(eye, place) / 130.0, 2.0));
  result = vec4(mix(color, sky, fog), 1.0);
}`;
const SHADOW_FRAGMENT = `#version 300 es
precision mediump float;
void main() {}`;

interface Buffers {
  shape: Shape;
  array: WebGLVertexArrayObject;
  numbers: WebGLBuffer;
  count: number;
}

export class Painter {
  readonly #canvas: HTMLCanvasElement;
  readonly #gl: WebGL2RenderingContext;
  /** 空の色。遠くのものも、この色に近づく。 */
  sky: Vec;
  style: Style = "plain";
  #main!: WebGLProgram;
  #outline!: WebGLProgram;
  #backdrop!: WebGLProgram;
  #bloom!: WebGLProgram;
  #empty!: WebGLVertexArrayObject;
  #shadow!: WebGLProgram;
  #target!: WebGLFramebuffer;
  #still: Buffers[] = [];
  #moving: Buffers[] = [];
  #fixed = new Parts();
  #lengths = new Map<Shape, number>();
  #view: Matrix = place([0, 0, 0]);

  /** WebGL2 を使えなければ例外。 */
  constructor(canvas: HTMLCanvasElement, sky: Vec) {
    const gl = canvas.getContext("webgl2", { antialias: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 を使えない");
    this.#canvas = canvas;
    this.#gl = gl;
    this.sky = sky;
    this.#prepare();
    // スマートフォンでは、画面を離れている間に、描画の道具を取り上げられることがある。
    canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => {
      this.#prepare();
      this.setFixed(this.#fixed);
    });
  }

  /** 動かないもの。1 度だけ送る。 */
  setFixed(parts: Parts): void {
    this.#fixed = parts;
    this.#send(this.#still, parts, this.#gl.STATIC_DRAW);
  }

  draw({ eye, target }: Camera, parts: Parts): void {
    const gl = this.#gl;
    if (gl.isContextLost()) return;
    this.#send(this.#moving, parts, gl.DYNAMIC_DRAW);
    const sun = sunView(target);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#target);
    gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.#shadow);
    this.#matrix(this.#shadow, "view", sun);
    this.#drawAll();

    const { clientWidth, clientHeight } = this.#canvas;
    const ratio = Math.min(devicePixelRatio, 2);
    const [width, height] = [Math.max(1, Math.round(clientWidth * ratio)), Math.max(1, Math.round(clientHeight * ratio))];
    if (this.#canvas.width !== width || this.#canvas.height !== height) Object.assign(this.#canvas, { width, height });
    this.#view = multiply(perspective(width / height), lookAt(eye, target));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    const sky = skyOf(this.sky, this.style);
    gl.clearColor(...sky, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (this.style !== "plain") this.#drawSky(eye, target, width / height, sky);
    gl.useProgram(this.#main);
    this.#matrix(this.#main, "view", this.#view);
    this.#matrix(this.#main, "sun", sun);
    for (const [name, value] of [["eye", eye], ["sky", sky], ["light", SUN], ["paper", PAPER]] as const) {
      gl.uniform3fv(gl.getUniformLocation(this.#main, name), value as Vec & Float32List);
    }
    gl.uniform1f(gl.getUniformLocation(this.#main, "cell"), DOT * ratio);
    gl.uniform1i(gl.getUniformLocation(this.#main, "style"), STYLES.indexOf(this.style));
    this.#drawAll(gl.getUniformLocation(this.#main, "sketch"));
    if (this.style !== "plain") this.#drawOutline(eye, sky);
    // 白黒では、光を描けないので、輪郭線を残す。
    if (this.style !== "mono") this.#drawBloom(eye, target);
  }

  #drawOutline(eye: Vec, sky: Vec): void {
    const gl = this.#gl;
    gl.useProgram(this.#outline);
    gl.uniform1f(gl.getUniformLocation(this.#outline, "bloom"), this.style === "mono" ? 0 : 1);
    this.#matrix(this.#outline, "view", this.#view);
    for (const [name, value] of [["eye", eye], ["sky", sky]] as const) {
      gl.uniform3fv(gl.getUniformLocation(this.#outline, name), value as Vec & Float32List);
    }
    this.#drawAll();
  }

  #drawBloom(eye: Vec, target: Vec): void {
    const gl = this.#gl;
    const [right, up] = axes(normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]));
    gl.useProgram(this.#bloom);
    this.#matrix(this.#bloom, "view", this.#view);
    for (const [name, value] of [["eye", eye], ["right", right], ["up", up]] as const) {
      gl.uniform3fv(gl.getUniformLocation(this.#bloom, name), value as Vec & Float32List);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    // 動くものは除く。動物の瞳の光まで、にじませないため。
    for (const { array, count } of this.#still) {
      if (count === 0) continue;
      gl.bindVertexArray(array);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  #drawSky(eye: Vec, target: Vec, aspect: number, sky: Vec): void {
    const gl = this.#gl;
    const [right, up, back] = axes(normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]));
    gl.useProgram(this.#backdrop);
    for (const [name, value] of [["right", right], ["up", up], ["back", back], ["sky", sky], ["light", SUN], ["paper", PAPER]] as const) {
      gl.uniform3fv(gl.getUniformLocation(this.#backdrop, name), value as Vec & Float32List);
    }
    const f = focal(aspect);
    gl.uniform2f(gl.getUniformLocation(this.#backdrop, "wide"), aspect / f, 1 / f);
    gl.bindVertexArray(this.#empty);
    gl.disable(gl.DEPTH_TEST);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.DEPTH_TEST);
  }

  /** 最後に描いた画面での位置（0〜1）。後ろにあれば undefined。 */
  project([x, y, z]: Vec): { x: number; y: number } | undefined {
    const m = this.#view;
    const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
    if (w < 0.1) return undefined;
    return {
      x: ((m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w + 1) / 2,
      y: (1 - (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w) / 2,
    };
  }

  #prepare(): void {
    const gl = this.#gl;
    this.#main = link(gl, VERTEX, FRAGMENT);
    this.#backdrop = link(gl, SKY_VERTEX, SKY_FRAGMENT);
    this.#empty = gl.createVertexArray();
    this.#bloom = link(gl, BLOOM_VERTEX, BLOOM_FRAGMENT);
    this.#outline = link(gl, OUTLINE_VERTEX, OUTLINE_FRAGMENT);
    this.#shadow = link(gl, VERTEX, SHADOW_FRAGMENT);
    const depth = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, depth);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW_SIZE, SHADOW_SIZE);
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const) gl.texParameteri(gl.TEXTURE_2D, name, value);
    this.#target = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    gl.drawBuffers([gl.NONE]);
    gl.enable(gl.DEPTH_TEST);
    const meshes = new Map(SHAPES.map((shape) => {
      const numbers = new Float32Array(mesh(shape));
      this.#lengths.set(shape, numbers.length / 6);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, numbers, gl.STATIC_DRAW);
      return [shape, buffer];
    }));
    const open = () => SHAPES.map((shape): Buffers => {
      const array = gl.createVertexArray();
      gl.bindVertexArray(array);
      gl.bindBuffer(gl.ARRAY_BUFFER, meshes.get(shape)!);
      for (const i of [0, 1]) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12);
      }
      const numbers = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, numbers);
      for (let i = 0; i < 5; i++) {
        gl.enableVertexAttribArray(2 + i);
        gl.vertexAttribPointer(2 + i, 4, gl.FLOAT, false, STRIDE * 4, i * 16);
        gl.vertexAttribDivisor(2 + i, 1);
      }
      return { shape, array, numbers, count: 0 };
    });
    this.#still = open();
    this.#moving = open();
  }

  #send(buffers: Buffers[], parts: Parts, usage: number): void {
    const gl = this.#gl;
    for (const buffer of buffers) {
      const { numbers, count } = parts.data.get(buffer.shape)!;
      buffer.count = count;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer.numbers);
      gl.bufferData(gl.ARRAY_BUFFER, numbers.subarray(0, count * STRIDE), usage);
    }
  }

  /** sketch は、塗りむらを付けるかを渡す所。動くもの（人など）には付けない。 */
  #drawAll(sketch: WebGLUniformLocation | null = null): void {
    for (const buffer of [...this.#still, ...this.#moving]) {
      const { shape, array, count } = buffer;
      if (count === 0) continue;
      this.#gl.uniform1f(sketch, this.#still.includes(buffer) ? 1 : 0);
      this.#gl.bindVertexArray(array);
      this.#gl.drawArraysInstanced(this.#gl.TRIANGLES, 0, this.#lengths.get(shape)!, count);
    }
  }

  #matrix(program: WebGLProgram, name: string, value: Matrix): void {
    this.#gl.uniformMatrix4fv(this.#gl.getUniformLocation(program, name), false, value);
  }
}

function link(gl: WebGL2RenderingContext, ...sources: [string, string]): WebGLProgram {
  const program = gl.createProgram();
  sources.forEach((source, i) => {
    const shader = gl.createShader(i === 0 ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader) ?? "");
  });
  gl.linkProgram(program);
  return program;
}

/** 画風に合わせた空の色。白黒では、明るい空は紙、暗い空は墨。 */
function skyOf(sky: Vec, style: Style): Vec {
  const [r, g, b] = style === "mono" ? (sky[1] > 0.5 ? [0.97, 0.97, 0.97] : [0.09, 0.08, 0.1]) as [number, number, number] : sky;
  return style === "plain" ? sky : [r * PAPER[0], g * PAPER[1], b * PAPER[2]];
}

/** 三角形の頂点の、位置と向き。 */
function mesh(shape: Shape): number[] {
  const out: number[] = [];
  if (shape === "box") {
    for (let axis = 0; axis < 3; axis++) {
      for (const side of [-1, 1]) {
        for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]] as const) {
          const at = [0, 0, 0];
          at[axis] = side / 2;
          at[(axis + 1) % 3] = u / 2;
          at[(axis + 2) % 3] = v / 2;
          out.push(...at, ...[0, 1, 2].map((i) => (i === axis ? side : 0)));
        }
      }
    }
    return out;
  }
  // 残りは、半径と高さを並べた輪郭を、y 軸の周りに回した形。
  const round = shape === "ball";
  const outline: [number, number][] = round
    ? Array.from({ length: 11 }, (_, i) => [Math.sin((i / 10) * Math.PI) / 2, -Math.cos((i / 10) * Math.PI) / 2])
    : shape === "tube" ? [[0, -0.5], [0.5, -0.5], [0.5, 0.5], [0, 0.5]] : [[0, -0.5], [0.5, -0.5], [0, 0.5]];
  const sides = 18;
  for (let i = 0; i + 1 < outline.length; i++) {
    const [from, to] = [outline[i]!, outline[i + 1]!];
    const flat = [to[1] - from[1], from[0] - to[0]];
    for (let s = 0; s < sides; s++) {
      for (const [turn, end] of [[0, 0], [0, 1], [1, 1], [0, 0], [1, 1], [1, 0]] as const) {
        const angle = ((s + turn) / sides) * Math.PI * 2;
        const [r, y] = end ? to : from;
        const [nr, ny] = round ? [r, y] : flat;
        out.push(Math.cos(angle) * r, y, Math.sin(angle) * r, Math.cos(angle) * nr!, ny!, Math.sin(angle) * nr!);
      }
    }
  }
  return out;
}

function normalize([x, y, z]: Vec): Vec {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** back は、見る向きの逆。 */
function axes(back: Vec): [Vec, Vec, Vec] {
  const right = normalize(cross([0, 1, 0], back));
  return [right, cross(back, right), back];
}

function lookAt(eye: Vec, target: Vec): Matrix {
  const [r, u, b] = axes(normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]));
  return new Float32Array([r[0], u[0], b[0], 0, r[1], u[1], b[1], 0, r[2], u[2], b[2], 0, -dot(r, eye), -dot(u, eye), -dot(b, eye), 1]);
}

/** 縦長の画面では、横が狭くなりすぎないように、縦を広げる。 */
const focal = (aspect: number) => 1 / Math.tan(FOV / 2) / Math.max(1, Math.min(1.5, 1 / aspect));

function perspective(aspect: number): Matrix {
  const [near, far] = [0.1, 500];
  const f = focal(aspect);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
}

/** 太陽から、focus の周りだけを見る。 */
function sunView(focus: Vec): Matrix {
  const [r, u, b] = axes(SUN);
  // 影の絵の 1 画素ずつ動かす。細かく動かすと、影の縁がちらつく。
  const step = (2 * SHADOW_RANGE) / SHADOW_SIZE;
  const snap = (axis: Vec) => Math.round(dot(axis, focus) / step) * step;
  const [s, d] = [1 / SHADOW_RANGE, 1 / 80];
  return new Float32Array([
    r[0] * s, u[0] * s, -b[0] * d, 0, r[1] * s, u[1] * s, -b[1] * d, 0, r[2] * s, u[2] * s, -b[2] * d, 0,
    -snap(r) * s, -snap(u) * s, dot(b, focus) * d, 1,
  ]);
}
