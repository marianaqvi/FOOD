// All API logic as plain (Request, Deps) => Response functions, so tests call them directly and the
// Next route files stay one-liners. Endpoints (paths are fixed by the brief):
//   GET  /api/device/config      device token     read-only config + at most one command
//   POST /api/device/heartbeat   device token     acks, reports effective limits
//   GET/PATCH /api/settings      staff session    durable settings with revisions
//   POST /api/settings/undo, GET /api/settings/history
//   POST /api/commands           staff session    play / event / idle / blackout / resume
//   GET  /api/status             staff session    online state, last command, device report
// Nothing here accepts code, paths, firmware or frames: only the validated enums and bounds in schema.ts.
import { activity, london, nextStart, phase, takeover as takeoverNow } from "../clock";
import {
  BACKDROP_MINUTES,
  NAME_MAX,
  TIMING,
  TTL,
  buildDeviceConfig,
  validateCommandRequest,
  validateHeartbeat,
  validateSceneRequest,
  validateWorldSnapshot,
  validateSettingsPatch,
} from "../schema";
import { clearSessionCookie, deviceAuthorized, makeSessionCookie, safeEqual, sameOriginOk, sessionValid } from "./auth";
import type { Env } from "./env";
import { clientKey, fail, json, readJson } from "./http";
import type { RateLimiter } from "./rate-limit";
import type { Command, Repository } from "./repository";
import type { WeatherSource } from "./weather";
import { atOffice, clientIp } from "./office";
import { boardReport, deviceGame, exitMatch, gameView, joinMatch, refreshGame, startMatch, touchSeat } from "./game";
import { addQuestion, castVote, closeVote, deleteQuestion, deviceVote, refreshVote, setCloseTime, startVote, voteView } from "./ballot";
import { claim, join as joinWorld, purgeGuests, rosterView, PHONE_ID, type RosterFail, londonDate } from "./roster";

export interface Deps {
  repo: Repository;
  env: Env;
  limiter: RateLimiter;
  now: () => number;
  assetVersion: () => string;
  weather: WeatherSource;
}

const ONE_DAY_S = 24 * 3600;

type Guard = { actor: string } | Response;

async function staff(req: Request, d: Deps, mutating: boolean): Promise<Guard> {
  if (d.env.problems.length) return fail(503, "not_configured", d.env.problems);
  // one budget per phone (on the office network every phone can look like the same address), and one for the address
  if (!d.limiter.check(`staff:${clientKey(req)}:${phoneOf(req) ?? ""}`, 300, 60_000, d.now()) || !d.limiter.check(`net:${clientKey(req)}`, 3000, 60_000, d.now())) return fail(429, "rate_limited", ["slow down"]);
  if (d.env.access === "office") {
    if (!(await inOffice(req, d))) return fail(403, "too_far", ["You're a bit too far from the Mallow World."]);
  } else if (d.env.mode === "prod" && !sessionValid(req, d.env, d.now())) return fail(401, "unauthorized", ["sign in first"]);
  if (mutating && !sameOriginOk(req, d.env)) return fail(403, "bad_origin", ["cross-site or missing X-Requested-With"]);
  return { actor: d.env.mode === "mock" ? "mock-staff" : "staff" };
}

const inOffice = async (req: Request, d: Deps) => atOffice(clientIp(req), await d.repo.getBoardAddress(), d.env.officeNetworks);

function deviceGuard(req: Request, d: Deps): Response | null {
  if (d.env.problems.length) return fail(503, "not_configured", d.env.problems);
  if (!d.limiter.check(`device:${d.env.deviceId}`, 240, 60_000, d.now())) return fail(429, "rate_limited", ["slow down"]);
  if (!deviceAuthorized(req, d.env)) return fail(401, "unauthorized", []);
  return null;
}

const iso = (ms: number) => new Date(ms).toISOString();

// ---- device ----------------------------------------------------------------------------

export async function deviceConfig(req: Request, d: Deps): Promise<Response> {
  const denied = deviceGuard(req, d);
  if (denied) return denied;
  const now = d.now();
  await d.repo.recordBoardAddress(clientIp(req));
  await purgeGuests(d.repo, now);
  const [settings, command] = await Promise.all([d.repo.getSettings(), d.repo.servableCommand(now)]);
  const game = deviceGame(await refreshGame(d.repo, settings, now));
  const vote = deviceVote(await refreshVote(d.repo, now), settings);
  return json(buildDeviceConfig(settings, command, d.assetVersion(), iso(now), d.weather.current(now).raining, game, vote));
}

