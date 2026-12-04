// Text layout on the LOGICAL canvas. The Python twin is firmware/textlayout.py; tests/golden keeps the two
// pixel-identical. Capitals only, 3 x 5 font from shared/font.json, 1 pixel between letters, scaled by size
// (1 or 2; 0 = automatic: the largest that fits on one line within the pixel budget), one horizontal line
// centred on the canvas (on the 64 x 64 square that is the join between the two panels), never clipped.
import font from "../generated/font.json";
import limits from "../generated/limits.json";

export const TEXT_MAX_CHARS: number = font.max_chars;
export const TEXT_SIZES: readonly number[] = font.sizes;
export const AUTO_SIZE = 0;
export const MAX_TEXT_PIXELS: number = limits.max_text_pixels;
export const ALLOWED_CHARS: string = Object.keys(font.glyphs).filter((c) => c !== " ").sort().join("");

const GLYPHS = font.glyphs as Record<string, string[]>;

export type TextPixels = [number, number][];
export type LayoutResult = { ok: true; pixels: TextPixels; message: string; size: number } | { ok: false; error: string };

export function normaliseMessage(message: string): { ok: true; message: string } | { ok: false; error: string } {
  const msg = message.trim().toUpperCase();
  if (msg.length < 1 || msg.length > TEXT_MAX_CHARS) return { ok: false, error: `1 to ${TEXT_MAX_CHARS} characters` };
  for (const c of msg) if (!(c in GLYPHS)) return { ok: false, error: `"${c}" is not in the font (use letters, numbers and . , ! ? - : ' + /)` };
  return { ok: true, message: msg };
}

function pixelsFor(msg: string, size: number, w: number, h: number): { ok: true; pixels: TextPixels } | { ok: false; error: string } {
  let cols = 0;
  for (const c of msg) cols += GLYPHS[c][0].length;
  const total = (cols + font.gap * (msg.length - 1)) * size;
  const th = font.height * size;
  if (total > w) return { ok: false, error: "text is too wide for the display" };
  if (th > h) return { ok: false, error: "text is too tall for the display" };
  const x0 = Math.floor((w - total) / 2);
  const y0 = Math.floor((h - th) / 2);
  const pixels: TextPixels = [];
  let x = x0;
  for (const c of msg) {
    const rows = GLYPHS[c];
    for (let gy = 0; gy < font.height; gy++)
      for (let gx = 0; gx < rows[gy].length; gx++)
        if (rows[gy][gx] === "X")
          for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) pixels.push([x + gx * size + dx, y0 + gy * size + dy]);
    x += (rows[0].length + font.gap) * size;
  }
  if (pixels.length > MAX_TEXT_PIXELS) return { ok: false, error: `text lights ${pixels.length} pixels, the limit is ${MAX_TEXT_PIXELS}` };
  return { ok: true, pixels };
}

export function layoutText(message: string, size = AUTO_SIZE, w = 64, h = 64): LayoutResult {
  const n = normaliseMessage(message);
  if (!n.ok) return n;
  if (size === AUTO_SIZE) {
    let err = "";
    for (const s of [2, 1]) {
      const r = pixelsFor(n.message, s, w, h);
      if (r.ok) return { ok: true, pixels: r.pixels, message: n.message, size: s };
      if (!err || s === 1) err = r.error;
    }
    return { ok: false, error: err };
  }
  if (!TEXT_SIZES.includes(size)) return { ok: false, error: "size must be automatic, 1 or 2" };
  const r = pixelsFor(n.message, size, w, h);
  return r.ok ? { ok: true, pixels: r.pixels, message: n.message, size } : r;
}
