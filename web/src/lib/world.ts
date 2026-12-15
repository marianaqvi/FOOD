// The Mallow world, browser side. A LINE-FOR-LINE TWIN of firmware/world.py: same integer arithmetic, same
// xorshift generator, same decisions in the same order, so the preview and the board follow the same logic
// from the same seed and events. tests/world-parity.test.ts replays the scenarios exported from Python
// (tests/golden/world_hashes.json) and fails on any divergence. Never "improve" one side without the other.
import limits from "../generated/limits.json";
import mallow from "../generated/mallow.json";

export type Pt = readonly [number, number];
export type Rect = readonly [number, number, number, number];

const M32 = 0xffffffff;
export const TICK = 50;
export const CANVAS = 64;
export const XMAX = 55;
export const YMIN = 5;
export const YMAX = 55;
export const BANDS: readonly (readonly [number, number])[] = [
  [5, 15],
  [45, 55],
];
export const CORR = [0, 55] as const;
const ex = mallow.text_exclusion;
export const ZONE: Rect = [ex.x_min, ex.y_min, ex.x_max, ex.y_max];
export const MAX_AGENTS = 5; // engine capacity, as firmware/world.py; the `places` setting (default 4) is the real limit
export const MAX_CLIP_MS = 20000;
export const MEET_DIST = 16;

export const THINK = 0;
export const WALK = 1;
export const CLIP = 2;
export const SLEEP = 3;
export const LINGER = 4;
export const ENTER = 5;
export const LEAVE = 6;
export const APPROACH = 7;
export const HOLD = 8;
export const STATE_NAMES = ["think", "walk", "clip", "sleep", "linger", "enter", "leave", "approach", "hold"] as const;

// ---- canonical assets -> the same compact structures firmware/mallowdata.py holds ----
type Frame = { pose: string; dur: number; dx: number; dy: number; fx: string[] };
interface Anim {
  loop: boolean;
  frames: Frame[];
  env: [number, number, number, number];
}
export const POSES: Record<string, number[]> = {};
for (const [n, rows] of Object.entries(mallow.poses as Record<string, string[]>)) POSES[n] = rows.map((r) => parseInt(r, 2));
export const EFFECTS: Record<string, { ox: number; oy: number; w: number; rows: number[] }> = {};
for (const [n, e] of Object.entries(mallow.effects as Record<string, { offset: number[]; rows: string[] }>)) {
  EFFECTS[n] = { ox: e.offset[0], oy: e.offset[1], w: e.rows[0].length, rows: e.rows.map((r) => parseInt(r, 2)) };
}
export const ANIMS: Record<string, Anim> = {};
for (const [n, a] of Object.entries(mallow.animations as Record<string, any>)) {
  const frames: Frame[] = a.frames.map((f: any) => ({ pose: f.pose, dur: f.duration_ms, dx: f.body_offset[0], dy: f.body_offset[1], fx: f.effects }));
  let x0 = 0, y0 = 0, x1 = 8, y1 = 8;
  for (const f of frames) {
    x0 = Math.min(x0, f.dx); x1 = Math.max(x1, 8 + f.dx); y0 = Math.min(y0, f.dy); y1 = Math.max(y1, 8 + f.dy);
    for (const en of f.fx) {
      const e = EFFECTS[en];
      const h = e.rows.length;
      x0 = Math.min(x0, e.ox + f.dx); x1 = Math.max(x1, e.ox + f.dx + e.w - 1);
      y0 = Math.min(y0, e.oy + f.dy); y1 = Math.max(y1, e.oy + f.dy + h - 1);
    }
  }
  ANIMS[n] = { loop: !!a.loop, frames, env: [x0, y0, x1, y1] };
}

