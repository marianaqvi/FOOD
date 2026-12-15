// Browser-side API client. Every state-changing call sends X-Requested-With (CSRF guard) and a
// fresh request_id for commands, so replaying a reaction is always a NEW command.
import type { Settings, SettingsPatch } from "./schema";

export interface DeviceStatus {
  seen: boolean;
  online: boolean;
  last_heartbeat_at?: string;
  age_s?: number;
  simulated?: boolean;
  fw_version?: string;
  asset_version?: string;
  config_revision_applied?: number;
  config_in_sync?: boolean;
  reaction?: string | null;
  state?: string;
  blackout_reported?: boolean;
  brightness_permille?: number;
  effective_cap_permille?: number;
  last_command_id?: string | null;
  mode?: "world" | "classic" | null;
  mallows?: number | null;
  time_synced?: boolean | null;
  takeover?: "green" | "food" | null;
  backgrounds?: "on" | "off" | "locked" | "fault" | null;
  backdrop?: "green" | "food" | null;
  rssi?: number | null;
  free_ram?: number | null;
  uptime_s?: number;
}
export interface CommandView {
  id: string;
  type: string;
  reaction: string | null;
  status: string;
  display_state: "pending" | "applied" | "expired" | "superseded";
  issued_at: string;
  expires_at?: string;
  speed?: number;
  cycles?: number;
  hold?: boolean;
  offline_at_issue?: boolean;
  applies_revision?: number | null;
}
export interface Status {
  mode: "mock" | "prod";
  server_time: string;
  settings_revision: number;
  blackout: boolean;
  timing: { poll: number; heartbeat: number; offline_after: number };
  device: DeviceStatus;
  last_command: CommandView | null;
  commands: CommandView[];
}
export interface Environment {
  now: string;
  london: { time: string; weekday: number; offset_min: number; date: string };
  phase: "asleep" | "waking" | "active" | "winding_down" | "weekend";
  activity: number;
  takeover: { kind: "green" | "food"; secondsLeft: number } | null;
  next: { green_s: number | null; food_s: number | null };
  weather: { raining: boolean; description: string; temperature_c: number | null; observed_at: string | null; stale: boolean; source: string };
  backgrounds_enabled: boolean;
}
export interface WorldPicture {
  snapshot: import("./schema").WorldSnapshot | null;
  age_s: number | null;
  server_time: string;
}
export interface HistoryItem {
  revision: number;
  at: string;
  actor: string;
  kind: "settings" | "blackout" | "undo";
  summary: string;
  undone: boolean;
}
export class ApiError extends Error {
  constructor(public status: number, public code: string, public errors: string[], public body: any) {
    super(errors.length ? errors.join("; ") : code);
  }
}

export interface RosterEntry {
  id: string;
  name: string;
  color: string;
  role: "regular" | "guest";
  taken: boolean;
  mine: boolean;
}
export interface RosterView {
  places: number;
  full: boolean;
  me: string | null;
  mallows: RosterEntry[];
}

/** This phone's own random id, kept on the phone: how it is remembered without an account. */
export function phoneId(): string {
  try {
    let v = localStorage.getItem("mallow-phone");
    if (!v || !/^[a-z0-9-]{16,64}$/.test(v)) {
      v = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem("mallow-phone", v);
    }
    return v;
  } catch {
    return "no-storage-" + "0".repeat(16); // private window: works for this visit only
  }
}

async function call<T>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<T> {
  const init: RequestInit = { method, headers: { "x-requested-with": "control-room", ...extra }, cache: "no-store" };
  if (body !== undefined) {
    (init.headers as Record<string, string>)["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? "error", data.errors ?? [], data);
  return data as T;
}

export const uuid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);

export const api = {
  session: () => call<{ authenticated: boolean; mode: "mock" | "prod"; too_far?: boolean }>("GET", "/api/auth/session"),
  roster: () => call<RosterView>("GET", "/api/roster", undefined, { "x-phone": phoneId() }),
  rosterAct: (body: Record<string, unknown>) => call<RosterView>("POST", "/api/roster", body, { "x-phone": phoneId() }),
  live: () => call<{ url: string; username: string; password: string; prefix: string }>("GET", "/api/live"),
  login: (password: string) => call<{ authenticated: boolean }>("POST", "/api/auth/login", { password }),
  logout: () => call<{ authenticated: boolean }>("POST", "/api/auth/logout", {}),
  settings: () => call<{ settings: Settings }>("GET", "/api/settings"),
  patch: (patch: SettingsPatch, expected_revision: number) => call<{ settings: Settings }>("PATCH", "/api/settings", { patch, expected_revision }),
  undo: (expected_revision: number) => call<{ settings: Settings }>("POST", "/api/settings/undo", { expected_revision }),
  history: () => call<{ history: HistoryItem[] }>("GET", "/api/settings/history"),
  status: () => call<Status>("GET", "/api/status"),
  environment: () => call<Environment>("GET", "/api/environment"),
  world: () => call<WorldPicture>("GET", "/api/world"),
  scene: (body: Record<string, unknown>) =>
    call<{ settings: Settings; command: CommandView; replayed: boolean; display_state: CommandView["display_state"]; warning: string | null }>("POST", "/api/scene", { ...body, request_id: uuid() }),
  command: (body: Record<string, unknown>) =>
    call<{ command: CommandView; replayed: boolean; display_state: CommandView["display_state"]; warning: string | null }>("POST", "/api/commands", { ...body, request_id: uuid() }),
};
