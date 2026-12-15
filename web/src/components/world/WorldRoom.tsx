"use client";
// The FOOD FARM homepage (reference/FOOD-FARM-Master-Design-Kit, V2): masthead, the display, the arcade entry,
// the residents, a message. Technical controls live in the settings drawer.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { api, ApiError, type Environment, type GameView, type Status, type VoteView } from "@/lib/api-client";
import { london, nextStart } from "@/lib/clock";
import { loadBackdrops } from "@/lib/backdrop";
import { WorldMirror } from "@/lib/mirror";
import { messagePixels, WorldPreview, type PreviewMessage } from "@/lib/preview-world";
import { CHALK, CPU_COLOUR, paint } from "@/lib/tennis";
import { TICK as VOTE_TICK, VoteScene } from "@/lib/vote";
import { GameIcon } from "../arcade/icons";
import { drawBoard, useBoardCourt } from "../arcade/useBoardCourt";
import type { Settings, SettingsPatch } from "@/lib/schema";
import Instruments from "../farm/Instruments";
import Residents from "../farm/Residents";
import SettingsDrawer from "../farm/SettingsDrawer";
import Wordmark from "../farm/Wordmark";
import PixelView from "./PixelView";
import TooFar from "./TooFar";

const msg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
const SWATCHES = ["#F0F5F1", "#C5F66B", "#FF6FA5", "#FFB34F", "#FFE45E", "#6FC3FF", "#C79BFF", "#FF7A5C"];

type Delivery = { revision: number; what: string } | null;
type Conn = "connected" | "connecting" | "offline" | "demo";
type Scene = "auto" | "none" | "green" | "food";

const clock2 = (utcMs: number) => {
  const L = london(utcMs);
  return `${String(L.hour).padStart(2, "0")}:${String(L.minute).padStart(2, "0")}`;
};
function countdown(sec: number) {
  const m = Math.floor(sec / 60);
  if (m >= 120) return `${Math.floor(m / 60)} h ${m % 60} min`;
  return `${m}:${String(sec % 60).padStart(2, "0")}`;
}

function ArcadeEntry({ game, vote }: { game: GameView | null; vote: VoteView | null }) {
  const m = game?.match;
  const names = m ? m.players.flatMap((p) => (p ? [p.name] : [])).join(" v ") : "";
  const what = m?.kind === "bounce" ? "Bounce" : "Tennis";
  const title = m
    ? m.phase === "waiting"
      ? `${m.players[0]?.name} is waiting for a rival.`
      : m.kind === "bounce"
        ? `${names} is playing Bounce: ${m.score[0]}`
        : `${names}: ${m.score[0]}–${m.score[1]}`
    : vote?.active
      ? vote.active.q
      : "Fancy a game?";
  const line = m ? `${what} is on. Your phone is the controller.` : vote?.active ? "This or That is open. Cast your vote." : "Tennis, Bounce and This or That.";
  const href = m ? `/arcade/${m.kind}` : vote?.active ? "/arcade/this-or-that" : "/arcade";
  const action = m ? (m.seat !== null ? "Resume your game" : m.phase === "waiting" ? "Join the game" : "Watch the game") : vote?.active ? "Vote" : "Enter arcade";
  return (
    <Link href={href} className="fm-arcade">
      <GameIcon game={m ? m.kind : vote?.active ? "vote" : "tennis"} />
      <span>
        <span className="fm-mono fm-eyebrow">Farm Arcade</span>
        <strong>{title}</strong>
        <small>{line}</small>
      </span>
      <b>{action} <span aria-hidden>↗</span></b>
    </Link>
  );
}