// ---- integer helpers (identical to Python) ----
export class Rng {
  s: number;
  constructor(seed: number) {
    this.s = (seed >>> 0) || 0x9e3779b9;
  }
  next(): number {
    let x = this.s;
    x = (x ^ (x << 13)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ (x << 5)) >>> 0;
    this.s = x;
    return x;
  }
  below(n: number): number {
    return (this.next() >>> 8) % n;
  }
}
export function mix(a: number, b: number): number {
  let h = (a ^ Math.imul(b, 0x9e3779b1)) >>> 0;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  return (h ^ (h >>> 15)) >>> 0;
}
export function hashId(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) + s.charCodeAt(i)) >>> 0;
  return h;
}
const sgn = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);
export function hit(a: Rect, b: Rect): boolean {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}
const inflate = (r: Rect, n: number): Rect => [r[0] - n, r[1] - n, r[2] + n, r[3] + n];
export const bodyRect = (x: number, y: number): Rect => [x, y, x + 8, y + 8];
const inZone = (x: number, y: number) => ZONE[0] <= x && x <= ZONE[2] && ZONE[1] <= y && y <= ZONE[3];

export class Agent {
  id: string;
  rng: Rng;
  x: number;
  y: number;
  face: number;
  st = THINK;
  clip = "idle";
  fi = 0;
  ft = 0;
  cycles = 1;
  timer = 0;
  path: [number, number][] = [];
  blocked = 0;
  originY: number;
  pace: number;
  speed: number;
  clipMs = 0;
  mv = 0;
  coolSocial = 0;
  coolDance = 0;
  coolExpr = 0;
  wakeThr: number;
  night = false;
  partner: string | null = null;
  greetDue = -1;
  greetTarget: string | null = null;
  danceDue = -1;
  interaction: string | null = null;
  napNext = false;
  ghost = false;
  constructor(id: string, seed: number, x: number, y: number, face: number) {
    this.id = id;
    this.rng = new Rng(mix(seed, hashId(id)));
    this.x = x;
    this.y = y;
    this.face = face;
    this.originY = y;
    this.pace = 5 + this.rng.below(3);
    this.speed = this.pace;
    this.wakeThr = 30 + this.rng.below(50);
  }
}

export class World {
  seed: number;
  t = 0;
  agents: Agent[] = [];
  activity = 100;
  raining = false;
  rng: Rng;
  constructor(seed = 1) {
    this.seed = seed >>> 0;
    this.rng = new Rng(mix(this.seed, 0x57));
  }

  setEnv(activity: number, raining: boolean) {
    this.activity = activity < 0 ? 0 : activity > 100 ? 100 : Math.trunc(activity);
    this.raining = !!raining;
  }
  get(id: string): Agent | null {
    return this.agents.find((a) => a.id === id) ?? null;
  }
  ids(): string[] {
    return this.agents.map((a) => a.id);
  }
  add(id: string, ceremony = true): Agent {
    const have = this.get(id);
    if (have) return have;
    if (this.agents.length >= MAX_AGENTS) throw new Error(`the world holds at most ${MAX_AGENTS} Mallows`);
    const a = ceremony ? this.spawnWalkin(id) : this.place(id);
    this.agents.push(a);
    return a;
  }
  remove(id: string) {
    const a = this.get(id);
    if (!a || a.st === LEAVE) return;
    a.partner = null;
    a.interaction = null;
    a.st = LEAVE;
    a.clip = "walk";
    a.fi = 0;
    a.ft = 0;
    a.speed = 4;
    const out = a.x < 28 ? -9 : CANVAS;
    if (a.y < BANDS[0][1] + 1 || a.y > BANDS[1][0] - 1) a.path = [[out, a.y]];
    else {
      const ty = a.y < 30 ? 10 : 50;
      a.path = [[a.x, ty], [out, ty]];
    }
  }