export async function deviceHeartbeat(req: Request, d: Deps): Promise<Response> {
  const denied = deviceGuard(req, d);
  if (denied) return denied;
  const body = await readJson(req, 4096);
  if (!body.ok) return body.res;
  const v = validateHeartbeat(body.value);
  if (!v.ok) return fail(422, "invalid", v.errors);
  const now = d.now();
  await d.repo.recordHeartbeat(v.value, now);
  if (v.value.game) await boardReport(d.repo, v.value.game, now);
  await d.repo.recordBoardAddress(clientIp(req));
  const settings = await d.repo.getSettings();
  return json({ ok: true, server_time: iso(now), settings_revision: settings.revision });
}

/** The board's picture of where everyone is, posted about every two seconds while the Mallow world runs. */
export async function deviceWorld(req: Request, d: Deps): Promise<Response> {
  const denied = deviceGuard(req, d);
  if (denied) return denied;
  const body = await readJson(req, 2048);
  if (!body.ok) return body.res;
  const v = validateWorldSnapshot(body.value);
  if (!v.ok) return fail(422, "invalid", v.errors);
  await d.repo.recordWorld(v.value, d.now());
  return json({ ok: true });
}

/** Staff: the latest picture, and how old it is, so the page can show the display's own state or fall back honestly. */
export async function getWorld(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, false);
  if (g instanceof Response) return g;
  const w = await d.repo.getWorld();
  const now = d.now();
  return json({ snapshot: w?.snapshot ?? null, age_s: w ? Math.max(0, Math.round((now - w.received_at) / 1000)) : null, server_time: iso(now) });
}

// ---- staff: settings ------------------------------------------------------------------

export async function getSettings(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, false);
  if (g instanceof Response) return g;
  return json({ settings: await purgeGuests(d.repo, d.now()) });
}

export async function patchSettings(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, true);
  if (g instanceof Response) return g;
  const body = await readJson(req, 32_768);
  if (!body.ok) return body.res;
  const b = body.value as Record<string, unknown> | null;
  if (!b || typeof b !== "object" || Array.isArray(b)) return fail(422, "invalid", ["body must be an object"]);
  const extra = Object.keys(b).filter((k) => k !== "patch" && k !== "expected_revision");
  if (extra.length) return fail(422, "invalid", extra.map((k) => `${k}: unknown field`));
  if (b.expected_revision !== undefined && (!Number.isInteger(b.expected_revision) || (b.expected_revision as number) < 1)) return fail(422, "invalid", ["expected_revision: positive integer"]);
  const v = validateSettingsPatch(b.patch);
  if (!v.ok) return fail(422, "invalid", v.errors);
  const r = await d.repo.patchSettings(v.value, { actor: g.actor, now: d.now(), expectedRevision: b.expected_revision as number | undefined });
  if (!r.ok) return fail(r.code === "conflict" ? 409 : 422, r.code, r.errors, r.current ? { current: r.current } : {});
  return json({ settings: r.value });
}

export async function undoSettings(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, true);
  if (g instanceof Response) return g;
  let expected: number | undefined;
  if ((req.headers.get("content-length") ?? "0") !== "0") {
    const body = await readJson(req, 1024);
    if (!body.ok) return body.res;
    const e = (body.value as { expected_revision?: unknown } | null)?.expected_revision;
    if (e !== undefined) {
      if (!Number.isInteger(e)) return fail(422, "invalid", ["expected_revision: integer"]);
      expected = e as number;
    }
  }
  const r = await d.repo.undo({ actor: g.actor, now: d.now(), expectedRevision: expected });
  if (!r.ok) return fail(r.code === "conflict" ? 409 : r.code === "nothing_to_undo" ? 404 : 422, r.code, r.errors, r.current ? { current: r.current } : {});
  return json({ settings: r.value });
}

