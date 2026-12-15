"use client";
import { useEffect, useRef } from "react";

const CELL = 8;

/** A 64 x 64 LED canvas. `advance` moves the simulation by real time, `getFrame` returns RGB bytes. Nearest
 *  neighbour only: every logical pixel is one round LED, nothing is smoothed or scaled by the browser. */
export default function PixelView({ getFrame, advance, dots = true, label, off = "#161614", bg = "#0c0c0b" }: { getFrame: () => Uint8Array; advance: (dtMs: number) => void; dots?: boolean; label: string; off?: string; bg?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    let raf = 0;
    let last = performance.now();
    let drawn = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = now - last;
      last = now;
      advance(dt);
      if (now - drawn < 30) return; // about 30 frames a second is plenty for a 20 tick simulation
      drawn = now;
      const f = getFrame();
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, 64 * CELL, 64 * CELL);
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const o = (y * 64 + x) * 3;
          const lit = f[o] + f[o + 1] + f[o + 2] > 0;
          if (!lit && !dots) continue;
          if (dots) {
            ctx.fillStyle = lit ? `rgb(${f[o]},${f[o + 1]},${f[o + 2]})` : off;
            ctx.beginPath();
            ctx.arc(x * CELL + CELL / 2, y * CELL + CELL / 2, lit ? 3.5 : 1.2, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.fillStyle = `rgb(${f[o]},${f[o + 1]},${f[o + 2]})`;
            ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
          }
        }
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [getFrame, advance, dots, off, bg]);
  return <canvas ref={ref} width={64 * CELL} height={64 * CELL} role="img" aria-label={label} className="pixelview" />;
}
