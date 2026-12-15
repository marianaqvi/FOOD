import { describe, expect, it } from "vitest";
import { MIRROR_DELAY_MS, WorldMirror, advancePose } from "../src/lib/mirror";
import { WorldPreview } from "../src/lib/preview-world";
import { validateWorldSnapshot, type WorldSnapshot } from "../src/lib/schema";
import { World } from "../src/lib/world";

const snap = (w: World, bd: "green" | "food" | null = null): WorldSnapshot => ({ t: w.t, r: w.raining, bd, a: w.agents.map((a) => ({ id: a.id, x: a.x, y: a.y, face: a.face as 1 | -1, st: a.st, clip: a.clip, fi: a.fi, ft: a.ft })) });

describe("the mirror of the display", () => {
  it("follows the board's real state, 2.6 s late, to within a pixel or two", () => {
    const w = new World(7);
    for (const id of ["a", "b", "c", "d"]) w.add(id, false);
    const history: Record<number, ReturnType<World["snapshot"]>> = {};
    const m = new WorldMirror();
    let worst = 0;
    let samples = 0;
    let poseSame = 0;
    const start = 1_000_000; // browser clock when the run began
    for (let step = 0; step < 20 * 90; step++) {
      w.step();
      history[w.t] = w.snapshot();
      const nowBrowser = start + w.t;
      if (w.t % 2000 === 0) m.push(snap(w), nowBrowser);
      if (step > 20 * 12 && step % 7 === 0) {
        const v = m.at(nowBrowser, 7);
        expect(v).not.toBeNull();
        const want = history[Math.round(v!.displayT / 50) * 50];
        if (!want) continue;
        for (const row of want) {
          const got = v!.world.agents.find((a) => a.id === row[0]);
          if (!got) continue;
          worst = Math.max(worst, Math.abs(got.x - (row[1] as number)), Math.abs(got.y - (row[2] as number)));
          samples++;
          if (got.clip === row[5] && got.fi === row[6]) poseSame++;
        }
      }
    }
    expect(samples).toBeGreaterThan(400);
    expect(worst).toBeLessThanOrEqual(6); // a bend in a path between two snapshots can cut a corner for a moment
    expect(poseSame / samples).toBeGreaterThan(0.8);
  });

  it("is fresh only while snapshots keep arriving, and a restarted board starts a new picture", () => {
    const m = new WorldMirror();
    const w = new World(1);
    w.add("a", false);
    for (let i = 0; i < 80; i++) w.step();
    m.push(snap(w), 5000);
    expect(m.fresh(6000)).toBe(true);
    expect(m.fresh(5000 + 9000)).toBe(false);
    m.push(snap(w), 5100); // the same world clock again is ignored
    const w2 = new World(1);
    w2.add("a", false);
    m.push(snap(w2), 20000); // world clock went backwards: the board restarted
    expect(m.fresh(20500)).toBe(true);
  });

  it("plays a pose forward the way the board does", () => {
    expect(advancePose("walk", 0, 0, 150)).toEqual([1, 0]);
    expect(advancePose("walk", 1, 100, 100)).toEqual([0, 50]); // loops
    const [fi] = advancePose("wave", 0, 0, 100000);
    expect(fi).toBe(5); // a one-shot ends on its last frame
    expect(advancePose("not-a-clip", 3, 20, 500)).toEqual([3, 20]);
  });

  it("the page draws the mirror when it is live and its own simulation when it is not", () => {
    const p = new WorldPreview();
    p.sync(7, [{ id: "a", name: "A", color: "#FF0000" }], "#E8D68F");
    const board = new World(7);
    board.add("a", false);
    board.agents[0].x = 40;
    board.agents[0].y = 48;
    const m = new WorldMirror();
    for (let i = 0; i < 100; i++) board.step();
    m.push(snap(board), 10_000);
    m.push({ ...snap(board), t: board.t + 2000 }, 12_000);
    p.mirror = m;
    const f = p.frame(null, false, undefined, 12_000 + MIRROR_DELAY_MS);
    expect(p.live).toBe(true);
    const reds = [];
    for (let i = 0; i < 64 * 64; i++) if (f[i * 3] === 255 && f[i * 3 + 1] === 0) reds.push(i);
    expect(reds.length).toBeGreaterThan(30);
    expect(reds.every((i) => i % 64 >= 38 && i % 64 <= 50 && Math.floor(i / 64) >= 46)).toBe(true); // drawn where the BOARD has it
    p.frame(null, false, undefined, 12_000 + 60_000); // no news for a minute
    expect(p.live).toBe(false);
  });

  it("validates what a board may post", () => {
    const ok = { t: 5000, r: false, bd: null, a: [["maria-1", 20, 10, 1, 1, "walk", 1, 40]] };
    expect(validateWorldSnapshot(ok).ok).toBe(true);
    const bad = [
      { ...ok, a: [["maria-1", 20, 10, 1, 1, "moonwalk", 1, 40]] }, { ...ok, a: [["x y", 20, 10, 1, 1, "walk", 1, 40]] },
      { ...ok, a: [["a", 200, 10, 1, 1, "walk", 1, 40]] }, { ...ok, a: [["a", 20, 10, 0, 1, "walk", 1, 40]] }, { ...ok, a: [["a", 20, 10, 1, 9, "walk", 1, 40]] },
      { ...ok, a: Array(6).fill(["a", 1, 1, 1, 1, "walk", 1, 1]) }, { ...ok, bd: "disco" }, { ...ok, r: "yes" }, { ...ok, extra: 1 }, { ...ok, t: -1 }, "x", null,
    ];
    for (const b of bad) expect(validateWorldSnapshot(b).ok, JSON.stringify(b)).toBe(false);
  });
});
