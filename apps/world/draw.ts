// 箱・球・筒・円錐を並べるだけの、小さな 3D の描画。WebGL2 を直接使う。影は、太陽から見た奥行きの絵を先に描いて付ける。
// 見た目は古い漫画風。影を網点にし、少し太らせた裏側を墨で塗って輪郭線にする。背景には、手で塗ったようなむらを付ける。
// 座標は、x が右、y が上、z が手前。長さの単位はメートル。

import { SHADOW_SIZE, SUN, axes, focal, lookAt, multiply, normalize, perspective, place, sunView } from "./matrix.ts";
import type { Basis, Matrix, Vec } from "./matrix.ts";
import {
  BLOOM_FRAGMENT, BLOOM_VERTEX, FRAGMENT, OUTLINE_FRAGMENT, OUTLINE_VERTEX, SHADOW_FRAGMENT, SIGN_FRAGMENT, SIGN_VERTEX, SKY_FRAGMENT, SKY_VERTEX,
  VERTEX,
} from "./shaders.ts";
import type { Daylight } from "./daylight.ts";
import { drawIcon, drawLetters } from "./sign.ts";

export type Shape = "box" | "ball" | "tube" | "cone";

const SHAPES: Shape[] = ["box", "ball", "tube", "cone"];
/** 1 個分の数。行列 16、色 3、自分で光る強さ 1。 */
const STRIDE = 20;
/** 紙の色。全体に掛かる。 */
const PAPER: Vec = [1, 0.965, 0.87];
/** 網点の間隔。CSS の画素。 */
const DOT = 4.5;
/** 暗いときに、周りを照らす灯りの数。近い順に選ぶ。shaders.ts の LAMPS と同じ。 */
const LAMPS = 8;
/** 半透明なものの濃さ。 */
const GLASS = 0.5;
/** 人の持つ灯りが届く距離。暗い所でも、人と足元が見えるようにする。 */
const CARRIED = 5;

/** 描くものの集まり。どの形も、幅・高さ・奥行きが 1 で、中心が原点。 */
export class Parts {
  readonly data = new Map(SHAPES.map((shape) => [shape, { numbers: new Float32Array(STRIDE * 64), count: 0 }]));
  /** 看板に貼る、文字か、人のアイコン。動くものとして渡した分だけを描く。matrix は、幅と高さが 1 の四角の置き方。 */
  readonly signs: { picture: string | Blob; matrix: Matrix }[] = [];

