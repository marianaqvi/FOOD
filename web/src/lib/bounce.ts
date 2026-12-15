// Line-for-line twin of firmware/bounce.py (the board runs the game; this draws what it reports).
import { BALL, CHALK, COURT, DOWN, LEFT, RIGHT, UP, mallow, text, type Group, type View } from "./tennis";
import { Rng } from "./world";
import { layoutText } from "./text";
import font from "../generated/font.json";

export { DOWN, LEFT, RIGHT, UP };
export const TICK = 50;
export const SUB = 64;
const [X_MIN, X_MAX] = [1, 54];
export const MALLOW_Y = 53;
const SPEED = 96;
const [BALL_X_MIN, BALL_X_MAX] = [1, 61];
const CEIL_Y = 8;
const FACE = (MALLOW_Y - 2) * SUB;
const HEIGHT = 40 * SUB;
const [G_START, G_MAX] = [8, 24];
const MAX_VX = 80;
const REACH = 6 * SUB;
const MAX_SCORE = 999;
const COUNT_TICKS = 60;
const OVER_TICKS = 120;
const SHORT_OVER_TICKS = 60;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const div = (a: number, b: number) => Math.floor(a / b);

export function isqrt(n: number): number {
  let x = n;
  let y = div(x + 1, 2);
  while (y < x) {
    x = y;
    y = div(x + div(n, x), 2);
  }
  return x;
}

export function fitName(name: string): string {
  let s = [...String(name).toUpperCase()].filter((c) => c in (font.glyphs as Record<string, string[]>)).join("").trim();
  while (s) {
    if (layoutText(s, 1, 64, 64).ok) return s;
    s = s.slice(0, -1).trim();
  }
  return "";
}

export interface BounceView extends Omit<View, "b"> {
  n: string;
}

export class Bounce {
  private rng: Rng;
  private name: string;
  private t = 0;
  private phase: View["p"] = "count";
  private timer = COUNT_TICKS;
  private resumePhase: View["p"] = "count";
  private score = 0;
  private why: string | null = null;
  private held = 0;
  private moving = false;
  private x = 27 * SUB;
  private ball: [number, number] = [31 * SUB, 14 * SUB];
  private vel: [number, number] = [0, 0];
  private g = G_START;

  constructor(seed: number, name: string) {
    this.rng = new Rng(seed);
    this.name = fitName(name);
  }

  setInput(side: number, mask: number) {
    if (side === 0) this.held = mask & 15;
  }

  pause(on: boolean) {
    if (on && (this.phase === "count" || this.phase === "play")) {
      this.resumePhase = this.phase;
      this.phase = "paused";
    } else if (!on && this.phase === "paused") this.phase = this.resumePhase;
  }

  end(why: string) {
    if (this.phase === "over" || this.phase === "done") return;
    this.phase = "over";
    this.why = why;
    this.timer = SHORT_OVER_TICKS;
    this.moving = false;
  }

  private moveBall() {
    const [x, y] = this.ball;
    let [vx, vy] = this.vel;
    vy += this.g;
    let nx = x + vx;
    let ny = y + vy;
    if (nx < BALL_X_MIN * SUB) {
      nx = BALL_X_MIN * SUB;
      vx = -vx;
    } else if (nx > BALL_X_MAX * SUB) {
      nx = BALL_X_MAX * SUB;
      vx = -vx;
    }
    if (ny < CEIL_Y * SUB) {
      ny = CEIL_Y * SUB;
      vy = -vy;
    }
    if (vy > 0 && y <= FACE && FACE <= ny) {
      const diff = nx + SUB - (this.x + div(9 * SUB, 2));
      if (-REACH <= diff && diff <= REACH) {
        ny = FACE;
        this.score = Math.min(MAX_SCORE, this.score + 1);
        this.g = Math.min(G_MAX, G_START + div(this.score, 2));
        vy = -isqrt(2 * this.g * HEIGHT);
        vx = clamp(div(diff * MAX_VX, REACH) + this.rng.below(21) - 10, -MAX_VX, MAX_VX);
      }
    }
    this.ball = [nx, ny];
    this.vel = [vx, vy];
    if (ny > 62 * SUB) {
      this.phase = "over";
      this.why = "miss";
      this.timer = OVER_TICKS;
      this.moving = false;
    }
  }

  step() {
    this.t += 1;
    if (this.phase === "done" || this.phase === "paused") return;
    if (this.phase === "over") {
      this.timer -= 1;
      if (this.timer <= 0) this.phase = "done";
      return;
    }
    const m = this.held;
    const dx = (m & RIGHT ? SPEED : 0) - (m & LEFT ? SPEED : 0);
    const x = clamp(this.x + dx, X_MIN * SUB, X_MAX * SUB);
    this.moving = x !== this.x;
    this.x = x;
    if (this.phase === "count") {
      this.timer -= 1;
      if (this.timer <= 0) {
        this.phase = "play";
        this.vel = [this.rng.below(41) - 20, 0];
      }
    } else this.moveBall();
  }

  view(): BounceView {
    return {
      p: this.phase,
      t: this.t,
      a: [div(this.x, SUB), MALLOW_Y, this.moving ? 1 : 0],
      o: [div(this.ball[0], SUB), div(this.ball[1], SUB)],
      s: [this.score, 0],
      w: -1,
      y: this.why,
      c: this.phase === "count" ? div(this.timer * TICK + 999, 1000) : 0,
      n: this.name,
    };
  }
}

export function groups(view: BounceView, colours: readonly [string, string]): Group[] {
  const p = view.p;
  const [x, y, moving] = view.a;
  const floor: [number, number][] = [];
  for (let fx = 1; fx < 63; fx += 3) floor.push([fx, 63]);
  const out: Group[] = [
    [floor, COURT, 1],
    [text(String(view.s[0]), 1, 32, 1), CHALK, 0],
  ];
  const pose = moving ? (div(view.t, 3) % 2 ? "walk_a" : "walk_b") : "idle";
  out.push([mallow(pose, x, y), colours[0], 0]);
  if (p === "count") {
    if (view.n) out.push([text(view.n, 1, 32, 18), colours[0], 0]);
    out.push([text(String(view.c), 2, 32, 27), CHALK, 0]);
  } else if (p === "over" || p === "done") {
    if (view.t % 20 < 14) out.push([text("GAME OVER", 1, 32, 27), CHALK, 0]);
  } else if (p === "paused") out.push([text("PAUSE", 1, 32, 29), CHALK, 0]);
  else {
    const [bx, by] = view.o;
    out.push([[[bx, by], [bx + 1, by], [bx, by + 1], [bx + 1, by + 1]], BALL, 0]);
  }
  return out;
}