  private laneClear(rect: Rect): boolean {
    for (const o of this.agents) if (hit(rect, inflate(bodyRect(o.x, o.y), 3))) return false;
    return true;
  }
  private spawnWalkin(id: string): Agent {
    const a = new Agent(id, this.seed, 0, 0, 1);
    const r = a.rng;
    const edges = [0, 1, 2, 3];
    for (let i = 3; i > 0; i--) {
      const j = r.below(i + 1);
      const t = edges[i]; edges[i] = edges[j]; edges[j] = t;
    }
    let chosen: [number, number, number, number] | null = null;
    for (const e of edges) {
      const [sx, sy, tx, ty] = this.entry(a, e);
      const box: Rect = [Math.min(sx, tx), Math.min(sy, ty), Math.max(sx, tx) + 8, Math.max(sy, ty) + 8];
      if (this.laneClear(box)) {
        chosen = [sx, sy, tx, ty];
        break;
      }
      if (chosen === null) chosen = [sx, sy, tx, ty];
    }
    const [sx, sy, tx, ty] = chosen!;
    a.x = sx;
    a.y = sy;
    a.face = tx > sx ? 1 : tx < sx ? -1 : 1;
    a.originY = ty;
    a.st = ENTER;
    a.clip = "walk";
    a.path = [[tx, ty]];
    a.speed = 4;
    a.interaction = "ceremony";
    return a;
  }
  private entry(a: Agent, edge: number): [number, number, number, number] {
    const r = a.rng;
    const band = BANDS[r.below(2)];
    const ty = band[0] + r.below(band[1] - band[0] + 1);
    if (edge === 0) return [-9, ty, 4 + r.below(10), ty];
    if (edge === 1) return [CANVAS, ty, XMAX - 4 - r.below(10), ty];
    const tx = 4 + r.below(44);
    if (edge === 2) return [tx, -9, tx, BANDS[0][0] + r.below(11)];
    return [tx, CANVAS, tx, BANDS[1][0] + r.below(11)];
  }
  private place(id: string): Agent {
    const a = new Agent(id, this.seed, 0, 0, 1);
    const r = a.rng;
    let best: [number, number] | null = null;
    for (let k = 0; k < 40; k++) {
      const band = BANDS[r.below(2)];
      const x = r.below(XMAX + 1);
      const y = band[0] + r.below(band[1] - band[0] + 1);
      let ok = true;
      for (const o of this.agents) {
        if (hit(bodyRect(x, y), inflate(bodyRect(o.x, o.y), 4))) {
          ok = false;
          break;
        }
      }
      if (ok) {
        best = [x, y];
        break;
      }
      if (best === null) best = [x, y];
    }
    a.x = best![0];
    a.y = best![1];
    a.originY = a.y;
    a.face = r.below(2) ? 1 : -1;
    if (this.activity < a.wakeThr) {
      a.st = SLEEP;
      a.night = true;
      a.clip = "sleep";
    } else a.st = THINK;
    return a;
  }

  private plan(a: Agent, tx: number, ty: number): [number, number][] {
    const x0 = a.x, y0 = a.y;
    if (y0 < 30 === ty < 30) return [[tx, ty]];
    const c0 = x0 + tx;
    const c1 = XMAX - x0 + (XMAX - tx);
    let cx: number;
    if (c0 < c1) cx = CORR[0];
    else if (c1 < c0) cx = CORR[1];
    else cx = CORR[a.rng.below(2)];
    a.originY = y0;
    return [[cx, y0], [cx, ty], [tx, ty]];
  }
  private canMove(a: Agent, nx: number, ny: number): boolean {
    if (a.st !== ENTER && a.st !== LEAVE) {
      if (nx < 0 || nx > XMAX || ny < YMIN || ny > YMAX) return false;
    }
    const r = bodyRect(nx, ny);
    if (hit(r, ZONE)) return false;
    if (a.ghost) return true;
    if (a.blocked > 60 && (a.st === ENTER || a.st === LEAVE)) {
      a.ghost = true;
      return true;
    }
    for (const o of this.agents) {
      if (o === a) continue;
      if (hit(r, inflate(bodyRect(o.x, o.y), 1))) return false;
    }
    return true;
  }
  private moveStep(a: Agent): boolean {
    if (a.path.length === 0) return true;
    const [wx, wy] = a.path[0];
    let sx = sgn(wx - a.x);
    let sy = sgn(wy - a.y);
    if (sx === 0 && sy === 0) {
      a.path.shift();
      return a.path.length === 0;
    }
    let nx = a.x + sx;
    let ny = a.y + sy;
    if (!this.canMove(a, nx, ny)) {
      if (sx && sy) {
        if (this.canMove(a, nx, a.y)) {
          ny = a.y;
          sy = 0;
        } else if (this.canMove(a, a.x, ny)) {
          nx = a.x;
          sx = 0;
        } else {
          a.blocked += 1;
          return false;
        }
      } else {
        a.blocked += 1;
        return false;
      }
    }
    a.blocked = 0;
    if (sx) a.face = sx;
    a.x = nx;
    a.y = ny;
    if (a.x === wx && a.y === wy) a.path.shift();
    return a.path.length === 0;
  }

