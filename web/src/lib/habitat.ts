// Text-aware layout of the sheep on the square canvas. The Python twin is firmware/habitat.py: same
// algorithm, integer maths only; tests/golden keeps the two identical so the browser preview shows what
// the display will do. See the header of firmware/habitat.py for the design.
import limits from "../generated/limits.json";

export type Off = readonly [number, number];
export type Rect = readonly [number, number, number, number];
export type Mode = "stacked" | "single";
export type Pt = readonly [number, number];

export const MIDLINE: number = limits.layout.midline_x;
export const PAD: number = limits.layout.text_padding;
export const HOP: number = limits.layout.hop_px;
export const REDRAW_MS: number = limits.layout.redraw_ms;
export const DUR_MIN: number = limits.layout.transition_ms.min;
export const DUR_MAX: number = limits.layout.transition_ms.max;
export const DUR_PER_PX: number = limits.layout.transition_ms.per_pixel;
export const CANVAS_W = 64;
export const CANVAS_H: Record<Mode, number> = { stacked: 64, single: 32 };
export const HOME: Record<Mode, readonly [Off, Off]> = {
  stacked: [limits.layout.home.a as unknown as Off, limits.layout.home.b as unknown as Off],
  single: [[0, 0], [0, 0]],
};
const ZERO: Off = [0, 0];
const fdiv = (a: number, b: number) => Math.floor(a / b);

export function components(points: readonly Pt[]): Pt[][] {
  const key = (x: number, y: number) => y * 256 + (x + 128);
  const left = new Map<number, Pt>();
  for (const p of points) left.set(key(p[0], p[1]), p);
  const out: Pt[][] = [];
  for (const [k0, seed] of [...left]) {
    if (!left.has(k0)) continue;
    left.delete(k0);
    const comp: Pt[] = [seed];
    const stack: Pt[] = [seed];
    while (stack.length) {
      const [x, y] = stack.pop()!;
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) {
          const k = key(x + dx, y + dy);
          const q = left.get(k);
          if (q) {
            left.delete(k);
            comp.push(q);
            stack.push(q);
          }
        }
    }
    out.push(comp);
  }
  return out;
}

/** Effects follow the sheep they sit with; a connected shape spanning the midline is shared. */
export function splitEffects(points: readonly Pt[]): { a: Pt[]; b: Pt[]; s: Pt[] } {
  const a: Pt[] = [];
  const b: Pt[] = [];
  const s: Pt[] = [];
  for (const comp of components(points)) {
    let lo = 1e9;
    let hi = -1e9;
    for (const p of comp) {
      lo = Math.min(lo, p[0]);
      hi = Math.max(hi, p[0]);
    }
    if (lo < MIDLINE && MIDLINE <= hi) s.push(...comp);
    else if (hi < MIDLINE) a.push(...comp);
    else b.push(...comp);
  }
  return { a, b, s };
}

export const midOffset = (a: Off, b: Off): Off => [fdiv(a[0] + b[0], 2), fdiv(a[1] + b[1], 2)];

export function textBox(pixels: readonly Pt[], canvasH: number, pad = PAD): Rect | null {
  if (!pixels.length) return null;
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const [x, y] of pixels) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return [Math.max(0, x0 - pad), Math.max(0, y0 - pad), Math.min(CANVAS_W - 1, x1 + pad), Math.min(canvasH - 1, y1 + pad)];
}

const shift = (r: Rect, o: Off): Rect => [r[0] + o[0], r[1] + o[1], r[2] + o[0], r[3] + o[1]];
const overlaps = (r: Rect, b: Rect) => r[0] <= b[2] && b[0] <= r[2] && r[1] <= b[3] && b[1] <= r[3];

export type Targets = { a: Off; b: Off; s: Off };

export function solve(mode: Mode, box: Rect | null, envA: Rect | null, envB: Rect | null, envS: Rect | null): Targets {
  const [homeA, homeB] = HOME[mode];
  let a: Off = homeA;
  let b: Off = homeB;
  let s: Off = ZERO;
  if (box === null || mode !== "stacked") return { a, b, s };
  const h = CANVAS_H[mode];
  if (envA) {
    const ra = shift(envA, homeA);
    if (overlaps(ra, box)) a = [homeA[0], homeA[1] - Math.min(ra[3] - box[1] + 1, ra[1])];
  }
  if (envB) {
    const rb = shift(envB, homeB);
    if (overlaps(rb, box)) b = [homeB[0], homeB[1] + Math.min(box[3] - rb[1] + 1, h - 1 - rb[3])];
  }
  if (envS) {
    const rs = shift(envS, midOffset(a, b));
    if (overlaps(rs, box)) {
      const up = rs[3] - box[1] + 1;
      const down = box[3] - rs[1] + 1;
      const upOk = up <= rs[1];
      const downOk = down <= h - 1 - rs[3];
      if (upOk && (!downOk || up <= down)) s = [0, -up];
      else if (downOk) s = [0, down];
    }
  }
  return { a, b, s };
}

