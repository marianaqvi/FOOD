// Who is playing whom. The server only arranges the match (who holds which Mallow, which side, when it is over);
// the BOARD plays it. One match at a time. Everything here expires by itself, so a phone that vanishes or a display
// that goes quiet can never leave the arcade stuck.
import { randomBytes } from "node:crypto";
import { TIMING, type DeviceGame, type Settings } from "../schema";
import { CPU_COLOUR } from "../tennis";
import type { GameKind, GameState, Match, Repository, Seat } from "./repository";
import type { RosterFail } from "./roster";

export const WAIT_MS = 60_000; // nobody joined
export const SEAT_SILENT_MS = 30_000; // a phone stopped asking (the board itself gives up after 10 s without arrows)
export const ANSWER_MS = 12_000; // the display never confirmed
export const MATCH_MAX_MS = 6 * 60_000;
export const RESULT_MS = 60_000;

export type BoardStatus = "ready" | "offline" | "old" | "classic" | "blackout";

export async function boardStatus(repo: Repository, settings: Settings, now: number): Promise<{ status: BoardStatus; simulated: boolean }> {
  const d = await repo.getDevice();
  const simulated = d?.simulated === true;
  if (!d || now - d.received_at > TIMING.offline_after * 1000) return { status: "offline", simulated };
  if (!d.games) return { status: d.mode === "classic" ? "classic" : "old", simulated };
  if (d.mode !== "world" || !settings.world.enabled) return { status: "classic", simulated };
  if (d.blackout || settings.blackout) return { status: "blackout", simulated };
  return { status: "ready", simulated };
}

function finish(state: GameState, why: string, now: number) {
  const m = state.match;
  if (!m) return;
  state.last = {
    id: m.id,
    kind: m.kind,
    mode: m.mode,
    players: players(m).flatMap((p) => (p ? [{ name: p.name, color: p.color }] : [])),
    score: m.board?.score ?? [0, 0],
    winner: why === "score" ? (m.board?.winner ?? -1) : -1,
    why,
    at: now,
  };
  state.match = null;
}

/** Apply every time-out. Called before anything looks at the match. */
export async function refreshGame(repo: Repository, settings: Settings, now: number): Promise<GameState> {
  const state = await repo.getGame();
  const m = state.match;
  if (state.last && now - state.last.at > RESULT_MS) state.last = null;
  if (m) {
    const board = await boardStatus(repo, settings, now);
    if (board.status !== "ready") finish(state, "display", now);
    else if (m.ready_at === null && now - m.created > WAIT_MS) finish(state, "alone", now);
    else if (m.seats.some((s) => now - s.seen > SEAT_SILENT_MS)) finish(state, "left", now);
    else if (m.ready_at !== null && !m.board && now - m.ready_at > ANSWER_MS) finish(state, "display", now);
    else if (m.ready_at !== null && now - m.ready_at > MATCH_MAX_MS) finish(state, "timeout", now);
  }
  await repo.setGame(state);
  return state;
}

async function myMallow(repo: Repository, settings: Settings, phone: string): Promise<{ id: string; name: string; color: string } | null> {
  const owners = await repo.getOwners();
  return settings.world.mallows.find((m) => owners[m.id]?.phone === phone) ?? null;
}
const seat = (m: { id: string; name: string; color: string }, phone: string, now: number): Seat => ({ mallow_id: m.id, name: m.name, color: m.color, phone, key: randomBytes(9).toString("hex"), seen: now });
const fail = (status: number, code: string, message: string): RosterFail => ({ status, code, message });

const WHY_NOT: Record<Exclude<BoardStatus, "ready">, string> = {
  offline: "The display is offline.",
  old: "The display needs its game update before it can play.",
  classic: "The display is showing the classic sheep, not the farm.",
  blackout: "The display is switched off.",
};

export async function startMatch(repo: Repository, settings: Settings, phone: string, mode: "solo" | "versus", now: number, kind: GameKind = "tennis"): Promise<RosterFail | null> {
  const state = await refreshGame(repo, settings, now);
  const me = await myMallow(repo, settings, phone);
  if (!me) return fail(403, "no_mallow", "Choose your Mallow first.");
  if (state.match) return state.match.seats.some((s) => s.phone === phone) ? null : fail(409, "busy", "Game in progress. Try again when it ends.");
  const board = await boardStatus(repo, settings, now);
  if (board.status !== "ready") return fail(409, "display", WHY_NOT[board.status]);
  state.match = { id: randomBytes(4).toString("hex"), kind, mode, seats: [seat(me, phone, now)], created: now, ready_at: mode === "solo" ? now : null, board: null };
  state.last = null;
  await repo.setGame(state);
  return null;
}

