"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { api, type HistoryItem, type Status } from "@/lib/api-client";
import type { Settings, SettingsPatch } from "@/lib/schema";

interface Props {
  open: boolean;
  onClose: () => void;
  settings: Settings | null;
  status: Status | null;
  offline: boolean;
  busy: boolean;
  mode: "mock" | "prod" | null;
  apply: (patch: SettingsPatch, what: string) => Promise<boolean>;
  onPower: () => void;
  onUndo: () => Promise<boolean>;
  onError: (e: unknown) => void;
  onSignOut: () => void;
  dots: boolean;
  setDots: (v: boolean) => void;
  guide: boolean;
  setGuide: (v: boolean) => void;
}

/** Everything technical, out of the way but complete. A native dialog: focus stays inside and Esc closes it. */
export default function SettingsDrawer({ open, onClose, settings, status, offline, busy, mode, apply, onPower, onUndo, onError, onSignOut, dots, setDots, guide, setGuide }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [brightness, setBrightness] = useState(settings?.brightness_percent ?? 100);
  const [history, setHistory] = useState<HistoryItem[] | null>(null);
  const dev = status?.device;
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => setBrightness(settings?.brightness_percent ?? 100), [settings?.brightness_percent]);
  const commitBrightness = () => brightness !== settings?.brightness_percent && apply({ brightness_percent: brightness }, "Brightness");
  const locked = dev?.backgrounds === "locked";
  return (
    <dialog ref={ref} className="fm-drawer" aria-labelledby="h-settings" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="fm-drawer-in">
        <div className="fm-drawer-head">
          <h2 id="h-settings">Settings</h2>
          <button type="button" className="fm-secondary" onClick={onClose}>Close</button>
        </div>

        <fieldset>
          <legend className="fm-mono">Display</legend>
          <button type="button" className="fm-secondary" onClick={onPower} disabled={busy || offline} aria-pressed={!status?.blackout}>{status?.blackout ? "Display is off · Resume" : "Turn the display off"}</button>
          <label htmlFor="bright">Brightness: {brightness}% of the display&rsquo;s approved maximum</label>
          <input id="bright" type="range" min={0} max={100} value={brightness} onChange={(e) => setBrightness(Number(e.target.value))} onPointerUp={commitBrightness} onKeyUp={commitBrightness} />
          <p className="fm-note">The display enforces its own hard limit: this slider can only dim.{dev?.effective_cap_permille ? ` Limit reported by the board: ${dev.effective_cap_permille}‰.` : ""}</p>
          <label className="fm-check"><input type="checkbox" checked={settings?.world.enabled ?? true} onChange={(e) => apply({ world: { enabled: e.target.checked } }, e.target.checked ? "Mallow world on" : "Classic sheep on")} /> Mallow world (off runs the classic two sheep)</label>
          <Link href="/classic" className="fm-link">Classic controls</Link>
        </fieldset>

        <fieldset>
          <legend className="fm-mono">Farm and gradients</legend>
          <label className="fm-check"><input type="checkbox" checked={settings?.world.backgrounds ?? true} onChange={(e) => apply({ world: { backgrounds: e.target.checked } }, e.target.checked ? "Scheduled gradients on" : "Scheduled gradients off")} /> Scheduled gradients (weekdays, :15 and :45 green, :00 and :30 FOOD)</label>
          <label htmlFor="places">Places on the farm</label>
          <select id="places" value={settings?.world.places ?? 4} disabled={busy} onChange={(e) => apply({ world: { places: Number(e.target.value) } }, "Places changed")}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select>
          {locked && <p className="fm-problem">Gradients are locked: the display restarted while one was playing. Check the power supply, then unlock them under the display.</p>}
        </fieldset>

        <fieldset>
          <legend className="fm-mono">Preview on this device</legend>
          <label className="fm-check"><input type="checkbox" checked={dots} onChange={(e) => setDots(e.target.checked)} /> Show LED dots</label>
          <label className="fm-check"><input type="checkbox" checked={guide} onChange={(e) => setGuide(e.target.checked)} /> Show the reserved message area</label>
        </fieldset>

        <fieldset>
          <legend className="fm-mono">History</legend>
          <div className="fm-actions">
            <button type="button" className="fm-secondary" disabled={busy} onClick={async () => { try { setHistory((await api.history()).history.slice(-6).reverse()); } catch (e) { onError(e); } }}>Show recent changes</button>
            <button type="button" className="fm-secondary" disabled={busy || !settings} onClick={async () => { if (await onUndo()) setHistory(null); }}>Undo last change</button>
          </div>
          {history && (history.length ? <ul className="fm-history">{history.map((h) => <li key={h.revision}>{new Date(h.at).toLocaleString()} · {h.summary}{h.undone ? " (undone)" : ""}</li>)}</ul> : <p className="fm-note">No changes yet.</p>)}
        </fieldset>

        <fieldset>
          <legend className="fm-mono">Diagnostics</legend>
          <dl className="fm-diag">
            <dt>Display</dt><dd>{dev?.seen ? `${dev.online ? "online" : "offline"}${dev.simulated ? " (simulated)" : ""} · ${dev.mode ?? "?"} mode · ${dev.mallows ?? "?"} Mallows` : "never seen"}</dd>
            <dt>Settings</dt><dd>revision {status?.settings_revision ?? "?"}, display has {dev?.config_revision_applied ?? "?"}</dd>
            <dt>Clock</dt><dd>{dev?.time_synced === null || dev?.time_synced === undefined ? "?" : dev.time_synced ? "synced from the server" : "not synced"}{dev?.takeover ? ` · ${dev.takeover} scheduled` : ""}</dd>
            <dt>Board</dt><dd>{dev?.fw_version ?? "?"}{dev?.rssi ? ` · ${dev.rssi} dBm` : ""}{dev?.free_ram ? ` · ${Math.round(dev.free_ram / 1024)} KB free` : ""}{dev?.uptime_s !== undefined ? ` · up ${Math.floor(dev.uptime_s / 60)} min` : ""}</dd>
            <dt>Server</dt><dd>{mode === "mock" ? "development (no sign-in)" : "production"}</dd>
          </dl>
          <Link href="/test" className="fm-link">Connection test</Link>
          <button type="button" className="fm-link" onClick={onSignOut}>Sign out</button>
        </fieldset>
      </div>
    </dialog>
  );
}
