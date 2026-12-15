// Repository interface. The development implementation is file-backed (file-repository.ts).
// The production target is Vercel + Supabase Postgres behind THE SAME interface (milestone 5);
// nothing in the handlers or UI knows which one is in use. Never write JSON to Vercel's disk.
import type { DeviceCommand, Heartbeat, Settings, SettingsPatch, WorldSnapshot } from "../schema";

export type CommandStatus = "queued" | "delivered" | "applied" | "expired" | "superseded";

export interface Command {
  id: string; // uuid, new for every request, including a replay of the same reaction
  type: "play" | "idle" | "backdrop" | "blackout" | "resume";
  reaction: string | null;
  speed: number;
  cycles: number;
  hold: boolean;
  issued_at: string;
  expires_at: string;
  issued_by: string;
  source: "manual" | "event";
  event: string | null;
  request_id: string | null; // client idempotency key: same key returns the same command
  status: CommandStatus;
  delivered_at: string | null;
  applied_at: string | null;
  offline_at_issue: boolean;
  applies_revision: number | null; // blackout/resume: settings revision the device must report
  settings_revision: number | null; // play/idle sent as part of a scene: the revision it must be played with
}

export interface HistoryEntry {
  revision: number;
  at: string;
  actor: string;
  kind: "settings" | "blackout" | "undo";
  summary: string;
  undone: boolean;
}

export interface DeviceRecord extends Heartbeat {
  received_at: number; // server clock, ms
}

export type Fail = { ok: false; code: "conflict" | "invalid" | "nothing_to_undo"; errors: string[]; current?: Settings };
export type Ok<T> = { ok: true; value: T };

export interface NewCommand {
  type: Command["type"];
  reaction: string | null;
  speed: number;
  cycles: number;
  hold: boolean;
  ttl_s: number;
  actor: string;
  source: "manual" | "event";
  event: string | null;
  request_id: string | null;
  offline: boolean;
  applies_revision: number | null;
  settings_revision?: number | null;
}

/** This or That. Saved with the settings, so a vote survives a restart. */
export interface Question {
  id: string;
  q: string;
  left: string;
  right: string;
}
export interface VoteState {
  questions: Question[];
  active: (Question & { run: string; closes_at: number; votes: Record<string, 0 | 1> }) | null; // votes: by Mallow id
  last: (Question & { counts: [number, number]; at: number }) | null;
  close_time: string; // "12:00", London
}

export type GameKind = "tennis" | "bounce";

/** An arcade match. Held in memory only: it never outlives the server, and the board has its own time-outs. */
export interface Seat {
  mallow_id: string;
  name: string;
  color: string;
  phone: string;
  key: string; // secret for this seat: the board only takes arrows that carry it
  seen: number;
}
export interface Match {
  id: string;
  kind: GameKind;
  mode: "solo" | "versus";
  seats: Seat[]; // left player first
  created: number;
  ready_at: number | null; // when the display was told to start
  board: { phase: string; score: [number, number]; winner: number; why: string | null } | null;
}
export interface MatchResult {
  id: string;
  kind: GameKind;
  mode: "solo" | "versus";
  players: { name: string; color: string }[];
  score: [number, number];
  winner: number;
  why: string;
  at: number;
}
export interface GameState {
  match: Match | null;
  last: MatchResult | null;
}

export interface Repository {
  getVote(): Promise<VoteState>;
  setVote(state: VoteState): Promise<void>;
  getGame(): Promise<GameState>;
  setGame(state: GameState): Promise<void>;
  getSettings(): Promise<Settings>;
  patchSettings(patch: SettingsPatch, ctx: { actor: string; now: number; expectedRevision?: number }): Promise<Ok<Settings> | Fail>;
  undo(ctx: { actor: string; now: number; expectedRevision?: number }): Promise<Ok<Settings> | Fail>;
  setBlackout(on: boolean, ctx: { actor: string; now: number }): Promise<Settings>;
  /** Settings change and command in ONE step: either both happen or neither. The command is tied to the
   *  resulting settings revision so the display never plays it with older settings. */
  applyScene(
    patch: SettingsPatch,
    command: Omit<NewCommand, "settings_revision">,
    ctx: { actor: string; now: number; expectedRevision?: number },
  ): Promise<(Ok<{ settings: Settings; command: Command; replayed: boolean }>) | Fail>;
  listHistory(limit: number): Promise<HistoryEntry[]>;
  createCommand(input: NewCommand, now: number): Promise<{ command: Command; replayed: boolean }>;
  /** Newest non-expired, unacknowledged play/idle command, marked delivered. Null if none. */
  servableCommand(now: number): Promise<DeviceCommand | null>;
  recordHeartbeat(hb: Heartbeat, now: number): Promise<void>;
  /** The board's latest world picture. Memory only, like the heartbeat: a stale picture must never look live. */
  recordWorld(snap: WorldSnapshot, now: number): Promise<void>;
  getWorld(): Promise<{ snapshot: WorldSnapshot; received_at: number } | null>;
  /** Which phone controls which Mallow. Kept across restarts; freed when that phone has been silent for a minute. */
  getOwners(): Promise<Record<string, { phone: string; seen: number }>>;
  setOwner(mallowId: string, phone: string | null, now: number): Promise<void>;
  /** The public (or LAN) address the board last called from: how "is this phone in the office?" is answered. */
  recordBoardAddress(ip: string | null): Promise<void>;
  getBoardAddress(): Promise<string | null>;
  getDevice(): Promise<DeviceRecord | null>;
  getCommands(limit: number, now: number): Promise<Command[]>;
}