/** What the control room shows: London time, the Mallows' mood, the weather, and the next two takeovers. */
export async function getEnvironment(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, false);
  if (g instanceof Response) return g;
  const now = d.now();
  const L = london(now);
  const takeover = takeoverNow(L.hour, L.minute, L.second, L.weekday);
  const weather = d.weather.current(now);
  const act = activity(L.hour, L.minute, L.weekday);
  const pad = (n: number) => String(n).padStart(2, "0");
  return json({
    now: iso(now),
    london: { time: `${pad(L.hour)}:${pad(L.minute)}`, weekday: L.weekday, offset_min: L.offsetMin, date: `${L.year}-${pad(L.month)}-${pad(L.day)}` },
    phase: phase(L.hour, L.minute, L.weekday),
    activity: act,
    takeover,
    next: { green_s: nextStart(now, "green"), food_s: nextStart(now, "food") },
    weather,
    backgrounds_enabled: false, // full-panel gradients stay off on the hardware until their power is measured
  });
}

export async function getHistory(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, false);
  if (g instanceof Response) return g;
  return json({ history: await d.repo.listHistory(30) });
}

// ---- staff: commands ------------------------------------------------------------------

export function displayState(c: Command): "pending" | "applied" | "expired" | "superseded" {
  if (c.status === "applied") return "applied";
  if (c.status === "expired") return "expired";
  if (c.status === "superseded") return "superseded";
  return "pending";
}

export async function postCommand(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, true);
  if (g instanceof Response) return g;
  const body = await readJson(req, 2048);
  if (!body.ok) return body.res;
  const v = validateCommandRequest(body.value);
  if (!v.ok) return fail(422, "invalid", v.errors);
  const c = v.value;
  const now = d.now();
  const [settings, device] = await Promise.all([d.repo.getSettings(), d.repo.getDevice()]);
  const offline = !device || now - device.received_at > TIMING.offline_after * 1000;
  const base = { actor: g.actor, request_id: c.request_id ?? null, offline, applies_revision: null as number | null };
  const ttlFor = (asked: number | undefined) => {
    const t = asked ?? TTL.default;
    return offline ? Math.min(t, TTL.offline_max) : t; // an offline display must not wake up to a stale greeting
  };

  let created;
  if (c.type === "blackout" || c.type === "resume") {
    const s = await d.repo.setBlackout(c.type === "blackout", { actor: g.actor, now });
    created = await d.repo.createCommand({ ...base, type: c.type, reaction: null, speed: 1, cycles: 1, hold: false, ttl_s: ONE_DAY_S, source: "manual", event: null, applies_revision: s.revision }, now);
  } else if (c.type === "backdrop") {
    const minutes = c.minutes ?? (c.action === "food" ? BACKDROP_MINUTES.food : BACKDROP_MINUTES.green);
    created = await d.repo.createCommand({ ...base, type: "backdrop", reaction: c.action, speed: 1, cycles: minutes, hold: false, ttl_s: ttlFor(c.ttl_s), source: "manual", event: null }, now);
  } else if (c.type === "idle") {
    created = await d.repo.createCommand({ ...base, type: "idle", reaction: "idle", speed: 1, cycles: 1, hold: true, ttl_s: ttlFor(c.ttl_s), source: "manual", event: null }, now);
  } else {
    let reaction: string;
    let source: "manual" | "event" = "manual";
    let event: string | null = null;
    if (c.type === "event") {
      const mapped = settings.events[c.event];
      if (!mapped) return fail(422, "event_unmapped", [`${c.event} is not mapped to a reaction`]);
      reaction = mapped;
      source = "event";
      event = c.event;
    } else {
      reaction = c.reaction;
    }
    if (!settings.reactions[reaction].enabled) return fail(422, "reaction_disabled", [`${reaction} is disabled in settings`]);
    const rs = settings.reactions[reaction];
    const speed = c.type === "play" && c.speed !== undefined ? c.speed : rs.speed;
    const cycles = c.type === "play" && c.cycles !== undefined ? c.cycles : rs.cycles;
    const hold = c.type === "play" && c.hold === true;
    created = await d.repo.createCommand({ ...base, type: "play", reaction, speed, cycles, hold, ttl_s: ttlFor(c.ttl_s), source, event }, now);
  }
  const warning = offline && (c.type === "play" || c.type === "event" || c.type === "idle" || c.type === "backdrop") ? `display is offline: this reaction expires in ${Math.min(TTL.offline_max, TTL.default)} s if it does not reconnect` : null;
  return json({ command: created.command, replayed: created.replayed, display_state: displayState(created.command), warning }, created.replayed ? 200 : 201);
}

