"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, type Status } from "@/lib/api-client";
import type { PreviewScene } from "@/lib/preview-engine";
import { SPEEDS, draftColours, draftFromSettings, messageProblem, sceneLook, type Draft } from "@/lib/scene";
import { CYCLES_MAX, CYCLES_MIN, type Settings } from "@/lib/schema";
import { parseLibrary, type Library } from "@/lib/sprites";
import { TEXT_MAX_CHARS } from "@/lib/text";
import AdvancedSettings, { type PreviewOptions } from "./AdvancedSettings";
import AnimationPicker from "./AnimationPicker";
import ColourSwatches from "./ColourSwatches";
import SquarePreview from "./SquarePreview";

const msg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));

type Sent = { id: string } | null;

export default function ControlRoom() {
  const [lib, setLib] = useState<Library | null>(null);
  const [libError, setLibError] = useState<string | null>(null);
  const [auth, setAuth] = useState<"loading" | "in" | "out" | "unconfigured">("loading");
  const [mode, setMode] = useState<"mock" | "prod" | null>(null);
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [statusErr, setStatusErr] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<Sent>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [replayKey, setReplayKey] = useState(0);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewOptions>({ style: "led", hardwareScale: false });
  const statusTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  // ---- boot ----
  useEffect(() => {
    let off = false;
    fetch("/assets/food_sheep_animation_assets.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j) => !off && setLib(parseLibrary(j)))
      .catch((e) => !off && setLibError(String(e.message ?? e)));
    api.session().then(
      (s) => {
        if (off) return;
        setMode(s.mode);
        setAuth(s.authenticated ? "in" : "out");
      },
      (e) => !off && setAuth(e instanceof ApiError && e.status === 503 ? "unconfigured" : "out"),
    );
    return () => {
      off = true;
    };
  }, []);

  useEffect(() => {
    if (auth !== "in") return;
    api.settings().then((r) => {
      setSaved(r.settings);
      setDraft(draftFromSettings(r.settings));
    }, (e) => setProblem(msg(e)));
  }, [auth]);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await api.status());
      setStatusErr(false);
    } catch {
      setStatusErr(true);
    }
  }, []);
  useEffect(() => {
    if (auth !== "in") return;
    refreshStatus();
    statusTimer.current = setInterval(refreshStatus, 2000);
    return () => {
      if (statusTimer.current) clearInterval(statusTimer.current);
    };
  }, [auth, refreshStatus]);

  const upd = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const blackout = status?.blackout ?? saved?.blackout ?? false;

  const previewScene: PreviewScene | null = useMemo(
    () =>
      draft
        ? { reaction: draft.reaction, speed: draft.speed, cycles: draft.cycles, hold: draft.hold, message: draft.messageOn && draft.message.trim() ? draft.message : null, messageColour: draft.textColour }
        : null,
    [draft],
  );

  // ---- actions ----
  async function conflictReload() {
    try {
      setSaved((await api.settings()).settings);
    } catch {
      /* the next status poll will show a connection problem */
    }
  }

  async function sendScene() {
    if (!saved || !draft || sending) return;
    setSending(true);
    setProblem(null);
    try {
      const r = await api.scene({
        expected_revision: saved.revision,
        scene: sceneLook(draft),
        play: { type: "play", reaction: draft.reaction, speed: draft.speed, cycles: draft.cycles, hold: draft.hold },
      });
      setSaved(r.settings);
      setSent({ id: r.command.id });
      setReplayKey((k) => k + 1);
      refreshStatus();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        await conflictReload();
        setProblem("The settings were changed somewhere else. Your scene is still here, press Send to display again.");
      } else setProblem(msg(e));
      setSent(null);
    } finally {
      setSending(false);
    }
  }

  async function returnToIdle() {
    if (!saved || sending) return;
    setSending(true);
    setProblem(null);
    try {
      const r = await api.scene({ expected_revision: saved.revision, scene: { text: { enabled: false } }, play: { type: "idle" } });
      setSaved(r.settings);
      setSent({ id: r.command.id });
      setDraft((d) => (d ? { ...d, reaction: "idle", messageOn: false } : d));
      setReplayKey((k) => k + 1);
      refreshStatus();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        await conflictReload();
        setProblem("The settings were changed somewhere else. Press Return to idle again.");
      } else setProblem(msg(e));
    } finally {
      setSending(false);
    }
  }

  async function setDisplayOff(off: boolean) {
    try {
      await api.command({ type: off ? "blackout" : "resume" });
      setSaved((await api.settings()).settings);
      refreshStatus();
    } catch (e) {
      setProblem(msg(e));
    }
  }

  async function doLogin(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api.login(password);
      setPassword("");
      setLoginError(null);
      setAuth("in");
    } catch (err) {
      setLoginError(msg(err));
    }
  }

  // ---- render ----
  if (libError) return <p role="alert" className="blocked">The animations could not be loaded: {libError}</p>;
  if (auth === "unconfigured") return <p role="alert" className="blocked">The control server is not set up yet, so nothing can be sent.</p>;
  if (auth === "loading" || !lib) return <p className="blocked">Loading…</p>;
  if (auth === "out")
    return (
      <form onSubmit={doLogin} className="login" aria-labelledby="login-h">
        <h2 id="login-h">Sign in</h2>
        <label>Password <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        <button type="submit" className="primary">Sign in</button>
        {loginError && <p role="alert" className="err">{loginError}</p>}
      </form>
    );
  if (!saved || !draft || !previewScene) return <p className="blocked">Loading…</p>;

  const colours = draftColours(saved, draft);
  const labelOf = (id: string) => saved.reactions[id].label ?? lib.byId[id].label;
  const mProblem = messageProblem(draft);
  const dev = status?.device;

  // one compact connection indicator
  let conn: { tone: string; text: string };
  if (statusErr) conn = { tone: "off", text: "Offline" };
  else if (!status) conn = { tone: "wait", text: "Connecting…" };
  else if (dev?.online && dev.simulated) conn = { tone: "demo", text: "Demo mode" };
  else if (dev?.online) conn = { tone: "ok", text: "Connected" };
  else conn = { tone: "off", text: "Offline" };

  // one contextual delivery status, from the display's own acknowledgement
  let delivery = "";
  let tone = "";
  const mine = sent ? status?.commands.find((c) => c.id === sent.id) : undefined;
  if (sending) delivery = "Sending…";
  else if (problem) {
    delivery = "Could not send";
    tone = "err";
  } else if (sent) {
    if (mine?.display_state === "applied") { delivery = "Applied to display"; tone = "ok"; }
    else if (mine?.display_state === "expired") { delivery = "Could not send: the display did not respond"; tone = "err"; }
    else if (mine?.display_state === "superseded") delivery = "Replaced by a newer scene";
    else { delivery = "Waiting for display…"; tone = dev && !dev.online ? "warn" : ""; }
  }

  const sendDisabled = sending || !!mProblem || blackout || !saved.reactions[draft.reaction].enabled;

  return (
    <div className="studio">
      <div className="topbar">
        <span className={`conn ${conn.tone}`} role="status"><i aria-hidden="true" />{conn.text}</span>
        <button className="quiet" onClick={() => setDisplayOff(true)} disabled={blackout}>Display off</button>
      </div>
      {blackout && (
        <div className="offbar" role="status">
          <span>The display is off and stays off until you turn it back on.</span>
          <button className="primary" onClick={() => setDisplayOff(false)}>Resume</button>
        </div>
      )}

      <div className="layout">
        <section className="stage" aria-label="Preview and send">
          <div className="eyebrow">03 · Preview</div>
          <div className="screen">
            <SquarePreview lib={lib} scene={previewScene} colours={colours} brightnessPct={draft.brightness} replayKey={replayKey} style={preview.style} hardwareScale={preview.hardwareScale} />
            <span className="tag">Preview</span>
            <button className="replay" onClick={() => setReplayKey((k) => k + 1)} aria-label="Replay the preview">↻</button>
          </div>
          <div className="actions">
            <button className="send primary" onClick={sendScene} disabled={sendDisabled}>Send to display</button>
            <button className="ghost" onClick={returnToIdle} disabled={sending}>Return to idle</button>
          </div>
          <p className={`delivery ${tone}`} role="status" aria-live="polite">
            {blackout ? "The display is off." : mProblem ? `Fix the message first: ${mProblem}` : delivery}
            {problem && <span className="why"> {problem}</span>}
          </p>
        </section>

        <section className="controls" aria-label="Customise">
          <div className="block">
            <div className="eyebrow">01 · Choose an animation</div>
            <AnimationPicker lib={lib} selected={draft.reaction} colours={colours} labelOf={labelOf} enabled={(id) => saved.reactions[id].enabled}
              onSelect={(id) => upd({ reaction: id, speed: saved.reactions[id].speed, cycles: saved.reactions[id].cycles, hold: false })} />
            <p className="blurb"><strong>{labelOf(draft.reaction)}</strong> {lib.byId[draft.reaction].description}</p>
          </div>

          <div className="block">
            <div className="eyebrow">02 · Customise</div>
            <div className="field">
              <div className="fieldhead">
                <label className="switch"><input type="checkbox" checked={draft.messageOn} onChange={(e) => upd({ messageOn: e.target.checked })} /><span>Add a message</span></label>
                {draft.messageOn && <button className="quiet" onClick={() => upd({ message: "", messageOn: false })}>Clear</button>}
              </div>
              {draft.messageOn && (
                <>
                  <input className="msg" type="text" placeholder="Type something..." aria-label="Message" aria-invalid={!!mProblem} maxLength={TEXT_MAX_CHARS + 6} value={draft.message} onChange={(e) => upd({ message: e.target.value.toUpperCase() })} />
                  {mProblem && <p className="err" role="alert">{mProblem}</p>}
                  <ColourSwatches label="Message" value={draft.textColour} onChange={(v) => upd({ textColour: v })} />
                </>
              )}
            </div>

            <div className="field sheeprow">
              {([["A", "nameA", "colourA"], ["B", "nameB", "colourB"]] as const).map(([k, nk, ck]) => (
                <div className="sheep" key={k}>
                  <input type="text" aria-label={`Sheep ${k} name`} maxLength={24} value={draft[nk]} onChange={(e) => upd({ [nk]: e.target.value } as Partial<Draft>)} />
                  <ColourSwatches label={`Sheep ${k}`} value={draft[ck]} onChange={(v) => upd({ [ck]: v } as Partial<Draft>)} />
                </div>
              ))}
            </div>

            <div className="field">
              <label className="slider">Brightness
                <input type="range" min={0} max={100} value={draft.brightness} aria-label="Brightness" onChange={(e) => upd({ brightness: Number(e.target.value) })} />
              </label>
              <p className="hint">Never goes beyond the display's safe limit.</p>
            </div>
          </div>

          <details className="fold">
            <summary>Playback settings</summary>
            <div className="row">
              <label>Speed{" "}
                <select value={draft.speed} onChange={(e) => upd({ speed: Number(e.target.value) })}>
                  {SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
                </select>
              </label>
              <label>Repeats{" "}
                <input type="number" min={CYCLES_MIN} max={CYCLES_MAX} value={draft.cycles} disabled={draft.hold} onChange={(e) => upd({ cycles: Math.max(CYCLES_MIN, Math.min(CYCLES_MAX, Math.round(Number(e.target.value) || 1))) })} />
              </label>
              <label><input type="checkbox" checked={draft.hold} onChange={(e) => upd({ hold: e.target.checked })} /> Keep going until I return to idle</label>
            </div>
          </details>

          <details className="fold">
            <summary>Advanced settings</summary>
            <AdvancedSettings lib={lib} saved={saved} status={status} mode={mode} colours={{ a: draft.colourA, b: draft.colourB }} preview={preview} setPreview={setPreview}
              onSaved={(s) => { setSaved(s); refreshStatus(); }} />
          </details>
        </section>
      </div>
    </div>
  );
}
