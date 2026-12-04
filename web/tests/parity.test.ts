import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { computeEnvelopes } from "@/lib/envelopes";
import { LayoutController, midOffset, solve, textBox, type Off, type Rect } from "@/lib/habitat";
import {
  HARD_MAX_PERMILLE,
  composeLogical,
  clampScale,
  logicalToHardware,
  parseLibrary,
  scaleColour,
  uniqueLitCount,
  type Colours,
  type Masks,
} from "@/lib/sprites";
import { layoutText } from "@/lib/text";

const repo = resolve(__dirname, "..", "..");
const lib = parseLibrary(JSON.parse(readFileSync(resolve(repo, "assets/food_sheep_animation_assets.json"), "utf8")));
const golden = JSON.parse(readFileSync(resolve(repo, "tests/golden/render_hashes.json"), "utf8")) as {
  colours: string[];
  scale_permille: number;
  text_colour: string;
  hashes: Record<string, string[]>;
  mapping: Record<string, string>;
  scenes: { message: string | null; reaction: string; frame: number; hash: string }[];
  solver: { message: string; reaction: string; a: number[]; b: number[]; s: number[] }[];
  traces: Record<string, [number, [number[], number[], number[], boolean], string][]>;
  text: { message: string; size: number; count: number; hash: string }[];
  envelopes: { a: Rect; b: Rect; shared: Record<string, Rect | null> };
};
const COLOURS = golden.colours as unknown as Colours;
const env = computeEnvelopes(lib);

const h = (b: Uint8Array) => createHash("sha256").update(b).digest("hex").slice(0, 16);
const ptsHash = (pts: readonly (readonly [number, number])[]) =>
  createHash("sha256").update(pts.map((p) => `${p[0]}:${p[1]}`).sort().join(",")).digest("hex").slice(0, 16);

describe("canonical library", () => {
  it("has 18 reactions, 624 frames, max 281 lit pixels, 150 ms frames", () => {
    expect(lib.reactions).toHaveLength(18);
    const frames = lib.reactions.flatMap((r) => r.frames);
    expect(frames).toHaveLength(624);
    expect(frames.every((f) => f.durationMs === 150)).toBe(true);
    expect(Math.max(...frames.map((f) => uniqueLitCount(f.masks)))).toBe(281);
  });
});

