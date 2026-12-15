"use client";
// Tennis and Bounce: the phone is the controller. The BOARD runs the game; this screen sends which arrows are held
// and draws what the board reports.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { api, type GameView } from "@/lib/api-client";
import { CPU_COLOUR } from "@/lib/tennis";
import MallowSprite from "../world/MallowSprite";
import PixelView from "../world/PixelView";
import { useRoster } from "../farm/Residents";
import { ArcadeTop, Gate, MallowPicker, msg, useAuth } from "./common";
import DPad from "./DPad";
import { BOUNCE_RESTING, drawBoard, RESTING, useBoardCourt, type BoardView } from "./useBoardCourt";

export const GAMES = {
  tennis: { title: "Tennis.", number: "01", line: <>Two Mallows. One court.<br />First to five wins.</>, how: <>Hold the arrows to move your Mallow.<br />The racket hits by itself.</> },
  bounce: { title: "Bounce.", number: "02", line: <>One Mallow. One ball.<br />Keep it in the air.</>, how: <>Hold left or right to get under the ball.<br />Your head does the rest.</> },
} as const;
const NOT_READY: Record<string, string> = {
  offline: "The display is offline.",
  old: "The display needs its game update before it can play.",
  classic: "The display is showing the classic sheep, so games are off.",
  blackout: "The display is switched off.",
};
const OVER_WHY: Record<string, string> = { left: "A player left.", idle: "Nobody was playing.", exit: "The match was stopped.", display: "The display stopped the match.", alone: "Nobody joined in time.", timeout: "Time ran out." };

