"use client";
// Everything that is not part of everyday creative control: diagnostics, preview options, event mapping,
// ambient rotation, per-animation settings, colour presets and change history. Saved with the existing
// settings API, separately from a scene.
import { useEffect, useState } from "react";
import { api, ApiError, type HistoryItem, type Status } from "@/lib/api-client";
import { EVENT_NAMES, LABEL_MAX, PRESETS_MAX, REACTION_IDS, ROTATION_INTERVAL, SPEED_MAX, SPEED_MIN, CYCLES_MAX, CYCLES_MIN, type Settings, type SettingsPatch } from "@/lib/schema";
import { SPEEDS } from "@/lib/scene";
import type { Library } from "@/lib/sprites";
import type { PreviewStyle } from "./SquarePreview";
import ColourSwatches from "./ColourSwatches";

const short = (id?: string | null) => (id ? id.slice(0, 8) : "none");
const msg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
const ago = (s?: number) => (s === undefined ? "never" : s < 2 ? "just now" : s < 120 ? `${s} s ago` : `${Math.round(s / 60)} min ago`);

export interface PreviewOptions {
  style: PreviewStyle;
  hardwareScale: boolean;
}

function pick(s: Settings) {
  return { effects_linked: s.effects_linked, colors: { effects: s.colors.effects }, presets: s.presets, reactions: s.reactions, events: s.events, ambient: s.ambient };
}

