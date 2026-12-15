import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Match, groups } from "../src/lib/tennis";
import limits from "../../shared/limits.json";

const golden = JSON.parse(readFileSync(join(__dirname, "../../tests/golden/tennis_hashes.json"), "utf8"));

const digest = (m: Match) => {
  const v = m.view();
  const g = groups(v, golden.colours).map(([pts, c, t]) => {
    const unique = [...new Map(pts.map((p) => [p[0] * 1000 + p[1], p])).values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return [unique, c, t];
  });
  return createHash("sha256").update(JSON.stringify([v.p, v.t, v.a, v.b, v.o, v.s, v.w, v.y, v.c, g])).digest("hex").slice(0, 16);
};

describe("tennis matches the board's engine", () => {
  for (const s of golden.scenarios) {
    it(`seed ${s.seed}`, () => {
      const m = new Match(s.seed, s.solo);
      const hashes: string[] = [];
      let biggest = 0;
      for (let i = 0; i < s.steps; i++) {
        for (const side of [0, 1]) m.setInput(side, s.pattern[(Math.floor(i / 14) + side * 3) % s.pattern.length]);
        const a = s.actions[String(i)];
        if (a === "pause") m.pause(true);
        else if (a === "resume") m.pause(false);
        else if (a) m.end(a);
        m.step();
        const lit = new Set(groups(m.view(), golden.colours).flatMap(([pts]) => pts.map((p) => `${p[0]},${p[1]}`)));
        biggest = Math.max(biggest, lit.size);
        if (i % 25 === 24) hashes.push(digest(m));
      }
      expect(hashes).toEqual(s.hashes);
      expect({ p: m.view().p, s: m.view().s, w: m.view().w }).toEqual(s.final);
      expect(biggest).toBeLessThanOrEqual(limits.max_lit_habitat_pixels);
    });
  }
});