export default function WorldRoom() {
  const [auth, setAuth] = useState<"loading" | "in" | "out" | "unconfigured" | "far">("loading");
  const [mode, setMode] = useState<"mock" | "prod" | null>(null);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [statusErr, setStatusErr] = useState(false);
  const [env, setEnv] = useState<Environment | null>(null);
  const [offset, setOffset] = useState(0); // server clock minus browser clock, ms
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<Delivery>(null);
  // message
  const [text, setText] = useState("");
  const [textColour, setTextColour] = useState(SWATCHES[0]);
  const [textTouched, setTextTouched] = useState(false);
  // preview and settings
  const [drawer, setDrawer] = useState(false);
  const [guide, setGuide] = useState(false);
  const [dots, setDots] = useState(true);
  const [scene, setScene] = useState<Scene>("auto");
  const [draft, setDraft] = useState<{ id: string; color: string } | null>(null);
  const [game, setGame] = useState<GameView | null>(null);
  const match = game?.match && game.match.phase !== "waiting" ? game.match : null; // a match the board is running
  const { court } = useBoardCourt(auth === "in" && !!match, "farm");
  const [vote, setVote] = useState<VoteView | null>(null);
  const ballot = !match && vote?.active && vote.board === "ready" ? vote.active : null; // the vote has the display
  const voteScene = useRef(new VoteScene());
  const voteAcc = useRef(0);
  useEffect(() => {
    if (ballot) voteScene.current.set({ q: ballot.q, l: ballot.left, r: ballot.right, m: ballot.people.map((p) => ({ c: p.color, s: p.side })) });
  }, [ballot]);

  const preview = useRef<WorldPreview>(new WorldPreview());
  const mirror = useRef<WorldMirror>(new WorldMirror());
  const [live, setLive] = useState(false);
  const [playMsg, setPlayMsg] = useState<string | null>(null);
  const envRef = useRef<Environment | null>(null);
  const offsetRef = useRef(0);
  envRef.current = env;
  offsetRef.current = offset;
  const nowUtc = () => Date.now() + offsetRef.current;

  // ---- session ----
  useEffect(() => {
    let off = false;
    api.session().then(
      (s) => {
        if (off) return;
        setMode(s.mode);
        setAuth(s.too_far ? "far" : s.authenticated ? "in" : "out");
      },
      (e) => !off && setAuth(e instanceof ApiError && e.status === 503 ? "unconfigured" : "out"),
    );
    return () => {
      off = true;
    };
  }, []);

  const loadSettings = useCallback(async () => {
    const r = await api.settings();
    setSettings(r.settings);
    return r.settings;
  }, []);
  useEffect(() => {
    if (auth !== "in") return;
    loadSettings().then(
      (s) => {
        setText(s.text.message);
        setTextColour(s.text.color);
      },
      (e) => setProblem(msg(e)),
    );
  }, [auth, loadSettings]);

  // ---- status every 2 s, environment every 20 s, settings every 6 s, a clock every second ----
  const refreshStatus = useCallback(async () => {
    try {
      const s = await api.status();
      setStatus(s);
      setOffset(Date.parse(s.server_time) - Date.now());
      setStatusErr(false);
    } catch {
      setStatusErr(true);
    }
  }, []);
  const refreshEnv = useCallback(async () => {
    try {
      setEnv(await api.environment());
    } catch {
      /* keep the last reading */
    }
  }, []);
  useEffect(() => {
    if (auth !== "in") return;
    refreshStatus();
    refreshEnv();
    const a = setInterval(refreshStatus, 2000);
    const b = setInterval(refreshEnv, 20000);
    const c = setInterval(() => setTick((n) => n + 1), 1000);
    const d = setInterval(() => loadSettings().catch(() => undefined), 6000); // other phones change things too
    return () => {
      clearInterval(a);
      clearInterval(b);
      clearInterval(c);
      clearInterval(d);
    };
  }, [auth, refreshStatus, refreshEnv, loadSettings]);

  useEffect(() => setPlayMsg(null), [status?.device.backdrop]); // the display has reported the change
  useEffect(() => {
    if (!playMsg) return;
    const t = setTimeout(() => setPlayMsg(null), 20000);
    return () => clearTimeout(t);
  }, [playMsg]);

  useEffect(() => {
    preview.current.mirror = mirror.current;
    const t = setInterval(() => setLive(preview.current.live), 500);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (auth !== "in") return;
    const poll = async () => {
      try {
        const r = await api.world();
        if (r.snapshot && r.age_s !== null && r.age_s < 8) mirror.current.push(r.snapshot, Date.now() - r.age_s * 1000);
      } catch {
        /* the page keeps its own simulation until the display reports again */
      }
    };
    poll();
    const t = setInterval(poll, 1000);
    return () => clearInterval(t);
  }, [auth]);
  useEffect(() => {
    if (auth !== "in") return;
    const poll = () => {
      api.game().then(setGame, () => undefined);
      api.vote().then(setVote, () => undefined);
    };
    poll();
    const t = setInterval(poll, 3000);
    return () => clearInterval(t);
  }, [auth]);
  useEffect(() => {
    loadBackdrops(); // the two converted gradient videos; the preview uses an approximation until they arrive
  }, []);

  // ---- the preview follows the saved roster (plus the colour being tried), London time and the weather ----
  useEffect(() => {
    if (!settings) return;
    const roster = settings.world.mallows.map((m) => (draft?.id === m.id ? { ...m, color: draft.color } : m));
    preview.current.sync(settings.world.seed, roster, settings.world.accessory_color);
  }, [settings, draft]);
  useEffect(() => {
    preview.current.setEnvironment(status || env ? nowUtc() : null, envRef.current?.weather.raining ?? false);
  }, [tick, env, status]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the message: what is saved, or the draft being typed ----
  const draftLayout = useMemo(() => (text.trim() ? messagePixels(text) : null), [text]);
  const saved = settings?.text;
  const previewMessage: PreviewMessage | null = useMemo(() => {
    if (textTouched) return draftLayout && draftLayout.ok ? { pixels: draftLayout.pixels, colour: textColour } : null;
    if (saved?.enabled) {
      const l = messagePixels(saved.message);
      return l.ok ? { pixels: l.pixels, colour: saved.color } : null;
    }
    return null;
  }, [textTouched, draftLayout, textColour, saved]);
  const matchId = match?.id;
  const colourA = match?.players[0]?.color ?? CPU_COLOUR;
  const colourB = match?.players[1]?.color ?? CPU_COLOUR;
  const getFrame = useCallback(() => {
    const c = court.current;
    if (scene === "auto" && matchId && c.id === matchId) return drawBoard(c.v, [colourA, colourB]); // the game has the display
    if (scene === "auto" && ballot && !status?.device.backdrop) {
      const [groups, q] = voteScene.current.groups();
      return paint([...groups, [q, CHALK, 0]]);
    }
    return preview.current.frame(previewMessage, guide, scene === "auto" ? undefined : scene === "none" ? null : scene, Date.now());
  }, [court, matchId, colourA, colourB, previewMessage, guide, scene, ballot, status?.device.backdrop]); // eslint-disable-line react-hooks/exhaustive-deps
  const advance = useCallback((dt: number) => {
    preview.current.advance(dt);
    voteAcc.current = Math.min(voteAcc.current + dt, VOTE_TICK * 4);
    while (voteAcc.current >= VOTE_TICK) {
      voteScene.current.step();
      voteAcc.current -= VOTE_TICK;
    }
  }, []);

  // ---- sending ----
  async function apply(patch: SettingsPatch, what: string): Promise<boolean> {
    if (!settings) return false;
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.patch(patch, settings.revision);
      setSettings(r.settings);
      setDelivery({ revision: r.settings.revision, what });
      refreshStatus();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        await loadSettings().catch(() => undefined);
        setProblem("Someone changed things at the same moment. The page is up to date again; please try once more.");
      } else setProblem(msg(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function undo(): Promise<boolean> {
    if (!settings) return false;
    try {
      const r = await api.undo(settings.revision);
      setSettings(r.settings);
      setDelivery({ revision: r.settings.revision, what: "Undo" });
      return true;
    } catch (e) {
      setProblem(msg(e));
      return false;
    }
  }
  async function playBackdrop(action: "green" | "food" | "stop" | "unlock", name: string) {
    setBusy(true);
    setProblem(null);
    try {
      await api.command({ type: "backdrop", action });
      setPlayMsg(action === "stop" ? "Stopping…" : action === "unlock" ? "Unlocking…" : `Sending ${name}…`);
      refreshStatus();
    } catch (e) {
      setProblem(msg(e));
    } finally {
      setBusy(false);
    }
  }
  async function displayPower() {
    setBusy(true);
    setProblem(null);
    try {
      await api.command({ type: status?.blackout ? "resume" : "blackout" });
      refreshStatus();
    } catch (e) {
      setProblem(msg(e));
    } finally {
      setBusy(false);
    }
  }
  async function login(e: React.FormEvent) {
    e.preventDefault();
    setLoginError(null);
    try {
      await api.login(password);
      setPassword("");
      setAuth("in");
    } catch (err) {
      setLoginError(msg(err));
    }
  }

  // ---- derived display state ----
  const dev = status?.device;
  const conn: Conn = !status ? (statusErr ? "offline" : "connecting") : !dev?.online ? "offline" : dev.simulated ? "demo" : "connected";
  const connWord = { connected: "Display connected", connecting: "Connecting…", offline: "Display offline", demo: "Simulated display" }[conn];
  const online = conn === "connected" || conn === "demo";
  const deliveryLine = !delivery ? "" : !online ? "Saved. The display is offline and will update when it reconnects." : (dev?.config_revision_applied ?? 0) >= delivery.revision ? `${delivery.what}: on the display ✓` : `${delivery.what}: sending…`;
  const playLine = playMsg ?? (dev?.backdrop ? `On the display now: ${dev.backdrop === "green" ? "the green gradient" : "FOOD"}.` : "");
  const source = scene === "green" || scene === "food" ? "Test view · not on the display" : scene === "none" ? "Preview · Mallows only" : match ? (conn === "demo" ? "Game on · pretend board" : `Game on · ${match.kind === "bounce" ? "Bounce" : "Tennis"}`) : ballot ? "This or That · vote open" : live ? (conn === "demo" ? "Live mirror · pretend board" : "Live mirror · about 3 s behind") : conn === "offline" ? "Display offline · simulated here" : "Preview · simulated here";
  const places = settings?.world.places ?? 4;
  const utc = status || env ? nowUtc() : null;
  const take = env?.takeover ?? null;
  const next = utc === null ? [] : ([["Green gradient", nextStart(utc, "green")], ["FOOD", nextStart(utc, "food")]] as const).filter((x): x is readonly ["Green gradient" | "FOOD", number] => x[1] !== null).map(([name, s]) => ({ name, at: clock2(Math.round((utc + s * 1000) / 60000) * 60000), in: s })).sort((a, b) => a.in - b.in);
  const mood = !env ? "Waking the farm up…" : { asleep: "The Mallows are asleep.", waking: "The Mallows are waking up.", active: "The Mallows are exploring.", winding_down: "The Mallows are getting sleepy.", weekend: "A quiet weekend on the farm." }[env.phase];
  void tick;

  if (auth === "loading") return <div className="farm"><p className="fm-wrap fm-pad">Loading…</p></div>;
  if (auth === "far") return <TooFar />;
  if (auth === "unconfigured") return <div className="farm"><p className="fm-wrap fm-pad fm-problem" role="alert">The control room is not configured yet.</p></div>;
  if (auth === "out")
    return (
      <div className="farm">
        <form className="fm-login" onSubmit={login}>
          <Wordmark />
          <label htmlFor="pw" className="fm-mono">Staff password</label>
          <input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <button type="submit" className="fm-action">Sign in</button>
          {loginError && <p className="fm-problem" role="alert">{loginError}</p>}
        </form>
      </div>
    );

  return (
    <div className="farm">
      <div className="fm-wrap">
        <div className="fm-topline">
          <span className="fm-mono fm-muted">FOOD / Arts &amp; Technology · London</span>
          <nav aria-label="Main">
            <a className="fm-hide-s" href="#world">The world</a>
            <a className="fm-hide-s" href="#mallows">Mallows</a>
            <Link href="/arcade" className="fm-games">Games</Link>
            <a className="fm-hide-s" href="#message">Message</a>
            <button type="button" className="fm-plain" onClick={() => setDrawer(true)} aria-haspopup="dialog"><span aria-hidden>⚙</span> Settings</button>
          </nav>
        </div>

        <div className="fm-mast">
          <h1><Wordmark /></h1>
          <Instruments utc={utc} env={env} />
        </div>

        {problem && <p className="fm-banner" role="alert">{problem}</p>}

        <section id="world" aria-label="The display">
          <div className="fm-hero">
            <div className="fm-hero-top">
              <span className="fm-mono" role="status"><i className="fm-led" data-state={conn} aria-hidden /> {connWord}</span>
              <span className="fm-mono">{source}</span>
              {textTouched && draftLayout?.ok && <span className="fm-mono fm-draft">Draft message · not sent</span>}
              {status?.blackout && <span className="fm-mono fm-warn">Display switched off</span>}
            </div>
            <PixelView getFrame={getFrame} advance={advance} dots={dots} off="#172013" bg="#090c08" label="The 64 by 64 display with the Mallows moving about" />
            <div className="fm-hero-bottom fm-mono">
              <span>01 / The habitat</span>
              <span>64 × 64 / London, UK</span>
            </div>
          </div>

          <div className="fm-scenebar">
            <div className="fm-seg" role="radiogroup" aria-label="What to show in the preview">
              {([["auto", "Now"], ["none", "Mallows"], ["green", "Gradient"], ["food", "FOOD"]] as const).map(([k, label]) => (
                <button key={k} type="button" role="radio" aria-checked={scene === k} onClick={() => setScene(k)}>{label}</button>
              ))}
            </div>
            <div className="fm-actions">
              {(scene === "green" || scene === "food") && <button type="button" className="fm-action" disabled={busy || !online || dev?.backgrounds === "locked"} onClick={() => playBackdrop(scene, scene === "green" ? "Green gradient" : "FOOD")}>Play on display · {scene === "green" ? "2 min" : "3 min"} ↗</button>}
              {(scene === "green" || scene === "food" || dev?.backdrop) && <button type="button" className="fm-secondary" disabled={busy || !online} onClick={() => playBackdrop("stop", "Stop")}>Stop</button>}
              {(scene === "auto" || scene === "none") && <span className="fm-mono fm-muted">Preview only</span>}
            </div>
          </div>
          {dev?.backgrounds === "locked" && (
            <p className="fm-banner">Gradients are locked: the display restarted while one was playing, which can mean the power supply struggled. Check the power, then <button type="button" className="fm-link" onClick={() => playBackdrop("unlock", "Unlock")}>unlock gradients</button>.</p>
          )}
          {dev?.backgrounds === "fault" && <p className="fm-banner">The display could not read its gradient files.</p>}
          <p className="fm-status" role="status" aria-live="polite">{playLine}</p>

          <details className="fm-schedule">
            <summary className="fm-mono">
              <span>✳ {take ? (take.kind === "green" ? "The green gradient is on the schedule now." : "FOOD is on the schedule now.") : "A little world inside FOOD."}</span>
              <span>{next[0] ? `Next / ${next[0].name} · ${next[0].at}` : "Nothing scheduled"}</span>
            </summary>
            <dl>
              {next.map((n) => (
                <div key={n.name}>
                  <dt>{n.name}</dt>
                  <dd>{n.at} · in {countdown(n.in)}</dd>
                </div>
              ))}
            </dl>
            <p className="fm-note">{mood}</p>
            <p className="fm-note">Weekdays 09:15 to 16:45: green at :15 and :45, FOOD at :00 and :30.{settings && !settings.world.backgrounds ? " Scheduled gradients are switched off in Settings." : ""}</p>
          </details>

          <ArcadeEntry game={game} vote={vote} />
        </section>

        <Residents mallows={settings?.world.mallows ?? []} places={places} busy={busy} apply={apply} reload={() => loadSettings().catch(() => undefined)} onDraft={setDraft} />

        <section className="fm-section fm-message" id="message" aria-labelledby="h-msg">
          <div>
            <p className="fm-mono fm-eyebrow">03 / Broadcast</p>
            <h2 id="h-msg">Say something.</h2>
            <p className="fm-muted">A little message for the office wall.</p>
          </div>
          <form onSubmit={async (e) => { e.preventDefault(); if (text.trim() && draftLayout?.ok && (await apply({ text: { enabled: true, message: text, color: textColour, size: 0 } }, "Message"))) setTextTouched(false); }}>
            <label htmlFor="msg" className="fm-mono fm-label">Message</label>
            <input id="msg" type="text" value={text} maxLength={24} placeholder="HELLO FOOD" autoComplete="off" onChange={(e) => { setText(e.target.value); setTextTouched(true); }} />
            {text.trim() && draftLayout && !draftLayout.ok && <p className="fm-problem">{draftLayout.error[0].toUpperCase() + draftLayout.error.slice(1)}. Try something shorter: it has to fit the middle of the display on one line.</p>}
            <div className="fm-swatches" role="radiogroup" aria-label="Message colour">
              {SWATCHES.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={textColour.toUpperCase() === c} aria-label={c} style={{ background: c }} onClick={() => { setTextColour(c); setTextTouched(true); }} />
              ))}
              <input type="color" value={textColour.toLowerCase()} aria-label="Message colour: custom" onChange={(e) => { setTextColour(e.target.value.toUpperCase()); setTextTouched(true); }} />
            </div>
            <div className="fm-actions">
              <button type="submit" className="fm-action" disabled={busy || !text.trim() || !draftLayout?.ok}>Send to display ↗</button>
              <button type="button" className="fm-secondary" disabled={busy || !settings?.text.enabled} onClick={async () => { if (await apply({ text: { enabled: false } }, "Message cleared")) setTextTouched(false); }}>Clear</button>
              {textTouched && <button type="button" className="fm-link" onClick={() => { setText(saved?.message ?? ""); setTextColour(saved?.color ?? SWATCHES[0]); setTextTouched(false); }}>Discard draft</button>}
            </div>
            <p className="fm-note">{saved?.enabled ? `On the display now: “${saved.message}”.` : "No message on the display."}</p>
          </form>
        </section>

        <footer className="fm-footer fm-mono">
          <span>FOOD FARM / A little world inside FOOD.</span>
          <span>{connWord}</span>
        </footer>
      </div>

      <p className="fm-toast" role="status" aria-live="polite" data-show={!!deliveryLine}>{deliveryLine}</p>

      <SettingsDrawer
        open={drawer}
        onClose={() => setDrawer(false)}
        settings={settings}
        status={status}
        offline={conn === "offline"}
        busy={busy}
        mode={mode}
        apply={apply}
        onPower={displayPower}
        onUndo={undo}
        onError={(e) => setProblem(msg(e))}
        onSignOut={() => api.logout().then(() => setAuth("out"))}
        dots={dots}
        setDots={setDots}
        guide={guide}
        setGuide={setGuide}
      />
    </div>
  );
}
