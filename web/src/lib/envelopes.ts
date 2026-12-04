// Movement envelopes for the adaptive layout, computed from the canonical animation JSON exactly as
// scripts/pack_assets.layout_envelopes does for the firmware manifest (tests keep the two identical).
import { splitEffects, type Pt, type Rect } from "./habitat";
import { litPixels, type Library } from "./sprites";

export interface Envelopes {
  a: Rect | null;
  b: Rect | null;
  shared: Record<string, Rect | null>;
}

const rect = (pts: readonly (readonly [number, number])[]): Rect | null => {
  if (!pts.length) return null;
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
};

export function computeEnvelopes(lib: Library): Envelopes {
  const pa: Pt[] = [];
  const pb: Pt[] = [];
  const shared: Record<string, Rect | null> = {};
  for (const r of lib.reactions) {
    const ps: Pt[] = [];
    for (const f of r.frames) {
      pa.push(...litPixels(f.masks[0]));
      pb.push(...litPixels(f.masks[1]));
      ps.push(...splitEffects(litPixels(f.masks[2])).s);
    }
    shared[r.id] = rect(ps);
  }
  return { a: rect(pa), b: rect(pb), shared };
}