export async function postScene(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, true);
  if (g instanceof Response) return g;
  const body = await readJson(req, 8192);
  if (!body.ok) return body.res;
  const v = validateSceneRequest(body.value);
  if (!v.ok) return fail(422, "invalid", v.errors);
  const sc = v.value;
  const now = d.now();
  const [settings, device] = await Promise.all([d.repo.getSettings(), d.repo.getDevice()]);
  const offline = !device || now - device.received_at > TIMING.offline_after * 1000;
  const ttl = (asked: number | undefined) => (offline ? Math.min(asked ?? TTL.default, TTL.offline_max) : (asked ?? TTL.default));
  const base = { actor: g.actor, request_id: sc.request_id ?? null, offline, applies_revision: null as number | null, source: "manual" as const, event: null };
  let cmd;
  if (sc.play.type === "idle") {
    cmd = { ...base, type: "idle" as const, reaction: "idle", speed: 1, cycles: 1, hold: true, ttl_s: ttl(sc.play.ttl_s) };
  } else {
    const rs = settings.reactions[sc.play.reaction];
    cmd = {
      ...base,
      type: "play" as const,
      reaction: sc.play.reaction,
      speed: sc.play.speed ?? rs.speed,
      cycles: sc.play.cycles ?? rs.cycles,
      hold: sc.play.hold === true,
      ttl_s: ttl(sc.play.ttl_s),
    };
  }
  const r = await d.repo.applyScene(sc.scene, cmd, { actor: g.actor, now, expectedRevision: sc.expected_revision });
  if (!r.ok) return fail(r.code === "conflict" ? 409 : 422, r.code, r.errors, r.current ? { current: r.current } : {});
  const warning = offline ? `display is offline: this scene expires in ${Math.min(TTL.offline_max, TTL.default)} s if it does not reconnect` : null;
  return json({ settings: r.value.settings, command: r.value.command, replayed: r.value.replayed, display_state: displayState(r.value.command), warning }, r.value.replayed ? 200 : 201);
}

// ---- staff: status --------------------------------------------------------------------

export async function getStatus(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, false);
  if (g instanceof Response) return g;
  const now = d.now();
  const [settings, device, commands] = await Promise.all([d.repo.getSettings(), d.repo.getDevice(), d.repo.getCommands(10, now)]);
  const last = commands.length ? commands[commands.length - 1] : null;
  const age = device ? Math.max(0, Math.round((now - device.received_at) / 1000)) : null;
  return json({
    mode: d.env.mode,
    server_time: iso(now),
    settings_revision: settings.revision,
    blackout: settings.blackout,
    timing: TIMING,
    device: device
      ? {
          seen: true,
          online: age! <= TIMING.offline_after,
          last_heartbeat_at: iso(device.received_at),
          age_s: age,
          simulated: device.simulated === true,
          fw_version: device.fw_version,
          asset_version: device.asset_version,
          config_revision_applied: device.config_revision,
          config_in_sync: device.config_revision === settings.revision,
          reaction: device.reaction,
          state: device.state,
          blackout_reported: device.blackout,
          brightness_permille: device.brightness_permille,
          effective_cap_permille: device.effective_cap_permille,
          last_command_id: device.last_command_id,
          mode: device.mode ?? null,
          mallows: device.mallows ?? null,
          time_synced: device.time_synced ?? null,
          takeover: device.takeover ?? null,
          backgrounds: device.backgrounds ?? null,
          backdrop: device.backdrop ?? null,
          rssi: device.rssi ?? null,
          free_ram: device.free_ram ?? null,
          uptime_s: device.uptime_s,
        }
      : { seen: false, online: false },
    last_command: last ? { ...last, display_state: displayState(last) } : null,
    commands: commands.map((c) => ({ id: c.id, type: c.type, reaction: c.reaction, status: c.status, display_state: displayState(c), issued_at: c.issued_at })),
  });
}

// ---- staff session ----------------------------------------------------------------------

export async function session(req: Request, d: Deps): Promise<Response> {
  if (d.env.problems.length) return fail(503, "not_configured", d.env.problems);
  if (d.env.access === "office") {
    const here = await inOffice(req, d);
    return json({ authenticated: here, mode: d.env.mode, access: "office", too_far: !here });
  }
  if (d.env.mode === "mock") return json({ authenticated: true, mode: "mock" });
  return json({ authenticated: sessionValid(req, d.env, d.now()), mode: "prod" });
}

