// The browser's picture of the Mallow world. It runs the SAME simulation as the board (world.ts, a twin of
// firmware/world.py) from the same seed, with the real London time and the real weather, so what you see is what
// the display is deciding to do, but it is a separate run, not a live feed: positions are not synchronised.
import { WORDMARK_H, WORDMARK_W, foodBackdrop, greenBackdrop, wordmarkPixels } from "./backdrop";
import { activity as activityAt, london, takeover as takeoverAt } from "./clock";
import { WorldMirror } from "./mirror";
import { layoutText } from "./text";
import { TICK, World, ZONE, composeWorld, layers, MAX_AGENTS, type Pt } from "./world";

export interface RosterEntry {
  id: string;
  name: string;
  color: string;
}
export interface PreviewMessage {
  pixels: Pt[];
  colour: string;
}

/** A message laid out in the reserved zone (x 10..53), centred on the canvas. */
export function messagePixels(message: string): { ok: true; pixels: Pt[] } | { ok: false; error: string } {
  const r = layoutText(message, 0, 44, 64);
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, pixels: r.pixels.map(([x, y]) => [x + ZONE[0], y] as Pt) };
}

export type Takeover = "green" | "food" | null;

export class WorldPreview {
  world = new World(1);
  private seed = 1;
  private known = false; // the first roster after loading plays no ceremony
  private pending: { id: string; ceremony: boolean }[] = [];
  private colours: Record<string, string> = {};
  accessory = "#E8D68F";
  takeover: Takeover = null;
  elapsed = 0;
  /** When set and fresh, frame() draws the display's own state instead of this page's simulation. */
  mirror: WorldMirror | null = null;
  live = false;
  private acc = 0;

  sync(seed: number, roster: readonly RosterEntry[], accessory: string) {
    if (seed !== this.seed) {
      this.world = new World(seed);
      this.seed = seed;
      this.known = false;
      this.pending = [];
    }
    this.accessory = accessory;
    const ids = roster.map((m) => m.id);
    for (const m of roster) this.colours[m.id] = m.color;
    for (const a of [...this.world.agents]) if (!ids.includes(a.id)) this.world.remove(a.id);
    this.pending = this.pending.filter((p) => ids.includes(p.id));
    for (const id of ids) if (!this.world.get(id) && !this.pending.some((p) => p.id === id)) this.pending.push({ id, ceremony: this.known });
    this.known = true;
    this.admit();
  }
  private admit() {
    this.pending = this.pending.filter((p) => {
      if (this.world.agents.length >= MAX_AGENTS) return true;
      this.world.add(p.id, p.ceremony);
      return false;
    });
  }
  /** London time, the schedule and the weather decide the mood and the takeover. */
  setEnvironment(utcMs: number | null, raining: boolean) {
    if (utcMs === null) {
      this.world.setEnv(60, raining);
      this.takeover = null;
      return;
    }
    const L = london(utcMs);
    this.world.setEnv(activityAt(L.hour, L.minute, L.weekday), raining);
    this.takeover = takeoverAt(L.hour, L.minute, L.second, L.weekday)?.kind ?? null;
  }
  /** Advance by real time; a long gap (hidden tab) is dropped, never fast-forwarded. */
  advance(dtMs: number) {
    this.elapsed += dtMs;
    this.acc += Math.min(dtMs, TICK * 4);
    let n = 0;
    while (this.acc >= TICK && n < 4) {
      this.world.step();
      this.acc -= TICK;
      n++;
    }
    if (n && this.pending.length) this.admit();
  }

  /** 64 x 64 RGB. `message` is drawn last inside the zone; `guide` outlines the reserved zone (preview only). */
  frame(message: PreviewMessage | null, guide = false, forceTakeover?: Takeover, now = Date.now()): Uint8Array {
    const mv = this.mirror && this.mirror.fresh(now) ? this.mirror.at(now, this.seed) : null;
    this.live = !!mv;
    const world = mv ? mv.world : this.world;
    const take = forceTakeover === undefined ? (mv ? mv.backdrop : this.takeover) : forceTakeover;
    let buf: Uint8Array;
    const set = (x: number, y: number, c: readonly number[]) => {
      if (x < 0 || x > 63 || y < 0 || y > 63) return;
      const o = (y * 64 + x) * 3;
      buf[o] = c[0];
      buf[o + 1] = c[1];
      buf[o + 2] = c[2];
    };
    if (take === "food") {
      buf = foodBackdrop(this.elapsed);
      for (const [x, y] of wordmarkPixels()) set(x, y, [20, 20, 20]); // the world carries on underneath, hidden
      return buf;
    }
    const groups = layers(world, this.colours, this.accessory);
    const f = composeWorld(groups, take === "green" ? null : message?.pixels ?? null, message?.colour ?? null, 200, ZONE, 64, false, undefined, true);
    if (take === "green") {
      buf = greenBackdrop(this.elapsed);
      if (f.pixels) for (const k of f.pixels.keys()) {
        const [x, y] = k.split(",").map(Number);
        set(x, y, [10, 12, 10]); // lit pixels become black: negative-space silhouettes
      }
      if (message) for (const [x, y] of message.pixels) set(x, y, [10, 12, 10]);
    } else {
      buf = new Uint8Array(64 * 64 * 3);
      if (f.pixels) for (const [k, c] of f.pixels) {
        const [x, y] = k.split(",").map(Number);
        set(x, y, c);
      }
    }
    if (guide) {
      const edge: [number, number, number] = take === "green" ? [0, 0, 0] : [58, 58, 54];
      for (let x = ZONE[0]; x <= ZONE[2]; x += 2) {
        set(x, ZONE[1], edge);
        set(x, ZONE[3], edge);
      }
      for (let y = ZONE[1]; y <= ZONE[3]; y += 2) {
        set(ZONE[0], y, edge);
        set(ZONE[2], y, edge);
      }
    }
    return buf;
  }
}
export const WORDMARK_SIZE = [WORDMARK_W, WORDMARK_H] as const;
