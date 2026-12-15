"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { api, ApiError, type Environment, type HistoryItem, type Status } from "@/lib/api-client";
import { london, nextStart } from "@/lib/clock";
import { loadBackdrops } from "@/lib/backdrop";
import { WorldMirror } from "@/lib/mirror";
import { messagePixels, WorldPreview, type PreviewMessage } from "@/lib/preview-world";
import { MAX_MALLOWS, type Settings, type SettingsPatch } from "@/lib/schema";
import MallowSprite from "./MallowSprite";
import PixelView from "./PixelView";
import TooFar from "./TooFar";
import You from "./You";

const msg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
const SWATCHES = ["#F0F5F1", "#FF6FA5", "#FFB34F", "#FFE45E", "#7BE08A", "#6FC3FF", "#C79BFF", "#FF7A5C"];
const NAME_MAX = 24;

type Delivery = { revision: number; what: string } | null;
type Conn = "connected" | "connecting" | "offline" | "demo";

function slug(name: string) {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 14);
  return `${s || "mallow"}-${Math.random().toString(36).slice(2, 7)}`;
}
const clock2 = (utcMs: number) => {
  const L = london(utcMs);
  return `${String(L.hour).padStart(2, "0")}:${String(L.minute).padStart(2, "0")}`;
};
function countdown(sec: number | null) {
  if (sec === null) return "none scheduled";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 120) return `${Math.floor(m / 60)} h ${m % 60} min`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function Swatches({ value, onChange, label }: { value: string; onChange: (c: string) => void; label: string }) {
  return (
    <div className="w-swatches" role="radiogroup" aria-label={label}>
      {SWATCHES.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value.toUpperCase() === c} aria-label={c} className="swatch" data-on={value.toUpperCase() === c} style={{ background: c }} onClick={() => onChange(c)} />
      ))}
      <label className="swatch custom" title="Pick any colour">
        <input type="color" value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} aria-label={`${label}: custom colour`} />
        <span aria-hidden>+</span>
      </label>
    </div>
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
  // roster editing
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newColour, setNewColour] = useState(SWATCHES[0]);
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editColour, setEditColour] = useState(SWATCHES[0]);
  const [removing, setRemoving] = useState<string | null>(null);
  // message
  const [text, setText] = useState("");
  const [textColour, setTextColour] = useState(SWATCHES[0]);
  const [textTouched, setTextTouched] = useState(false);
  // advanced
  const [guide, setGuide] = useState(false);
  const [dots, setDots] = useState(true);
  const [showTake, setShowTake] = useState<"auto" | "none" | "green" | "food">("auto");
  const [brightness, setBrightness] = useState(100);
  const [history, setHistory] = useState<HistoryItem[]>([]);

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
    setBrightness(r.settings.brightness_percent);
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

  // ---- status every 2 s, environment every 20 s, a clock every second ----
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
    return () => {
      clearInterval(a);
      clearInterval(b);
      clearInterval(c);
    };
  }, [auth, refreshStatus, refreshEnv]);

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
    loadBackdrops(); // the two converted gradient videos; the preview uses an approximation until they arrive
  }, []);

  // ---- the preview follows the saved roster, London time and the weather ----
  useEffect(() => {
    if (settings) preview.current.sync(settings.world.seed, settings.world.mallows, settings.world.accessory_color);
  }, [settings]);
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
  const getFrame = useCallback(() => preview.current.frame(previewMessage, guide, showTake === "auto" ? undefined : showTake === "none" ? null : showTake, Date.now()), [previewMessage, guide, showTake]);
  const advance = useCallback((dt: number) => preview.current.advance(dt), []);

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
      const turnOff = !status?.blackout;
      await api.command({ type: turnOff ? "blackout" : "resume" });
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
  const conn: Conn = !status ? (statusErr ? "offline" : "connecting") : dev?.simulated ? "demo" : dev?.online ? "connected" : "offline";
  const connWord = { connected: "Connected", connecting: "Connecting…", offline: "Offline", demo: "Demo mode" }[conn];
  const deliveryLine = (() => {
    if (!delivery) return null;
    if (conn === "offline" || conn === "connecting") return `Saved. The display is offline and will update when it reconnects.`;
    const applied = (dev?.config_revision_applied ?? 0) >= delivery.revision;
    return applied ? `${delivery.what}: on the display.` : `${delivery.what}: sending…`;
  })();
  const playLine = (() => {
    const showing = dev?.backdrop ?? null;
    if (showing) return `On the display now: ${showing === "green" ? "the green gradient" : "FOOD"}.`;
    if (playMsg && /^Send/.test(playMsg)) return playMsg;
    return playMsg ?? null;
  })();
  const mallows = settings?.world.mallows ?? [];
  const places = settings?.world.places ?? MAX_MALLOWS;
  const full = mallows.length >= places;
  const newNameProblem = !newName.trim() ? "Give your Mallow a name." : newName.trim().length > NAME_MAX ? `Names are up to ${NAME_MAX} characters.` : mallows.some((m) => m.name.toLowerCase() === newName.trim().toLowerCase()) ? "Someone already has that name." : null;
  const utc = nowUtc();
  const L = london(utc);
  const take = env?.takeover ?? null;
  const moodLine = (() => {
    if (!env) return "Waking the world up…";
    const raining = env.weather.raining && !env.weather.stale;
    const base = { asleep: "The Mallows are asleep", waking: "The Mallows are waking up", active: "The Mallows are exploring", winding_down: "The Mallows are getting sleepy", weekend: "A quiet weekend: mostly napping" }[env.phase];
    return raining && env.phase !== "asleep" ? `${base}, under umbrellas` : base;
  })();
  void tick;

  if (auth === "loading") return <p className="muted pad">Loading…</p>;
  if (auth === "far") return <TooFar />;
  if (auth === "unconfigured") return <p className="pad problem" role="alert">The control room is not configured yet.</p>;
  if (auth === "out")
    return (
      <form className="w-login pad" onSubmit={login}>
        <h2>Sign in</h2>
        <label htmlFor="pw">Staff password</label>
        <input id="pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <button type="submit" className="btn solid">Sign in</button>
        {loginError && <p className="problem" role="alert">{loginError}</p>}
      </form>
    );

  return (
    <div className="room">
      <header className="top">
        <div>
          <p className="kicker">FOOD · Arts &amp; Technology</p>
          <h1>Mallow<br />World</h1>
        </div>
        <div className="w-controls" aria-label="Display">
          <p className="w-conn" data-state={conn} role="status"><span className="w-dot" aria-hidden /> {connWord}</p>
          <button type="button" className="btn" onClick={displayPower} disabled={busy || conn === "offline"} aria-pressed={!status?.blackout}>
            {status?.blackout ? "Display off · Resume" : "Display on · Turn off"}
          </button>
        </div>
      </header>

      {problem && <p className="problem" role="alert">{problem}</p>}

      <You swatches={SWATCHES} onChange={() => loadSettings().catch(() => undefined)} />

      <div className="grid">
        <section className="w-stage" aria-labelledby="h-world">
          <h2 id="h-world" className="num"><span>01</span> The world</h2>
          <div className="frame">
            <PixelView getFrame={getFrame} advance={advance} dots={dots} label="Preview of the 64 by 64 display with the Mallows moving about" />
            <span className="w-tag">{live && showTake === "auto" ? "Live · from the display" : showTake === "auto" ? "Preview" : "Preview · test view"}</span>
            {textTouched && draftLayout?.ok && <span className="w-tag draft">Draft message</span>}
          </div>
          <div className="w-seg" role="radiogroup" aria-label="What to show in the preview">
            {([["auto", "Now"], ["none", "Mallows"], ["green", "Green gradient"], ["food", "FOOD"]] as const).map(([k, label]) => (
              <button key={k} type="button" role="radio" aria-checked={showTake === k} data-on={showTake === k} onClick={() => setShowTake(k)}>{label}</button>
            ))}
          </div>
          <div className="w-play" aria-label="Play a gradient on the display">
            <span className="label">Play on the display</span>
            <div className="w-row">
              <button type="button" className="btn solid" disabled={busy || conn !== "connected" || dev?.backgrounds === "locked"} onClick={() => playBackdrop("green", "Green gradient")}>Green gradient · 2 min</button>
              <button type="button" className="btn solid" disabled={busy || conn !== "connected" || dev?.backgrounds === "locked"} onClick={() => playBackdrop("food", "FOOD")}>FOOD · 3 min</button>
              <button type="button" className="btn" disabled={busy || conn !== "connected"} onClick={() => playBackdrop("stop", "Stop")}>Stop</button>
            </div>
            {dev?.backgrounds === "locked" && (
              <p className="problem-text">Gradients are locked: the display restarted while one was playing, which can mean the power supply struggled. Check the power, then <button type="button" className="link" onClick={() => playBackdrop("unlock", "Unlock")}>unlock gradients</button>.</p>
            )}
            <p className="status" role="status" aria-live="polite">{playLine}</p>
          </div>
          <p className="fine">{live && showTake === "auto" ? "Live from the display, about three seconds behind." : showTake === "green" || showTake === "food" ? "A test view of the studio video at full brightness. The display shows it dimmer: its gradients have their own brightness ceiling." : "The same rules as the display, running here, until the display reports its own state."}</p>
        </section>

        <div className="stack">
          <section aria-labelledby="h-mallows">
            <h2 id="h-mallows" className="num"><span>02</span> Your Mallows</h2>
            <ul className="roster">
              {mallows.map((m) => (
                <li key={m.id} className="mallow">
                  <MallowSprite colour={m.color} cell={5} label={`${m.name}, a Mallow`} />
                  {editing === m.id ? (
                    <form
                      className="edit"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const op: { op: "update"; id: string; name?: string; color?: string } = { op: "update", id: m.id };
                        if (editName.trim() !== m.name) op.name = editName.trim();
                        if (editColour.toUpperCase() !== m.color.toUpperCase()) op.color = editColour;
                        if (!op.name && !op.color) return setEditing(null);
                        if (await apply({ world: { ops: [op as never] } }, `${op.name ?? m.name}'s changes`)) setEditing(null);
                      }}
                    >
                      <label htmlFor={`n-${m.id}`}>Name</label>
                      <input id={`n-${m.id}`} value={editName} maxLength={NAME_MAX} onChange={(e) => setEditName(e.target.value)} />
                      <Swatches value={editColour} onChange={setEditColour} label={`${m.name}'s colour`} />
                      <div className="w-row">
                        <button type="submit" className="btn solid" disabled={busy || !editName.trim()}>Save</button>
                        <button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button>
                      </div>
                    </form>
                  ) : (
                    <div className="who">
                      <strong>{m.name}</strong>
                      <span className="chip"><i style={{ background: m.color }} aria-hidden />{(m.role ?? "regular") === "guest" ? "GUEST" : "REGULAR"}</span>
                      {removing === m.id ? (
                        <span className="w-row">
                          <span>Send {m.name} off?</span>
                          <button type="button" className="btn solid" disabled={busy} onClick={async () => { if (await apply({ world: { ops: [{ op: "remove", id: m.id }] } }, `${m.name} leaves`)) setRemoving(null); }}>Yes, remove</button>
                          <button type="button" className="btn" onClick={() => setRemoving(null)}>Keep</button>
                        </span>
                      ) : (
                        <span className="w-row">
                          <button type="button" className="link" onClick={() => { setEditing(m.id); setEditName(m.name); setEditColour(m.color); setRemoving(null); }}>Edit</button>
                          <button type="button" className="link" onClick={() => { setRemoving(m.id); setEditing(null); }}>Remove</button>
                          <button type="button" className="link" disabled={busy} onClick={async () => { const role = (m.role ?? "regular") === "guest" ? "regular" : "guest"; try { await api.rosterAct({ action: "role", id: m.id, role }); await loadSettings(); } catch (e) { setProblem(msg(e)); } }}>{(m.role ?? "regular") === "guest" ? "Make regular" : "Make guest"}</button>
                        </span>
                      )}
                    </div>
                  )}
                </li>
              ))}
              {mallows.length === 0 && <li className="empty">Nobody lives here yet. Introduce the first Mallow.</li>}
            </ul>

            {!creating ? (
              <button type="button" className="btn big" disabled={full} onClick={() => setCreating(true)}>
                {full ? `The world is full (${places} Mallows)` : "+ Add a Mallow"}
              </button>
            ) : (
              <form
                className="creator"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (newNameProblem) return;
                  const name = newName.trim();
                  if (await apply({ world: { ops: [{ op: "add", id: slug(name), name, color: newColour }] } }, `${name} joins`)) {
                    setCreating(false);
                    setNewName("");
                    setNewColour(SWATCHES[0]);
                  }
                }}
              >
                <div className="meet">
                  <MallowSprite colour={newColour} cell={9} anim="wave" label="Preview of your new Mallow waving" />
                  <div>
                    <label htmlFor="new-name">Name</label>
                    <input id="new-name" value={newName} maxLength={NAME_MAX + 5} placeholder="Maria" onChange={(e) => setNewName(e.target.value)} autoFocus />
                    {newName && newNameProblem && <p className="fine problem-text">{newNameProblem}</p>}
                    <p className="label">Colour</p>
                    <Swatches value={newColour} onChange={setNewColour} label="New Mallow colour" />
                  </div>
                </div>
                <div className="w-row">
                  <button type="submit" className="btn solid big" disabled={busy || !!newNameProblem}>Join the world</button>
                  <button type="button" className="btn" onClick={() => setCreating(false)}>Not now</button>
                </div>
                <p className="fine">It walks in from one edge, waves hello, and the others wave back.</p>
              </form>
            )}
            <p className="status" role="status" aria-live="polite">{deliveryLine}</p>
          </section>

          <section aria-labelledby="h-msg">
            <h2 id="h-msg" className="num"><span>03</span> Message</h2>
            <label htmlFor="msg" className="sr">Message for the middle of the display</label>
            <input id="msg" className="bigfield" value={text} maxLength={24} placeholder="Type something…" onChange={(e) => { setText(e.target.value); setTextTouched(true); }} />
            {text.trim() && draftLayout && !draftLayout.ok && <p className="problem-text">{draftLayout.error[0].toUpperCase() + draftLayout.error.slice(1)}. Try something shorter: it has to fit the middle of the display on one line.</p>}
            <div className="w-row">
              <Swatches value={textColour} onChange={(c) => { setTextColour(c); setTextTouched(true); }} label="Message colour" />
            </div>
            <div className="w-row">
              <button type="button" className="btn solid" disabled={busy || !text.trim() || !draftLayout?.ok} onClick={async () => { if (await apply({ text: { enabled: true, message: text, color: textColour, size: 0 } }, "Message")) setTextTouched(false); }}>Send to display</button>
              <button type="button" className="btn" disabled={busy || !settings?.text.enabled} onClick={async () => { if (await apply({ text: { enabled: false } }, "Message cleared")) { setTextTouched(false); } }}>Clear</button>
              {textTouched && <button type="button" className="link" onClick={() => { setText(saved?.message ?? ""); setTextColour(saved?.color ?? SWATCHES[0]); setTextTouched(false); }}>Discard draft</button>}
            </div>
            <p className="fine">{saved?.enabled ? `On the display now: “${saved.message}”.` : "No message on the display."} The Mallows keep clear of the middle either way.</p>
          </section>

          <section aria-labelledby="h-today">
            <h2 id="h-today" className="num"><span>04</span> Today in London</h2>
            <p className="time">{clock2(utc)}<small> {L.offsetMin ? "BST" : "GMT"}</small></p>
            <p className="line">{env ? (env.weather.source === "none" ? "Weather unavailable" : `${env.weather.raining ? "Raining" : env.weather.description}${env.weather.temperature_c !== null ? `, ${env.weather.temperature_c}°` : ""}`) : "…"}</p>
            <p className="line strong">{take ? (take.kind === "green" ? "Green gradient is scheduled right now" : "FOOD is scheduled right now") : moodLine}</p>
          </section>

          <section aria-labelledby="h-next">
            <h2 id="h-next" className="num"><span>05</span> Coming up</h2>
            <dl className="next">
              {([["Green gradient", nextStart(utc, "green")], ["FOOD", nextStart(utc, "food")]] as const).map(([name, s]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{s === null ? "none scheduled" : `${clock2(Math.round((utc + s * 1000) / 60000) * 60000)} · in ${countdown(s)}`}</dd>
                </div>
              ))}
            </dl>
            {env && !env.backgrounds_enabled && <p className="fine">Weekdays 09:15 to 16:45. The full-panel animations are switched off on the display until their power draw has been measured, so the Mallows just carry on. The preview shows what is planned.</p>}
          </section>
        </div>
      </div>

      <details className="w-more">
        <summary>Advanced</summary>
        <div className="adv">
          <fieldset>
            <legend>Display</legend>
            <label className="check"><input type="checkbox" checked={settings?.world.enabled ?? true} onChange={(e) => apply({ world: { enabled: e.target.checked } }, e.target.checked ? "Mallow world on" : "Classic sheep on")} /> Mallow world</label>
            <p className="fine">Switch off to run the classic two sheep instead. <Link href="/classic">Classic controls</Link></p>
            <label htmlFor="bright">Brightness: {brightness}% of the display&rsquo;s approved maximum</label>
            <input id="bright" type="range" min={0} max={100} value={brightness} onChange={(e) => setBrightness(Number(e.target.value))} onPointerUp={() => brightness !== settings?.brightness_percent && apply({ brightness_percent: brightness }, "Brightness")} onKeyUp={() => brightness !== settings?.brightness_percent && apply({ brightness_percent: brightness }, "Brightness")} />
            <p className="fine">The display enforces its own hard limit: this slider can only dim.{dev?.effective_cap_permille ? ` Effective limit reported by the board: ${dev.effective_cap_permille}‰.` : ""}</p>
          </fieldset>
          <fieldset>
            <legend>Preview</legend>
            <label className="check"><input type="checkbox" checked={settings?.world.backgrounds ?? true} onChange={(e) => apply({ world: { backgrounds: e.target.checked } }, e.target.checked ? "Scheduled gradients on" : "Scheduled gradients off")} /> Play the scheduled gradients on the display (weekdays, :15 and :45 green, :00 and :30 FOOD). You can always play one by hand.</label>
            <label htmlFor="places">Places in the world</label>
            <select id="places" value={places} disabled={busy} onChange={(e) => apply({ world: { places: Number(e.target.value) } }, "Places changed")}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select>
            <label className="check"><input type="checkbox" checked={guide} onChange={(e) => setGuide(e.target.checked)} /> Show the reserved message area</label>
            <label className="check"><input type="checkbox" checked={dots} onChange={(e) => setDots(e.target.checked)} /> LED dots</label>
          </fieldset>
          <fieldset>
            <legend>Changes</legend>
            <button type="button" className="btn" disabled={busy} onClick={async () => { try { setHistory((await api.history()).history.slice(-6).reverse()); } catch (e) { setProblem(msg(e)); } }}>Show recent changes</button>
            <button type="button" className="btn" disabled={busy || !settings} onClick={async () => { if (!settings) return; try { const r = await api.undo(settings.revision); setSettings(r.settings); setDelivery({ revision: r.settings.revision, what: "Undo" }); setHistory([]); } catch (e) { setProblem(msg(e)); } }}>Undo last change</button>
            {history.length > 0 && <ul className="w-hist">{history.map((h) => <li key={h.revision}>{new Date(h.at).toLocaleString()} · {h.summary}{h.undone ? " (undone)" : ""}</li>)}</ul>}
          </fieldset>
          <fieldset>
            <legend>Diagnostics</legend>
            <dl className="diag">
              <dt>Display</dt><dd>{dev?.seen ? `${dev.online ? "online" : "offline"} · ${dev.mode ?? "?"} mode · ${dev.mallows ?? "?"} Mallows` : "never seen"}</dd>
              <dt>Settings</dt><dd>revision {status?.settings_revision ?? "?"}, display has {dev?.config_revision_applied ?? "?"}</dd>
              <dt>Clock</dt><dd>{dev?.time_synced === null || dev?.time_synced === undefined ? "?" : dev.time_synced ? "synced from the server" : "not synced"}{dev?.takeover ? ` · ${dev.takeover} scheduled` : ""}</dd>
              <dt>Board</dt><dd>{dev?.fw_version ?? "?"}{dev?.rssi ? ` · ${dev.rssi} dBm` : ""}{dev?.free_ram ? ` · ${Math.round(dev.free_ram / 1024)} KB free` : ""}{dev?.uptime_s !== undefined ? ` · up ${Math.floor(dev.uptime_s / 60)} min` : ""}</dd>
              <dt>Mode</dt><dd>{mode === "mock" ? "development (no sign-in)" : "production"}</dd>
            </dl>
          </fieldset>
          <p className="fine"><button type="button" className="link" onClick={() => api.logout().then(() => setAuth("out"))}>Sign out</button></p>
        </div>
      </details>
      <footer className="foot">FOOD · Arts &amp; Technology · London · <Link href="/test">Connection test</Link></footer>
    </div>
  );
}

