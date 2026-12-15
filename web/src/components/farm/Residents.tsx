"use client";
// "Meet the Mallows": the roster and "which one am I" in one place. Two different things are kept apart on purpose:
//   SELECTING a bubble opens it for editing; CLAIMING ("This is me") tells the farm that this phone is that Mallow.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type RosterView } from "@/lib/api-client";
import type { MallowSetting, SettingsPatch } from "@/lib/schema";
import MallowSprite from "../world/MallowSprite";
import ColourWheel from "./ColourWheel";

export const NAME_MAX = 24;
const START_COLOURS = ["#C5F66B", "#FF6FA5", "#6FC3FF", "#C79BFF", "#FFB34F"];
const msg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
const newId = (name: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 14) || "mallow"}-${Math.random().toString(36).slice(2, 7)}`;

/** This phone's view of who is who; also keeps hold of its Mallow while the page is open. */
export function useRoster() {
  const [view, setView] = useState<RosterView | null>(null);
  const refresh = useCallback(async () => {
    try {
      const v = await api.roster();
      setView(v.me ? await api.rosterAct({ action: "heartbeat" }) : v);
    } catch {
      /* keep what we have; the connection indicator says the rest */
    }
  }, []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    const wake = () => document.visibilityState === "visible" && refresh(); // a phone back from a locked screen
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [refresh]);
  return { view, setView, refresh };
}

const NEW = "new";

export default function Residents({
  mallows,
  places,
  busy,
  apply,
  reload,
  onDraft,
}: {
  mallows: MallowSetting[];
  places: number;
  busy: boolean;
  apply: (patch: SettingsPatch, what: string) => Promise<boolean>;
  reload: () => Promise<unknown>;
  onDraft: (d: { id: string; color: string } | null) => void;
}) {
  const { view, setView, refresh } = useRoster();
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [colour, setColour] = useState(START_COLOURS[0]);
  const [isMe, setIsMe] = useState(true);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const loaded = useRef<{ name: string; color: string } | null>(null); // what the editor was filled with

  const current = mallows.find((m) => m.id === selected) ?? null;
  const seat = (id: string) => view?.mallows.find((m) => m.id === id);
  const me = view?.me ?? null;
  const full = mallows.length >= places;
  const changed = !!current && (name.trim() !== current.name || colour.toUpperCase() !== current.color.toUpperCase());
  const trimmed = name.trim();
  const nameProblem = !trimmed ? "Give your Mallow a name." : trimmed.length > NAME_MAX ? `Names are up to ${NAME_MAX} characters.` : mallows.some((m) => m.id !== selected && m.name.toLowerCase() === trimmed.toLowerCase()) ? "Someone already has that name." : null;

  const open = (id: string | null) => {
    setSelected(id);
    setProblem(null);
    setConfirmRemove(false);
    setSaved(false);
    const m = mallows.find((x) => x.id === id);
    loaded.current = m ? { name: m.name, color: m.color } : null;
    setName(m?.name ?? "");
    setColour(m?.color ?? START_COLOURS[mallows.length % START_COLOURS.length]);
    setIsMe(!me);
  };

  // someone else changed or removed the Mallow being edited: follow, unless this person has typed something
  useEffect(() => {
    if (!selected || selected === NEW) return;
    if (!current) return open(null);
    const was = loaded.current;
    if (was && (was.name !== current.name || was.color !== current.color)) {
      if (name === was.name && colour === was.color) {
        setName(current.name);
        setColour(current.color);
      } else setProblem(`Someone else changed ${current.name} too. Saving keeps your version.`);
      loaded.current = { name: current.name, color: current.color };
    }
  }, [current?.name, current?.color, selected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    onDraft(current && changed ? { id: current.id, color: colour } : null);
  }, [current?.id, colour, changed]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(body: Record<string, unknown>) {
    setWorking(true);
    setProblem(null);
    try {
      const v = await api.rosterAct(body);
      setView(v);
      await reload();
      return v;
    } catch (e) {
      setProblem(msg(e));
      refresh();
      return null;
    } finally {
      setWorking(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (nameProblem) return;
    if (selected === NEW) {
      if (isMe && !me) {
        const v = await act({ action: "join", name: trimmed, color: colour });
        if (v?.me) open(null);
      } else if (await apply({ world: { ops: [{ op: "add", id: newId(trimmed), name: trimmed, color: colour }] } }, `${trimmed} joins the farm`)) open(null);
      refresh();
    } else if (current) {
      const op: { op: "update"; id: string; name?: string; color?: string } = { op: "update", id: current.id };
      if (trimmed !== current.name) op.name = trimmed;
      if (colour.toUpperCase() !== current.color.toUpperCase()) op.color = colour;
      if (!op.name && !op.color) return open(null);
      loaded.current = { name: trimmed, color: colour };
      if (await apply({ world: { ops: [op as never] } }, `${trimmed}'s changes`)) {
        setSaved(true);
        refresh();
      }
    }
  }

  const mine = current ? current.id === me : false;
  const role = current?.role ?? "regular";
  const disabled = busy || working;
  return (
    <section className="fm-section" id="mallows" aria-labelledby="h-mallows">
      <div className="fm-sectionhead">
        <div>
          <p className="fm-mono fm-eyebrow">02 / Residents</p>
          <h2 id="h-mallows">Meet the Mallows.</h2>
        </div>
        <p>{me ? `This phone is ${seat(me)?.name}.` : "Pick your little pixel person. Make yourself at home."}</p>
      </div>

      <ul className="fm-bubbles">
        {mallows.map((m) => {
          const s = seat(m.id);
          const colourNow = selected === m.id ? colour : m.color;
          return (
            <li key={m.id}>
              <button type="button" className="fm-avatar" data-on={selected === m.id} aria-pressed={selected === m.id} onClick={() => open(selected === m.id ? null : m.id)} onMouseEnter={() => setHover(m.id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(m.id)} onBlur={() => setHover(null)}>
                <span className="fm-bubble">
                  <MallowSprite colour={colourNow} cell={10} gap={0} rows={15} top={3} anim={hover === m.id ? "wave" : "idle"} label="" />
                </span>
                <strong>{m.name}</strong>
                <small>{s?.mine ? "You" : s?.taken ? "On another phone" : selected === m.id ? "Selected" : (m.role ?? "regular") === "guest" ? "Guest today" : "Resident"}</small>
              </button>
            </li>
          );
        })}
        {Array.from({ length: Math.max(0, places - mallows.length) }, (_, i) => (
          <li key={`free-${i}`}>
            <button type="button" className="fm-avatar" data-on={selected === NEW && i === 0} onClick={() => open(NEW)}>
              <span className="fm-bubble fm-empty"><span aria-hidden>+</span></span>
              <strong>New Mallow</strong>
              <small>Join the farm</small>
            </button>
          </li>
        ))}
      </ul>
      {full && <p className="fm-note">The farm is full ({places} Mallows). Tap yours, or watch from here.</p>}
      {problem && !selected && <p className="fm-problem" role="alert">{problem}</p>}

      {selected && (
        <form className="fm-editor" onSubmit={submit}>
          <div>
            <p className="fm-mono fm-eyebrow">{selected === NEW ? "New Mallow" : mine ? "Your Mallow" : "Selected Mallow"}</p>
            <h3>{selected === NEW ? "Make a new one." : mine ? "Make it yours." : `Say hello to ${current?.name}.`}</h3>
            <label className="fm-mono fm-label" htmlFor="mallow-name">Name</label>
            <input id="mallow-name" type="text" value={name} maxLength={NAME_MAX + 4} placeholder="Your name" autoComplete="off" onChange={(e) => { setName(e.target.value); setSaved(false); }} />
            {name && nameProblem && <p className="fm-problem">{nameProblem}</p>}
            {selected === NEW && !me && (
              <label className="fm-check">
                <input type="checkbox" checked={isMe} onChange={(e) => setIsMe(e.target.checked)} /> This one is me, on this phone
              </label>
            )}
            <div className="fm-actions">
              <button type="submit" className="fm-action" disabled={disabled || !!nameProblem || (selected !== NEW && !changed)}>{selected === NEW ? "Join the farm" : "Save changes"}</button>
              <button type="button" className="fm-secondary" onClick={() => open(null)}>Cancel</button>
              {current && !mine && <button type="button" className="fm-secondary" disabled={disabled || seat(current.id)?.taken} onClick={() => act({ action: "claim", id: current.id })}>This is me</button>}
              {current && mine && <button type="button" className="fm-secondary" disabled={disabled} onClick={() => act({ action: "release" })}>That&rsquo;s not me</button>}
              {current && mine && role === "guest" && <button type="button" className="fm-secondary" disabled={disabled} onClick={async () => (await act({ action: "leave" })) && open(null)}>Leave world</button>}
            </div>
            <p className="fm-status" role="status">{saved && !changed ? "Saved ✓" : changed ? "Not saved yet." : mine && role === "guest" ? "Guest for today: gone at midnight." : ""}</p>
            {problem && <p className="fm-problem" role="alert">{problem}</p>}
            {current && (
              <details className="fm-more">
                <summary>More</summary>
                <div className="fm-actions">
                  <button type="button" className="fm-link" disabled={disabled} onClick={() => act({ action: "role", id: current.id, role: role === "guest" ? "regular" : "guest" })}>{role === "guest" ? "Make a regular" : "Make a guest"}</button>
                  {confirmRemove ? (
                    <>
                      <span>Send {current.name} off the farm?</span>
                      <button type="button" className="fm-secondary fm-danger" disabled={disabled} onClick={async () => { if (await apply({ world: { ops: [{ op: "remove", id: current.id }] } }, `${current.name} leaves`)) open(null); }}>Yes, remove</button>
                      <button type="button" className="fm-link" onClick={() => setConfirmRemove(false)}>Keep</button>
                    </>
                  ) : (
                    <button type="button" className="fm-link" onClick={() => setConfirmRemove(true)}>Remove…</button>
                  )}
                </div>
              </details>
            )}
          </div>
          <ColourWheel value={colour} onChange={(c) => { setColour(c); setSaved(false); }} label={`${trimmed || "New Mallow"} colour`}>
            <MallowSprite colour={colour} cell={6} gap={0} rows={15} top={3} anim={selected === NEW ? "wave" : "idle"} label="Preview of this Mallow" />
          </ColourWheel>
        </form>
      )}
    </section>
  );
}
