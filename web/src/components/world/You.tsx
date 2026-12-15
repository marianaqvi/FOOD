"use client";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type RosterView } from "@/lib/api-client";
import MallowSprite from "./MallowSprite";

const msg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));

/** "Which Mallow are you?" One phone holds one Mallow; a heartbeat every 20 s keeps it (released after 60 s of silence). */
export default function You({ swatches, onChange }: { swatches: string[]; onChange: () => void }) {
  const [view, setView] = useState<RosterView | null>(null);
  const [name, setName] = useState("");
  const [colour, setColour] = useState(swatches[1]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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

  async function act(body: Record<string, unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      setView(await api.rosterAct(body));
      onChange();
    } catch (e) {
      setProblem(msg(e));
      refresh();
    } finally {
      setBusy(false);
    }
  }
  if (!view) return null;
  const mine = view.mallows.find((m) => m.mine);
  return (
    <section className="w-you" aria-label="Your Mallow">
      {mine ? (
        <div className="w-youme">
          <MallowSprite colour={mine.color} cell={4} label={`${mine.name}, your Mallow`} />
          <div>
            <strong>You are {mine.name}</strong>
            <span className="fine">{mine.role === "guest" ? "Guest for today: gone at midnight." : "Regular."} This phone remembers you.</span>
          </div>
          <button type="button" className="link" disabled={busy} onClick={() => act({ action: "release" })}>That&rsquo;s not me</button>
          {mine.role === "guest" && <button type="button" className="btn" disabled={busy} onClick={() => act({ action: "leave" })}>Leave world</button>}
        </div>
      ) : (
        <>
          <h2>Which Mallow are you?</h2>
          <div className="w-pick">
            {view.mallows.map((m) => (
              <button key={m.id} type="button" className="w-pickone" disabled={busy || m.taken} onClick={() => act({ action: "claim", id: m.id })}>
                <MallowSprite colour={m.color} cell={4} label="" />
                <span>{m.name}</span>
                <small>{m.taken ? "on another phone" : "that’s me"}</small>
              </button>
            ))}
          </div>
          {view.full ? (
            <p className="fine">The world is full ({view.places} Mallows). You can still watch the live view below.</p>
          ) : (
            <form
              className="w-enter"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim()) act({ action: "join", name: name.trim(), color: colour });
              }}
            >
              <label htmlFor="you-name">New here?</label>
              <input id="you-name" value={name} maxLength={24} placeholder="Your name" onChange={(e) => setName(e.target.value)} />
              <div className="w-swatches" role="radiogroup" aria-label="Your Mallow's colour">
                {swatches.map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={colour === c} aria-label={c} className="swatch" data-on={colour === c} style={{ background: c }} onClick={() => setColour(c)} />
                ))}
              </div>
              <button type="submit" className="btn solid big" disabled={busy || !name.trim()}>Enter World</button>
            </form>
          )}
        </>
      )}
      {problem && <p className="problem-text" role="alert">{problem}</p>}
    </section>
  );
}