export async function joinMatch(repo: Repository, settings: Settings, phone: string, now: number): Promise<RosterFail | null> {
  const state = await refreshGame(repo, settings, now);
  const m = state.match;
  const me = await myMallow(repo, settings, phone);
  if (!me) return fail(403, "no_mallow", "Choose your Mallow first.");
  if (!m) return fail(404, "gone", "That game has ended.");
  if (m.seats.some((s) => s.phone === phone)) return null;
  if (m.mode !== "versus" || m.seats.length > 1) return fail(409, "busy", "Game in progress. Try again when it ends.");
  if (m.seats[0].mallow_id === me.id) return fail(409, "same", "That Mallow is already on the court.");
  m.seats.push(seat(me, phone, now));
  m.ready_at = now;
  await repo.setGame(state);
  return null;
}

export async function exitMatch(repo: Repository, phone: string, now: number): Promise<void> {
  const state = await repo.getGame();
  if (state.match?.seats.some((s) => s.phone === phone)) finish(state, "exit", now);
  await repo.setGame(state);
}

/** A phone asking how the match is going keeps its seat, and keeps hold of its Mallow. */
export async function touchSeat(repo: Repository, phone: string, now: number): Promise<void> {
  const state = await repo.getGame();
  const s = state.match?.seats.find((x) => x.phone === phone);
  if (!s) return;
  s.seen = now;
  await repo.setOwner(s.mallow_id, phone, now);
  await repo.setGame(state);
}

export async function boardReport(repo: Repository, g: { id: string; phase: string; score: [number, number]; winner: number; why: string | null }, now: number): Promise<void> {
  const state = await repo.getGame();
  const m = state.match;
  if (!m || m.id !== g.id) return; // an old match the board still remembers
  m.board = { phase: g.phase, score: g.score, winner: g.winner, why: g.why };
  if (g.phase === "done") finish(state, g.why ?? "score", now);
  await repo.setGame(state);
}

export function deviceGame(state: GameState): DeviceGame | null {
  const m = state.match;
  if (!m || m.ready_at === null) return null;
  return { id: m.id, kind: m.kind, mode: m.mode, p: m.seats.map((s) => ({ c: s.color, k: s.key, n: s.name })) };
}

function players(m: Match): ({ mallow_id: string | null; name: string; color: string } | null)[] {
  const p = m.seats.map((s) => ({ mallow_id: s.mallow_id as string | null, name: s.name, color: s.color }));
  if (m.kind === "bounce") return [p[0], null];
  if (m.mode === "solo") return [p[0], { mallow_id: null, name: "Computer", color: CPU_COLOUR }];
  return [p[0], p[1] ?? null];
}

export async function gameView(repo: Repository, settings: Settings, phone: string | null, now: number) {
  const state = await refreshGame(repo, settings, now);
  const board = await boardStatus(repo, settings, now);
  const m = state.match;
  const mineAt = m ? m.seats.findIndex((s) => s.phone === phone) : -1;
  return {
    board: board.status,
    simulated: board.simulated,
    me: phone ? ((await myMallow(repo, settings, phone))?.id ?? null) : null,
    match: m
      ? {
          id: m.id,
          kind: m.kind,
          mode: m.mode,
          players: m.kind === "bounce" ? players(m).slice(0, 1) : players(m),
          seat: mineAt < 0 ? null : mineAt,
          key: mineAt < 0 ? null : m.seats[mineAt].key, // only your own
          phase: m.ready_at === null ? "waiting" : (m.board?.phase ?? "starting"),
          score: m.board?.score ?? ([0, 0] as [number, number]),
          winner: m.board?.winner ?? -1,
          wait_left_s: m.ready_at === null ? Math.max(0, Math.ceil((m.created + WAIT_MS - now) / 1000)) : 0,
        }
      : null,
    last: state.last,
  };
}