export async function login(req: Request, d: Deps): Promise<Response> {
  if (d.env.problems.length) return fail(503, "not_configured", d.env.problems);
  if (d.env.mode === "mock") return json({ authenticated: true, mode: "mock" });
  if (!d.limiter.check(`login:${clientKey(req)}`, 10, 15 * 60_000, d.now())) return fail(429, "rate_limited", ["too many attempts"]);
  if (!sameOriginOk(req, d.env)) return fail(403, "bad_origin", []);
  const body = await readJson(req, 1024);
  if (!body.ok) return body.res;
  const pw = (body.value as { password?: unknown } | null)?.password;
  if (typeof pw !== "string" || !safeEqual(pw, d.env.staffPassword!)) return fail(401, "unauthorized", ["wrong password"]);
  const secure = new URL(req.url).protocol === "https:";
  return json({ authenticated: true, mode: "prod" }, 200, { "set-cookie": makeSessionCookie(d.env, d.now(), secure) });
}

export async function logout(req: Request, d: Deps): Promise<Response> {
  if (!sameOriginOk(req, d.env)) return fail(403, "bad_origin", []);
  return json({ authenticated: false }, 200, { "set-cookie": clearSessionCookie() });
}

// ---- phones: who lives in the world, and which phone is which Mallow -----------------------------------------
const phoneOf = (req: Request) => {
  const v = req.headers.get("x-phone") ?? "";
  return PHONE_ID.test(v) ? v : null;
};

export async function getRoster(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, false);
  if (g instanceof Response) return g;
  const now = d.now();
  const settings = await purgeGuests(d.repo, now);
  return json(await rosterView(d.repo, settings, phoneOf(req), now));
}

export async function postRoster(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, true);
  if (g instanceof Response) return g;
  const phone = phoneOf(req);
  if (!phone) return fail(422, "invalid", ["x-phone: missing or malformed"]);
  const body = await readJson(req, 1024);
  if (!body.ok) return body.res;
  const b = (body.value ?? {}) as Record<string, unknown>;
  const allowed: Record<string, string[]> = { join: ["name", "color"], claim: ["id"], release: [], heartbeat: [], leave: [], role: ["id", "role"] };
  const action = typeof b.action === "string" && Object.prototype.hasOwnProperty.call(allowed, b.action) ? b.action : null;
  if (!action) return fail(422, "invalid", ["action: join, claim, release, heartbeat, leave or role"]);
  const extra = Object.keys(b).filter((k) => k !== "action" && !allowed[action].includes(k));
  if (extra.length) return fail(422, "invalid", extra.map((k) => `${k}: unknown field`));
  const now = d.now();
  const settings = await purgeGuests(d.repo, now);
  const view = await rosterView(d.repo, settings, phone, now);
  let problem: RosterFail | null = null;
  if (action === "join") {
    const name = typeof b.name === "string" ? b.name.trim() : "";
    if (!name || name.length > NAME_MAX || typeof b.color !== "string") return fail(422, "invalid", ["name and color are needed"]);
    problem = await joinWorld(d.repo, phone, name, b.color, now);
  } else if (action === "claim") {
    if (typeof b.id !== "string") return fail(422, "invalid", ["id is needed"]);
    problem = await claim(d.repo, phone, b.id, now);
  } else if (action === "release") {
    if (view.me) await d.repo.setOwner(view.me, null, now);
  } else if (action === "heartbeat") {
    if (view.me) await d.repo.setOwner(view.me, phone, now);
  } else if (action === "leave") {
    const mine = view.mallows.find((m) => m.mine);
    if (!mine) problem = { status: 404, code: "gone", message: "This phone has no Mallow." };
    else if (mine.role !== "guest") problem = { status: 403, code: "regular", message: "Regulars stay in the world." };
    else {
      const r = await d.repo.patchSettings({ world: { ops: [{ op: "remove", id: mine.id }] } }, { actor: "phone", now });
      if (r.ok) await d.repo.setOwner(mine.id, null, now);
      else problem = { status: 422, code: "invalid", message: r.errors.join("; ") };
    }
  } else {
    if (typeof b.id !== "string" || (b.role !== "regular" && b.role !== "guest")) return fail(422, "invalid", ["id and role (regular or guest) are needed"]);
    const r = await d.repo.patchSettings({ world: { ops: [{ op: "update", id: b.id, role: b.role, ...(b.role === "guest" ? { joined_on: londonDate(now) } : {}) }] } }, { actor: g.actor, now }); // guests are dated: they leave at midnight
    if (!r.ok) problem = { status: 422, code: "invalid", message: r.errors.join("; ") };
  }
  if (problem) return fail(problem.status, problem.code, [problem.message]);
  return json(await rosterView(d.repo, await d.repo.getSettings(), phone, now));
}

