// The browser's Mallow world must make the SAME decisions and draw the SAME frames as firmware/world.py.
// tests/golden/world_hashes.json is exported from the Python code (scripts/export_world_golden.py).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ANIMS, World, ZONE, composeWorld, layers } from "../src/lib/world";

const golden = JSON.parse(readFileSync(resolve(__dirname, "../../tests/golden/world_hashes.json"), "utf8"));

function fnv(h: number, text: string): number {
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h;
}
const snapStr = (w: World) => w.snapshot().map((r) => `${r[0]},${r[1]},${r[2]},${r[3]},${r[4]},${r[5]},${r[6]}`).join(";");

function frameStr(w: World, text: [number, number][] | null): string {
  const f = composeWorld(layers(w, golden.colours), text, "#F0F5F1", 200, ZONE);
  if (!f.pixels) return "REJECTED";
  const px = [...f.pixels.entries()].map(([k, c]) => {
    const [x, y] = k.split(",").map(Number);
    return { x, y, c };
  });
  px.sort((a, b) => a.y - b.y || a.x - b.x);
  return `L${f.lit},T${f.text},C${f.cost}|` + px.map((p) => `${p.x},${p.y},${p.c[0]},${p.c[1]},${p.c[2]}`).join(";");
}

describe("world parity with the firmware", () => {
  for (const sc of golden.scenarios) {
    it(`${sc.name}: every tick and every ${golden.frame_every}th composed frame match Python`, () => {
      const w = new World(sc.seed);
      const events = new Map<number, any[][]>();
      for (const e of sc.events) events.set(e[0], [...(events.get(e[0]) ?? []), e.slice(1)]);
      let trace = 2166136261;
      let frames = 2166136261;
      const checkpoints: Record<string, string> = {};
      let peak = 0;
      for (let t = 0; t < sc.ticks; t++) {
        for (const op of events.get(t) ?? []) {
          if (op[0] === "add") w.add(op[1], op[2]);
          else if (op[0] === "env") w.setEnv(op[1], op[2]);
          else if (op[0] === "remove") w.remove(op[1]);
        }
        w.step();
        const s = snapStr(w);
        trace = fnv(trace, s + "\n");
        if (t % 1000 === 999) {
          checkpoints[String(t)] = s;
          // a readable early failure: the first checkpoint that differs
          expect(s, `checkpoint ${t}`).toBe(sc.checkpoints[String(t)]);
        }
        if (t % golden.frame_every === 0) {
          const f = frameStr(w, t >= sc.text_from ? golden.text : null);
          frames = fnv(frames, f + "\n");
          if (f !== "REJECTED") peak = Math.max(peak, Number(f.split(",")[0].slice(1)));
        }
      }
      expect(snapStr(w)).toBe(sc.final);
      expect(trace).toBe(sc.trace_hash);
      expect(frames).toBe(sc.frames_hash);
      expect(peak).toBe(sc.peak_lit);
    });
  }

  it("the canonical animation envelopes match what the firmware packer computed", () => {
    const py = readFileSync(resolve(__dirname, "../../firmware/mallowdata.py"), "utf8");
    for (const [name, a] of Object.entries(ANIMS)) {
      const m = py.match(new RegExp(`'${name}': \\((?:True|False), .*, \\((-?\\d+), (-?\\d+), (-?\\d+), (-?\\d+)\\)\\),\\n`));
      expect(m, name).not.toBeNull();
      expect(a.env, name).toEqual([Number(m![1]), Number(m![2]), Number(m![3]), Number(m![4])]);
    }
  });
});