describe("browser vs Python reference renderer (square canvas)", () => {
  it("matches every frame on the stacked 64 x 64 canvas and in single-panel mode", () => {
    let checked = 0;
    for (const r of lib.reactions) {
      r.frames.forEach((f, n) => {
        const want = golden.hashes[`${r.id}:${n}`];
        expect(want, `${r.id}:${n} missing from golden`).toBeDefined();
        expect(h(composeLogical(f.masks, COLOURS, golden.scale_permille, { mode: "stacked" })), `${r.id}:${n} stacked`).toBe(want[0]);
        expect(h(composeLogical(f.masks, COLOURS, golden.scale_permille, { mode: "single" })), `${r.id}:${n} single`).toBe(want[1]);
        checked++;
      });
    }
    expect(checked).toBe(624);
  });

  it("composes the logical canvas at the sizes the physical display has", () => {
    const m = lib.reactions[0].frames[0].masks;
    expect(composeLogical(m, COLOURS, 100, { mode: "stacked" })).toHaveLength(64 * 64 * 3);
    expect(composeLogical(m, COLOURS, 100, { mode: "single" })).toHaveLength(64 * 32 * 3);
  });

  it("maps logical pixels to the hardware buffer exactly like the reference for every panel arrangement", () => {
    for (const top of [true, false])
      for (const rf of [true, false])
        for (const rb of [true, false]) {
          const parts: string[] = [];
          for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
            const p = logicalToHardware(x, y, "stacked", { topIsFar: top, rotateFar: rf, rotateBoard: rb })!;
            parts.push(`${p[0]}:${p[1]}`);
          }
          const got = createHash("sha256").update(parts.join(",")).digest("hex").slice(0, 16);
          expect(got, `${+top}${+rf}${+rb}`).toBe(golden.mapping[`${+top}${+rf}${+rb}`]);
        }
  });

  it("puts the corners and the rows beside the join where the owner's photo says the panels are", () => {
    const m = (x: number, y: number) => logicalToHardware(x, y);
    expect([m(0, 0), m(63, 0), m(0, 31), m(63, 31), m(0, 32), m(63, 32), m(0, 63), m(63, 63)]).toEqual([
      [63, 31], [0, 31], [63, 0], [0, 0], [64, 0], [127, 0], [64, 31], [127, 31],
    ]);
    expect(logicalToHardware(64, 0)).toBeNull();
    expect(logicalToHardware(0, 64)).toBeNull();
  });

  it("composes scenes with text and displaced characters identically", () => {
    expect(golden.scenes.length).toBeGreaterThan(30);
    for (const sc of golden.scenes) {
      const f = lib.byId[sc.reaction].frames[sc.frame];
      let hash: string;
      if (sc.message === null) {
        hash = h(composeLogical(f.masks, COLOURS, golden.scale_permille, { offA: [32, -3], offB: [-32, 35], extraS: [0, -9] }));
      } else {
        const t = layoutText(sc.message);
        if (!t.ok) throw new Error(t.error);
        const box = textBox(t.pixels, 64);
        const s = solve("stacked", box, env.a, env.b, env.shared[sc.reaction]);
        hash = h(composeLogical(f.masks, COLOURS, golden.scale_permille, { offA: s.a, offB: s.b, extraS: s.s, text: { pixels: t.pixels, colour: golden.text_colour, box } }));
      }
      expect(hash, `${sc.message} ${sc.reaction}:${sc.frame}`).toBe(sc.hash);
    }
  });
});

describe("layout engine parity", () => {
  it("computes the same movement envelopes as the packer wrote into the firmware manifest", () => {
    expect(env.a).toEqual(golden.envelopes.a);
    expect(env.b).toEqual(golden.envelopes.b);
    expect(env.shared).toEqual(golden.envelopes.shared);
  });

  it("solves the same target positions as the firmware for every case", () => {
    for (const c of golden.solver) {
      const t = layoutText(c.message);
      if (!t.ok) throw new Error(t.error);
      const s = solve("stacked", textBox(t.pixels, 64), env.a, env.b, env.shared[c.reaction]);
      expect([s.a, s.b, s.s], `${c.message} ${c.reaction}`).toEqual([c.a, c.b, c.s]);
    }
  });

  it("animates exactly like the firmware controller: same offsets, visibility and state at every sampled time", () => {
    const scripts: Record<string, [number, string | null, string][]> = {
      appear: [[0, "HELLO WORLD", "idle"]],
      appear_then_clear: [[0, "HELLO WORLD", "birthday"], [1000, null, "birthday"]],
      replace: [[0, "HELLO WORLD", "idle"], [1000, "HI", "idle"], [1900, "HELLO WORLD", "birthday"]],
      clear_mid_transition: [[0, "HI", "idle"], [200, null, "idle"]],
      reaction_change: [[0, "HELLO WORLD", "idle"], [1000, "HELLO WORLD", "weather_sun"], [2000, "HELLO WORLD", "birthday"]],
    };
    for (const [name, script] of Object.entries(scripts)) {
      const ctl = new LayoutController("stacked");
      const events = [
        ...script.map(([t, m, r]) => ({ t, k: 0, m, r })),
        ...golden.traces[name].map(([t]) => ({ t, k: 1, m: null as string | null, r: "" })),
      ].sort((x, y) => x.t - y.t || x.k - y.k);
      const got: [number, [Off, Off, Off, boolean], string][] = [];
      for (const e of events) {
        if (e.k === 0) {
          const pts = e.m ? (layoutText(e.m) as { ok: true; pixels: [number, number][] }).pixels : [];
          ctl.setScene(e.t, e.m ? textBox(pts, 64) : null, env.a, env.b, env.shared[e.r]);
        } else {
          const s = ctl.step(e.t);
          got.push([e.t, [s.a, s.b, s.s, s.textVisible], ctl.state]);
        }
      }
      expect(JSON.parse(JSON.stringify(got)), name).toEqual(golden.traces[name]);
    }
  });

  it("midpoint arithmetic floors like the firmware for negative offsets", () => {
    expect(midOffset([32, -2], [-32, 33])).toEqual([0, 15]);
    expect(midOffset([1, -3], [0, 0])).toEqual([0, -2]);
  });
});

