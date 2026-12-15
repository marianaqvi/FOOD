"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, phoneId } from "@/lib/api-client";
import { Live, type LiveState } from "@/lib/live";
import { groups as bounceGroups, type BounceView } from "@/lib/bounce";
import { Match, paint, renderView, type View } from "@/lib/tennis";

export const RESTING: View = { ...new Match(1, false).view(), p: "play" }; // Mallows and ball, waiting
export const BOUNCE_RESTING: BounceView = { p: "play", t: 0, a: [27, 53, 0], o: [31, 30], s: [0, 0], w: -1, y: null, c: 0, n: "" };
export type BoardView = View | BounceView;
/** Draw whichever game the board is reporting (only tennis has a second player, "b"). */
export const drawBoard = (v: BoardView, colours: readonly [string, string]) => ("b" in v ? renderView(v, colours) : paint(bounceGroups(v, colours)));

/** The fast channel to the board: what it says the court looks like, and a way to send it the held arrows. */
export function useBoardCourt(enabled: boolean, name: string, onError?: (e: unknown) => void) {
  const court = useRef<{ v: BoardView; id: string; at: number }>({ v: RESTING, id: "", at: 0 });
  const live = useRef<Live | null>(null);
  const [link, setLink] = useState<LiveState>("connecting");
  const report = useRef(onError);
  report.current = onError;
  useEffect(() => {
    if (!enabled) return;
    let off = false;
    api.live().then(
      (info) => {
        if (off) return;
        const l = new Live(info, `${name}-${phoneId().slice(0, 16)}-${Math.random().toString(36).slice(2, 7)}`); // one per tab
        l.onState = setLink;
        l.subscribe("board/game", (text) => {
          try {
            const { i, ...v } = JSON.parse(text) as BoardView & { i: string };
            court.current = { v: v as BoardView, id: i, at: performance.now() };
          } catch {
            /* a broken message draws nothing */
          }
        });
        live.current = l;
      },
      (e) => report.current?.(e),
    );
    return () => {
      off = true;
      live.current?.close();
      live.current = null;
    };
  }, [enabled, name]);
  const publish = useCallback((suffix: string, message: string) => live.current?.publish(suffix, message) ?? false, []);
  return { court, publish, link };
}
