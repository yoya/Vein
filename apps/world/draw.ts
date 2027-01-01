// 箱・球・筒・円錐を並べるだけの、小さな 3D の描画。WebGL2 を直接使う。影は、太陽から見た奥行きの絵を先に描いて付ける。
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
const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec3 place, facing, lit;
in vec4 paint;
uniform vec3 eye, sky, light;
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
void main() {
  vec3 n = normalize(facing);
  float sun = max(dot(n, light), 0.0);
  if (sun > 0.0 && all(greaterThan(lit, vec3(0.0))) && all(lessThan(lit, vec3(1.0)))) {
    float bias = 0.0008 + 0.002 * (1.0 - sun);
    sun *= open(lit.xy, lit.z - bias);
  }
  vec3 ambient = mix(vec3(0.46, 0.48, 0.46), vec3(0.56, 0.60, 0.64), n.y * 0.5 + 0.5);
  vec3 color = paint.rgb * mix(ambient + sun * vec3(0.52, 0.47, 0.38), vec3(1.15), paint.a);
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
  #main!: WebGLProgram;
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
    gl.clearColor(...this.sky, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.#main);
    this.#matrix(this.#main, "view", this.#view);
    this.#matrix(this.#main, "sun", sun);
    for (const [name, value] of [["eye", eye], ["sky", this.sky], ["light", SUN]] as const) {
      gl.uniform3fv(gl.getUniformLocation(this.#main, name), value as Vec & Float32List);
    }
    this.#drawAll();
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

  #drawAll(): void {
    for (const { shape, array, count } of [...this.#still, ...this.#moving]) {
      if (count === 0) continue;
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

function perspective(aspect: number): Matrix {
  const [near, far] = [0.1, 500];
  // 縦長の画面では、横が狭くなりすぎないように、縦を広げる。
  const f = 1 / Math.tan(FOV / 2) / Math.max(1, Math.min(1.5, 1 / aspect));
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
