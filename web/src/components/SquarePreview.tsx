"use client";
// The square preview: the complete 64 x 64 display, driven by the same layout rules as the firmware.
// It is a local simulation, never a live feed from the LED panels.
import { useEffect, useMemo, useRef } from "react";
import { computeEnvelopes } from "@/lib/envelopes";
import { PreviewEngine, type PreviewScene } from "@/lib/preview-engine";
import { HARD_MAX_PERMILLE, composeLogical, type Colours, type Library } from "@/lib/sprites";

const CELL = 8; // canvas pixels per LED
export type PreviewStyle = "led" | "raw";

export default function SquarePreview(props: {
  lib: Library;
  scene: PreviewScene;
  colours: Colours;
  brightnessPct: number;
  replayKey: number;
  style?: PreviewStyle;
  hardwareScale?: boolean; // advanced: show the dim scaled-for-hardware intensity
}) {
  const { lib, scene, colours, brightnessPct, replayKey, style = "led", hardwareScale = false } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const env = useMemo(() => computeEnvelopes(lib), [lib]);
  const engine = useRef<PreviewEngine | null>(null);
  const sceneRef = useRef(scene);
  const styleRef = useRef({ colours, brightnessPct, style, hardwareScale });
  sceneRef.current = scene;
  styleRef.current = { colours, brightnessPct, style, hardwareScale };

  useEffect(() => {
    engine.current = new PreviewEngine(lib, env, sceneRef.current, performance.now());
  }, [lib, env]);

  useEffect(() => {
    engine.current?.setScene(scene, performance.now());
  }, [scene]);

  useEffect(() => {
    engine.current?.replay(performance.now());
  }, [replayKey]);

  useEffect(() => {
    const cv = canvasRef.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    let raf = 0;
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const draw = (t: number) => {
      const eng = engine.current;
      if (eng) {
        const f = eng.step(t);
        const { colours: cols, brightnessPct: pct, style: st, hardwareScale: hw } = styleRef.current;
        const permille = hw ? Math.round((HARD_MAX_PERMILLE * pct) / 100) : 1000;
        const buf = composeLogical(f.masks, cols, permille, { mode: "stacked", offA: f.offA, offB: f.offB, extraS: f.extraS, text: f.text, clamp: hw });
        if (st === "raw") {
          if (cv.width !== 64) { cv.width = 64; cv.height = 64; }
          const img = ctx.createImageData(64, 64);
          for (let i = 0; i < 64 * 64; i++) {
            img.data[i * 4] = buf[i * 3];
            img.data[i * 4 + 1] = buf[i * 3 + 1];
            img.data[i * 4 + 2] = buf[i * 3 + 2];
            img.data[i * 4 + 3] = 255;
          }
          ctx.putImageData(img, 0, 0);
        } else {
          if (cv.width !== 64 * CELL) { cv.width = 64 * CELL; cv.height = 64 * CELL; }
          ctx.fillStyle = "#101312";
          ctx.fillRect(0, 0, cv.width, cv.height);
          for (let y = 0; y < 64; y++)
            for (let x = 0; x < 64; x++) {
              const o = (y * 64 + x) * 3;
              const lit = buf[o] | buf[o + 1] | buf[o + 2];
              ctx.fillStyle = lit ? `rgb(${buf[o]},${buf[o + 1]},${buf[o + 2]})` : "#1b1f1e";
              ctx.fillRect(x * CELL, y * CELL, CELL - 1, CELL - 1);
            }
          // a faint line where the two physical panels meet
          ctx.fillStyle = "rgba(255,255,255,0.10)";
          ctx.fillRect(0, 32 * CELL - 1, cv.width, 1);
        }
      }
      if (!reduce || !eng) raf = requestAnimationFrame(draw);
      else raf = window.setTimeout(() => draw(performance.now()), 200) as unknown as number;
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(raf);
    };
  }, []);

  return <canvas ref={canvasRef} className={`square ${style === "raw" ? "raw" : ""}`} role="img" aria-label="Preview of the sheep display" width={64 * CELL} height={64 * CELL} />;
}