  private fits(a: Agent, name: string): boolean {
    const env = ANIMS[name].env;
    let x0: number, x1: number;
    if (a.face < 0) {
      x0 = a.x + 8 - env[2];
      x1 = a.x + 8 - env[0];
    } else {
      x0 = a.x + env[0];
      x1 = a.x + env[2];
    }
    const r: Rect = [x0, a.y + env[1], x1, a.y + env[3]];
    if (hit(r, ZONE)) return false;
    for (const o of this.agents) if (o !== a && hit(r, bodyRect(o.x, o.y))) return false;
    return true;
  }
  private startClip(a: Agent, name: string, cycles = 1, start = 0, st = CLIP): boolean {
    if (!this.fits(a, name)) return false;
    a.clip = name;
    a.fi = start;
    a.ft = 0;
    a.cycles = cycles;
    a.clipMs = 0;
    a.st = st;
    return true;
  }
  private advance(a: Agent): boolean {
    const anim = ANIMS[a.clip];
    const frames = anim.frames;
    a.ft += TICK;
    let done = false;
    while (a.ft >= frames[a.fi].dur) {
      a.ft -= frames[a.fi].dur;
      a.fi += 1;
      if (a.fi >= frames.length) {
        if (anim.loop && a.st !== CLIP) a.fi = 0;
        else if (a.cycles > 1) {
          a.cycles -= 1;
          a.fi = 0;
        } else {
          a.fi = frames.length - 1;
          a.ft = 0;
          done = true;
          break;
        }
      }
    }
    return done;
  }