export default function AdvancedSettings(props: {
  lib: Library;
  saved: Settings;
  status: Status | null;
  onSaved: (s: Settings) => void;
  preview: PreviewOptions;
  setPreview: (p: PreviewOptions) => void;
  mode: "mock" | "prod" | null;
  colours: { a: string; b: string };
}) {
  const { lib, saved, status, onSaved, preview, setPreview, mode, colours } = props;
  const [adv, setAdv] = useState(() => pick(saved));
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [presetName, setPresetName] = useState("");

  useEffect(() => setAdv(pick(saved)), [saved.revision]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api.history().then((h) => setHistory(h.history)).catch(() => undefined);
  }, [saved.revision]);

  const dirty = JSON.stringify(adv) !== JSON.stringify(pick(saved));
  const upd = (fn: (a: ReturnType<typeof pick>) => void) =>
    setAdv((a) => {
      const n = JSON.parse(JSON.stringify(a));
      fn(n);
      return n;
    });
  const label = (id: string) => adv.reactions[id].label ?? lib.byId[id].label;
  const enabled = REACTION_IDS.filter((id) => adv.reactions[id].enabled);
  const dev = status?.device;

  async function save() {
    setBusy(true);
    setNote(null);
    try {
      const r = await api.patch(adv as unknown as SettingsPatch, saved.revision);
      onSaved(r.settings);
      setNote("Saved.");
    } catch (e) {
      setNote(`Not saved: ${msg(e)}`);
    } finally {
      setBusy(false);
    }
  }
  async function undo() {
    setBusy(true);
    try {
      onSaved((await api.undo(saved.revision)).settings);
      setNote("Undone.");
    } catch (e) {
      setNote(`Could not undo: ${msg(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="advanced">
      <section>
        <h3>Display diagnostics</h3>
        <dl className="facts">
          <dt>Connection</dt><dd>{dev?.seen ? `${dev.online ? "online" : "offline"}${dev.simulated ? ", SIMULATED display" : ", real display"} · last heartbeat ${ago(dev.age_s)}` : "no display has connected yet"}</dd>
          <dt>Server</dt><dd>{mode === "mock" ? "development server, no staff login" : "production"}</dd>
          <dt>Display software</dt><dd>{dev?.fw_version ?? "unknown"} · animations {dev?.asset_version ?? "unknown"}</dd>
          <dt>Settings revision</dt><dd>saved {saved.revision} · applied by display {dev?.config_revision_applied ?? "unknown"}{dev?.seen && !dev.config_in_sync ? " (behind)" : ""}</dd>
          <dt>Last scene</dt><dd>{status?.last_command ? `${status.last_command.type === "play" ? status.last_command.reaction : status.last_command.type} · ${short(status.last_command.id)} · ${status.last_command.display_state}` : "none"}</dd>
          <dt>Brightness limit</dt><dd>{dev?.seen && dev.effective_cap_permille !== undefined ? `${(dev.effective_cap_permille / 1000).toFixed(2)} of full, enforced by the display${dev.simulated ? " (reported by the simulator)" : ""}` : "unknown until a display reports"}</dd>
        </dl>
        <div className="row">
          <label>Preview style{" "}
            <select value={preview.style} onChange={(e) => setPreview({ ...preview, style: e.target.value as PreviewStyle })}>
              <option value="led">LED dots</option>
              <option value="raw">Raw pixels</option>
            </select>
          </label>
          <label><input type="checkbox" checked={preview.hardwareScale} onChange={(e) => setPreview({ ...preview, hardwareScale: e.target.checked })} /> Show the dim hardware brightness</label>
        </div>
      </section>

      <section>
        <h3>Effects colour</h3>
        <label><input type="checkbox" checked={!adv.effects_linked} onChange={(e) => upd((a) => void (a.effects_linked = !e.target.checked))} /> Use a separate colour for weather and party effects</label>
        {!adv.effects_linked && <ColourSwatches label="Effects" value={adv.colors.effects} onChange={(v) => upd((a) => void (a.colors.effects = v))} />}
      </section>

      <section>
        <h3>Colour presets</h3>
        <div className="row">
          <input type="text" aria-label="Preset name" placeholder="Preset name" maxLength={24} value={presetName} onChange={(e) => setPresetName(e.target.value)} />
          <button disabled={!presetName.trim() || adv.presets.length >= PRESETS_MAX}
            onClick={() => { upd((a) => void a.presets.push({ id: `p-${Date.now().toString(36)}`, name: presetName.trim(), colors: { sheep_a: colours.a, sheep_b: colours.b, effects: saved.colors.effects } })); setPresetName(""); }}>
            Save the current sheep colours
          </button>
        </div>
        <ul className="plain">
          {adv.presets.map((p) => (
            <li key={p.id} className="row">
              <span className="dots" aria-hidden="true">{[p.colors.sheep_a, p.colors.sheep_b].map((c, i) => <i key={i} style={{ background: c }} />)}</span>
              {p.name}
              <button className="quiet" onClick={() => upd((a) => void (a.presets = a.presets.filter((x) => x.id !== p.id)))} aria-label={`Delete preset ${p.name}`}>Delete</button>
            </li>
          ))}
        </ul>
        <p className="hint">Presets are stored here. Pick colours for a scene from the swatches on the main screen.</p>
      </section>

      <section>
        <h3>Animation settings</h3>
        <div className="rxlist">
          {lib.reactions.map((r) => {
            const s = adv.reactions[r.id];
            return (
              <div key={r.id} className="rxrow">
                <span className="rxname">{label(r.id)} <code>{r.id}</code></span>
                <label><input type="checkbox" checked={s.enabled} disabled={r.id === "idle"} onChange={(e) => upd((a) => void (a.reactions[r.id].enabled = e.target.checked))} /> On</label>
                <input type="text" aria-label={`Name for ${r.label}`} placeholder={r.label} maxLength={LABEL_MAX} value={s.label ?? ""} onChange={(e) => upd((a) => void (a.reactions[r.id].label = e.target.value.trim() ? e.target.value : null))} />
                <select aria-label={`Default speed for ${r.label}`} value={s.speed} onChange={(e) => upd((a) => void (a.reactions[r.id].speed = Number(e.target.value)))}>
                  {SPEEDS.filter((x) => x >= SPEED_MIN && x <= SPEED_MAX).map((x) => <option key={x} value={x}>{x}×</option>)}
                </select>
                <input type="number" aria-label={`Default repeats for ${r.label}`} min={CYCLES_MIN} max={CYCLES_MAX} value={s.cycles} onChange={(e) => upd((a) => void (a.reactions[r.id].cycles = Math.max(CYCLES_MIN, Math.min(CYCLES_MAX, Math.round(Number(e.target.value) || 1)))))} />
              </div>
            );
          })}
        </div>
      </section>

      <section>
        <h3>Event mapping</h3>
        <p className="hint">Which animation each future event plays. Events come from later integrations such as the weather and arrivals.</p>
        {EVENT_NAMES.map((ev) => (
          <div className="row" key={ev}>
            <code className="evname">{ev}</code>
            <select aria-label={`Animation for ${ev}`} value={adv.events[ev] ?? ""} onChange={(e) => upd((a) => void (a.events[ev] = e.target.value || null))}>
              <option value="">(none)</option>
              {enabled.map((id) => <option key={id} value={id}>{label(id)}</option>)}
            </select>
            <button className="quiet" disabled={dirty || busy} title={dirty ? "Save first: events use the saved mapping" : "Trigger this event now"} onClick={() => api.command({ type: "event", event: ev }).then(() => setNote(`Triggered ${ev}.`), (e) => setNote(`Could not trigger: ${msg(e)}`))}>Trigger</button>
          </div>
        ))}
      </section>

      <section>
        <h3>Ambient animations</h3>
        <label>Between scenes the display{" "}
          <select value={adv.ambient.mode} onChange={(e) => upd((a) => void (a.ambient.mode = e.target.value as "idle" | "rotation"))}>
            <option value="idle">stays idle</option>
            <option value="rotation">plays a rotation</option>
          </select>
        </label>
        {adv.ambient.mode === "rotation" && (
          <fieldset>
            <legend>Rotation</legend>
            <div className="checks">
              {enabled.filter((id) => id !== "idle").map((id) => (
                <label key={id}><input type="checkbox" checked={adv.ambient.rotation.includes(id)} onChange={(e) => upd((a) => void (a.ambient.rotation = e.target.checked ? [...a.ambient.rotation, id] : a.ambient.rotation.filter((x) => x !== id)))} /> {label(id)}</label>
              ))}
            </div>
            <label>Every{" "}
              <input type="number" min={ROTATION_INTERVAL.min} max={ROTATION_INTERVAL.max} value={adv.ambient.interval_s} onChange={(e) => upd((a) => void (a.ambient.interval_s = Math.max(ROTATION_INTERVAL.min, Math.min(ROTATION_INTERVAL.max, Math.round(Number(e.target.value) || ROTATION_INTERVAL.min)))))} /> seconds of idling
            </label>
          </fieldset>
        )}
      </section>

      <section>
        <div className="row">
          <button className="primary" disabled={!dirty || busy} onClick={save}>Save these settings</button>
          <button disabled={!dirty || busy} onClick={() => setAdv(pick(saved))}>Discard</button>
          {note && <span role="status">{note}</span>}
        </div>
      </section>

      <section>
        <h3>Change history</h3>
        <button disabled={busy || !history.some((h) => h.kind === "settings" && !h.undone)} onClick={undo}>Undo the last change</button>
        <ol className="plain hist">
          {history.length === 0 && <li className="hint">No changes yet.</li>}
          {history.map((h) => (
            <li key={`${h.revision}-${h.kind}`} className={h.undone ? "undone" : ""}>
              <code>r{h.revision}</code> {h.kind} · {h.summary} <small>· {new Date(h.at).toLocaleTimeString()}{h.undone ? " · undone" : ""}</small>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