  clear(): void {
    for (const list of this.data.values()) list.count = 0;
    this.signs.length = 0;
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

interface Buffers {
  shape: Shape;
  array: WebGLVertexArrayObject;
  numbers: WebGLBuffer;
  count: number;
}

export class Painter {
  readonly #canvas: HTMLCanvasElement;
  readonly #gl: WebGL2RenderingContext;
  #main!: Program;
  #outline!: Program;
  #backdrop!: Program;
  #bloom!: Program;
  #sign!: Program;
  /** 今出ている看板の絵。 */
  #letters = new Map<string | Blob, WebGLTexture>();
  #empty!: WebGLVertexArrayObject;
  #shadow!: Program;
  #target!: WebGLFramebuffer;
  #still: Buffers[] = [];
  #moving: Buffers[] = [];
  #glass: Buffers[] = [];
  #fixed = new Parts();
  /** 動かない灯り。場所と、届く距離。 */
  #lamps: number[][] = [];
  #lengths = new Map<Shape, number>();
  #view: Matrix = place([0, 0, 0]);

  /** WebGL2 を使えなければ例外。 */
  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { antialias: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 を使えない");
    this.#canvas = canvas;
    this.#gl = gl;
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
    this.#lamps = [...parts.data.values()].flatMap(({ numbers, count }) => Array.from({ length: count }, (_, i) => numbers.subarray(i * STRIDE, (i + 1) * STRIDE)))
      .filter((part) => part[19]! > 0.85)
      .map((part) => [part[12]!, part[13]!, part[14]!, Math.min(10, 4 + 9 * Math.hypot(part[0]!, part[1]!, part[2]!))]);
    this.#send(this.#still, parts, this.#gl.STATIC_DRAW);
  }

  /** glass は、半透明に描くもの。people は、人の立っている所。暗いときに、その周りを照らす。 */
  draw({ eye, target }: Camera, parts: Parts, glass: Parts, day: Daylight, people: Vec[]): void {
    const gl = this.#gl;
    if (gl.isContextLost()) return;
    this.#send(this.#moving, parts, gl.DYNAMIC_DRAW);
    this.#send(this.#glass, glass, gl.DYNAMIC_DRAW);
    const sun = sunView(target);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#target);
    gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    this.#shadow.use();
    this.#shadow.matrix("view", sun);
    this.#drawAll();

    const { clientWidth, clientHeight } = this.#canvas;
    const ratio = Math.min(devicePixelRatio, 2);
    const [width, height] = [Math.max(1, Math.round(clientWidth * ratio)), Math.max(1, Math.round(clientHeight * ratio))];
    if (this.#canvas.width !== width || this.#canvas.height !== height) Object.assign(this.#canvas, { width, height });
    const basis = axes(normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]));
    this.#view = multiply(perspective(width / height), lookAt(eye, basis));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    const sky: Vec = [day.sky[0] * PAPER[0], day.sky[1] * PAPER[1], day.sky[2] * PAPER[2]];
    gl.clearColor(...sky, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.#drawSky(basis, width / height, sky, day);
    this.#main.use();
    this.#main.matrix("view", this.#view);
    this.#main.matrix("sun", sun);
    this.#main.vector("eye", eye);
    this.#main.vector("sky", sky);
    gl.uniform1f(this.#main.location("cell"), DOT * ratio);
    this.#main.vector("tint", day.tint);
    gl.uniform1f(this.#main.location("dark"), day.dark);
    gl.uniform4fv(this.#main.location("lamps"), this.#nearLamps(target, people));
    this.#drawAll(this.#main.location("sketch"));
    this.#drawOutline(eye, sky);
    this.#drawSigns(eye, parts.signs);
    this.#drawBloom(eye, basis, day.dark);
    this.#drawGlass();
  }

  /** 影も輪郭線も付けない。先に奥行きだけを描き、形どうしの重なりが濃くならないようにする。 */
  #drawGlass(): void {
    const gl = this.#gl;
    if (this.#glass.every(({ count }) => count === 0)) return;
    this.#main.use();
    gl.colorMask(false, false, false, false);
    this.#drawEach(this.#glass);
    gl.colorMask(true, true, true, true);
    gl.enable(gl.BLEND);
    gl.blendColor(0, 0, 0, GLASS);
    gl.blendFuncSeparate(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA, gl.ZERO, gl.ONE);
    gl.depthFunc(gl.LEQUAL);
    this.#drawEach(this.#glass);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.BLEND);
  }

  /** 近い順の灯り。足りない分は、どこにも届かない灯りにする。 */
  #nearLamps([x, y, z]: Vec, people: Vec[]): Float32Array {
    const away = (lamp: number[]) => Math.hypot(lamp[0]! - x, lamp[1]! - y, lamp[2]! - z);
    const all = [...this.#lamps, ...people.map(([px, py, pz]) => [px, py + 1, pz, CARRIED])].sort((a, b) => away(a) - away(b));
    return new Float32Array(Array.from({ length: LAMPS }, (_, i) => all[i] ?? [0, -1000, 0, 1]).flat());
  }

  #drawOutline(eye: Vec, sky: Vec): void {
    this.#outline.use();
    this.#outline.matrix("view", this.#view);
    this.#outline.vector("eye", eye);
    this.#outline.vector("sky", sky);
    this.#drawAll();
  }

  #drawSigns(eye: Vec, signs: Parts["signs"]): void {
    const gl = this.#gl;
    for (const [picture, texture] of this.#letters) {
      if (signs.some((sign) => sign.picture === picture)) continue;
      gl.deleteTexture(texture);
      this.#letters.delete(picture);
    }
    if (signs.length === 0) return;
    this.#sign.use();
    this.#sign.matrix("view", this.#view);
    this.#sign.vector("eye", eye);
    gl.uniform1i(this.#sign.location("letters"), 1);
    gl.activeTexture(gl.TEXTURE1); // 0 番は、影の絵がいつも使う。
    gl.bindVertexArray(this.#empty);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const { picture, matrix } of signs) {
      if (this.#letters.has(picture)) gl.bindTexture(gl.TEXTURE_2D, this.#letters.get(picture)!);
      else {
        const canvas = typeof picture === "string" ? drawLetters(picture) : drawIcon(picture);
        if (!canvas) continue;
        this.#letters.set(picture, this.#openPicture(canvas));
      }
      this.#sign.matrix("model", matrix);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** 看板の絵を送る。遠くでもちらつかないように、縮めた絵も作る。 */
  #openPicture(canvas: HTMLCanvasElement): WebGLTexture {
    const gl = this.#gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  #drawBloom(eye: Vec, [right, up]: Basis, dark: number): void {
    const gl = this.#gl;
    this.#bloom.use();
    this.#bloom.matrix("view", this.#view);
    this.#bloom.vector("eye", eye);
    this.#bloom.vector("right", right);
    this.#bloom.vector("up", up);
    gl.uniform1f(this.#bloom.location("dark"), dark);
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

  #drawSky([right, up, back]: Basis, aspect: number, sky: Vec, { tint, night, weather }: Daylight): void {
    const gl = this.#gl;
    this.#backdrop.use();
    this.#backdrop.vector("right", right);
    this.#backdrop.vector("up", up);
    this.#backdrop.vector("back", back);
    this.#backdrop.vector("sky", sky);
    this.#backdrop.vector("tint", tint);
    gl.uniform1f(this.#backdrop.location("night"), night);
    gl.uniform1f(this.#backdrop.location("weather"), weather);
    const f = focal(aspect);
    gl.uniform2f(this.#backdrop.location("wide"), aspect / f, 1 / f);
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
    this.#sign = link(gl, SIGN_VERTEX, SIGN_FRAGMENT);
    this.#letters.clear();
    for (const program of [this.#main, this.#backdrop]) {
      program.use();
      program.vector("light", SUN);
      program.vector("paper", PAPER);
    }
    this.#openShadow();
    gl.enable(gl.DEPTH_TEST);
    const meshes = new Map(SHAPES.map((shape) => {
      const numbers = new Float32Array(mesh(shape));
      this.#lengths.set(shape, numbers.length / 6);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, numbers, gl.STATIC_DRAW);
      return [shape, buffer];
    }));
    this.#still = this.#openBuffers(meshes);
    this.#moving = this.#openBuffers(meshes);
    this.#glass = this.#openBuffers(meshes);
  }

  /** 太陽から見た奥行きを写す先。 */
  #openShadow(): void {
    const gl = this.#gl;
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
  }

  /** 形ごとに、並べるものを入れる所。 */
  #openBuffers(meshes: Map<Shape, WebGLBuffer>): Buffers[] {
    const gl = this.#gl;
    return SHAPES.map((shape): Buffers => {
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
  }

  #send(buffers: Buffers[], parts: Parts, usage: number): void {
    const gl = this.#gl;
    for (const buffer of buffers) {
      const { numbers, count } = parts.data.get(buffer.shape)!;
      buffer.count = count;
      if (count === 0) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer.numbers);
      gl.bufferData(gl.ARRAY_BUFFER, numbers.subarray(0, count * STRIDE), usage);
    }
  }

  /** sketch は、塗りむらを付けるかを渡す所。動くもの（人など）には付けない。 */
  #drawAll(sketch: WebGLUniformLocation | null = null): void {
    const gl = this.#gl;
    for (const buffers of [this.#still, this.#moving]) {
      if (sketch) gl.uniform1f(sketch, buffers === this.#still ? 1 : 0);
      this.#drawEach(buffers);
    }
  }

  #drawEach(buffers: Buffers[]): void {
    const gl = this.#gl;
    for (const { shape, array, count } of buffers) {
      if (count === 0) continue;
      gl.bindVertexArray(array);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, this.#lengths.get(shape)!, count);
    }
  }
}

type Program = ReturnType<typeof link>;

function link(gl: WebGL2RenderingContext, ...sources: [string, string]) {
  const program = gl.createProgram();
  sources.forEach((source, i) => {
    const shader = gl.createShader(i === 0 ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader) ?? "");
  });
  gl.linkProgram(program);
  // uniform の場所はプログラムごとに一度だけ調べる。コンテキスト復旧時は link からやり直す。
  const locations = new Map<string, WebGLUniformLocation | null>();
  function location(name: string) {
    if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name));
    return locations.get(name) ?? null;
  }
  return {
    use: () => gl.useProgram(program),
    location,
    matrix: (name: string, value: Matrix) => gl.uniformMatrix4fv(location(name), false, value),
    vector: (name: string, value: Vec) => gl.uniform3f(location(name), ...value),
  };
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
