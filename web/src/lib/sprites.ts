// Sprite decoding and the reference compositor for the browser.
// This MUST stay pixel-identical to scripts/reference_renderer.py (the firmware
// spec). tests/parity.test.ts checks every frame against hashes exported by the
// Python renderer. Masks are never modified, resampled or redrawn.
import limits from "../generated/limits.json";
import { CANVAS_H, HOME, midOffset, splitEffects, type Mode, type Off, type Pt, type Rect } from "./habitat";

// Three sizes, never interchangeable: the source ASSET frame (64 x 32, never resized), the LOGICAL canvas
// (64 x 64 stacked, or 64 x 32 in single-panel mode) and the HARDWARE framebuffer (128 x 32 chained).
export const ASSET_W = 64;
export const ASSET_H = 32;
export const HABITAT_W = ASSET_W;
export const HABITAT_H = ASSET_H;
export const ROW_BYTES = 8;
export const MASK_BYTES = 256;
export const LAYER_NAMES = ["sheep_a", "sheep_b", "effects"] as const;

export type Masks = readonly [Uint8Array, Uint8Array, Uint8Array];
export type Colours = readonly [string, string, string];

export interface Frame {
  durationMs: number;
  masks: Masks;
}
export interface Reaction {
  id: string;
  label: string;
  description: string;
  frames: Frame[];
}
export interface Library {
  reactions: Reaction[];
  byId: Record<string, Reaction>;
}

export const LIMITS = limits;
export const HARD_MAX_PERMILLE: number = limits.rgb_scale.hard_max_permille;
export const MAX_LIT: number = limits.max_lit_habitat_pixels;

export function decodeBase64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const POP = Array.from({ length: 256 }, (_, i) => {
  let n = 0;
  for (let v = i; v; v >>= 1) n += v & 1;
  return n;
});

export function uniqueLitCount(masks: Masks): number {
  let n = 0;
  for (let i = 0; i < MASK_BYTES; i++) n += POP[masks[0][i] | masks[1][i] | masks[2][i]];
  return n;
}

/** Decode and validate the canonical JSON. Throws on any invariant violation. */
export function parseLibrary(json: unknown): Library {
  const d = json as Record<string, any>;
  if (d?.width !== HABITAT_W || d?.height !== HABITAT_H) throw new Error("unexpected sprite dimensions");
  if (JSON.stringify(d.layers) !== JSON.stringify(LAYER_NAMES)) throw new Error("unexpected layers");
  const ids: string[] = limits.reaction_ids;
  if (JSON.stringify(Object.keys(d.animations)) !== JSON.stringify(ids)) throw new Error("reaction IDs differ from limits");
  const reactions: Reaction[] = [];
  for (const id of ids) {
    const frames: Frame[] = (d.animations[id] as unknown[][]).map((rec, n) => {
      const where = `${id}[${n}]`;
      if (!Array.isArray(rec) || rec.length !== 4) throw new Error(`${where}: bad frame`);
      const durationMs = rec[0] as number;
      if (!Number.isInteger(durationMs) || durationMs < 1) throw new Error(`${where}: bad duration`);
      const masks = [1, 2, 3].map((i) => decodeBase64(rec[i] as string)) as unknown as Masks;
      for (const m of masks) if (m.length !== MASK_BYTES) throw new Error(`${where}: mask is not ${MASK_BYTES} bytes`);
      if (uniqueLitCount(masks) > MAX_LIT) throw new Error(`${where}: exceeds ${MAX_LIT} lit pixels`);
      return { durationMs, masks };
    });
    reactions.push({ id, label: d.labels[id], description: d.descriptions[id], frames });
  }
  return { reactions, byId: Object.fromEntries(reactions.map((r) => [r.id, r])) };
}

export function pixelSet(mask: Uint8Array, x: number, y: number): boolean {
  return (mask[y * ROW_BYTES + (x >> 3)] & (0x80 >> (x & 7))) !== 0;
}

