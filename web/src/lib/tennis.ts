// Tennis, browser side: a LINE-FOR-LINE TWIN of firmware/tennis.py. On the display the BOARD runs the match
// and this file only draws what it reports; the browser simulates on its own only in practice mode, which is
// labelled as such. tests/tennis-parity.test.ts replays the scenarios exported from Python.
import { layoutText } from "./text";
import { POSES, Rng, type Pt } from "./world";

export const TICK = 50;
export const SUB = 16;
export const WIN = 5;
export const UP = 1;
export const DOWN = 2;
export const LEFT = 4;
export const RIGHT = 8;

const SPEED_X = 19;
const SPEED_Y = 24;
const CPU_SPEED = 13;
const SERVE_VX = 21;
const MAX_VX = 34;
const SPEED_UP = 2;
const MAX_VY = 22;
const SIDE_X = [[1, 20], [34, 52]] as const;
const Y_MIN = 9;
const Y_MAX = 53;
const BALL_Y_MIN = 8;
const BALL_Y_MAX = 60;
const BALL_X_MAX = 62;
const COUNT_TICKS = 60;
const POINT_TICKS = 24;
const OVER_TICKS = 120;
const SHORT_OVER_TICKS = 60;

export const COURT = "#3C5A28";
export const BALL = "#FFFFFF";
export const CHALK = "#F1F2EB";
export const CPU_COLOUR = "#B59AE8";

export type Phase = "count" | "play" | "point" | "paused" | "over" | "done";
export interface View {
  p: Phase;
  t: number;
  a: [number, number, number];
  b: [number, number, number];
  o: [number, number];
  s: [number, number];
  w: number;
  y: string | null;
  c: number;
}
export type Group = [Pt[], string, number];

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const below = (rng: Rng, n: number) => (rng.next() >>> 8) % n;
const px = (v: number) => Math.floor(v / SUB);

export class Match {
  private rng: Rng;
  solo: boolean;
  t = 0;
  phase: Phase = "count";
  timer = COUNT_TICKS;
  private resumePhase: Phase = "count";
  score: [number, number] = [0, 0];
  winner = -1;
  why: string | null = null;
  held = [0, 0];
  moving = [false, false];
  pos: [number, number][] = [[6 * SUB, 28 * SUB], [47 * SUB, 28 * SUB]];
  ball: [number, number] = [31 * SUB, 34 * SUB];
  vel: [number, number] = [0, 0];
  private serveDir = -1;

  constructor(seed: number, solo: boolean) {
    this.rng = new Rng(seed);
    this.solo = solo;
  }
  setInput(side: number, mask: number) {
    if ((side === 0 || side === 1) && !(this.solo && side === 1)) this.held[side] = mask & 15;
  }
  pause(on: boolean) {
    if (on && (this.phase === "count" || this.phase === "play" || this.phase === "point")) {
      this.resumePhase = this.phase;
      this.phase = "paused";
    } else if (!on && this.phase === "paused") this.phase = this.resumePhase;
  }
  end(why: string) {
    if (this.phase === "over" || this.phase === "done") return;
    this.phase = "over";
    this.why = why;
    this.winner = -1;
    this.timer = SHORT_OVER_TICKS;
    this.moving = [false, false];
  }
  private serve() {
    this.ball = [31 * SUB, 34 * SUB];
    const up = below(this.rng, 2) ? 1 : -1;
    this.vel = [this.serveDir * SERVE_VX, up * (6 + below(this.rng, 10))];
  }
  private move(side: number, dx: number, dy: number) {
    const p = this.pos[side];
    const x = clamp(p[0] + dx, SIDE_X[side][0] * SUB, SIDE_X[side][1] * SUB);
    const y = clamp(p[1] + dy, Y_MIN * SUB, Y_MAX * SUB);
    this.moving[side] = x !== p[0] || y !== p[1];
    p[0] = x;
    p[1] = y;
  }
  private players() {
    for (let side = 0; side < 2; side++) {
      if (this.solo && side === 1) {
        const target = this.phase === "play" && this.vel[0] > 0 ? this.ball[1] - 3 * SUB : 28 * SUB;
        this.move(1, 0, clamp(target - this.pos[1][1], -CPU_SPEED, CPU_SPEED));
      } else {
        const m = this.held[side];
        const dx = (m & RIGHT ? SPEED_X : 0) - (m & LEFT ? SPEED_X : 0);
        const dy = (m & DOWN ? SPEED_Y : 0) - (m & UP ? SPEED_Y : 0);
        this.move(side, dx, dy);
      }
    }
  }
  private point(side: number) {
    this.score[side] += 1;
    this.ball = [31 * SUB, 34 * SUB];
    this.vel = [0, 0];
    if (this.score[side] >= WIN) {
      this.winner = side;
      this.why = "score";
      this.phase = "over";
      this.timer = OVER_TICKS;
      this.moving = [false, false];
    } else {
      this.phase = "point";
      this.timer = POINT_TICKS;
      this.serveDir = side === 1 ? -1 : 1;
    }
  }
  private moveBall() {
    const [x, y] = this.ball;
    let [vx, vy] = this.vel;
    let nx = x + vx;
    let ny = y + vy;
    if (ny < BALL_Y_MIN * SUB) {
      ny = BALL_Y_MIN * SUB;
      vy = -vy;
    } else if (ny > BALL_Y_MAX * SUB) {
      ny = BALL_Y_MAX * SUB;
      vy = -vy;
    }
    for (let side = 0; side < 2; side++) {
      let face: number;
      let crossed: boolean;
      if (side === 0) {
        face = this.pos[0][0] + 11 * SUB;
        crossed = vx < 0 && x >= face && face >= nx;
      } else {
        face = this.pos[1][0] - 4 * SUB;
        crossed = vx > 0 && x <= face && face <= nx;
      }
      if (crossed) {
        const diff = ny + SUB - (this.pos[side][1] + 4 * SUB);
        if (-7 * SUB <= diff && diff <= 7 * SUB) {
          nx = face;
          const speed = Math.min(MAX_VX, Math.abs(vx) + SPEED_UP);
          vx = side === 0 ? speed : -speed;
          vy = clamp(Math.floor((diff * MAX_VY) / (7 * SUB)), -MAX_VY, MAX_VY);
        }
      }
    }
    this.ball = [nx, ny];
    this.vel = [vx, vy];
    if (nx < 0) this.point(1);
    else if (nx > BALL_X_MAX * SUB) this.point(0);
  }
  step() {
    this.t += 1;
    if (this.phase === "done" || this.phase === "paused") return;
    if (this.phase === "over") {
      this.timer -= 1;
      if (this.timer <= 0) this.phase = "done";
      return;
    }
    this.players();
    if (this.phase === "count" || this.phase === "point") {
      this.timer -= 1;
      if (this.timer <= 0) {
        this.phase = "play";
        this.serve();
      }
    } else this.moveBall();
  }
  view(): View {
    const [a, b] = this.pos;
    return {
      p: this.phase,
      t: this.t,
      a: [px(a[0]), px(a[1]), this.moving[0] ? 1 : 0],
      b: [px(b[0]), px(b[1]), this.moving[1] ? 1 : 0],
      o: [px(this.ball[0]), px(this.ball[1])],
      s: [this.score[0], this.score[1]],
      w: this.winner,
      y: this.why,
      c: this.phase === "count" ? Math.floor((this.timer * TICK + 999) / 1000) : 0,
    };
  }
}

