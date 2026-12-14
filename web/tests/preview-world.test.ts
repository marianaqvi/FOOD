import { describe, expect, it } from "vitest";
import { backdropsReady, foodBackdrop, greenBackdrop, setBackdropFramesForTest, WORDMARK_H, WORDMARK_W, WORDMARK_X, WORDMARK_Y, wordmarkPixels } from "../src/lib/backdrop";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { WorldPreview, messagePixels } from "../src/lib/preview-world";
import { ENTER, LEAVE, ZONE } from "../src/lib/world";

const R = (id: string, name: string, color = "#F0F5F1") => ({ id, name, color });
const px = (buf: Uint8Array, x: number, y: number) => [buf[(y * 64 + x) * 3], buf[(y * 64 + x) * 3 + 1], buf[(y * 64 + x) * 3 + 2]];
const lit = (buf: Uint8Array) => {
  const out: [number, number][] = [];
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) if (px(buf, x, y).some((v) => v > 0)) out.push([x, y]);
  return out;
};
const insideZone = (x: number, y: number) => x >= ZONE[0] && x <= ZONE[2] && y >= ZONE[1] && y <= ZONE[3];
function runFor(p: WorldPreview, ms: number) {
  for (let t = 0; t < ms; t += 25) p.advance(25);
}

describe("message in the reserved zone", () => {
  it("HELLO WORLD is 90 pixels, one line, centred, inside x 10..53", () => {
    const r = messagePixels("hello world");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.pixels.length).toBe(90);
    const xs = r.pixels.map((p) => p[0]);
    const ys = r.pixels.map((p) => p[1]);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([11, 52]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([29, 33]);
  });
  it("refuses a message wider than the zone, with a reason", () => {
    const r = messagePixels("ABCDEFGHIJKLM");
    expect(r.ok).toBe(false);
  });
});

describe("FOOD wordmark", () => {
  it("is the supplied logo at 56 x 21, centred, with proportions preserved", () => {
    expect([WORDMARK_W, WORDMARK_H]).toEqual([56, 21]);
    expect([WORDMARK_X, WORDMARK_Y]).toEqual([4, 21]);
    const pts = wordmarkPixels();
    expect(pts.length).toBeGreaterThan(450);
    expect(Math.min(...pts.map((p) => p[0]))).toBe(4);
    expect(Math.max(...pts.map((p) => p[0]))).toBe(59);
    expect(1670 / 628).toBeCloseTo(WORDMARK_W / WORDMARK_H, 0);
  });
});

describe("world preview", () => {
  it("the first roster appears at once; a later Mallow walks in; a recolour changes nothing else; a removal walks off", () => {
    const p = new WorldPreview();
    p.sync(7, [R("a", "A"), R("b", "B")], "#E8D68F");
    expect(p.world.agents.length).toBe(2);
    expect(p.world.agents.every((a) => a.st !== ENTER)).toBe(true);
    runFor(p, 4000);
    const before = p.world.agents.map((a) => [a.id, a.x, a.y]);
    p.sync(7, [R("a", "A"), R("b", "B"), R("c", "C", "#FF6FA5")], "#E8D68F");
    expect(p.world.get("c")!.st).toBe(ENTER);
    expect(p.world.agents.filter((a) => a.id !== "c").map((a) => [a.id, a.x, a.y])).toEqual(before);
    p.sync(7, [R("a", "A", "#00FF00"), R("b", "B"), R("c", "C", "#FF6FA5")], "#E8D68F");
    expect(p.world.agents.length).toBe(3);
    expect(p.world.get("a")!.st).not.toBe(ENTER);
    p.sync(7, [R("a", "A", "#00FF00"), R("b", "B")], "#E8D68F");
    expect(p.world.get("c")!.st).toBe(LEAVE);
  });

  it("draws the chosen colour (not the dimmed hardware one) and keeps the reserved zone empty except for the message", () => {
    const p = new WorldPreview();
    p.sync(3, [R("a", "A", "#FF0000"), R("b", "B", "#00FF00")], "#E8D68F");
    p.setEnvironment(null, false);
    runFor(p, 3000);
    const msg = messagePixels("hello world");
    if (!msg.ok) throw new Error("layout");
    const buf = p.frame({ pixels: msg.pixels, colour: "#FFFFFF" });
    const reds = lit(buf).filter(([x, y]) => px(buf, x, y).join() === "255,0,0");
    expect(reds.length).toBeGreaterThan(30);
    const inZone = lit(buf).filter(([x, y]) => insideZone(x, y));
    expect(inZone.length).toBe(90);
    expect(new Set(inZone.map(([x, y]) => px(buf, x, y).join()))).toEqual(new Set(["255,255,255"]));
  });

  it("green takeover: gradient behind, Mallows and message as black silhouettes", () => {
    const p = new WorldPreview();
    p.sync(3, [R("a", "A", "#FF0000"), R("b", "B")], "#E8D68F");
    runFor(p, 2000);
    const buf = p.frame(null, false, "green");
    const [r, g, b] = px(buf, 32, 2);
    expect(g).toBeGreaterThan(r);
    expect(g).toBeGreaterThan(b);
    const dark = lit(buf).filter(([x, y]) => px(buf, x, y).every((v) => v < 20));
    expect(dark.length).toBeGreaterThan(80); // the bodies
    expect(px(buf, 0, 0).some((v) => v > 20)).toBe(true);
  });

  it("FOOD takeover: black wordmark centred on the pink and lime gradient; the world is hidden, not reset", () => {
    const p = new WorldPreview();
    p.sync(3, [R("a", "A"), R("b", "B")], "#E8D68F");
    runFor(p, 2000);
    const snap = JSON.stringify(p.world.snapshot());
    const buf = p.frame(null, false, "food");
    const dark = lit(buf).filter(([x, y]) => px(buf, x, y).every((v) => v < 30));
    expect(dark.length).toBe(wordmarkPixels().length);
    expect(px(buf, 1, 1)[0]).toBeGreaterThan(150);
    expect(JSON.stringify(p.world.snapshot())).toBe(snap);
  });

  it("London time and weather drive the takeover and the mood", () => {
    const p = new WorldPreview();
    p.sync(1, [R("a", "A")], "#E8D68F");
    p.setEnvironment(Date.parse("2026-12-07T09:15:30Z"), true);
    expect(p.takeover).toBe("green");
    expect(p.world.raining).toBe(true);
    p.setEnvironment(Date.parse("2026-12-07T09:30:10Z"), false);
    expect(p.takeover).toBe("food");
    p.setEnvironment(Date.parse("2026-12-05T12:00:00Z"), false);
    expect([p.takeover, p.world.activity]).toEqual([null, 20]);
    p.setEnvironment(null, false);
    expect([p.takeover, p.world.activity]).toEqual([null, 60]);
  });

  it("a long gap (hidden tab) is dropped, never fast-forwarded", () => {
    const p = new WorldPreview();
    p.sync(1, [R("a", "A")], "#E8D68F");
    const t0 = p.world.t;
    p.advance(600000);
    expect(p.world.t - t0).toBeLessThanOrEqual(200);
  });
});