export default function GameScreen({ kind }: { kind: "tennis" | "bounce" }) {
  const auth = useAuth();
  const [game, setGame] = useState<GameView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hud, setHud] = useState<{ phase: string; s: [number, number]; stale: boolean }>({ phase: "", s: [0, 0], stale: false });
  const { view: roster, setView: setRoster } = useRoster();
  const { court, publish, link } = useBoardCourt(auth === "in", "arcade", (e) => setProblem(msg(e)));

  const held = useRef(0);
  const gameRef = useRef<GameView | null>(null);
  gameRef.current = game;

  const match = game?.match ?? null;
  const here = match?.kind === kind ? match : null; // a match of this page's game
  const last = !match && game?.last?.kind === kind ? game.last : null;
  const seat = here?.seat ?? null;
  const mine = roster?.mallows.find((m) => m.mine) ?? null;
  const shown = match ?? last; // whose colours the court wears
  const colours: [string, string] = [shown?.players[0]?.color ?? mine?.color ?? "#C5F66B", shown?.players[1]?.color ?? CPU_COLOUR];
  const coloursRef = useRef(colours);
  coloursRef.current = colours;

  // ---- the match as the server sees it, once a second ----
  const refresh = useCallback(async () => {
    try {
      setGame(await api.game());
    } catch {
      /* keep the last answer */
    }
  }, []);
  useEffect(() => {
    if (auth !== "in") return;
    refresh();
    const t = setInterval(refresh, 1000);
    const wake = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [auth, refresh]);

  // ---- arrows out: on every change, five times a second while held, once a second while resting ----
  const send = useCallback((action?: string) => {
    const m = gameRef.current?.match;
    if (!m?.key || document.hidden) return; // a locked phone goes quiet, and the board lets go for it
    publish("phone/game", JSON.stringify({ k: m.key, d: held.current, ...(action ? { a: action } : {}) }));
  }, [publish]);
  useEffect(() => {
    let n = 0;
    const t = setInterval(() => {
      if (held.current || n % 5 === 0) send();
      n++;
    }, 200);
    return () => clearInterval(t);
  }, [send]);
  const steer = useCallback((mask: number) => {
    held.current = mask;
    send();
  }, [send]);

  // ---- leaving the page ends your own match ----
  const leave = useCallback(async () => {
    if (!gameRef.current?.match?.key) return;
    send("quit");
    gameRef.current = null;
    await api.gameAct({ action: "exit" }).catch(() => undefined);
  }, [send]);
  useEffect(() => () => void leave(), [leave]);

  // ---- drawing ----
  const current = useCallback((): BoardView => {
    const resting = kind === "bounce" ? BOUNCE_RESTING : RESTING;
    const g = gameRef.current;
    const c = court.current;
    const id = g?.match?.id ?? g?.last?.id;
    const recent = g?.match || (g?.last?.kind === kind && performance.now() - c.at < 30_000);
    return recent && id && c.id === id ? c.v : resting;
  }, [court, kind]);
  const getFrame = useCallback(() => drawBoard(current(), coloursRef.current), [current]);
  const advance = useCallback(() => undefined, []);
  useEffect(() => {
    const t = setInterval(() => {
      const v = current();
      const id = gameRef.current?.match?.id;
      const stale = !!id && court.current.id === id && performance.now() - court.current.at > 1500 && v.p !== "paused";
      setHud((h) => (h.phase === v.p && h.s[0] === v.s[0] && h.s[1] === v.s[1] && h.stale === stale ? h : { phase: v.p, s: v.s, stale }));
    }, 150);
    return () => clearInterval(t);
  }, [court, current]);

  async function act(body: Record<string, unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      setGame(await api.gameAct(body));
    } catch (e) {
      setProblem(msg(e));
      refresh();
    } finally {
      setBusy(false);
    }
  }

  if (auth !== "in") return <Gate auth={auth} />;

  const info = GAMES[kind];
  const paused = hud.phase === "paused";
  const playing = seat !== null && !!here && here.phase !== "waiting";
  const ready = game?.board === "ready";
  const simulated = !!game?.simulated;
  const names = [shown?.players[0]?.name ?? mine?.name ?? "You", here ? (here.players[1]?.name ?? "Waiting…") : (last?.players[1]?.name ?? "Rival")];
  const score: [number, number] = match ? hud.s : (last?.score ?? [0, 0]);
  const source = match ? (simulated ? "Simulated display" : "On the display") : ready ? (simulated ? "Simulated display ready" : "Display ready") : "Display not available";
  const cannot = busy || !ready || !mine || link !== "online";

  let status = "";
  if (match && !here) status = `${match.kind === "tennis" ? "Tennis" : "Bounce"} is being played. One game at a time.`;
  else if (here?.phase === "waiting") status = seat === null ? `${here.players[0]?.name} is waiting for a rival` : `Waiting for player 2 · ${here.wait_left_s} s`;
  else if (here && seat === null) status = "Game in progress. You're watching.";
  else if (here) status = hud.stale ? "Waiting for the display…" : here.phase === "starting" || !hud.phase ? "Starting on the display…" : paused ? "Paused" : hud.phase === "count" ? "Get ready" : hud.phase === "over" ? "Game over" : "Game on";
  else if (last) status = kind === "bounce" ? `You scored ${last.score[0]}` : last.winner >= 0 ? `${last.players[last.winner]?.name} wins ${last.score[0]}–${last.score[1]}` : (OVER_WHY[last.why] ?? "Match over.");
  else if (game && !ready) status = NOT_READY[game.board];
  else if (game) status = "Ready to play";

  const player = (side: 0 | 1) => (
    <div className={side ? "fm-player fm-player-r" : "fm-player"}>
      <MallowSprite colour={colours[side]} anim="still" cell={3} gap={0} rows={11} top={1} label="" />
      <div>
        <strong>{names[side]}</strong>
        <small>Player 0{side + 1}{seat === side ? " / you" : ""}</small>
      </div>
    </div>
  );

  return (
    <div className="farm fm-arc">
      <div className="fm-wrap fm-arc-wrap">
        <ArcadeTop onLeave={leave} />
        <div className="fm-arc-intro">
          <div>
            <p className="fm-mono fm-eyebrow">Farm Arcade / {info.number}</p>
            <h1>{info.title}</h1>
          </div>
          <p className="fm-muted">{info.line}</p>
        </div>

        {roster && !mine ? (
          <MallowPicker roster={roster} onPicked={(v) => { setRoster(v); refresh(); }} />
        ) : (
          <div className="fm-arc-layout">
            <section aria-label="Game">
              {kind === "tennis" ? (
                <div className="fm-score">
                  {player(0)}
                  <output aria-label="Score">{score[0]}<em>:</em>{score[1]}</output>
                  {player(1)}
                </div>
              ) : (
                <div className="fm-score">
                  {player(0)}
                  <output aria-label="Score">{score[0]}</output>
                  <span />
                </div>
              )}
              <div className="fm-court">
                <PixelView getFrame={getFrame} advance={advance} off="#10180d" bg="#090d08" label="The game, 64 by 64" />
              </div>
              <div className="fm-court-foot fm-mono">
                <span><i className="fm-led" data-state={ready || match ? (simulated ? "demo" : "connected") : "offline"} aria-hidden /> {source}</span>
                <span>{match && link !== "online" ? "Reconnecting…" : "64 × 64"}</span>
              </div>
            </section>

            <section className="fm-control" aria-label="Controller">
              <p className="fm-mono fm-eyebrow fm-hide-s">Your controller</p>
              <h2 className="fm-hide-s">Make your move.</h2>
              <p className="fm-muted fm-hide-s">{info.how}</p>
              <DPad onChange={steer} disabled={!playing} sideways={kind === "bounce"} />
              <p className="fm-status fm-mono" role="status" aria-live="polite">{status}</p>

              <div className="fm-arc-actions">
                {match && !here ? (
                  <Link href={`/arcade/${match.kind}`} className="fm-secondary fm-button-link">Watch {match.kind === "tennis" ? "Tennis" : "Bounce"}</Link>
                ) : here ? (
                  seat !== null ? (
                    <>
                      {here.phase !== "waiting" && <button type="button" className="fm-action" onClick={() => send(paused ? "resume" : "pause")}>{paused ? "Resume" : "Pause"}</button>}
                      <button type="button" className="fm-secondary" disabled={busy} onClick={() => { send("quit"); act({ action: "exit" }); }}>{here.phase === "waiting" ? "Cancel" : "Exit game"}</button>
                    </>
                  ) : here.mode === "versus" && here.phase === "waiting" ? (
                    <button type="button" className="fm-action" disabled={busy} onClick={() => act({ action: "join" })}>Join the game ↗</button>
                  ) : null
                ) : kind === "tennis" ? (
                  <>
                    <button type="button" className="fm-action" disabled={cannot} onClick={() => act({ action: "start", mode: "versus" })}>Play a colleague ↗</button>
                    <button type="button" className="fm-secondary" disabled={cannot} onClick={() => act({ action: "start", mode: "solo" })}>Play the computer</button>
                  </>
                ) : (
                  <button type="button" className="fm-action" disabled={cannot} onClick={() => act({ action: "start", mode: "solo", kind: "bounce" })}>Start ↗</button>
                )}
              </div>
              {problem && <p className="fm-problem" role="alert">{problem}</p>}
              <p className="fm-note fm-hide-s">Touch, or use the keyboard arrows{kind === "tennis" ? " or WASD" : ""}.</p>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
