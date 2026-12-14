// A smooth, slightly delayed picture of what the display is really doing, built from the snapshots the board posts
// about every two seconds (see Heartbeat / firmware world_state). Positions are interpolated between two snapshots
// and poses are played forward from the earlier one, so the picture is the board's own state about 2.6 seconds late,
// not a second simulation that could wander off. If the snapshots stop, the page says so and falls back.
import type { WorldSnapshot } from "./schema";
import { ANIMS, Agent, World } from "./world";

export const MIRROR_DELAY_MS = 2600;
export const MIRROR_FRESH_MS = 8000;

type Entry = { t: number; at: number; s: WorldSnapshot };

export function advancePose(clip: string, fi: number, ft: number, ms: number): [number, number] {
  const a = ANIMS[clip];
  if (!a) return [fi, ft];
  const frames = a.frames;
  let i = Math.min(fi, frames.length - 1);
  let t = ft + Math.max(0, ms);
  while (t >= frames[i].dur) {
    t -= frames[i].dur;
    i += 1;
    if (i >= frames.length) {
      if (a.loop) i = 0;
      else {
        i = frames.length - 1;
        t = 0;
        break;
      }
    }
  }
  return [i, t];
}

export class WorldMirror {
  private list: Entry[] = [];
  private view = new World(1);

  /** `at` is when the snapshot was received (browser clock, ms). Duplicates (same world clock) are ignored. */
  push(s: WorldSnapshot, at: number) {
    if (this.list.length && this.list[this.list.length - 1].t === s.t) return;
    if (this.list.length && s.t < this.list[this.list.length - 1].t) this.list = []; // the board restarted: start again
    this.list.push({ t: s.t, at, s });
    if (this.list.length > 8) this.list.shift();
  }
  fresh(now: number): boolean {
    const l = this.list[this.list.length - 1];
    return !!l && now - l.at < MIRROR_FRESH_MS;
  }
  /** A World holding the Mallows as they were MIRROR_DELAY_MS ago, plus which backdrop was showing. */
  at(now: number, seed: number): { world: World; backdrop: "green" | "food" | null; displayT: number } | null {
    const L = this.list[this.list.length - 1];
    if (!L) return null;
    const disp = L.t + (now - L.at) - MIRROR_DELAY_MS;
    let i0 = 0;
    for (let i = 0; i < this.list.length; i++) if (this.list[i].t <= disp) i0 = i;
    const e0 = this.list[i0];
    const e1 = this.list[Math.min(i0 + 1, this.list.length - 1)];
    const between = e1 !== e0 && disp < e1.t;
    const frac = between ? (disp - e0.t) / (e1.t - e0.t) : 1;
    const ref = between ? e0 : e1 === e0 ? e0 : disp >= e1.t ? e1 : e0;
    const w = this.view;
    w.seed = seed >>> 0;
    w.t = Math.max(0, Math.round(disp));
    w.raining = ref.s.r;
    const agents: Agent[] = [];
    for (const r of ref.s.a) {
      const other = (between ? e1 : e0).s.a.find((x) => x.id === r.id);
      let x = r.x;
      let y = r.y;
      if (between && other) {
        x = Math.round(r.x + (other.x - r.x) * frac);
        y = Math.round(r.y + (other.y - r.y) * frac);
      }
      const ag = new Agent(r.id, 1, x, y, r.face);
      ag.st = r.st;
      ag.clip = r.clip in ANIMS ? r.clip : "idle";
      [ag.fi, ag.ft] = advancePose(ag.clip, r.fi, r.ft, disp - ref.t);
      agents.push(ag);
    }
    w.agents = agents;
    return { world: w, backdrop: ref.s.bd, displayT: disp };
  }
}
