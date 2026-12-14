"use client";
import { useEffect, useRef } from "react";
import { ANIMS, EFFECTS, POSES } from "@/lib/world";

/** One Mallow drawn from the canonical masks (never redrawn), playing one of the canonical animations. */
export default function MallowSprite({ colour, anim = "idle", cell = 6, accessory = "#E8D68F", flip = false, label }: { colour: string; anim?: string; cell?: number; accessory?: string; flip?: boolean; label?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const COLS = 15; // 9 body + room for accessories on either side
  const ROWS = 14;
  const OX = 3;
  const OY = 5;
  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    const a = ANIMS[anim] ?? ANIMS.idle;
    const total = a.frames.reduce((s, f) => s + f.dur, 0) + (a.loop ? 0 : 900);
    let raf = 0;
    const t0 = performance.now();
    let shown = -1;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      let t = (now - t0) % total;
      let idx = a.frames.length - 1;
      for (let i = 0; i < a.frames.length; i++) {
        if (t < a.frames[i].dur) {
          idx = i;
          break;
        }
        t -= a.frames[i].dur;
      }
      if (idx === shown) return;
      shown = idx;
      const f = a.frames[idx];
      ctx.clearRect(0, 0, COLS * cell, ROWS * cell);
      const put = (x: number, y: number, c: string) => {
        const px = flip ? 8 - x : x;
        ctx.fillStyle = c;
        ctx.fillRect((OX + px) * cell, (OY + y + f.dy) * cell, cell - 1, cell - 1);
      };
      const pose = POSES[f.pose];
      for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) if ((pose[y] >> (8 - x)) & 1) put(x, y, colour);
      for (const n of f.fx) {
        const e = EFFECTS[n];
        for (let r = 0; r < e.rows.length; r++) for (let c = 0; c < e.w; c++) if ((e.rows[r] >> (e.w - 1 - c)) & 1) put(e.ox + c, e.oy + r, accessory);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [anim, cell, colour, accessory, flip]);
  return <canvas ref={ref} width={COLS * cell} height={ROWS * cell} role="img" aria-label={label ?? "A Mallow"} className="sprite" />;
}