  private pick(a: Agent, opts: [number, string][]): string {
    let total = 0;
    for (const o of opts) total += o[0];
    let r = a.rng.below(total);
    for (const o of opts) {
      if (r < o[0]) return o[1];
      r -= o[0];
    }
    return opts[opts.length - 1][1];
  }
  private target(a: Agent): [number, number] {
    const r = a.rng;
    const cur = a.y < 30 ? 0 : 1;
    const band = BANDS[r.below(100) < 70 ? cur : 1 - cur];
    let tx = 0, ty = 0;
    for (let k = 0; k < 6; k++) {
      tx = r.below(XMAX + 1);
      ty = band[0] + r.below(band[1] - band[0] + 1);
      let ok = true;
      for (const o of this.agents) {
        if (o !== a && hit(bodyRect(tx, ty), inflate(bodyRect(o.x, o.y), 3))) {
          ok = false;
          break;
        }
      }
      if (ok) break;
    }
    return [tx, ty];
  }
  private linger(a: Agent, ms: number) {
    a.st = LINGER;
    a.clip = "idle";
    a.fi = a.rng.below(3);
    a.ft = 0;
    a.timer = ms;
  }
  private think(a: Agent) {
    const A = this.activity;
    const opts: [number, string][] = [[A >= 15 ? 10 + Math.floor(A / 3) : 4, "wander"], [30, "linger"]];
    if (a.coolExpr === 0) {
      opts.push([6, "bored"]);
      opts.push([4, "thought"]);
      opts.push([3, "morph"]);
      opts.push([2, "clap"]);
      if (a.coolDance === 0) opts.push([1 + Math.floor(A / 25), "dance"]);
      if (a.coolSocial === 0 && A >= 30) opts.push([12, "social"]);
    }
    opts.push([1 + Math.floor((100 - A) / 3), "nap"]);
    const kind = this.pick(a, opts);
    const r = a.rng;
    if (kind === "wander") {
      const [tx, ty] = this.target(a);
      if (tx === a.x && ty === a.y) {
        this.linger(a, 1200);
        return;
      }
      a.path = this.plan(a, tx, ty);
      a.speed = a.pace + Math.floor((100 - A) / 25);
      a.st = WALK;
      a.clip = "walk";
      a.fi = 0;
      a.ft = 0;
      a.blocked = 0;
    } else if (kind === "linger") this.linger(a, 1500 + r.below(3000));
    else if (kind === "nap") {
      a.night = A < 40;
      a.timer = 8000 + r.below(12000);
      if (!this.startClip(a, "sunset")) {
        this.linger(a, 1500);
        return;
      }
      a.napNext = true;
    } else if (kind === "social") this.social(a);
    else {
      let cycles = 1;
      if (kind === "dance") {
        cycles = 3 + r.below(3);
        a.coolDance = 20000 + r.below(20000);
        this.alertDance(a);
      }
      if (!this.startClip(a, kind, cycles)) {
        if (!this.startClip(a, "morph")) this.linger(a, 1200);
      }
    }
  }
  private alertDance(a: Agent) {
    for (const o of this.agents) {
      if (o === a || [SLEEP, ENTER, LEAVE, APPROACH, HOLD, CLIP].includes(o.st)) continue;
      if (o.coolDance > 0 || o.danceDue >= 0) continue;
      if (Math.abs(o.x - a.x) <= 24 && Math.abs(o.y - a.y) <= 24 && o.rng.below(100) < 50) o.danceDue = this.t + 300 + o.rng.below(600);
    }
  }
  private social(a: Agent) {
    const cand: Agent[] = [];
    for (const o of this.agents) {
      if (o === a || o.coolSocial > 0 || o.partner !== null) continue;
      if (![THINK, WALK, LINGER].includes(o.st)) continue;
      if (o.y < 30 !== a.y < 30) continue;
      cand.push(o);
    }
    if (cand.length === 0) {
      a.coolSocial = 4000;
      this.linger(a, 1500);
      return;
    }
    const b = cand[a.rng.below(cand.length)];
    let side = b.x >= MEET_DIST && (a.x <= b.x || b.x + MEET_DIST > XMAX) ? -1 : 1;
    let tx = b.x + side * MEET_DIST;
    if (tx < 0 || tx > XMAX) {
      side = -side;
      tx = b.x + side * MEET_DIST;
    }
    if (tx < 0 || tx > XMAX) {
      a.coolSocial = 4000;
      this.linger(a, 1500);
      return;
    }
    a.partner = b.id;
    b.partner = a.id;
    b.path = [];
    b.st = HOLD;
    b.clip = "idle";
    b.timer = 9000;
    b.face = -side;
    a.st = APPROACH;
    a.clip = "walk";
    a.fi = 0;
    a.ft = 0;
    a.timer = 9000;
    a.blocked = 0;
    a.path = [[tx, b.y]];
  }
  private release(a: Agent, cool: number) {
    const b = a.partner !== null ? this.get(a.partner) : null;
    a.partner = null;
    a.coolSocial = cool;
    if (b && b.partner === a.id) {
      b.partner = null;
      b.coolSocial = cool;
      if (b.st === HOLD) b.st = THINK;
    }
  }
  private meet(a: Agent, b: Agent) {
    a.face = sgn(b.x - a.x) || a.face;
    b.face = -a.face;
    const k = a.rng.below(100);
    let ca: string, cb: string, cyc: number;
    if (k < 45) [ca, cb, cyc] = ["greet", "greet", 1];
    else if (k < 70) [ca, cb, cyc] = ["friend", "greet", 1];
    else if (k < 85) [ca, cb, cyc] = ["dance", "dance", 3];
    else [ca, cb, cyc] = ["clap", "clap", 1];
    a.partner = null;
    b.partner = null;
    a.coolSocial = 15000 + a.rng.below(15000);
    b.coolSocial = 15000 + b.rng.below(15000);
    if (ca === "dance") {
      a.coolDance = 20000;
      b.coolDance = 20000;
    }
    if (!this.startClip(a, ca, cyc)) this.startClip(a, "morph");
    if (!this.startClip(b, cb, cyc)) this.startClip(b, "morph");
  }
  private finishClip(a: Agent) {
    a.coolExpr = 3000 + a.rng.below(5000);
    if (a.napNext) {
      a.napNext = false;
      a.st = SLEEP;
      a.clip = "sleep";
      a.fi = 0;
      a.ft = 0;
      return;
    }
    if (a.interaction === "ceremony") a.interaction = null;
    a.st = THINK;
  }

