import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Bounce, groups } from "../src/lib/bounce";
import { VoteScene } from "../src/lib/vote";
import type { Group } from "../src/lib/tennis";
import type { Pt } from "../src/lib/world";

const golden = JSON.parse(readFileSync(join(__dirname, "../../tests/golden/games_hashes.json"), "utf8"));

const unique = (pts: Pt[]) => [...new Map(pts.map((p) => [p[0] * 1000 + p[1], p])).values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const tidy = (g: Group[]) => g.map(([pts, c, t]) => [unique(pts), c, t]);
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);

describe("Bounce matches the board's engine", () => {
  for (const s of golden.bounce) {
    it(`seed ${s.seed}`, () => {
      const m = new Bounce(s.seed, s.name);
      const hashes: string[] = [];
      for (let i = 0; i < s.steps; i++) {
        m.setInput(0, s.held[i]);
        if (i === 70 && s.script !== "follow") m.pause(true);
        if (i === 95 && s.script !== "follow") m.pause(false);
        m.step();
        if (i % 25 === 24) {
          const v = m.view();
          hashes.push(digest([v.p, v.t, v.a, v.o, v.s, v.y, v.c, v.n, tidy(groups(v, [golden.colour, golden.colour]))]));
        }
      }
      expect(hashes).toEqual(s.hashes);
      expect({ p: m.view().p, s: m.view().s[0] }).toEqual(s.final);
    });
  }
});

describe("This or That matches the board's drawing", () => {
  for (const s of golden.vote) {
    it(s.question, () => {
      const scene = new VoteScene();
      const data = { q: s.question, l: s.left, r: s.right, m: s.people.map((p: { c: string; s: number }) => ({ ...p })) };
      scene.set(data);
      const hashes: string[] = [];
      for (let i = 0; i < s.steps; i++) {
        for (const [who, side] of s.changes[String(i)] ?? []) {
          data.m[who].s = side;
          scene.set(data);
        }
        scene.step();
        const [g, q] = scene.groups();
        if (i % 10 === 9) hashes.push(digest([tidy(g), unique(q)]));
      }
      expect(hashes).toEqual(s.hashes);
    });
  }
});
