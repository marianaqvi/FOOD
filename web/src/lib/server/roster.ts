// Who lives in the world and which phone controls which Mallow.
//   * `places` Mallows at most (default 4: three regulars and one guest kept back).
//   * A new person takes the guest place if it is free, otherwise a free regular place. A guest can leave, and is
//     removed at midnight London time (checked whenever anyone, or the display, asks). Regulars stay.
//   * One phone controls a Mallow at a time; after 60 s of silence from it, someone else can take it.
import { randomBytes } from "node:crypto";
import { london } from "../clock";
import { GUEST_PLACES, type Role, type Settings } from "../schema";
import type { Repository } from "./repository";

export const CONTROL_STALE_MS = 60_000;
export const PHONE_ID = /^[a-z0-9-]{16,64}$/;

export function londonDate(now: number): string {
  const L = london(now);
  return `${L.year}-${String(L.month).padStart(2, "0")}-${String(L.day).padStart(2, "0")}`;
}
export const roleOf = (m: { role?: Role }): Role => m.role ?? "regular";

/** Remove guests whose day is over. Cheap when there is nothing to do. */
export async function purgeGuests(repo: Repository, now: number): Promise<Settings> {
  const s = await repo.getSettings();
  const today = londonDate(now);
  const gone = s.world.mallows.filter((m) => roleOf(m) === "guest" && m.joined_on !== undefined && m.joined_on < today);
  if (!gone.length) return s;
  const r = await repo.patchSettings({ world: { ops: gone.map((m) => ({ op: "remove" as const, id: m.id })) } }, { actor: "midnight", now });
  for (const m of gone) await repo.setOwner(m.id, null, now);
  return r.ok ? r.value : s;
}

export interface RosterEntry {
  id: string;
  name: string;
  color: string;
  role: Role;
  taken: boolean; // another phone is controlling it right now
  mine: boolean;
}
export interface RosterView {
  places: number;
  full: boolean;
  me: string | null;
  mallows: RosterEntry[];
}
export async function rosterView(repo: Repository, settings: Settings, phone: string | null, now: number): Promise<RosterView> {
  const owners = await repo.getOwners();
  const mallows = settings.world.mallows.map((m) => {
    const o = owners[m.id];
    const live = !!o && now - o.seen <= CONTROL_STALE_MS;
    const mine = !!o && o.phone === phone; // my own Mallow stays mine while nobody else has taken it
    return { id: m.id, name: m.name, color: m.color, role: roleOf(m), taken: live && !mine, mine };
  });
  return { places: settings.world.places, full: mallows.length >= settings.world.places, me: mallows.find((m) => m.mine)?.id ?? null, mallows };
}

export type RosterFail = { status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): RosterFail => ({ status, code, message });

export function newMallowId(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 14) || "mallow";
  return `${slug}-${randomBytes(4).toString("hex")}`;
}

export async function join(repo: Repository, phone: string, name: string, color: string, now: number): Promise<RosterFail | null> {
  const s = await repo.getSettings();
  const view = await rosterView(repo, s, phone, now);
  if (view.me) return null; // this phone already has one
  if (view.full) return fail(409, "full", "The world is full right now. You can still watch.");
  const guestTaken = s.world.mallows.filter((m) => roleOf(m) === "guest").length >= GUEST_PLACES;
  const role: Role = guestTaken ? "regular" : "guest";
  const id = newMallowId(name);
  const r = await repo.patchSettings({ world: { ops: [{ op: "add", id, name, color, role, ...(role === "guest" ? { joined_on: londonDate(now) } : {}) }] } }, { actor: "phone", now });
  if (!r.ok) return fail(422, "invalid", r.errors.join("; "));
  await repo.setOwner(id, phone, now);
  return null;
}

export async function claim(repo: Repository, phone: string, id: string, now: number): Promise<RosterFail | null> {
  const s = await repo.getSettings();
  const view = await rosterView(repo, s, phone, now);
  const m = view.mallows.find((x) => x.id === id);
  if (!m) return fail(404, "gone", "That Mallow has left the world.");
  if (m.taken) return fail(409, "taken", `${m.name} is being controlled by another phone.`);
  await repo.setOwner(id, phone, now);
  return null;
}
