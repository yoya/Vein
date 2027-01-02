// 歩く・見回す操作。キーボード、マウス、指の棒に対応する。

/** 画面の上の円。CSS の画素。 */
export interface Circle {
  x: number;
  y: number;
  radius: number;
}

/** 歩く・見回す以外の操作と、歩くのに要る画面の様子。 */
export interface Actions {
  /** 自分のキャラの周り。指でここからなぞると歩く。画面に出ていなければ undefined。 */
  around(): Circle | undefined;
  jump(): void;
  /** open を省くと、開いていれば閉じ、閉じていれば開く。 */
  toggleMap(open?: boolean): void;
  /** 文字を打ち始める。 */
  type(): void;
}

/** 歩く向き。カメラから見た、右と手前が正。 */
export interface Step {
  right: number;
  back: number;
  running: boolean;
}

const KEYS = ["KeyW", "KeyS", "KeyA", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight"];
/** 矢印キーで見回す速さ。1 秒あたりのラジアン。 */
const TURN = 2;
/** 指の棒が動く半径。CSS の画素。 */
const STICK = 50;

export class Controls {
  /** カメラの向きと、自分からの距離。 */
  readonly look: { yaw: number; pitch: number; far: number };
  readonly #scene: HTMLCanvasElement;
  readonly #pad: HTMLElement;
  readonly #actions: Actions;
  readonly #keys = new Set<string>();
  /** 画面の棒の傾き。右と手前が正。 */
  readonly #stick = { x: 0, y: 0 };
  /** 触れている指かマウスの、始めの場所と今の場所。 */
  readonly #pointers = new Map<number, { walks: boolean; x0: number; y0: number; x: number; y: number }>();

  /** pad は、指で触れた所に出す棒。 */
  constructor(scene: HTMLCanvasElement, pad: HTMLElement, yaw: number, actions: Actions) {
    this.#scene = scene;
    this.#pad = pad;
    this.#actions = actions;
    this.look = { yaw, pitch: 0.35, far: 7 };
    addEventListener("keydown", (event) => this.#press(event));
    addEventListener("keyup", ({ code }) => this.#keys.delete(code));
    addEventListener("blur", () => this.#keys.clear());
    scene.onblur = () => this.#keys.clear();
    scene.onpointerdown = (event) => this.#touch(event);
    scene.onpointermove = (event) => this.#drag(event);
    scene.onpointerup = scene.onpointercancel = ({ pointerId }) => this.#release(pointerId);
    scene.addEventListener("wheel", (event) => {
      event.preventDefault();
      this.look.far = Math.min(16, Math.max(2.5, this.look.far * Math.exp(event.deltaY * 0.001)));
    }, { passive: false });
  }

  /** 1 コマ分、見回して、歩く向きを返す。矢印キーは、Option（Alt）を押している間は見回すのに使う。 */
  step(seconds: number): Step {
    const [x, y] = [this.#held("ArrowLeft", "ArrowRight"), this.#held("ArrowUp", "ArrowDown")];
    const looking = this.#keys.has("AltLeft") || this.#keys.has("AltRight");
    if (looking) this.#turn(x * TURN * seconds, -y * TURN * 0.6 * seconds); // 押した向きへ、カメラが動く。
    return {
      right: Math.sign(this.#held("KeyA", "KeyD") + (looking ? 0 : x)) + this.#stick.x,
      back: Math.sign(this.#held("KeyW", "KeyS") + (looking ? 0 : y)) + this.#stick.y,
      running: this.#keys.has("ShiftLeft") || this.#keys.has("ShiftRight"),
    };
  }

  /** 2 つのキーの、どちらを押しているか。-1〜1。 */
  #held(minus: string, plus: string): number {
    return Number(this.#keys.has(plus)) - Number(this.#keys.has(minus));
  }

  /** 見上げすぎ、見下ろしすぎを防ぐ。 */
  #turn(yaw: number, pitch: number): void {
    this.look.yaw += yaw;
    this.look.pitch = Math.min(1.3, Math.max(-0.25, this.look.pitch + pitch));
  }

  #press(event: KeyboardEvent): void {
    const { target, code, ctrlKey, metaKey, altKey } = event;
    const typing = target instanceof HTMLInputElement && target.type !== "range";
    if (code === "Escape") {
      if (typing) this.#scene.focus();
      else this.#actions.toggleMap(false);
    }
    // ボタンや入力欄を使っている間は、歩かない。
    const looks = code.startsWith("Arrow") || code.startsWith("Alt"); // ほかの Option（Alt）+ キーは、ブラウザに任せる。
    if (ctrlKey || metaKey || (altKey && !looks) || (target !== this.#scene && target !== document.body)) return;
    if (KEYS.includes(code)) this.#keys.add(code);
    else if (code === "Space") this.#actions.jump();
    else if (code === "KeyM") this.#actions.toggleMap();
    else if (code === "Enter") this.#actions.type();
    else return;
    event.preventDefault();
  }

  #touch({ pointerId, pointerType, offsetX: x, offsetY: y }: PointerEvent): void {
    this.#scene.focus();
    this.#scene.setPointerCapture(pointerId);
    // 指なら、キャラの周りからなぞると歩き、ほかは見回す。歩き始めたら、離すまで、どこまでなぞっても歩く。
    const around = pointerType === "touch" ? this.#actions.around() : undefined;
    const walks = !!around && Math.hypot(x - around.x, y - around.y) <= around.radius && ![...this.#pointers.values()].some((p) => p.walks);
    this.#pointers.set(pointerId, { walks, x0: x, y0: y, x, y });
    if (!walks) return;
    this.#pad.hidden = false;
    this.#pad.style.cssText = `left: ${x}px; top: ${y}px; --x: 0px; --y: 0px`;
  }

  #drag({ pointerId, offsetX: x, offsetY: y }: PointerEvent): void {
    const pointer = this.#pointers.get(pointerId);
    if (!pointer) return;
    if (pointer.walks) {
      const [dx, dy] = [x - pointer.x0, y - pointer.y0];
      const scale = 1 / Math.max(STICK, Math.hypot(dx, dy));
      Object.assign(this.#stick, { x: dx * scale, y: dy * scale });
      this.#pad.style.setProperty("--x", `${this.#stick.x * STICK}px`);
      this.#pad.style.setProperty("--y", `${this.#stick.y * STICK}px`);
    } else this.#turn((pointer.x - x) * 0.006, (y - pointer.y) * 0.005);
    Object.assign(pointer, { x, y });
  }

  #release(pointerId: number): void {
    if (this.#pointers.get(pointerId)?.walks) {
      Object.assign(this.#stick, { x: 0, y: 0 });
      this.#pad.hidden = true;
    }
    this.#pointers.delete(pointerId);
  }
}
