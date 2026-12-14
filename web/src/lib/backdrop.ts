// Takeover visuals for the PREVIEW: the green gradient with black Mallow silhouettes, and the FOOD wordmark in
// black on the pink and lime gradient. The backdrops are the studio's two videos converted to 64 x 64 frames at
// 10 fps (scripts/convert_backdrops.swift: area-averaged, full video colours, no dimming). Until the frames have
// loaded, or if they cannot be fetched, a procedural approximation is drawn instead. The wordmark is the supplied
// FOOD logo reduced to 56 x 21 (shared/food_wordmark.json). None of this is drawn on the real panels yet: a full
// frame is far outside the firmware's power budget (assets/backdrops/manifest.json).
import wordmark from "../generated/food_wordmark.json";
import type { Pt } from "./world";

export const WORDMARK_W: number = wordmark.width;
export const WORDMARK_H: number = wordmark.height;
export const WORDMARK_X = Math.floor((64 - WORDMARK_W) / 2);
export const WORDMARK_Y = Math.floor((64 - WORDMARK_H) / 2);

export function wordmarkPixels(): Pt[] {
  const out: Pt[] = [];
  (wordmark.rows as string[]).forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] === "1") out.push([WORDMARK_X + x, WORDMARK_Y + y]);
  });
  return out;
}

type RGB = [number, number, number];
const lerp = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
function ramp(stops: [number, RGB][], v: number): RGB {
  const x = Math.max(0, Math.min(1, v));
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) return lerp(stops[i - 1][1], stops[i][1], (x - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]));
  }
  return stops[stops.length - 1][1];
}

const GREEN: [number, RGB][] = [[0, [0, 85, 48]], [0.55, [46, 124, 52]], [1, [112, 168, 64]]];
const FOOD: [number, RGB][] = [[0, [236, 182, 238]], [0.3, [223, 122, 250]], [0.62, [205, 148, 176]], [1, [188, 242, 45]]];

function fill(f: (x: number, y: number) => RGB): Uint8Array {
  const buf = new Uint8Array(64 * 64 * 3);
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 64; x++) {
      const c = f(x, y);
      const o = (y * 64 + x) * 3;
      buf[o] = Math.round(c[0]);
      buf[o + 1] = Math.round(c[1]);
      buf[o + 2] = Math.round(c[2]);
    }
  return buf;
}

const FPS = 10;
const FRAME_BYTES = 64 * 64 * 3;
const loaded: Record<string, Uint8Array | undefined> = {};
/** Fetch the converted video frames once. Safe to call repeatedly; resolves true when both are available. */
export async function loadBackdrops(): Promise<boolean> {
  try {
    await Promise.all(
      (["green", "food"] as const).map(async (name) => {
        if (loaded[name]) return;
        const r = await fetch(`/assets/backdrops/${name}.bin`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const buf = new Uint8Array(await r.arrayBuffer());
        if (buf.length === 0 || buf.length % FRAME_BYTES !== 0) throw new Error("unexpected size");
        loaded[name] = buf;
      }),
    );
    return true;
  } catch {
    return false;
  }
}
export const backdropsReady = () => !!(loaded.green && loaded.food);
export function setBackdropFramesForTest(name: "green" | "food", frames: Uint8Array | undefined) {
  loaded[name] = frames;
}
function videoFrame(name: "green" | "food", t: number): Uint8Array | null {
  const all = loaded[name];
  if (!all) return null;
  const n = all.length / FRAME_BYTES;
  const i = Math.floor(Math.max(0, t) / (1000 / FPS)) % n;
  return all.slice(i * FRAME_BYTES, (i + 1) * FRAME_BYTES); // a copy: callers draw onto it
}

/** The green gradient video, looping. t in milliseconds. */
export function greenBackdrop(t: number): Uint8Array {
  return videoFrame("green", t) ?? greenApprox(t);
}
/** The pink and lime gradient video, looping. */
export function foodBackdrop(t: number): Uint8Array {
  return videoFrame("food", t) ?? foodApprox(t);
}

function greenApprox(t: number): Uint8Array {
  return fill((x, y) => ramp(GREEN, (y / 63) * 0.82 + (x / 63) * 0.12 + 0.06 * Math.sin(t / 2600 + x / 11 + y / 17)));
}
function foodApprox(t: number): Uint8Array {
  return fill((x, y) => ramp(FOOD, x / 63 + 0.09 * Math.sin(t / 2200 + y / 14) + 0.04 * Math.sin(t / 1300 + x / 9)));
}