// ---- drawing ------------------------------------------------------------------------------------------------
export function mallow(pose: string, ox: number, oy: number): Pt[] {
  const rows = POSES[pose];
  const out: Pt[] = [];
  for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) if ((rows[y] >> (8 - x)) & 1) out.push([ox + x, oy + y]);
  return out;
}
export function text(message: string, size: number, cx: number, top: number): Pt[] {
  const r = layoutText(message, size, 64, 64);
  if (!r.ok) return [];
  const x0 = Math.min(...r.pixels.map((p) => p[0]));
  const y0 = Math.min(...r.pixels.map((p) => p[1]));
  const w = Math.max(...r.pixels.map((p) => p[0])) - x0 + 1;
  return r.pixels.map(([x, y]) => [x - x0 + cx - Math.floor(w / 2), y - y0 + top] as Pt);
}
const racket = (x: number, v: readonly number[]): Pt[] => Array.from({ length: 11 }, (_, i) => [x, v[1] + i - 1] as Pt);
function pose(view: View, moving: number): string {
  // always the same open-eyed face (the walk frames only move the feet): no blinking or other expressions in a game
  if (moving) return Math.floor(view.t / 3) % 2 ? "walk_a" : "walk_b";
  return "idle";
}

export function groups(view: View, colours: readonly [string, string]): Group[] {
  const { a, b, o, s, p } = view;
  const out: Group[] = [];
  const score = [...text(String(s[0]), 1, 22, 1), ...text(String(s[1]), 1, 42, 1)];
  if (p === "over" || p === "done") {
    if (view.t % 20 < 14) out.push([text("GAME OVER", 1, 32, 18), CHALK, 0]);
    if (view.w >= 0) out.push([mallow("idle", 28, 34 - 2 * (Math.floor(view.t / 5) % 2)), colours[view.w], 0]); // the winner hops
    out.push([score, CHALK, 0]);
    return out;
  }
  const court: Pt[] = [];
  for (let x = 1; x < 63; x += 3) court.push([x, 7], [x, 62]);
  for (let y = 10; y < 61; y += 5) court.push([31, y], [31, y + 1]);
  out.push([court, COURT, 1]);
  out.push([score, CHALK, 0]);
  [a, b].forEach((v, side) => {
    out.push([mallow(pose(view, v[2]), v[0], v[1]), colours[side], 0]);
    out.push([racket(side === 0 ? v[0] + 10 : v[0] - 2, v), colours[side], 0]);
  });
  if (p === "count") out.push([text(String(view.c), 2, 32, 27), CHALK, 0]);
  else if (p === "paused") out.push([text("PAUSE", 1, 32, 29), CHALK, 0]);
  else {
    const [x, y] = o;
    out.push([[[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]], BALL, 0]);
  }
  return out;
}

/** 64 x 64 RGB of draw groups, for the on-screen view (full colour; the panels apply their own brightness cap). */
export function paint(list: readonly Group[]): Uint8Array {
  const buf = new Uint8Array(64 * 64 * 3);
  for (const [pts, colour] of list) {
    const c = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16));
    for (const [x, y] of pts) {
      if (x < 0 || x > 63 || y < 0 || y > 63) continue;
      buf.set(c, (y * 64 + x) * 3);
    }
  }
  return buf;
}
export const renderView = (view: View, colours: readonly [string, string]): Uint8Array => paint(groups(view, colours));
