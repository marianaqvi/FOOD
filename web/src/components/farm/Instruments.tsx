"use client";
import { useEffect, useRef } from "react";
import type { Environment } from "@/lib/api-client";
import { london } from "@/lib/clock";

const LIME = "#C5F66B";

function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number) {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= n; i++) ctx.fillRect(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n), 1, 1);
}

/** A 28 x 28 pixel analogue clock showing the server's London time. */
function Clock({ hour, minute }: { hour: number; minute: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, 28, 28);
    ctx.fillStyle = LIME;
    for (let a = 0; a < 360; a += 4) ctx.fillRect(Math.round(13.5 + 13 * Math.sin((a * Math.PI) / 180)), Math.round(13.5 - 13 * Math.cos((a * Math.PI) / 180)), 1, 1);
    const hand = (turn: number, len: number) => line(ctx, 14, 14, Math.round(14 + len * Math.sin(turn * 2 * Math.PI)), Math.round(14 - len * Math.cos(turn * 2 * Math.PI)));
    hand(((hour % 12) + minute / 60) / 12, 6);
    hand(minute / 60, 10);
  }, [hour, minute]);
  return <canvas ref={ref} width={28} height={28} aria-hidden />;
}

// 14 x 14 pixel weather signs
const ICONS: Record<string, string[]> = {
  sun: ["......#.......", ".#....#....#..", "..#........#..", ".....###......", "....#####.....", "##..#####..##.", "....#####.....", ".....###......", "..#........#..", ".#....#....#..", "......#......."],
  moon: ["......####....", "....###.......", "...###........", "...##.........", "...##.........", "...##.........", "...###........", "....###...#...", ".....######..."],
  cloud: [".....###......", "....#...#.....", "..##.....##...", ".#.........#..", "#...........#.", "#...........#.", ".###########.."],
  rain: [".....###......", "....#...#.....", "..##.....##...", ".#.........#..", "#...........#.", ".###########..", "..............", "...#..#..#....", "..#..#..#....."],
  snow: [".....###......", "....#...#.....", "..##.....##...", ".#.........#..", "#...........#.", ".###########..", "..............", "..#...#...#...", "....#...#....."],
  none: ["....####......", "...#....#.....", "........#.....", ".......#......", "......#.......", "......#.......", "..............", "......#......."],
};

function Weather({ kind }: { kind: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    let step = 0;
    const draw = () => {
      ctx.clearRect(0, 0, 14, 14);
      ctx.fillStyle = LIME;
      const rows = ICONS[kind] ?? ICONS.none;
      const top = Math.floor((14 - rows.length) / 2);
      rows.forEach((r, y) => {
        const fall = (kind === "rain" || kind === "snow") && y >= 7 ? step % 2 : 0; // the drops shuffle
        [...r].forEach((v, x) => v === "#" && ctx.fillRect(x, top + y + fall, 1, 1));
      });
    };
    draw();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => {
      step++;
      draw();
    }, 700);
    return () => clearInterval(t);
  }, [kind]);
  return <canvas ref={ref} width={14} height={14} aria-hidden />;
}

export default function Instruments({ utc, env }: { utc: number | null; env: Environment | null }) {
  const L = utc === null ? null : london(utc);
  const time = L ? `${String(L.hour).padStart(2, "0")}:${String(L.minute).padStart(2, "0")}` : "--:--";
  const w = env?.weather;
  const known = !!w && w.source !== "none";
  const d = (w?.description ?? "").toLowerCase();
  const night = !!L && (L.hour < 7 || L.hour >= 19);
  const kind = !known ? "none" : /snow|sleet/.test(d) ? "snow" : w!.raining || /rain|drizzle|shower|thunder/.test(d) ? "rain" : /cloud|overcast|fog|mist/.test(d) ? "cloud" : night ? "moon" : "sun";
  const note = !env ? "…" : !known ? "weather unavailable" : `${w!.raining ? "Rain" : w!.description}${w!.stale ? " · old reading" : ""}${/mock/i.test(w!.source) ? " · pretend" : ""}`;
  return (
    <div className="fm-instruments">
      <div className="fm-instrument">
        <Clock hour={L?.hour ?? 0} minute={L?.minute ?? 0} />
        <div>
          <b>{time}</b>
          <small className="fm-mono">London time</small>
        </div>
      </div>
      <span className="fm-divider" aria-hidden />
      <div className="fm-instrument">
        <Weather kind={kind} />
        <div>
          <b>{known && w!.temperature_c !== null ? `${Math.round(w!.temperature_c)}°C` : "—"}</b>
          <small className="fm-mono">{note}</small>
        </div>
      </div>
    </div>
  );
}