const lerp = (a: number, b: number, e: number) => a + fdiv((b - a) * e + 500, 1000);
const sign = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);
export const ease = (p: number) => fdiv(p * (2000 - p), 1000);

export type LayoutState = "normal" | "making_room" | "text_visible" | "returning";
export interface Frame3 { a: Off; b: Off; s: Off }

export class LayoutController {
  mode: Mode;
  src: Frame3;
  dst: Frame3;
  t0 = 0;
  dur = 1;
  state: LayoutState = "normal";
  wantText = false;
  moving = false;

  constructor(mode: Mode) {
    this.mode = mode;
    const [a, b] = HOME[mode];
    this.src = { a, b, s: ZERO };
    this.dst = this.src;
  }

  private raw(now: number): { cur: Frame3; p: number } {
    if (!this.moving) return { cur: this.dst, p: 1000 };
    let p = fdiv((now - this.t0) * 1000, this.dur);
    if (p >= 1000) return { cur: this.dst, p: 1000 };
    if (p < 0) p = 0;
    const e = ease(p);
    const mix = (s: Off, d: Off): Off => [lerp(s[0], d[0], e), lerp(s[1], d[1], e)];
    return { cur: { a: mix(this.src.a, this.dst.a), b: mix(this.src.b, this.dst.b), s: mix(this.src.s, this.dst.s) }, p };
  }

  /** Offsets at `now`, including the hop and the one pixel of anticipation while moving. */
  offsets(now: number): Frame3 {
    const { cur, p } = this.raw(now);
    if (!this.moving || p >= 1000) return cur;
    const adj = (c: Off, s: Off, d: Off): Off => {
      let y = c[1];
      const dy = d[1] - s[1];
      if (dy !== 0 || d[0] !== s[0]) {
        y -= fdiv(HOP * 4 * p * (1000 - p), 1000000);
        if (p < 150) y -= sign(dy);
      }
      return [c[0], y];
    };
    return { a: adj(cur.a, this.src.a, this.dst.a), b: adj(cur.b, this.src.b, this.dst.b), s: cur.s };
  }

  textVisible() {
    return this.wantText && this.state === "text_visible";
  }

  settle(now: number) {
    if (this.moving && fdiv((now - this.t0) * 1000, this.dur) >= 1000) {
      this.moving = false;
      this.src = this.dst;
      this.state = this.wantText ? "text_visible" : "normal";
      return true;
    }
    return false;
  }

  setScene(now: number, box: Rect | null, envA: Rect | null, envB: Rect | null, envS: Rect | null) {
    this.settle(now);
    const cur = this.raw(now).cur;
    const dst = solve(this.mode, box, envA, envB, envS);
    const hadText = this.wantText;
    this.wantText = box !== null;
    this.src = cur;
    this.dst = dst;
    const same = (x: Off, y: Off) => x[0] === y[0] && x[1] === y[1];
    if (same(dst.a, cur.a) && same(dst.b, cur.b) && same(dst.s, cur.s)) {
      this.moving = false;
      this.state = this.wantText ? "text_visible" : "normal";
      return;
    }
    let delta = 0;
    for (const k of ["a", "b", "s"] as const) delta = Math.max(delta, Math.abs(dst[k][0] - cur[k][0]), Math.abs(dst[k][1] - cur[k][1]));
    this.dur = Math.max(DUR_MIN, Math.min(DUR_MAX, DUR_MIN + DUR_PER_PX * delta));
    this.t0 = now;
    this.moving = true;
    const sheepMove = !same(dst.a, cur.a) || !same(dst.b, cur.b);
    if (!this.wantText) this.state = "returning";
    else if (sheepMove || !hadText) this.state = "making_room";
    else this.state = "text_visible";
  }

  step(now: number): { a: Off; b: Off; s: Off; textVisible: boolean } {
    this.settle(now);
    const o = this.offsets(now);
    return { a: o.a, b: o.b, s: o.s, textVisible: this.textVisible() };
  }
}
