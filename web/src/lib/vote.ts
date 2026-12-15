// Line-for-line twin of firmware/vote.py: This or That as it looks on the display.
import { CHALK, mallow, type Group } from "./tennis";
import type { Pt } from "./world";
import font from "../generated/font.json";

export const TICK = 100;
const MAX_MALLOWS = 4;
const MAX_TEXT = 120;
const MAX_LIT = 281;
const GATHER: Record<number, Pt[]> = {
  1: [[27, 30]],
  2: [[21, 30], [34, 30]],
  3: [[21, 24], [34, 24], [27, 36]],
  4: [[21, 24], [34, 24], [21, 36], [34, 36]],
};
const LEFT_SPOTS: Pt[] = [[2, 24], [2, 36], [13, 24], [13, 36]];
const RIGHT_SPOTS: Pt[] = [[53, 24], [53, 36], [42, 24], [42, 36]];
const QUESTION_Y = 4;
const LABEL_Y = 52;
const GLYPHS = font.glyphs as Record<string, string[]>;

export interface VoteData {
  q: string;
  l: string;
  r: string;
  m: { c: string; s: number }[];
}

export function glyphs(message: string): [Pt[], number] {
  const pts: Pt[] = [];
  let x = 0;
  for (const c of message.toUpperCase()) {
    const rows = GLYPHS[c];
    if (!rows) continue;
    for (let gy = 0; gy < font.height; gy++) for (let gx = 0; gx < rows[gy].length; gx++) if (rows[gy][gx] === "X") pts.push([x + gx, gy]);
    x += rows[0].length + font.gap;
  }
  return [pts, Math.max(0, x - font.gap)];
}

export class VoteScene {
  t = 0;
  private data: VoteData = { q: "", l: "NO", r: "YES", m: [] };
  private pos: [number, number][] = [];
  private moving: boolean[] = [];

  set(data: VoteData) {
    this.data = { ...data, m: data.m.slice(0, MAX_MALLOWS).map((p) => ({ ...p })) };
    const n = this.data.m.length;
    if (this.pos.length !== n) {
      this.pos = this.data.m.map((_, i) => [...GATHER[n][i]] as [number, number]);
      this.moving = this.data.m.map(() => false);
    }
  }

  private targets(): Pt[] {
    const n = this.pos.length;
    const count = [0, 0];
    return this.data.m.map((p, i) => (p.s === 0 || p.s === 1 ? (p.s === 0 ? LEFT_SPOTS : RIGHT_SPOTS)[count[p.s]++] : GATHER[n][i]));
  }

  step() {
    this.t += 1;
    this.targets().forEach(([tx, ty], i) => {
      const p = this.pos[i];
      this.moving[i] = p[0] !== tx || p[1] !== ty;
      if (p[0] !== tx) p[0] += tx > p[0] ? 1 : -1;
      else if (p[1] !== ty) p[1] += ty > p[1] ? 1 : -1;
    });
  }

  private questionPixels(): Pt[] {
    const [pts, width] = glyphs(this.data.q);
    const x0 = width <= 64 ? Math.floor((64 - width) / 2) : 63 - (this.t % (width + 64));
    let shown = pts.map(([x, y]) => [x + x0, y + QUESTION_Y] as Pt).filter(([x]) => x >= 0 && x < 64);
    for (let right = 63; shown.length > MAX_TEXT; right--) shown = shown.filter(([x]) => x < right);
    return shown;
  }

  groups(): [Group[], Pt[]] {
    const out: Group[] = [];
    let lit = 0;
    this.pos.forEach(([x, y], i) => {
      const pose = this.moving[i] ? (Math.floor(this.t / 2) % 2 ? "walk_a" : "walk_b") : "idle";
      const pts = mallow(pose, x, y);
      lit += pts.length;
      out.push([pts, this.data.m[i].c, 0]);
    });
    let labels = (
      [
        [this.data.l, 12],
        [this.data.r, 52],
      ] as const
    ).map(([message, centre]) => {
      const [pts, width] = glyphs(message);
      const x0 = Math.max(0, Math.min(64 - width, centre - Math.floor(width / 2)));
      return pts.map(([x, y]) => [x + x0, y + LABEL_Y] as Pt);
    });
    if (labels[0].length + labels[1].length > MAX_LIT - lit) labels = [labels[Math.floor(this.t / 20) % 2]];
    for (const pts of labels) out.push([pts, CHALK, 0]);
    return [out, this.questionPixels()];
  }
}