  step() {
    this.t += TICK;
    const gone: Agent[] = [];
    for (const a of this.agents) if (this.update(a)) gone.push(a);
    if (gone.length) this.agents = this.agents.filter((a) => !gone.includes(a));
  }

  private update(a: Agent): boolean {
    if (a.coolSocial > 0) a.coolSocial = a.coolSocial > TICK ? a.coolSocial - TICK : 0;
    if (a.coolDance > 0) a.coolDance = a.coolDance > TICK ? a.coolDance - TICK : 0;
    if (a.coolExpr > 0) a.coolExpr = a.coolExpr > TICK ? a.coolExpr - TICK : 0;
    let st = a.st;
    if (st === THINK || st === WALK || st === LINGER) {
      if (a.greetDue >= 0 && this.t >= a.greetDue) {
        a.greetDue = -1;
        const tgt = a.greetTarget !== null ? this.get(a.greetTarget) : null;
        a.path = [];
        if (tgt) a.face = sgn(tgt.x - a.x) || a.face;
        if (!this.startClip(a, "greet")) this.startClip(a, "morph");
        st = a.st;
      } else if (a.danceDue >= 0 && this.t >= a.danceDue) {
        a.danceDue = -1;
        a.path = [];
        a.coolDance = 20000 + a.rng.below(20000);
        if (!this.startClip(a, "dance", 2 + a.rng.below(3))) this.startClip(a, "morph");
        st = a.st;
      }
    }
    if (st === THINK) this.think(a);
    else if (st === WALK) {
      a.mv += 1;
      if (a.mv >= a.speed) {
        a.mv = 0;
        if (this.moveStep(a)) a.st = THINK;
        else if (a.blocked > 12) {
          a.blocked = 0;
          if (a.y < BANDS[0][1] + 1 || a.y > BANDS[1][0] - 1) {
            a.st = THINK;
            a.path = [];
          } else a.path = [[a.x, a.originY]];
        }
      }
      this.advance(a);
    } else if (st === ENTER || st === LEAVE) {
      a.mv += 1;
      if (a.mv >= a.speed) {
        a.mv = 0;
        if (this.moveStep(a)) {
          if (st === LEAVE) return true;
          this.arrived(a);
          return false;
        }
      }
      this.advance(a);
    } else if (st === LINGER) {
      a.timer -= TICK;
      this.advance(a);
      if (a.timer <= 0) a.st = THINK;
    } else if (st === HOLD) {
      a.timer -= TICK;
      this.advance(a);
      if (a.timer <= 0) {
        this.release(a, 4000);
        a.st = THINK;
      }
    } else if (st === APPROACH) {
      const b = a.partner !== null ? this.get(a.partner) : null;
      a.timer -= TICK;
      if (!b || a.timer <= 0 || b.st !== HOLD) {
        this.release(a, 4000);
        a.st = THINK;
      } else {
        if (Math.abs(b.x - a.x) <= MEET_DIST && Math.abs(b.y - a.y) <= 5) {
          this.meet(a, b);
          return false;
        }
        a.mv += 1;
        if (a.mv >= a.speed) {
          a.mv = 0;
          this.moveStep(a);
          if (a.blocked > 12 || a.path.length === 0) {
            this.release(a, 4000);
            a.st = THINK;
          }
        }
        this.advance(a);
      }
    } else if (st === CLIP) {
      a.clipMs += TICK;
      if (this.advance(a) || a.clipMs >= MAX_CLIP_MS) this.finishClip(a);
    } else if (st === SLEEP) {
      this.advance(a);
      if (a.night) {
        if (this.activity >= a.wakeThr) {
          a.night = false;
          if (!this.startClip(a, "wake")) a.st = THINK;
        }
      } else {
        a.timer -= TICK;
        if (a.timer <= 0) {
          if (!this.startClip(a, "wake")) a.st = THINK;
        }
      }
    }
    return false;
  }
  private arrived(a: Agent) {
    a.ghost = false;
    a.speed = a.pace;
    a.originY = a.y;
    if (!this.startClip(a, "arrive", 1, 4)) this.startClip(a, "wave");
    for (const o of this.agents) {
      if (o === a || [SLEEP, ENTER, LEAVE, APPROACH, HOLD].includes(o.st)) continue;
      o.greetDue = this.t + 700 + o.rng.below(1500);
      o.greetTarget = a.id;
    }
  }