describe("converted gradient videos", () => {
  const load = (n: "green" | "food") => new Uint8Array(readFileSync(resolve(__dirname, `../../assets/backdrops/${n}.bin`)));
  const manifest = JSON.parse(readFileSync(resolve(__dirname, "../../assets/backdrops/manifest.json"), "utf8"));

  it("the converted frames match their manifest and play as a loop at 10 fps, as copies", () => {
    for (const n of ["green", "food"] as const) {
      const frames = load(n);
      expect(frames.length).toBe(manifest.backdrops[n].frames * 12288);
      setBackdropFramesForTest(n, frames);
    }
    expect(backdropsReady()).toBe(true);
    const f0 = greenBackdrop(0);
    expect(Array.from(f0.slice(0, 12288))).toEqual(Array.from(load("green").slice(0, 12288)));
    f0[0] = 7; // painting on a returned frame must never damage the stored video
    expect(greenBackdrop(0)[0]).toBe(load("green")[0]);
    expect(Array.from(greenBackdrop(100).slice(0, 30))).toEqual(Array.from(load("green").slice(12288, 12288 + 30))); // 100 ms later: frame 1
    expect(Array.from(greenBackdrop(10000).slice(0, 30))).toEqual(Array.from(load("green").slice(0, 30))); // 10 s: back to the start
    expect(Array.from(foodBackdrop(5000).slice(0, 30))).toEqual(Array.from(foodBackdrop(0).slice(0, 30)));
    const g = greenBackdrop(0);
    const top = [g[0], g[1], g[2]];
    const bottom = [g[63 * 64 * 3], g[63 * 64 * 3 + 1], g[63 * 64 * 3 + 2]];
    expect(top[1]).toBeGreaterThan(top[0]); // green, darker at the top
    expect(bottom[1]).toBeGreaterThan(top[1]);
    const d = foodBackdrop(0);
    expect(d[(32 * 64 + 2) * 3]).toBeGreaterThan(d[(32 * 64 + 2) * 3 + 1]); // pink on the left
    expect(d[(32 * 64 + 61) * 3 + 1]).toBeGreaterThan(d[(32 * 64 + 61) * 3 + 2] + 100); // lime on the right
  });

  it("the manifest states why the gradients stay off on the panels: a full frame is far beyond the firmware budget", () => {
    for (const n of ["green", "food"] as const) {
      expect(manifest.backdrops[n].worst_cost_full).toBeGreaterThan(manifest.frame_budget * 20);
      expect(manifest.backdrops[n].scale_that_fits_budget_permille).toBeLessThan(50);
    }
    setBackdropFramesForTest("green", undefined);
    setBackdropFramesForTest("food", undefined);
    expect(backdropsReady()).toBe(false);
    expect(greenBackdrop(0).length).toBe(12288); // the approximation takes over without error
  });
});