/** Where the phone connects for the live channel. Only for people who are allowed in. */
export async function getLive(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, false);
  if (g instanceof Response) return g;
  const host = (req.headers.get("host") ?? "localhost").replace(/:\d+$/, "");
  return json({ url: d.env.liveUrl ?? `ws://${host}:9001`, username: d.env.liveUser, password: d.env.livePassword ?? "", prefix: `mallow/${d.env.deviceId}` });
}

// ---- phones: tennis matches -----------------------------------------------------------------------------------
export async function getGame(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, false);
  if (g instanceof Response) return g;
  const phone = phoneOf(req);
  const now = d.now();
  if (phone) await touchSeat(d.repo, phone, now);
  return json(await gameView(d.repo, await d.repo.getSettings(), phone, now));
}

export async function postGame(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, true);
  if (g instanceof Response) return g;
  const phone = phoneOf(req);
  if (!phone) return fail(422, "invalid", ["x-phone: missing or malformed"]);
  const body = await readJson(req, 256);
  if (!body.ok) return body.res;
  const b = (body.value ?? {}) as Record<string, unknown>;
  const extra = Object.keys(b).filter((k) => k !== "action" && !(b.action === "start" && (k === "mode" || k === "kind")));
  if (extra.length) return fail(422, "invalid", extra.map((k) => `${k}: unknown field`));
  const now = d.now();
  const settings = await purgeGuests(d.repo, now);
  let problem: RosterFail | null = null;
  if (b.action === "start") {
    if (b.mode !== "solo" && b.mode !== "versus") return fail(422, "invalid", ["mode: solo or versus"]);
    const kind = b.kind ?? "tennis";
    if ((kind !== "tennis" && kind !== "bounce") || (kind === "bounce" && b.mode !== "solo")) return fail(422, "invalid", ["kind: tennis, or bounce for one player"]);
    problem = await startMatch(d.repo, settings, phone, b.mode, now, kind);
  } else if (b.action === "join") problem = await joinMatch(d.repo, settings, phone, now);
  else if (b.action === "exit") await exitMatch(d.repo, phone, now);
  else return fail(422, "invalid", ["action: start, join or exit"]);
  if (problem) return fail(problem.status, problem.code, [problem.message]);
  return json(await gameView(d.repo, settings, phone, now));
}

// ---- phones: This or That ---------------------------------------------------------------------------------------
export async function getVote(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, false);
  if (g instanceof Response) return g;
  const now = d.now();
  return json(await voteView(d.repo, await d.repo.getSettings(), phoneOf(req), now));
}

export async function postVote(req: Request, d: Deps): Promise<Response> {
  const g = await staff(req, d, true);
  if (g instanceof Response) return g;
  const phone = phoneOf(req);
  if (!phone) return fail(422, "invalid", ["x-phone: missing or malformed"]);
  const body = await readJson(req, 512);
  if (!body.ok) return body.res;
  const b = (body.value ?? {}) as Record<string, unknown>;
  const allowed: Record<string, string[]> = { add: ["q", "left", "right"], delete: ["id"], start: ["id"], vote: ["side"], done: [], time: ["close_time"] };
  const action = typeof b.action === "string" && Object.prototype.hasOwnProperty.call(allowed, b.action) ? b.action : null;
  if (!action) return fail(422, "invalid", ["action: add, delete, start, vote, done or time"]);
  const extra = Object.keys(b).filter((k) => k !== "action" && !allowed[action].includes(k));
  if (extra.length) return fail(422, "invalid", extra.map((k) => `${k}: unknown field`));
  const now = d.now();
  const settings = await purgeGuests(d.repo, now);
  const problem =
    action === "add" ? await addQuestion(d.repo, b.q, b.left, b.right, now)
    : action === "delete" ? await deleteQuestion(d.repo, b.id, now)
    : action === "start" ? await startVote(d.repo, b.id, now)
    : action === "vote" ? await castVote(d.repo, settings, phone, b.side, now)
    : action === "done" ? await closeVote(d.repo, now)
    : await setCloseTime(d.repo, b.close_time, now);
  if (problem) return fail(problem.status, problem.code, [problem.message]);
  return json(await voteView(d.repo, settings, phone, now));
}
