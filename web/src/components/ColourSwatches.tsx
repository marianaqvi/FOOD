"use client";
import { SWATCHES } from "@/lib/scene";

/** A few preset colours plus a custom picker. Hex values are not shown unless the picker is opened. */
export default function ColourSwatches(props: { label: string; value: string; onChange: (hex: string) => void }) {
  const { label, value, onChange } = props;
  const isPreset = SWATCHES.some((s) => s.toLowerCase() === value.toLowerCase());
  return (
    <span className="swatches" role="group" aria-label={`${label} colour`}>
      {SWATCHES.map((hex) => (
        <button key={hex} type="button" className="dot" style={{ background: hex }} aria-label={`${label}: ${hex}`} aria-pressed={hex.toLowerCase() === value.toLowerCase()} onClick={() => onChange(hex)} />
      ))}
      <label className={`dot custom ${!isPreset ? "on" : ""}`} style={!isPreset ? { background: value } : undefined} title="Custom colour">
        <span aria-hidden="true">{isPreset ? "+" : ""}</span>
        <input type="color" value={value} aria-label={`${label}: custom colour`} onChange={(e) => onChange(e.target.value.toUpperCase())} />
      </label>
    </span>
  );
}
