"use client";
import { useEffect, useRef, useState } from "react";

const hex2 = (v: number) => Math.round(v).toString(16).padStart(2, "0");
export function hsvToHex(h: number, s: number, v: number): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return 255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return `#${hex2(f(5))}${hex2(f(3))}${hex2(f(1))}`.toUpperCase();
}
export function hexToHsv(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const h = !d ? 0 : ((max === r ? (g - b) / d : max === g ? 2 + (b - r) / d : 4 + (r - g) / d) * 60 + 360) % 360;
  return [h, max ? d / max : 0, max];
}
const HEX = /^#[0-9a-f]{6}$/i;

/** Hue ring with a draggable marker, fine-tune sliders, a hex box and the system picker. Changes are local until saved. */
export default function ColourWheel({ value, onChange, children, label }: { value: string; onChange: (c: string) => void; children?: React.ReactNode; label: string }) {
  const [h, s, v] = hexToHsv(value);
  const hue = useRef(h);
  if (s > 0.02 && v > 0.02) hue.current = h; // white and black have no hue: keep the marker where it was
  const [typed, setTyped] = useState(value);
  useEffect(() => setTyped(value), [value]);
  const ring = useRef<HTMLDivElement>(null);
  const setHue = (deg: number) => {
    hue.current = (deg + 360) % 360;
    onChange(hsvToHex(hue.current, Math.max(s, 0.55), Math.max(v, 0.75))); // choosing a hue on a white Mallow gives colour
  };
  const pick = (e: React.PointerEvent) => {
    const b = ring.current!.getBoundingClientRect();
    setHue((Math.atan2(e.clientX - b.left - b.width / 2, -(e.clientY - b.top - b.height / 2)) * 180) / Math.PI);
  };
  const a = (hue.current * Math.PI) / 180;
  return (
    <div className="fm-colour">
      <div
        ref={ring}
        className="fm-wheel"
        role="slider"
        tabIndex={0}
        aria-label={`${label}: hue`}
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={Math.round(hue.current) % 360}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          pick(e);
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && pick(e)}
        onKeyDown={(e) => {
          const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 6 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -6 : 0;
          if (step) {
            e.preventDefault();
            setHue(hue.current + step);
          }
        }}
      >
        <div className="fm-wheel-in">{children}</div>
        <span className="fm-wheel-mark" style={{ left: `${50 + 43 * Math.sin(a)}%`, top: `${50 - 43 * Math.cos(a)}%`, background: hsvToHex(hue.current, 1, 1) }} aria-hidden />
      </div>
      <div className="fm-fine">
        <label>
          <span className="fm-mono">Strength</span>
          <input type="range" min={0} max={100} value={Math.round(s * 100)} onChange={(e) => onChange(hsvToHex(hue.current, Number(e.target.value) / 100, v))} />
        </label>
        <label>
          <span className="fm-mono">Brightness</span>
          <input type="range" min={40} max={100} value={Math.round(Math.max(v, 0.4) * 100)} onChange={(e) => onChange(hsvToHex(hue.current, s, Number(e.target.value) / 100))} />
        </label>
        <div className="fm-hexrow">
          <input type="color" value={value.toLowerCase()} onChange={(e) => onChange(e.target.value.toUpperCase())} aria-label={`${label}: system colour picker`} />
          <input
            className="fm-hex"
            value={typed}
            maxLength={7}
            spellCheck={false}
            aria-label={`${label}: colour code`}
            onChange={(e) => {
              const t = e.target.value.startsWith("#") ? e.target.value : `#${e.target.value}`;
              setTyped(t.toUpperCase());
              if (HEX.test(t)) onChange(t.toUpperCase());
            }}
            onBlur={() => setTyped(value)}
          />
        </div>
      </div>
    </div>
  );
}
