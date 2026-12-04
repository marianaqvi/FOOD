import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { computeEnvelopes } from "@/lib/envelopes";
import { PreviewEngine, type PreviewScene } from "@/lib/preview-engine";
import { parseLibrary } from "@/lib/sprites";

const repo = resolve(__dirname, "..", "..");
const lib = parseLibrary(JSON.parse(readFileSync(resolve(repo, "assets/food_sheep_animation_assets.json"), "utf8")));
const env = computeEnvelopes(lib);
const base: PreviewScene = { reaction: "idle", speed: 1, cycles: 1, hold: false, message: null, messageColour: "#FFFFFF" };
const run = (e: PreviewEngine, from: number, to: number, step = 10) => {
  const out = [];
  for (let t = from; t <= to; t += step) out.push({ t, f: e.step(t) });
  return out;
};

describe("preview engine follows the display's rules", () => {
  it("plays a reaction once and then returns to idle by itself", () => {
    const wave = lib.byId["wave"].frames.length * 150;
    const e = new PreviewEngine(lib, env, { ...base, reaction: "wave" }, 0);
    const trace = run(e, 0, wave + 1000);
    expect(trace[5].f.reaction).toBe("wave");
    expect(trace[trace.length - 1].f.reaction).toBe("idle");
  });

  it("repeats for the chosen number of cycles, and hold keeps going until replayed", () => {
    const len = lib.byId["wave"].frames.length * 150;
    const three = new PreviewEngine(lib, env, { ...base, reaction: "wave", cycles: 3 }, 0);
    expect(run(three, 0, 3 * len - 100).every((x) => x.f.reaction === "wave")).toBe(true);
    expect(run(three, 3 * len, 3 * len + 600).some((x) => x.f.reaction === "idle")).toBe(true);
    const hold = new PreviewEngine(lib, env, { ...base, reaction: "dance", hold: true }, 0);
    expect(run(hold, 0, 20000).every((x) => x.f.reaction === "dance")).toBe(true);
  });

  it("slows a reaction down at half speed but never idle", () => {
    const half = new PreviewEngine(lib, env, { ...base, reaction: "wave", speed: 0.5 }, 0);
    const len = lib.byId["wave"].frames.length * 150;
    expect(run(half, 0, len * 2 - 200).every((x) => x.f.reaction === "wave")).toBe(true);
  });

  it("a message makes the sheep move first, and the text only appears once there is room", () => {
    const e = new PreviewEngine(lib, env, base, 0);
    e.step(0);
    e.setScene({ ...base, message: "HELLO WORLD" }, 100);
    const trace = run(e, 100, 1000);
    const firstText = trace.findIndex((x) => x.f.text !== null);
    expect(firstText).toBeGreaterThan(0);
    expect(trace[0].f.state).toBe("making_room");
    expect(trace.slice(0, firstText).every((x) => x.f.text === null)).toBe(true);
    const last = trace[trace.length - 1].f;
    expect(last.offA).toEqual([32, -2]);
    expect(last.offB).toEqual([-32, 33]);
    expect(last.text!.pixels).toHaveLength(90);
  });

  it("clearing the message sends the sheep home and removes the text at once", () => {
    const e = new PreviewEngine(lib, env, { ...base, message: "HELLO WORLD" }, 0);
    run(e, 0, 1000);
    e.setScene({ ...base, message: null }, 1000);
    expect(e.step(1000).text).toBeNull();
    const end = run(e, 1000, 2000).pop()!.f;
    expect([end.offA, end.offB, end.state]).toEqual([[32, 0], [-32, 32], "normal"]);
  });

  it("changing the reaction while a message is up keeps the text and respects the reserved area", () => {
    const e = new PreviewEngine(lib, env, { ...base, message: "HELLO WORLD" }, 0);
    run(e, 0, 1000);
    e.setScene({ ...base, reaction: "birthday", message: "HELLO WORLD" }, 1000);
    const trace = run(e, 1000, 2500);
    expect(trace.every((x) => x.f.text !== null)).toBe(true);
    expect(trace[trace.length - 1].f.offA).toEqual([32, -2]);
  });

  it("reports why a message cannot be shown and shows nothing for it", () => {
    const e = new PreviewEngine(lib, env, { ...base, message: "THIS MESSAGE IS FAR TOO LONG TO FIT" }, 0);
    const f = run(e, 0, 1000).pop()!.f;
    expect(f.text).toBeNull();
    expect(f.textError).toMatch(/1 to 24|too wide/);
  });

  it("replay restarts the reaction from its first frame", () => {
    const e = new PreviewEngine(lib, env, { ...base, reaction: "wave", hold: true }, 0);
    run(e, 0, 2000);
    e.replay(2000);
    expect(e.step(2000).reaction).toBe("wave");
  });

  it("survives rapid message, reaction and clear changes without breaking", () => {
    const e = new PreviewEngine(lib, env, base, 0);
    let t = 0;
    for (const [m, r] of [["HI", "dance"], [null, "wave"], ["HELLO WORLD", "birthday"], ["HELLO WORLD", "sleep"], [null, "idle"], ["OK!", "launch"]] as const) {
      e.setScene({ ...base, reaction: r, message: m }, t);
      t += 41;
      e.step(t);
    }
    const end = run(e, t, t + 3000).pop()!.f;
    expect(end.text).not.toBeNull();
    expect(end.state).toBe("text_visible");
  });
});
