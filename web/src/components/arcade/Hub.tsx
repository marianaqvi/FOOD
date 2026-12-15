"use client";
// The arcade's front door: pick a game.
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, type GameView, type VoteView } from "@/lib/api-client";
import { ArcadeTop, Gate, useAuth } from "./common";
import { GameIcon } from "./icons";

export default function Hub() {
  const auth = useAuth();
  const [game, setGame] = useState<GameView | null>(null);
  const [vote, setVote] = useState<VoteView | null>(null);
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
  if (auth !== "in") return <Gate auth={auth} />;

  const m = game?.match;
  const playing = (kind: "tennis" | "bounce") => (m?.kind === kind ? (m.phase === "waiting" ? `${m.players[0]?.name} is waiting` : "Game in progress") : null);
  const cards = [
    { href: "/arcade/tennis", icon: "tennis" as const, name: "Tennis", who: "Colleague or computer", text: "First to five wins.", now: playing("tennis") },
    { href: "/arcade/bounce", icon: "bounce" as const, name: "Bounce", who: "One player", text: "Keep the ball in the air.", now: playing("bounce") },
    { href: "/arcade/this-or-that", icon: "vote" as const, name: "This or That", who: "Everyone", text: "Ask the office a question.", now: vote?.active ? `Vote open: ${vote.active.q}` : null },
  ];
  return (
    <div className="farm fm-arc">
      <div className="fm-wrap fm-arc-wrap">
        <ArcadeTop back="/" label="← Return to farm" />
        <div className="fm-arc-intro">
          <div>
            <p className="fm-mono fm-eyebrow">Farm Arcade</p>
            <h1>Pick a game.</h1>
          </div>
          <p className="fm-muted">Your phone is the controller.<br />The wall is the screen.</p>
        </div>
        <ul className="fm-games-list">
          {cards.map((c) => (
            <li key={c.href}>
              <Link href={c.href}>
                <GameIcon game={c.icon} />
                <span className="fm-mono fm-eyebrow">{c.who}</span>
                <strong>{c.name}</strong>
                <small>{c.now ?? c.text}</small>
                <b>{c.now ? "Open" : "Play"} <span aria-hidden>↗</span></b>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
