"use client";
// This or That: ask a question, start the vote, and each person's Mallow walks to their answer on the display.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type VoteView } from "@/lib/api-client";
import { CHALK, paint } from "@/lib/tennis";
import { TICK, VoteScene } from "@/lib/vote";
import PixelView from "../world/PixelView";
import { useRoster } from "../farm/Residents";
import { ArcadeTop, Gate, MallowPicker, msg, useAuth } from "./common";

export default function VoteScreen() {
  const auth = useAuth();
  const [vote, setVote] = useState<VoteView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState("");
  const [left, setLeft] = useState("NO");
  const [right, setRight] = useState("YES");
  const [removing, setRemoving] = useState<string | null>(null);
  const { view: roster, setView: setRoster } = useRoster();
  const mine = roster?.mallows.find((m) => m.mine) ?? null;

  const refresh = useCallback(async () => {
    try {
      setVote(await api.vote());
    } catch {
      /* keep the last answer */
    }
  }, []);
  useEffect(() => {
    if (auth !== "in") return;
    refresh();
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [auth, refresh]);

  // ---- the picture: the same scene the board draws ----
  const scene = useRef(new VoteScene());
  const acc = useRef(0);
  const active = vote?.active ?? null;
  useEffect(() => {
    const people = active?.people ?? (roster?.mallows ?? []).slice(0, 4).map((m) => ({ color: m.color, side: -1 }));
    scene.current.set({ q: active?.q ?? "THIS OR THAT?", l: active?.left ?? "", r: active?.right ?? "", m: people.map((p) => ({ c: p.color, s: p.side })) });
  }, [active, roster]);
  const getFrame = useCallback(() => {
    const [groups, q] = scene.current.groups();
    return paint([...groups, [q, CHALK, 0]]);
  }, []);
  const advance = useCallback((dt: number) => {
    acc.current = Math.min(acc.current + dt, TICK * 4);
    while (acc.current >= TICK) {
      scene.current.step();
      acc.current -= TICK;
    }
  }, []);

  async function act(body: Record<string, unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      setVote(await api.voteAct(body));
      return true;
    } catch (e) {
      setProblem(msg(e));
      refresh();
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (auth !== "in") return <Gate auth={auth} />;

  const me = active?.people.find((p) => p.id === vote?.me) ?? null;
  const onDisplay = !!active && vote?.board === "ready";
  const source = !active ? "No vote open" : onDisplay ? (vote?.simulated ? "Simulated display" : "On the display") : "Display not available · votes still count";
  const closes = active ? new Date(active.closes_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }) : "";

  return (
    <div className="farm fm-arc">
      <div className="fm-wrap fm-arc-wrap">
        <ArcadeTop />
        <div className="fm-arc-intro">
          <div>
            <p className="fm-mono fm-eyebrow">Farm Arcade / 03</p>
            <h1>This or That.</h1>
          </div>
          <p className="fm-muted">Ask the office.<br />Mallows walk to their answer.</p>
        </div>

        {roster && !mine ? (
          <MallowPicker roster={roster} onPicked={(v) => { setRoster(v); refresh(); }} />
        ) : (
          <div className="fm-arc-layout">
            <section aria-label="The vote on the display">
              <div className="fm-court">
                <PixelView getFrame={getFrame} advance={advance} off="#10180d" bg="#090d08" label="The vote, 64 by 64" />
              </div>
              <div className="fm-court-foot fm-mono">
                <span><i className="fm-led" data-state={onDisplay ? (vote?.simulated ? "demo" : "connected") : "offline"} aria-hidden /> {source}</span>
                <span>{active ? `Closes ${closes}` : "64 × 64"}</span>
              </div>
            </section>

            <section className="fm-control" aria-label="Your vote">
              {active ? (
                <>
                  <h2 className="fm-question">{active.q}</h2>
                  <div className="fm-answers">
                    {([active.left, active.right] as const).map((answer, side) => (
                      <div key={side}>
                        <button type="button" aria-pressed={me?.side === side} disabled={busy || !me} onClick={() => act({ action: "vote", side })}>{answer}</button>
                        <ul>{active.people.filter((p) => p.side === side).map((p) => <li key={p.id}><i style={{ background: p.color }} aria-hidden />{p.name}</li>)}</ul>
                      </div>
                    ))}
                  </div>
                  <p className="fm-status" role="status">{!me ? "Only the first four Mallows can vote." : me.side < 0 ? "Pick one. You can change your mind." : "Vote counted. You can still change it."}</p>
                  <button type="button" className="fm-secondary" disabled={busy} onClick={() => act({ action: "done" })}>Done: close the vote</button>
                </>
              ) : vote?.last ? (
                <>
                  <p className="fm-mono fm-eyebrow">Last vote</p>
                  <h2 className="fm-question">{vote.last.q}</h2>
                  <p className="fm-result"><b>{vote.last.left} {vote.last.counts[0]}</b><b>{vote.last.right} {vote.last.counts[1]}</b></p>
                </>
              ) : (
                <>
                  <h2>Ask something.</h2>
                  <p className="fm-muted">Add a question below, then start it.</p>
                </>
              )}
              {problem && <p className="fm-problem" role="alert">{problem}</p>}
            </section>
          </div>
        )}

        <section className="fm-questions" aria-labelledby="h-questions">
          <div>
            <h2 id="h-questions">Questions</h2>
            {vote && !vote.questions.length && <p className="fm-note">None yet.</p>}
            <ul>
              {vote?.questions.map((q) => (
                <li key={q.id}>
                  <span><strong>{q.q}</strong><small className="fm-mono">{q.left} / {q.right}</small></span>
                  <span className="fm-actions">
                    <button type="button" className="fm-secondary" disabled={busy || !!active} onClick={() => act({ action: "start", id: q.id })}>{active?.id === q.id ? "Open now" : "Start vote"}</button>
                    {removing === q.id ? (
                      <button type="button" className="fm-secondary fm-danger" disabled={busy} onClick={async () => { await act({ action: "delete", id: q.id }); setRemoving(null); }}>Yes, delete</button>
                    ) : (
                      <button type="button" className="fm-link" onClick={() => setRemoving(q.id)}>Delete…</button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <form onSubmit={async (e) => { e.preventDefault(); if (await act({ action: "add", q: question, left, right })) { setQuestion(""); setLeft("NO"); setRight("YES"); } }}>
            <h2>New question</h2>
            <label className="fm-mono fm-label" htmlFor="q">Question</label>
            <input id="q" type="text" value={question} maxLength={40} placeholder="PIZZA ON FRIDAY?" autoComplete="off" onChange={(e) => setQuestion(e.target.value)} />
            <div className="fm-pair">
              <label><span className="fm-mono fm-label">Left answer</span><input type="text" value={left} maxLength={5} onChange={(e) => setLeft(e.target.value)} /></label>
              <label><span className="fm-mono fm-label">Right answer</span><input type="text" value={right} maxLength={5} onChange={(e) => setRight(e.target.value)} /></label>
            </div>
            <div className="fm-actions">
              <button type="submit" className="fm-action" disabled={busy || !question.trim()}>Add question</button>
            </div>
            <label className="fm-closes"><span className="fm-mono">Votes close at (London)</span><input type="time" value={vote?.close_time ?? "12:00"} onChange={(e) => e.target.value && act({ action: "time", close_time: e.target.value })} /></label>
          </form>
        </section>
      </div>
    </div>
  );
}