export function parseHex(colour: string): [number, number, number] {
  if (!/^#[0-9a-fA-F]{6}$/.test(colour)) throw new Error(`colour must be #RRGGBB: ${colour}`);
  const v = parseInt(colour.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function clampScale(permille: number): number {
  return Math.max(0, Math.min(Math.trunc(permille), HARD_MAX_PERMILLE));
}

/** Integer-only, identical to the firmware: (c * p + 500) / 1000, floored. */
export function scaleColour(rgb: readonly number[], permille: number, clamp = true): [number, number, number] {
  const p = clamp ? clampScale(permille) : Math.max(0, Math.min(Math.trunc(permille), 1000));
  return rgb.map((c) => Math.floor((c * p + 500) / 1000)) as [number, number, number];
}

export interface TextOverlay {
  pixels: readonly Pt[];
  colour: string;
  box: Rect | null; // non-text pixels inside this box are suppressed so the text is never covered
}
export interface SceneOptions {
  mode?: Mode;
  offA?: Off;
  offB?: Off;
  extraS?: Off;
  text?: TextOverlay | null;
  blackout?: boolean;
  clamp?: boolean; // false is for the on-screen preview only and never models hardware
}

export function litPixels(mask: Uint8Array): Pt[] {
  const out: Pt[] = [];
  for (let y = 0; y < ASSET_H; y++) for (let x = 0; x < ASSET_W; x++) if (mask[y * ROW_BYTES + (x >> 3)] & (0x80 >> (x & 7))) out.push([x, y]);
  return out;
}

/**
 * One frame on the LOGICAL canvas (64 x 64, or 64 x 32 in single mode) as RGB bytes, row-major. Mirrors
 * scripts/reference_renderer.compose_logical: sheep A and B are shifted as whole blocks (never scaled),
 * effects follow the sheep they sit with, shared effects follow the midpoint, text is drawn last and keeps
 * its box clear. Layer order, later over earlier: A, B, effects (A-owned, B-owned, shared), text.
 */
export function composeLogical(masks: Masks, colours: Colours, scalePermille: number, opts: SceneOptions = {}): Uint8Array {
  const mode = opts.mode ?? "stacked";
  const h = CANVAS_H[mode];
  const offA = opts.offA ?? HOME[mode][0];
  const offB = opts.offB ?? HOME[mode][1];
  const extra = opts.extraS ?? [0, 0];
  const buf = new Uint8Array(ASSET_W * h * 3);
  if (opts.blackout) return buf;
  const clamp = opts.clamp ?? true;
  const [ra, rb, rf] = colours.map((c) => scaleColour(parseHex(c), scalePermille, clamp));
  const box = opts.text?.box ?? null;
  const put = (pts: readonly Pt[], off: Off, rgb: readonly number[]) => {
    for (const [sx, sy] of pts) {
      const x = sx + off[0];
      const y = sy + off[1];
      if (x < 0 || x >= ASSET_W || y < 0 || y >= h) continue;
      if (box && x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]) continue;
      const o = (y * ASSET_W + x) * 3;
      buf[o] = rgb[0];
      buf[o + 1] = rgb[1];
      buf[o + 2] = rgb[2];
    }
  };
  put(litPixels(masks[0]), offA, ra);
  put(litPixels(masks[1]), offB, rb);
  const fx = splitEffects(litPixels(masks[2]));
  const mid = midOffset(offA, offB);
  put(fx.a, offA, rf);
  put(fx.b, offB, rf);
  put(fx.s, [mid[0] + extra[0], mid[1] + extra[1]], rf);
  if (opts.text) {
    const [r, g, b] = scaleColour(parseHex(opts.text.colour), scalePermille, clamp);
    for (const [x, y] of opts.text.pixels) {
      if (x < 0 || x >= ASSET_W || y < 0 || y >= h) continue;
      const o = (y * ASSET_W + x) * 3;
      buf[o] = r;
      buf[o + 1] = g;
      buf[o + 2] = b;
    }
  }
  return buf;
}

export interface Topology {
  topIsFar: boolean;
  rotateFar: boolean;
  rotateBoard: boolean;
}
export const DEFAULT_TOPOLOGY: Topology = { topIsFar: true, rotateFar: true, rotateBoard: false };

/**
 * Hardware (column, row) of a logical pixel, or null off the canvas. Far panel = hardware columns 0-63,
 * board panel = 64-127; logical rows 0-31 are the top panel and 32-63 the bottom one; each panel is rotated
 * on its own, never the whole canvas. Mirrors reference_renderer.logical_to_hardware and renderer._plot.
 */
export function logicalToHardware(x: number, y: number, mode: Mode = "stacked", t: Topology = DEFAULT_TOPOLOGY): [number, number] | null {
  if (mode === "single") return x >= 0 && x < ASSET_W && y >= 0 && y < ASSET_H ? [x, y] : null;
  if (x < 0 || x >= ASSET_W || y < 0 || y >= 64) return null;
  const top = y < ASSET_H;
  const ly = top ? y : y - ASSET_H;
  const far = top === t.topIsFar;
  const rot = far ? t.rotateFar : t.rotateBoard;
  const base = far ? 0 : 64;
  return rot ? [base + (ASSET_W - 1 - x), ASSET_H - 1 - ly] : [base + x, ly];
}
