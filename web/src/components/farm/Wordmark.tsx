"use client";
import { useEffect, useRef, useState } from "react";

const LIME = [197, 246, 107];
const CHALK = [241, 242, 235];

/** FOOD (the studio's own logo, unchanged) and FARM (the custom lettering from the design kit), set to one cap height.
 *  The big one arrives as green pixels that gather into the letters and then settle into the real artwork. */
export default function Wordmark({ small = false }: { small?: boolean }) {
  const box = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [done, setDone] = useState(small);

  useEffect(() => {
    if (small) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return setDone(true);
    let raf = 0;
    let off = false;
    const imgs = [...box.current!.querySelectorAll("img")];
    const safety = setTimeout(() => setDone(true), 4000); // never leave the name invisible
    Promise.all(imgs.map((i) => i.decode())).then(
      () => {
        const cv = canvas.current;
        const host = box.current;
        if (off || !cv || !host) return;
        const w = host.clientWidth;
        const h = host.clientHeight;
        const src = document.createElement("canvas");
        src.width = w;
        src.height = h;
        const s = src.getContext("2d")!;
        for (const i of imgs) s.drawImage(i, i.offsetLeft, i.offsetTop, i.clientWidth, i.clientHeight);
        const alpha = s.getImageData(0, 0, w, h).data;
        const cell = Math.max(4, Math.round(w / 130));
        const cells: { x: number; y: number; at: number }[] = [];
        for (let y = 0; y < h; y += cell)
          for (let x = 0; x < w; x += cell) {
            const cx = Math.min(w - 1, x + (cell >> 1));
            const cy = Math.min(h - 1, y + (cell >> 1));
            if (alpha[(cy * w + cx) * 4 + 3] > 80) cells.push({ x, y, at: Math.random() * 650 + (x / w) * 600 });
          }
        cv.width = w;
        cv.height = h;
        const ctx = cv.getContext("2d")!;
        const t0 = performance.now();
        const draw = (now: number) => {
          const t = now - t0;
          ctx.clearRect(0, 0, w, h);
          for (const c of cells) {
            const age = t - c.at;
            if (age <= 0) continue;
            const mix = Math.max(0, Math.min(1, (age - 420) / 380)); // green first, then the letters' own white
            ctx.globalAlpha = Math.min(1, age / 320);
            ctx.fillStyle = `rgb(${LIME.map((v, i) => Math.round(v + (CHALK[i] - v) * mix)).join(",")})`;
            ctx.fillRect(c.x, c.y, cell - 1, cell - 1);
          }
          if (t < 1900) raf = requestAnimationFrame(draw);
          else setDone(true);
        };
        raf = requestAnimationFrame(draw);
      },
      () => setDone(true),
    );
    return () => {
      off = true;
      cancelAnimationFrame(raf);
      clearTimeout(safety);
    };
  }, [small]);

  return (
    <span ref={box} className={small ? "fm-word fm-word-small" : "fm-word"} data-done={done} role="img" aria-label="FOOD FARM">
      {/* plain <img>: two tiny local files, nothing to optimise */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/food-logo.png" alt="" width={1636} height={609} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/farm-wordmark.svg" alt="" width={1780} height={594} />
      {!small && <canvas ref={canvas} aria-hidden />}
    </span>
  );
}
