"use client";
// A visual, browsable animation library: one still frame per animation, drawn from the real assets with the
// current sheep colours. Nothing here animates continuously and nothing is sent to the display.
import { useEffect, useRef } from "react";
import { composeLogical, type Colours, type Library } from "@/lib/sprites";

function Thumb({ lib, id, colours }: { lib: Library; id: string; colours: Colours }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    const frames = lib.byId[id].frames;
    const f = frames[Math.floor(frames.length * 0.4)];
    const buf = composeLogical(f.masks, colours, 1000, { mode: "stacked", clamp: false });
    const img = ctx.createImageData(64, 64);
    for (let i = 0; i < 64 * 64; i++) {
      const lit = buf[i * 3] | buf[i * 3 + 1] | buf[i * 3 + 2];
      img.data[i * 4] = lit ? buf[i * 3] : 24;
      img.data[i * 4 + 1] = lit ? buf[i * 3 + 1] : 28;
      img.data[i * 4 + 2] = lit ? buf[i * 3 + 2] : 27;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }, [lib, id, colours]);
  return <canvas ref={ref} width={64} height={64} className="thumb" aria-hidden="true" />;
}

export default function AnimationPicker(props: {
  lib: Library;
  selected: string;
  colours: Colours;
  labelOf: (id: string) => string;
  enabled: (id: string) => boolean;
  onSelect: (id: string) => void;
}) {
  const { lib, selected, colours, labelOf, enabled, onSelect } = props;
  return (
    <div className="picker" role="group" aria-label="Animations">
      {lib.reactions.map((r) => (
        <button key={r.id} className="card" aria-pressed={r.id === selected} disabled={!enabled(r.id)} onClick={() => onSelect(r.id)} title={r.description}>
          <Thumb lib={lib} id={r.id} colours={colours} />
          <span className="cardname">{labelOf(r.id)}</span>
        </button>
      ))}
    </div>
  );
}