  // ---- drawing ----
  frameOf(a: Agent): Frame {
    return ANIMS[a.clip].frames[a.fi];
  }
  agentPixels(a: Agent): { body: Pt[]; acc: Pt[] } {
    const f = this.frameOf(a);
    const pose = POSES[f.pose];
    const mir = a.face < 0;
    const body: Pt[] = [];
    for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) if ((pose[y] >> (8 - x)) & 1) body.push([a.x + (mir ? 8 - x : x), a.y + f.dy + y]);
    let names = f.fx;
    if (this.raining && a.st !== SLEEP && !["sleep", "wake", "sunset"].includes(a.clip)) {
      let neg = false;
      for (const n of names) if (EFFECTS[n].oy < 0) neg = true;
      if (!neg) names = [...names, "umbrella"];
    }
    const acc: Pt[] = [];
    for (const n of names) {
      const e = EFFECTS[n];
      for (let r = 0; r < e.rows.length; r++)
        for (let c = 0; c < e.w; c++)
          if ((e.rows[r] >> (e.w - 1 - c)) & 1) {
            const xr = e.ox + c;
            const px = a.x + (mir ? 8 - xr : xr);
            const py = a.y + f.dy + e.oy + r;
            if (px >= 0 && px < CANVAS && py >= 0 && py < CANVAS && !inZone(px, py)) acc.push([px, py]);
          }
    }
    return { body, acc };
  }
  rainPixels(): Pt[][] {
    const levels: Pt[][] = [[], [], [], []];
    if (!this.raining) return levels;
    for (let i = 0; i < 14; i++) {
      const h = mix(this.seed, 0x5000 + i);
      const col = h % CANVAS;
      const period = CANVAS + 8;
      const head = ((Math.floor(this.t / 60) + ((h >>> 8) % period)) % period) - 4;
      for (let k = 0; k < 3; k++) {
        const y = head - k;
        if (y >= 0 && y < CANVAS && !inZone(col, y)) {
          const lvl = y < 16 ? 0 : y < 32 ? 1 : y < 48 ? 2 : 3;
          levels[lvl].push([col, y]);
        }
      }
    }
    return levels;
  }
  snapshot(): (string | number)[][] {
    return this.agents.map((a) => [a.id, a.x, a.y, a.face, a.st, a.clip, a.fi]);
  }
}

export type Group = { pts: readonly Pt[]; hex: string; trim: number };
const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, "0");

/** Draw groups back to front: rain, bodies, accessories. trim 0 = never removed; larger = removed first. */
export function layers(world: World, colours: Record<string, string>, accessory = "#E8D68F", rain = "#9CC8FF"): Group[] {
  const groups: Group[] = [];
  const r = world.rainPixels();
  const base = [parseInt(rain.slice(1, 3), 16), parseInt(rain.slice(3, 5), 16), parseInt(rain.slice(5, 7), 16)];
  for (const lvl of [3, 2, 1, 0]) {
    if (r[lvl].length) {
      const pct = [100, 70, 45, 25][lvl];
      const col = "#" + base.map((c) => hex2(Math.floor((c * pct) / 100))).join("");
      groups.push({ pts: r[lvl], hex: col, trim: 6 + lvl });
    }
  }
  const accs: Group[] = [];
  world.agents.forEach((a, i) => {
    const { body, acc } = world.agentPixels(a);
    groups.push({ pts: body, hex: colours[a.id] ?? "#F0F5F1", trim: 0 });
    if (acc.length) accs.push({ pts: acc, hex: accessory, trim: 5 - i });
  });
  return groups.concat(accs);
}

