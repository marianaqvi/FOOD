"use client";
// What every arcade screen needs: who may come in, the top bar, and "which Mallow are you?".
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiError, type RosterView } from "@/lib/api-client";
import MallowSprite from "../world/MallowSprite";
import TooFar from "../world/TooFar";
import Wordmark from "../farm/Wordmark";

export const msg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));

export type Auth = "loading" | "in" | "out" | "far";
export function useAuth(): Auth {
  const [auth, setAuth] = useState<Auth>("loading");
  useEffect(() => {
    api.session().then((s) => setAuth(s.too_far ? "far" : s.authenticated ? "in" : "out"), () => setAuth("out"));
  }, []);
  return auth;
}

export function Gate({ auth }: { auth: Auth }) {
  if (auth === "far") return <TooFar />;
  return (
    <div className="farm">
      <p className="fm-wrap fm-pad">{auth === "loading" ? "Loading…" : <>Please <Link href="/">sign in on the farm</Link> first.</>}</p>
    </div>
  );
}

export function ArcadeTop({ back = "/arcade", label = "← All games", onLeave }: { back?: string; label?: string; onLeave?: () => unknown }) {
  const router = useRouter();
  const go = async (to: string) => {
    await onLeave?.();
    router.push(to);
  };
  return (
    <div className="fm-arc-top">
      <Link href="/" aria-label="FOOD FARM" onClick={(e) => { e.preventDefault(); go("/"); }}><Wordmark small /></Link>
      <button type="button" className="fm-secondary" onClick={() => go(back)}>{label}</button>
    </div>
  );
}

export function MallowPicker({ roster, onPicked }: { roster: RosterView; onPicked: (v: RosterView) => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <section className="fm-arc-pick" aria-labelledby="h-pick">
      <h2 id="h-pick">Which Mallow are you?</h2>
      <div className="fm-arc-mallows">
        {roster.mallows.map((m) => (
          <button key={m.id} type="button" disabled={m.taken} onClick={async () => { try { onPicked(await api.rosterAct({ action: "claim", id: m.id })); } catch (e) { setProblem(msg(e)); } }}>
            <MallowSprite colour={m.color} anim="still" cell={6} gap={0} rows={11} top={1} label="" />
            <strong>{m.name}</strong>
            <small>{m.taken ? "on another phone" : "that’s me"}</small>
          </button>
        ))}
      </div>
      <p className="fm-note">Not there? <Link href="/#mallows">Make your Mallow on the farm</Link>.</p>
      {problem && <p className="fm-problem" role="alert">{problem}</p>}
    </section>
  );
}
