"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { api, ApiError, phoneId } from "@/lib/api-client";
import { Live, type LiveState } from "@/lib/live";
import TooFar from "./TooFar";

type Dir = "left" | "right" | "up" | "down" | "tap";

/** Press a button, a pixel moves on the board; the time until the board says it has DRAWN it is the round trip. */
export default function TestScreen() {
  const [state, setState] = useState<LiveState>("connecting");
  const [board, setBoard] = useState<boolean | null>(null);
  const [times, setTimes] = useState<number[]>([]);
  const [lost, setLost] = useState(0);
  const [dot, setDot] = useState<[number, number] | null>(null);
  const [far, setFar] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const live = useRef<Live | null>(null);
  const sent = useRef(new Map<number, number>());
  const n = useRef(Math.floor(Math.random() * 100000));
  const me = useRef("");

  useEffect(() => {
    let off = false;
    me.current = phoneId().slice(0, 32);
    api.live().then(
      (info) => {
        if (off) return;
        const l = new Live(info, `phone-${me.current}`);
        live.current = l;
        l.onState = setState;
        l.subscribe("board/online", (m) => setBoard(m === "1"));
        l.subscribe("board/test", (m) => {
          try {
            const a = JSON.parse(m) as { c: string; n: number; x: number; y: number };
            setDot([a.x, a.y]);
            const t = a.c === me.current ? sent.current.get(a.n) : undefined;
            if (t !== undefined) {
              sent.current.delete(a.n);
              setTimes((v) => [...v.slice(-29), Math.round(performance.now() - t)]);
              setBoard(true);
            }
          } catch {
            /* ignore */
          }
        });
      },
      (e) => (e instanceof ApiError && e.code === "too_far" ? setFar(true) : setProblem(e instanceof Error ? e.message : String(e))),
    );
    const sweep = setInterval(() => {
      for (const [k, t] of sent.current) if (performance.now() - t > 2000) {
        sent.current.delete(k);
        setLost((x) => x + 1);
      }
    }, 500);
    return () => {
      off = true;
      clearInterval(sweep);
      live.current?.close();
    };
  }, []);

  function press(d: Dir) {
    const l = live.current;
    if (!l) return;
    const k = ++n.current;
    if (l.publish("phone/test", JSON.stringify({ c: me.current, n: k, d }))) sent.current.set(k, performance.now());
  }
  if (far) return <TooFar />;
  const sorted = [...times].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
  const last = times.length ? times[times.length - 1] : null;
  return (
    <div className="room w-test">
      <p><Link href="/">← Mallow World</Link></p>
      <h2>Connection test</h2>
      <p className="w-conn" role="status"><span className="w-dot" data-on={state === "online"} aria-hidden /> Relay {state}{state === "online" ? ` · display ${board === null ? "not heard from yet" : board ? "connected" : "offline"}` : ""}</p>
      {problem && <p className="problem">{problem}</p>}
      <p className="time">{last ?? "–"}<small> ms</small></p>
      <p className="line">{median === null ? "Press a button: a pixel moves at the top of the display." : `Typical ${median} ms · slowest ${sorted[sorted.length - 1]} ms · ${times.length} presses${lost ? ` · ${lost} lost` : ""}`}</p>
      <p className={median !== null && median > 150 ? "problem-text" : "fine"}>{median === null ? "Target: under 150 ms." : median <= 150 ? "Within the 150 ms target." : "Slower than the 150 ms target: check the display’s Wi-Fi signal."}</p>
      <div className="w-pad">
        {(["up", "left", "tap", "right", "down"] as const).map((d) => (
          <button key={d} type="button" className="btn solid" data-d={d} disabled={state !== "online"} onPointerDown={() => press(d)}>{{ up: "▲", down: "▼", left: "◀", right: "▶", tap: "●" }[d]}</button>
        ))}
      </div>
      <p className="fine">{dot ? `The board reports the pixel at column ${dot[0]}, row ${dot[1]}.` : " "}</p>
    </div>
  );
}