// ---- the final-scene composer (twin of reference_renderer.compose_world and Renderer.draw_world) ----
export const WORLD_MAX_LIT = 281;
export const WORLD_MAX_TEXT = 120;
const HARD_MAX: number = limits.rgb_scale.hard_max_permille;
export const WORLD_BUDGET = (281 + 120) * 3 * Math.floor((255 * HARD_MAX + 500) / 1000);
const scaleCh = (c: number, p: number) => Math.floor((c * Math.max(0, Math.min(Math.trunc(p), HARD_MAX)) + 500) / 1000);
const rgbOf = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

export interface WorldFrame {
  pixels: Map<string, [number, number, number]> | null; // "x,y" -> rgb; null = rejected (black)
  lit: number;
  text: number;
  cost: number;
  rejected: boolean;
}
export function composeWorld(
  groups: readonly Group[],
  textPts: readonly Pt[] | null,
  textHex: string | null,
  permille: number,
  zone: Rect | null = ZONE,
  canvasH = 64,
  blackout = false,
  budget = WORLD_BUDGET,
  raw = false,
): WorldFrame {
  if (blackout) return { pixels: new Map(), lit: 0, text: 0, cost: 0, rejected: false };
  const text: Pt[] = [];
  const tset = new Set<string>();
  for (const p of textPts ?? []) {
    const k = `${p[0]},${p[1]}`;
    if (p[0] >= 0 && p[0] < 64 && p[1] >= 0 && p[1] < canvasH && !tset.has(k)) {
      tset.add(k);
      text.push(p);
    }
  }
  const rgbs: [number, number, number][] = []; // what is drawn: the hardware-scaled colour, or (raw, preview only) the chosen colour
  const costPx: number[] = []; // always the hardware-scaled cost, so a preview trims exactly like the board
  const surv: Pt[][] = [];
  for (const g of groups) {
    const rgb = rgbOf(g.hex).map((c) => scaleCh(c, permille)) as [number, number, number];
    rgbs.push(raw ? rgbOf(g.hex) : rgb);
    costPx.push(rgb[0] + rgb[1] + rgb[2]);
    const seen = new Set<string>();
    const own: Pt[] = [];
    for (const p of g.pts) {
      if (!(p[0] >= 0 && p[0] < 64 && p[1] >= 0 && p[1] < canvasH)) continue;
      if (zone && zone[0] <= p[0] && p[0] <= zone[2] && zone[1] <= p[1] && p[1] <= zone[3]) continue;
      const k = `${p[0]},${p[1]}`;
      if (!seen.has(k)) {
        seen.add(k);
        own.push(p);
      }
    }
    surv.push(own);
  }
  const covered = new Set<string>(tset);
  for (let g = groups.length - 1; g >= 0; g--) {
    surv[g] = surv[g].filter((p) => !covered.has(`${p[0]},${p[1]}`));
    for (const p of surv[g]) covered.add(`${p[0]},${p[1]}`);
  }
  const trgb = rgbOf(textHex ?? "#F0F5F1").map((c) => scaleCh(c, permille)) as [number, number, number];
  const tdraw = raw ? rgbOf(textHex ?? "#F0F5F1") : trgb;
  let lit = 0;
  let cost = text.length * (trgb[0] + trgb[1] + trgb[2]);
  for (let g = 0; g < groups.length; g++) {
    lit += surv[g].length;
    cost += surv[g].length * costPx[g];
  }
  let ok = text.length <= WORLD_MAX_TEXT;
  while (ok && (lit > WORLD_MAX_LIT || cost > budget)) {
    let pick = -1;
    for (let g = 0; g < groups.length; g++) {
      const t = groups[g].trim;
      if (t > 0 && surv[g].length && (pick < 0 || t >= groups[pick].trim)) pick = g;
    }
    if (pick < 0) {
      ok = false;
      break;
    }
    surv[pick].pop();
    lit -= 1;
    cost -= costPx[pick];
  }
  if (!ok) return { pixels: null, lit: 0, text: 0, cost: 0, rejected: true };
  const pixels = new Map<string, [number, number, number]>();
  for (let g = 0; g < groups.length; g++) for (const p of surv[g]) pixels.set(`${p[0]},${p[1]}`, rgbs[g]);
  for (const p of text) pixels.set(`${p[0]},${p[1]}`, tdraw);
  return { pixels, lit, text: text.length, cost, rejected: false };
}

export const M = M32;