describe("text layout", () => {
  it("matches every golden case pixel for pixel, including the automatic size", () => {
    for (const c of golden.text) {
      const r = layoutText(c.message);
      expect(r.ok, c.message).toBe(true);
      if (!r.ok) continue;
      expect(r.size, c.message).toBe(c.size);
      expect(r.pixels.length, c.message).toBe(c.count);
      expect(ptsHash(r.pixels), c.message).toBe(c.hash);
    }
  });

  it("puts HELLO WORLD on one centred line across the join: 90 pixels, rows 29 to 33", () => {
    const r = layoutText("hello world");
    if (!r.ok) throw new Error(r.error);
    const xs = r.pixels.map((p) => p[0]);
    const ys = r.pixels.map((p) => p[1]);
    expect(r.pixels).toHaveLength(90);
    expect(r.size).toBe(1);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([11, 52]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([29, 33]);
  });

  it("refuses what cannot fit rather than clipping it", () => {
    for (const m of ["NO <B>", "", "X".repeat(25), "A".repeat(24), "HELLO WORLD HELLO"]) expect(layoutText(m).ok, m).toBe(false);
    expect(layoutText("HELLO WORLD", 2).ok).toBe(false); // size two is too wide for the square
    expect(layoutText("HELLO WORLD", 3).ok).toBe(false);
    expect(layoutText("HI").ok && (layoutText("HI") as { size: number }).size).toBe(2);
  });
});

describe("safety behaviour", () => {
  it("colour scaling matches the firmware integer maths and is hard clamped", () => {
    expect(scaleColour([0xf0, 0xf5, 0xf1], 100)).toEqual([24, 25, 24]);
    expect(scaleColour([0xff, 0xb3, 0x4f], 100)).toEqual([26, 18, 8]);
    expect(clampScale(5000)).toBe(HARD_MAX_PERMILLE);
    expect(scaleColour([255, 255, 255], 1000)).toEqual(scaleColour([255, 255, 255], HARD_MAX_PERMILLE));
  });

  it("blackout is entirely black", () => {
    const m = lib.reactions[0].frames[0].masks as Masks;
    expect(composeLogical(m, COLOURS, 100, { blackout: true }).every((v) => v === 0)).toBe(true);
  });

  it("text pixels are never covered and no other pixel is drawn inside the reserved box", () => {
    const t = layoutText("HELLO WORLD");
    if (!t.ok) throw new Error(t.error);
    const box = textBox(t.pixels, 64)!;
    for (const r of lib.reactions) {
      const f = r.frames[Math.floor(r.frames.length / 2)];
      const s = solve("stacked", box, env.a, env.b, env.shared[r.id]);
      const buf = composeLogical(f.masks, ["#FF0000", "#00FF00", "#0000FF"], 1000, { offA: s.a, offB: s.b, extraS: s.s, text: { pixels: t.pixels, colour: "#FFFFFF", box } });
      const white = scaleColour([255, 255, 255], 1000);
      const text = new Set(t.pixels.map((p) => `${p[0]},${p[1]}`));
      for (let y = box[1]; y <= box[3]; y++) for (let x = box[0]; x <= box[2]; x++) {
        const o = (y * 64 + x) * 3;
        const lit = buf[o] | buf[o + 1] | buf[o + 2];
        if (text.has(`${x},${y}`)) expect([buf[o], buf[o + 1], buf[o + 2]], `${r.id} text pixel`).toEqual(white);
        else expect(lit, `${r.id} ${x},${y} must stay clear`).toBe(0);
      }
    }
  });
});
