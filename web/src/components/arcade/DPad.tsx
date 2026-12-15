"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { DOWN, LEFT, RIGHT, UP } from "@/lib/tennis";

const KEYS: Record<string, number> = { ArrowUp: UP, ArrowDown: DOWN, ArrowLeft: LEFT, ArrowRight: RIGHT, w: UP, s: DOWN, a: LEFT, d: RIGHT, W: UP, S: DOWN, A: LEFT, D: RIGHT };
const PADS = [
  { bit: UP, cls: "up", label: "Move up", turn: 0 },
  { bit: LEFT, cls: "left", label: "Move left", turn: -90 },
  { bit: RIGHT, cls: "right", label: "Move right", turn: 90 },
  { bit: DOWN, cls: "down", label: "Move down", turn: 180 },
];

/** Four pixel arrows. Reports the set of directions being held (a bit mask). Letting go, sliding off, a lost
 *  pointer, a hidden page or a lost window all release: nothing can stick down. */
export default function DPad({ onChange, disabled, sideways }: { onChange: (mask: number) => void; disabled?: boolean; sideways?: boolean }) {
  const held = useRef(new Map<string, number>()); // source (pointer or key) -> direction
  const [mask, setMask] = useState(0);
  const last = useRef(0);
  const report = useRef(onChange);
  report.current = onChange;
  const update = useCallback(() => {
    let m = 0;
    for (const bit of held.current.values()) m |= bit;
    if (m === last.current) return;
    if (m & ~last.current) navigator.vibrate?.(8);
    last.current = m;
    setMask(m);
    report.current(m);
  }, []);
  const hold = useCallback((source: string, bit: number) => {
    if (bit) held.current.set(source, bit);
    else held.current.delete(source);
    update();
  }, [update]);
  const releaseAll = useCallback(() => {
    held.current.clear();
    update();
  }, [update]);

  useEffect(() => {
    if (disabled) return releaseAll();
    const down = (e: KeyboardEvent) => {
      const bit = KEYS[e.key];
      if (!bit || e.metaKey || e.ctrlKey || (e.target as HTMLElement).tagName === "INPUT") return;
      e.preventDefault(); // the arrows drive the Mallow, they do not scroll the page
      hold(`key-${e.key.toLowerCase()}`, bit);
    };
    const up = (e: KeyboardEvent) => KEYS[e.key] && hold(`key-${e.key.toLowerCase()}`, 0);
    const hidden = () => document.hidden && releaseAll();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", releaseAll);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", releaseAll);
      document.removeEventListener("visibilitychange", hidden);
      releaseAll();
    };
  }, [disabled, hold, releaseAll]);

  const under = (e: React.PointerEvent) => Number((document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-bit]")?.dataset.bit ?? 0);
  return (
    <div className={sideways ? "fm-pad fm-pad-sideways" : "fm-pad"} role="group" aria-label="Direction pad">
      {PADS.filter((p) => !sideways || p.bit === LEFT || p.bit === RIGHT).map((p) => (
        <button
          key={p.cls}
          type="button"
          className={`fm-key fm-key-${p.cls}`}
          data-bit={p.bit}
          data-on={!!(mask & p.bit)}
          aria-label={p.label}
          disabled={disabled}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            hold(`p${e.pointerId}`, p.bit);
          }}
          onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && hold(`p${e.pointerId}`, under(e))}
          onPointerUp={(e) => hold(`p${e.pointerId}`, 0)}
          onPointerCancel={(e) => hold(`p${e.pointerId}`, 0)}
          onLostPointerCapture={(e) => hold(`p${e.pointerId}`, 0)}
          onKeyDown={(e) => (e.key === " " || e.key === "Enter") && (e.preventDefault(), hold("button", p.bit))}
          onKeyUp={(e) => (e.key === " " || e.key === "Enter") && hold("button", 0)}
          onBlur={() => hold("button", 0)}
        >
          <svg viewBox="0 0 12 12" aria-hidden style={{ transform: `rotate(${p.turn}deg)` }} shapeRendering="crispEdges">
            <path d="M5 1H7V3H9V5H11V7H8V6H7V11H5V6H4V7H1V5H3V3H5Z" />
          </svg>
        </button>
      ))}
      {!sideways && <span className="fm-key-mid" aria-hidden>·</span>}
    </div>
  );
}
