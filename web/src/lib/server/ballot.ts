// This or That: the questions, the one open vote, and who voted for what. The server is in charge; the display and
// the phones only show it. One vote per Mallow, changeable until the vote closes (Done, or at the set London time).
import { randomBytes } from "node:crypto";
import { london } from "../clock";
import { ALLOWED_CHARS } from "../text";
import type { DeviceVote, Settings } from "../schema";
import { boardStatus } from "./game";
import type { Repository, VoteState } from "./repository";
import type { RosterFail } from "./roster";

export const QUESTION_MAX = 40;
export const ANSWER_MAX = 5;
export const QUESTIONS_MAX = 20;
export const VOTERS_MAX = 4;

const fail = (status: number, code: string, message: string): RosterFail => ({ status, code, message });
// A short, deliberately blunt list: whole words only, so ordinary words that merely contain one are left alone.
const RUDE = new Set("ARSE ARSEHOLE ASS ASSHOLE BASTARD BITCH BOLLOCKS COCK CRAP CUNT DICK FAG FUCK FUCKED FUCKER FUCKING NIGGER NIGGA PAKI PISS PRICK PUSSY RAPE RETARD SHIT SHITTY SLAG SLUT SPASTIC TWAT WANK WANKER WHORE".split(" "));

/** Capitals, single spaces, only characters the display's font has. Null if it cannot be shown. */
export function clean(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim().replace(/\s+/g, " ").toUpperCase();
  if (!s || s.length > max) return null;
  return [...s].every((c) => c === " " || ALLOWED_CHARS.includes(c)) ? s : null;
}
export const rude = (s: string) => s.split(/[^A-Z]+/).some((w) => RUDE.has(w));

/** The next moment the London clock reads `time` ("HH:MM"). */
export function closesAt(now: number, time: string): number {
  const [h, m] = time.split(":").map(Number);
  const target = h * 60 + m;
  const L = london(now);
  let mins = target - (L.hour * 60 + L.minute);
  if (mins <= 0) mins += 1440;
  let at = now - L.second * 1000 - (now % 1000) + mins * 60_000;
  const check = london(at); // the clocks may have changed in between
  const off = target - (check.hour * 60 + check.minute);
  if (Math.abs(off) <= 120) at += off * 60_000;
  return at;
}

function close(state: VoteState, now: number) {
  const a = state.active;
  if (!a) return;
  const picks = Object.values(a.votes);
  state.last = { id: a.id, q: a.q, left: a.left, right: a.right, counts: [picks.filter((v) => v === 0).length, picks.filter((v) => v === 1).length], at: now };
  state.active = null;
}

export async function refreshVote(repo: Repository, now: number): Promise<VoteState> {
  const state = await repo.getVote();
  if (state.active && now >= state.active.closes_at) {
    close(state, state.active.closes_at);
    await repo.setVote(state);
  }
  return state;
}

export async function addQuestion(repo: Repository, q: unknown, left: unknown, right: unknown, now: number): Promise<RosterFail | null> {
  const state = await refreshVote(repo, now);
  const question = clean(q, QUESTION_MAX);
  const l = clean(left || "NO", ANSWER_MAX);
  const r = clean(right || "YES", ANSWER_MAX);
  if (!question) return fail(422, "question", `A question is up to ${QUESTION_MAX} characters: letters, numbers and . , ! ? - : ' + /`);
  if (!l || !r) return fail(422, "answers", `Each answer is up to ${ANSWER_MAX} characters.`);
  if (l === r) return fail(422, "answers", "The two answers must be different.");
  if ([question, l, r].some(rude)) return fail(422, "rude", "Let's keep it friendly. Try other words.");
  if (state.questions.length >= QUESTIONS_MAX) return fail(409, "full", "The list is full. Delete an old question first.");
  state.questions.push({ id: randomBytes(4).toString("hex"), q: question, left: l, right: r });
  await repo.setVote(state);
  return null;
}

export async function deleteQuestion(repo: Repository, id: unknown, now: number): Promise<RosterFail | null> {
  const state = await refreshVote(repo, now);
  state.questions = state.questions.filter((x) => x.id !== id);
  if (state.active?.id === id) state.active = null; // deleted, not finished: no result
  if (state.last?.id === id) state.last = null;
  await repo.setVote(state);
  return null;
}

export async function startVote(repo: Repository, id: unknown, now: number): Promise<RosterFail | null> {
  const state = await refreshVote(repo, now);
  if (state.active) return state.active.id === id ? null : fail(409, "busy", "A vote is already open. Press Done first.");
  const q = state.questions.find((x) => x.id === id);
  if (!q) return fail(404, "gone", "That question has been deleted.");
  state.active = { ...q, run: randomBytes(4).toString("hex"), closes_at: closesAt(now, state.close_time), votes: {} };
  state.last = null;
  await repo.setVote(state);
  return null;
}

async function mine(repo: Repository, settings: Settings, phone: string | null): Promise<string | null> {
  if (!phone) return null;
  const owners = await repo.getOwners();
  return settings.world.mallows.find((m) => owners[m.id]?.phone === phone)?.id ?? null;
}

export async function castVote(repo: Repository, settings: Settings, phone: string, side: unknown, now: number): Promise<RosterFail | null> {
  const state = await refreshVote(repo, now);
  if (!state.active) return fail(409, "closed", "That vote has closed.");
  if (side !== 0 && side !== 1) return fail(422, "invalid", "side: 0 or 1");
  const me = await mine(repo, settings, phone);
  if (!me) return fail(403, "no_mallow", "Choose your Mallow first.");
  if (!settings.world.mallows.slice(0, VOTERS_MAX).some((m) => m.id === me)) return fail(409, "full", `Only the first ${VOTERS_MAX} Mallows can vote.`);
  state.active.votes[me] = side;
  await repo.setVote(state);
  return null;
}

export async function closeVote(repo: Repository, now: number): Promise<RosterFail | null> {
  const state = await refreshVote(repo, now);
  close(state, now);
  await repo.setVote(state);
  return null;
}

export async function setCloseTime(repo: Repository, time: unknown, now: number): Promise<RosterFail | null> {
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return fail(422, "invalid", "close_time: HH:MM");
  const state = await refreshVote(repo, now);
  state.close_time = time;
  if (state.active) state.active.closes_at = closesAt(now, time);
  await repo.setVote(state);
  return null;
}

export function deviceVote(state: VoteState, settings: Settings): DeviceVote | null {
  const a = state.active;
  const people = settings.world.mallows.slice(0, VOTERS_MAX);
  if (!a || !people.length || !settings.world.enabled) return null;
  return { id: a.run, q: a.q, l: a.left, r: a.right, m: people.map((m) => ({ i: m.id, c: m.color, s: a.votes[m.id] ?? -1 })) };
}

export async function voteView(repo: Repository, settings: Settings, phone: string | null, now: number) {
  const state = await refreshVote(repo, now);
  const board = await boardStatus(repo, settings, now);
  const me = await mine(repo, settings, phone);
  const a = state.active;
  return {
    board: board.status,
    simulated: board.simulated,
    me,
    close_time: state.close_time,
    questions: state.questions,
    last: state.last,
    active: a
      ? { id: a.id, q: a.q, left: a.left, right: a.right, closes_at: a.closes_at, people: settings.world.mallows.slice(0, VOTERS_MAX).map((m) => ({ id: m.id, name: m.name, color: m.color, side: a.votes[m.id] ?? -1 })) }
      : null,
  };
}
