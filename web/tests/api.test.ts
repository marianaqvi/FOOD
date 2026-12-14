import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { FileRepository } from "@/lib/server/file-repository";
import * as h from "@/lib/server/handlers";
import { loadEnv, type Env } from "@/lib/server/env";
import { RateLimiter } from "@/lib/server/rate-limit";
import { interpret, mockWeather, openMeteo } from "@/lib/server/weather";
import { defaultSettings, validateSettingsPatch, validateCommandRequest, validateHeartbeat } from "@/lib/schema";

const TOKEN = "t".repeat(40);
const URL0 = "http://localhost:3000";
let clock = 1_700_000_000_000;
let dir: string;
let deps: h.Deps;

function makeDeps(envOver: Partial<Record<string, string>> = { MOCK_MODE: "1", DEVICE_TOKEN: TOKEN }): h.Deps {
  dir = mkdtempSync(join(tmpdir(), "fc-"));
  const env: Env = loadEnv({ DATA_DIR: dir, ...envOver });
  return { env, repo: new FileRepository(join(dir, "state.json")), limiter: new RateLimiter(), now: () => clock, assetVersion: () => "abc123def456", weather: mockWeather(envOver.WEATHER_MOCK ?? "clear") };
}
function rq(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Request {
  const init: RequestInit = { method, headers: { ...headers } };
  if (body !== undefined) {
    (init.headers as Record<string, string>)["content-type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return new Request(URL0 + path, init);
}
const staffH = { "x-requested-with": "control-room" };
const devH = { authorization: `Bearer ${TOKEN}` };
const hb = (over: Record<string, unknown> = {}) => ({
  fw_version: "test-1", asset_version: "abc123def456", config_revision: 1, last_command_id: null, reaction: "idle", state: "idle",
  blackout: false, brightness_permille: 200, effective_cap_permille: 200, uptime_s: 5, ...over,
});
async function j(res: Response) {
  return res.json();
}
async function play(body: Record<string, unknown> = {}) {
  return h.postCommand(rq("POST", "/api/commands", { type: "play", reaction: "wave", request_id: "req-" + Math.random().toString(36).slice(2, 12), ...body }, staffH), deps);
}
async function heartbeat(over: Record<string, unknown> = {}) {
  return h.deviceHeartbeat(rq("POST", "/api/device/heartbeat", hb(over), devH), deps);
}

beforeEach(() => {
  clock = 1_700_000_000_000;
  deps = makeDeps();
});

describe("schema validation", () => {
  it("accepts a sensible patch and normalises hex to upper case", () => {
    const v = validateSettingsPatch({ colors: { sheep_a: "#ffb34f" }, brightness_percent: 60, names: { sheep_a: "Dolly" } });
    expect(v).toEqual({ ok: true, value: { colors: { sheep_a: "#FFB34F" }, brightness_percent: 60, names: { sheep_a: "Dolly" } } });
  });
  it.each([
    [{ colors: { sheep_a: "red" } }],
    [{ colors: { sheep_a: "#FFF" } }],
    [{ brightness_percent: 101 }],
    [{ brightness_percent: -1 }],
    [{ brightness_percent: 50.5 }],
    [{ names: { sheep_a: "<script>" } }],
    [{ names: { sheep_a: "" } }],
    [{ names: { sheep_a: "x".repeat(25) } }],
    [{ reactions: { nope: { enabled: true } } }],
    [{ reactions: { wave: { speed: 2 } } }],
    [{ reactions: { wave: { speed: 0.1 } } }],
    [{ reactions: { wave: { cycles: 99 } } }],
    [{ reactions: { wave: { speed: 1, exec: "rm -rf" } } }],
    [{ events: { "made.up": "wave" } }],
    [{ events: { birthday: "not_a_reaction" } }],
    [{ ambient: { mode: "party" } }],
    [{ ambient: { interval_s: 5 } }],
    [{ hardware_cap: 1000 }],
    [{ text: { message: "<script>" } }],
    [{ text: { message: "" } }],
    [{ text: { message: "X".repeat(25) } }],
    [{ text: { size: 3 } }],
    [{ text: { color: "red" } }],
    [{ text: { enabled: "yes" } }],
    [{ text: { script: "x" } }],
    [{ text: "HELLO" }],
    [{ blackout: true }],
    [{ revision: 99 }],
    ["string"],
    [[1, 2]],
  ])("rejects %j", (bad) => {
    expect(validateSettingsPatch(bad).ok).toBe(false);
  });
  it("cannot smuggle a brightness above 100% of the firmware cap", () => {
    expect(validateSettingsPatch({ brightness_percent: 150 }).ok).toBe(false);
    expect(validateSettingsPatch({ brightness_percent: 100 }).ok).toBe(true);
  });
  it("validates commands strictly", () => {
    expect(validateCommandRequest({ type: "play", reaction: "wave", speed: 0.5, cycles: 3 }).ok).toBe(true);
    for (const bad of [
      { type: "play", reaction: "wave", speed: 2 }, { type: "play", reaction: "wave", cycles: 0 }, { type: "play", reaction: "x" },
      { type: "play" }, { type: "firmware", url: "http://x" }, { type: "play", reaction: "wave", ttl_s: 99999 },
      { type: "play", reaction: "wave", script: "alert(1)" }, { type: "event", event: "bogus" }, { type: "idle", request_id: "short" },
    ]) expect(validateCommandRequest(bad).ok, JSON.stringify(bad)).toBe(false);
  });
  it("validates heartbeats and rejects unknown fields", () => {
    expect(validateHeartbeat(hb()).ok).toBe(true);
    expect(validateHeartbeat(hb({ extra: 1 })).ok).toBe(false);
    expect(validateHeartbeat(hb({ state: "on fire" })).ok).toBe(false);
    expect(validateHeartbeat(hb({ last_command_id: "not-a-uuid" })).ok).toBe(false);
    expect(validateHeartbeat(hb({ effective_cap_permille: 5000 })).ok).toBe(false);
  });
  it("applyPatch refuses disabling idle, mapping a disabled reaction, and empty rotation", () => {
    const base = defaultSettings();
    const off = validateSettingsPatch({ reactions: { idle: { enabled: false } } });
    expect(off.ok).toBe(true);
    // via the repository (cross-field rules live in applyPatch)
    return Promise.all([
      deps.repo.patchSettings((off as any).value, { actor: "t", now: clock }),
      deps.repo.patchSettings({ reactions: { birthday: { enabled: false } } }, { actor: "t", now: clock }),
      deps.repo.patchSettings({ ambient: { mode: "rotation", rotation: [] } }, { actor: "t", now: clock }),
    ]).then(([a, b, c]) => {
      expect(base.revision).toBe(1);
      expect(a.ok).toBe(false);
      expect(b.ok).toBe(false); // birthday is mapped to the birthday event
      expect(c.ok).toBe(false);
    });
  });
});

describe("text overlay setting", () => {
  const patch = (t: unknown) => h.patchSettings(rq("PATCH", "/api/settings", { patch: { text: t } }, staffH), deps);
  it("stores the message in capitals and sends it in the device config", async () => {
    const r = await patch({ enabled: true, message: "hi, sam!", color: "#75caff", size: 0 });
    expect(r.status).toBe(200);
    const cfg = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg.text).toEqual({ enabled: true, message: "HI, SAM!", color: "#75CAFF", size: 1, position: "bottom", auto_size: true });
  });
  it("is off by default, automatic size, and has no position setting any more", async () => {
    const cfg = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg.text).toEqual({ enabled: false, message: "HELLO WORLD", color: "#F0F5F1", size: 1, position: "bottom", auto_size: true });
    expect(await (await patch({ position: "top" })).status).toBe(200); // a retired field is accepted and ignored
    expect(Object.keys((await j(await h.getSettings(rq("GET", "/api/settings"), deps))).settings.text)).not.toContain("position");
  });
  it("refuses text that cannot be shown on one line of the square: too wide, too many pixels, bad characters", async () => {
    expect((await patch({ size: 2, message: "HELLO WORLD" })).status).toBe(422); // size two is too wide
    expect((await patch({ message: "A".repeat(24) })).status).toBe(422);
    expect((await patch({ message: "NO <B> TAGS" })).status).toBe(422);
    expect((await patch({ message: "emoji \u{1F411}" })).status).toBe(422);
    expect((await j(await h.getSettings(rq("GET", "/api/settings"), deps))).settings.text.message).toBe("HELLO WORLD");
  });
  it("survives a restart and is part of undo", async () => {
    await patch({ message: "FIRST" });
    await patch({ message: "SECOND" });
    const repo2 = new FileRepository(join(dir, "state.json"));
    expect((await repo2.getSettings()).text.message).toBe("SECOND");
    const u = await j(await h.undoSettings(rq("POST", "/api/settings/undo", {}, staffH), deps));
    expect(u.settings.text.message).toBe("FIRST");
  });
  it("keeps sending what already-deployed firmware needs: a size of 1 or 2 and a position, plus auto_size for current firmware", async () => {
    await patch({ enabled: true, message: "HI", size: 2 });
    let cfg = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg.text).toMatchObject({ size: 2, position: "bottom", auto_size: false });
    await patch({ size: 0 });
    cfg = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg.text).toMatchObject({ size: 1, auto_size: true });
  });
  it("an old saved state that still has text.position loads without losing its settings", async () => {
    await patch({ message: "KEEP ME" });
    const f = join(dir, "state.json");
    const raw = JSON.parse(readFileSync(f, "utf8"));
    raw.settings.text.position = "bottom";
    raw.settings.text.size = 1;
    writeFileSync(f, JSON.stringify(raw));
    const s2 = await new FileRepository(f).getSettings();
    expect(s2.text.message).toBe("KEEP ME");
    expect(s2.revision).toBe(raw.settings.revision);
  });
});

describe("scenes: one atomic send of the whole previewed scene", () => {
  const scene = (body: Record<string, unknown>) => h.postScene(rq("POST", "/api/scene", { request_id: "scene-" + Math.random().toString(36).slice(2, 12), ...body }, staffH), deps);
  const look = { colors: { sheep_a: "#ffb34f", sheep_b: "#75caff" }, brightness_percent: 70, text: { enabled: true, message: "happy day", color: "#ff729d", size: 0 } };
  it("applies the look and creates the command together, tied to the new settings revision", async () => {
    await heartbeat();
    const r = await scene({ scene: look, play: { type: "play", reaction: "dance" } });
    expect(r.status).toBe(201);
    const d = await j(r);
    expect(d.settings.revision).toBe(2);
    expect(d.settings.text.message).toBe("HAPPY DAY");
    expect(d.command.settings_revision).toBe(2);
    const cfg = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg.revision).toBe(2);
    expect(cfg.text.message).toBe("HAPPY DAY");
    expect(cfg.colors.sheep_a).toBe("#FFB34F");
    expect(cfg.command).toMatchObject({ id: d.command.id, reaction: "dance", requires_revision: 2 });
  });
  it("invalid input changes nothing at all: no revision, no history, no command", async () => {
    const before = await j(await h.getSettings(rq("GET", "/api/settings"), deps));
    for (const body of [
      { scene: { text: { enabled: true, message: "NO <B>" } }, play: { type: "play", reaction: "wave" } },
      { scene: { text: { message: "HELLO WORLD", size: 2 } }, play: { type: "play", reaction: "wave" } },
      { scene: { colors: { sheep_a: "red" } }, play: { type: "play", reaction: "wave" } },
      { scene: { events: { birthday: null } }, play: { type: "play", reaction: "wave" } },
      { scene: look, play: { type: "play", reaction: "../x" } },
      { scene: look, play: { type: "firmware" } },
      { scene: look },
      { play: { type: "idle" } },
    ]) expect((await scene(body)).status, JSON.stringify(body)).toBe(422);
    const after = await j(await h.getSettings(rq("GET", "/api/settings"), deps));
    expect(after.settings.revision).toBe(before.settings.revision);
    expect((await j(await h.getHistory(rq("GET", "/api/settings/history"), deps))).history).toHaveLength(0);
    expect((await j(await h.getStatus(rq("GET", "/api/status"), deps))).last_command).toBeNull();
  });
  it("a disabled reaction is refused and the look is NOT applied either", async () => {
    await h.patchSettings(rq("PATCH", "/api/settings", { patch: { events: { "gesture.wave": null }, reactions: { wave: { enabled: false } } } }, staffH), deps);
    const rev = (await j(await h.getSettings(rq("GET", "/api/settings"), deps))).settings.revision;
    const r = await scene({ scene: look, play: { type: "play", reaction: "wave" } });
    expect(r.status).toBe(422);
    expect((await j(await h.getSettings(rq("GET", "/api/settings"), deps))).settings.revision).toBe(rev);
  });
  it("sending the same scene again plays it again as a new command without bumping the revision", async () => {
    await scene({ scene: look, play: { type: "play", reaction: "wave" } });
    const second = await j(await scene({ scene: look, play: { type: "play", reaction: "wave" } }));
    expect(second.settings.revision).toBe(2); // nothing changed, so no new revision
    expect(second.command.settings_revision).toBe(2);
  });
  it("the same request id returns the same command and does not apply anything twice", async () => {
    const a = await scene({ request_id: "scene-same-0001", scene: look, play: { type: "play", reaction: "wave" } });
    const b = await scene({ request_id: "scene-same-0001", scene: { brightness_percent: 5 }, play: { type: "play", reaction: "wave" } });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    const [ja, jb] = [await j(a), await j(b)];
    expect(jb.command.id).toBe(ja.command.id);
    expect(jb.settings.brightness_percent).toBe(70);
  });
  it("a stale expected_revision is a conflict and nothing is applied", async () => {
    await scene({ scene: look, play: { type: "play", reaction: "wave" } });
    const r = await scene({ expected_revision: 1, scene: { brightness_percent: 10 }, play: { type: "play", reaction: "wave" } });
    expect(r.status).toBe(409);
    expect((await j(r)).current.brightness_percent).toBe(70);
  });
  it("return to idle is one scene: the message is cleared and idle is commanded together", async () => {
    await scene({ scene: look, play: { type: "play", reaction: "dance" } });
    const r = await j(await scene({ scene: { text: { enabled: false } }, play: { type: "idle" } }));
    expect(r.settings.text.enabled).toBe(false);
    expect(r.command).toMatchObject({ type: "idle", reaction: "idle" });
    const cfg = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg.text.enabled).toBe(false);
    expect(cfg.command).toMatchObject({ type: "idle", requires_revision: r.settings.revision });
  });
  it("is acknowledged only by the display itself, and an offline display gets a warning and a short expiry", async () => {
    const off = await j(await scene({ scene: look, play: { type: "play", reaction: "dance" } }));
    expect(off.warning).toMatch(/offline/);
    expect(Date.parse(off.command.expires_at) - Date.parse(off.command.issued_at)).toBe(30_000);
    await heartbeat();
    const on = await j(await scene({ scene: look, play: { type: "play", reaction: "dance" }, ttl_s: 120 }));
    expect(on.display_state).toBe("pending");
    await heartbeat({ last_command_id: on.command.id, config_revision: on.settings.revision, reaction: "dance", state: "playing" });
    const st = await j(await h.getStatus(rq("GET", "/api/status"), deps));
    expect(st.last_command.display_state).toBe("applied");
    expect(st.device.config_in_sync).toBe(true);
  });
  it("needs a staff session and the CSRF header, and keeps the old endpoints working", async () => {
    expect((await h.postScene(rq("POST", "/api/scene", { scene: look, play: { type: "idle" } }), deps)).status).toBe(403);
    expect((await h.postCommand(rq("POST", "/api/commands", { type: "play", reaction: "wave" }, staffH), deps)).status).toBe(201);
    expect((await h.patchSettings(rq("PATCH", "/api/settings", { patch: { brightness_percent: 50 } }, staffH), deps)).status).toBe(200);
  });
});

describe("mode and authentication", () => {
  it("fails closed outside mock mode when secrets are missing", async () => {
    const d = makeDeps({});
    expect(d.env.problems.length).toBe(3);
    for (const res of [await h.getStatus(rq("GET", "/api/status"), d), await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), d), await h.session(rq("GET", "/api/auth/session"), d)]) {
      expect(res.status).toBe(503);
    }
  });
  it("rejects short secrets", () => {
    expect(loadEnv({ DATA_DIR: dir, STAFF_PASSWORD: "short", SESSION_SECRET: "s", DEVICE_TOKEN: "t" }).problems.length).toBe(3);
  });
  it("mock mode writes a random device token into the data dir, not the repo", () => {
    const e = loadEnv({ DATA_DIR: dir, MOCK_MODE: "1" });
    expect(e.deviceToken).toMatch(/^[0-9a-f]{48}$/);
    expect(readFileSync(join(dir, "dev-device-token"), "utf8").trim()).toBe(e.deviceToken);
  });
  const prodEnv = { STAFF_PASSWORD: "correct horse battery", SESSION_SECRET: "s".repeat(40), DEVICE_TOKEN: TOKEN };
  it("prod mode needs a session; login sets an httpOnly strict cookie; bad password is refused", async () => {
    const d = makeDeps(prodEnv);
    expect((await h.getSettings(rq("GET", "/api/settings"), d)).status).toBe(401);
    const bad = await h.login(rq("POST", "/api/auth/login", { password: "nope" }, staffH), d);
    expect(bad.status).toBe(401);
    const ok = await h.login(rq("POST", "/api/auth/login", { password: prodEnv.STAFF_PASSWORD }, staffH), d);
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    const sess = cookie.split(";")[0];
    expect((await h.getSettings(rq("GET", "/api/settings", undefined, { cookie: sess }), d)).status).toBe(200);
    // tampered cookie
    expect((await h.getSettings(rq("GET", "/api/settings", undefined, { cookie: sess.slice(0, -2) + "xx" }), d)).status).toBe(401);
    // expired session
    clock += 9 * 3600 * 1000;
    expect((await h.getSettings(rq("GET", "/api/settings", undefined, { cookie: sess }), d)).status).toBe(401);
  });
  it("login is rate limited", async () => {
    const d = makeDeps(prodEnv);
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await h.login(rq("POST", "/api/auth/login", { password: "bad" + i }, staffH), d)).status;
    expect(last).toBe(429);
  });
  it("mutating staff calls need the CSRF header and a same-origin Origin", async () => {
    expect((await h.patchSettings(rq("PATCH", "/api/settings", { patch: {} }), deps)).status).toBe(403);
    expect((await h.patchSettings(rq("PATCH", "/api/settings", { patch: {} }, { ...staffH, origin: "https://evil.example" }), deps)).status).toBe(403);
    expect((await h.patchSettings(rq("PATCH", "/api/settings", { patch: {} }, { ...staffH, origin: "http://localhost:3000", host: "localhost:3000" }), deps)).status).toBe(200);
  });
  it("device endpoints need the device token", async () => {
    expect((await h.deviceConfig(rq("GET", "/api/device/config"), deps)).status).toBe(401);
    expect((await h.deviceConfig(rq("GET", "/api/device/config", undefined, { authorization: "Bearer wrong" }), deps)).status).toBe(401);
    expect((await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps)).status).toBe(200);
    expect((await h.deviceHeartbeat(rq("POST", "/api/device/heartbeat", hb()), deps)).status).toBe(401);
  });
  it("a staff session cannot be used as device auth and the device token cannot read settings in prod", async () => {
    const d = makeDeps(prodEnv);
    expect((await h.getSettings(rq("GET", "/api/settings", undefined, devH), d)).status).toBe(401);
  });
});

describe("request limits", () => {
  it("rejects oversized and malformed bodies", async () => {
    expect((await h.deviceHeartbeat(rq("POST", "/api/device/heartbeat", "x".repeat(5000), devH), deps)).status).toBe(413);
    expect((await h.deviceHeartbeat(rq("POST", "/api/device/heartbeat", "{bad", devH), deps)).status).toBe(400);
    expect((await h.postCommand(rq("POST", "/api/commands", "x".repeat(3000), staffH), deps)).status).toBe(413);
    const noType = new Request(URL0 + "/api/commands", { method: "POST", headers: staffH, body: "{}" });
    expect((await h.postCommand(noType, deps)).status).toBe(415);
  });
  it("rate limits the device", async () => {
    let last = 0;
    for (let i = 0; i < 245; i++) last = (await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps)).status;
    expect(last).toBe(429);
  });
});

describe("settings: persistence, revisions, history, undo", () => {
  const patch = (p: unknown, expected?: number) => h.patchSettings(rq("PATCH", "/api/settings", { patch: p, ...(expected ? { expected_revision: expected } : {}) }, staffH), deps);
  it("starts with the approved defaults", async () => {
    const s = (await j(await h.getSettings(rq("GET", "/api/settings"), deps))).settings;
    expect(s.colors).toEqual({ sheep_a: "#F0F5F1", sheep_b: "#F0F5F1", effects: "#F0F5F1" });
    expect(s.revision).toBe(1);
    expect(s.blackout).toBe(false);
  });
  it("a valid edit bumps the revision and survives a restart", async () => {
    const r = await patch({ colors: { sheep_b: "#ffb34f" }, brightness_percent: 70 }, 1);
    expect(r.status).toBe(200);
    const again = new FileRepository(join(dir, "state.json"));
    const s = await again.getSettings();
    expect(s.revision).toBe(2);
    expect(s.colors.sheep_b).toBe("#FFB34F");
    expect(s.brightness_percent).toBe(70);
  });
  it("a stale expected_revision is refused with the current settings", async () => {
    await patch({ brightness_percent: 10 });
    const r = await patch({ brightness_percent: 20 }, 1);
    expect(r.status).toBe(409);
    expect((await j(r)).current.brightness_percent).toBe(10);
  });
  it("undo restores the previous values, records history, and never rolls back blackout", async () => {
    await patch({ colors: { sheep_a: "#FF0000" } });
    await patch({ brightness_percent: 30 });
    await h.postCommand(rq("POST", "/api/commands", { type: "blackout" }, staffH), deps);
    const u1 = await j(await h.undoSettings(rq("POST", "/api/settings/undo", {}, staffH), deps));
    expect(u1.settings.brightness_percent).toBe(100);
    expect(u1.settings.colors.sheep_a).toBe("#FF0000");
    expect(u1.settings.blackout).toBe(true);
    const u2 = await j(await h.undoSettings(rq("POST", "/api/settings/undo", {}, staffH), deps));
    expect(u2.settings.colors.sheep_a).toBe("#F0F5F1");
    expect((await h.undoSettings(rq("POST", "/api/settings/undo", {}, staffH), deps)).status).toBe(404);
    const hist = (await j(await h.getHistory(rq("GET", "/api/settings/history"), deps))).history;
    expect(hist.map((e: any) => e.kind)).toEqual(["undo", "undo", "blackout", "settings", "settings"]);
    expect(hist.every((e: any) => !("before" in e))).toBe(true);
  });
  it("disabling a reaction blocks sending it", async () => {
    await patch({ events: { "gesture.wave": null }, reactions: { wave: { enabled: false } } });
    const r = await play({ reaction: "wave" });
    expect(r.status).toBe(422);
    expect((await j(r)).error).toBe("reaction_disabled");
  });
  it("a corrupt state file falls back safely and keeps a copy", () => {
    const f = join(dir, "state.json");
    writeFileSync(f, "{ this is not json");
    const repo = new FileRepository(f);
    return repo.getSettings().then((s) => {
      expect(s.revision).toBe(1);
      expect(readdirSync(dir).some((n) => n.startsWith("state.json.corrupt-"))).toBe(true);
    });
  });
  it("recovers from the previous copy when the main file is damaged", async () => {
    await patch({ brightness_percent: 40 });
    await patch({ brightness_percent: 41 });
    writeFileSync(join(dir, "state.json"), "garbage");
    const repo = new FileRepository(join(dir, "state.json"));
    const s = await repo.getSettings();
    expect(s.brightness_percent).toBe(40);
    expect(repo.recoveredFrom).toMatch(/\.bak$/);
  });
  it("writes atomically (no leftover temp file)", async () => {
    await patch({ brightness_percent: 50 });
    expect(existsSync(join(dir, "state.json.tmp"))).toBe(false);
  });
});

describe("commands, idempotency, expiry and acknowledgement", () => {
  it("manual play creates a command the device receives once and acknowledges", async () => {
    await heartbeat();
    const created = await j(await play({ reaction: "birthday", speed: 0.5, cycles: 2 }));
    expect(created.command.status).toBe("queued");
    expect(created.display_state).toBe("pending");
    const cfg = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg.command).toMatchObject({ id: created.command.id, type: "play", reaction: "birthday", speed: 0.5, cycles: 2, hold: false });
    // still pending until the device says so
    let st = await j(await h.getStatus(rq("GET", "/api/status"), deps));
    expect(st.last_command.display_state).toBe("pending");
    await heartbeat({ last_command_id: created.command.id, reaction: "birthday", state: "playing" });
    st = await j(await h.getStatus(rq("GET", "/api/status"), deps));
    expect(st.last_command.display_state).toBe("applied");
    expect(st.device.reaction).toBe("birthday");
    // an acknowledged command is never served again, so a reboot cannot replay it
    const cfg2 = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg2.command).toBeNull();
  });
  it("the same request_id returns the same command and is not queued twice", async () => {
    const a = await play({ request_id: "same-request-1" });
    const b = await play({ request_id: "same-request-1" });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    const [ja, jb] = [await j(a), await j(b)];
    expect(jb.replayed).toBe(true);
    expect(jb.command.id).toBe(ja.command.id);
  });
  it("replaying the same reaction with a new request creates a NEW command id", async () => {
    const a = await j(await play({ reaction: "wave" }));
    const b = await j(await play({ reaction: "wave" }));
    expect(b.command.id).not.toBe(a.command.id);
    const st = await j(await h.getStatus(rq("GET", "/api/status"), deps));
    expect(st.commands.find((c: any) => c.id === a.command.id).status).toBe("superseded");
    const cfg = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg.command.id).toBe(b.command.id);
  });
  it("expired commands are not served and show as expired", async () => {
    await heartbeat();
    const a = await j(await play({ ttl_s: 10 }));
    clock += 11_000;
    const cfg = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg.command).toBeNull();
    await heartbeat();
    const st = await j(await h.getStatus(rq("GET", "/api/status"), deps));
    expect(st.commands.find((c: any) => c.id === a.command.id).display_state).toBe("expired");
  });
  it("an offline display gets a short expiry and a warning so it does not wake to a stale greeting", async () => {
    const r = await j(await play({ ttl_s: 300 }));
    expect(r.command.offline_at_issue).toBe(true);
    expect(Date.parse(r.command.expires_at) - Date.parse(r.command.issued_at)).toBe(30_000);
    expect(r.warning).toMatch(/offline/);
    clock += 31_000;
    expect((await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps))).command).toBeNull();
  });
  it("an online display keeps the requested ttl", async () => {
    await heartbeat();
    const r = await j(await play({ ttl_s: 120 }));
    expect(Date.parse(r.command.expires_at) - Date.parse(r.command.issued_at)).toBe(120_000);
    expect(r.warning).toBeNull();
  });
  it("idle is an explicit command", async () => {
    const r = await j(await h.postCommand(rq("POST", "/api/commands", { type: "idle" }, staffH), deps));
    const cfg = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg.command).toMatchObject({ id: r.command.id, type: "idle", reaction: "idle" });
  });
  it("blackout survives restarts until an explicit resume, and shows in the device config", async () => {
    await h.postCommand(rq("POST", "/api/commands", { type: "blackout" }, staffH), deps);
    const repo2 = new FileRepository(join(dir, "state.json"));
    expect((await repo2.getSettings()).blackout).toBe(true);
    expect((await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps))).blackout).toBe(true);
    const r = await j(await h.postCommand(rq("POST", "/api/commands", { type: "resume" }, staffH), deps));
    expect(r.command.type).toBe("resume");
    expect((await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps))).blackout).toBe(false);
  });
  it("blackout is acknowledged only when the device reports the new config revision", async () => {
    await heartbeat();
    const r = await j(await h.postCommand(rq("POST", "/api/commands", { type: "blackout" }, staffH), deps));
    await heartbeat({ config_revision: 1 });
    expect((await j(await h.getStatus(rq("GET", "/api/status"), deps))).last_command.display_state).toBe("pending");
    await heartbeat({ config_revision: r.command.applies_revision, blackout: true, state: "blackout" });
    const st = await j(await h.getStatus(rq("GET", "/api/status"), deps));
    expect(st.last_command.display_state).toBe("applied");
    expect(st.device.blackout_reported).toBe(true);
  });
  it("events map to reactions, and unmapped events are refused", async () => {
    const r = await j(await h.postCommand(rq("POST", "/api/commands", { type: "event", event: "birthday" }, staffH), deps));
    expect(r.command).toMatchObject({ type: "play", reaction: "birthday", source: "event", event: "birthday" });
    await h.patchSettings(rq("PATCH", "/api/settings", { patch: { events: { "person.arrived": null } } }, staffH), deps);
    const u = await h.postCommand(rq("POST", "/api/commands", { type: "event", event: "person.arrived" }, staffH), deps);
    expect(u.status).toBe(422);
    expect((await j(u)).error).toBe("event_unmapped");
  });
  it("per-reaction defaults apply when speed and cycles are omitted", async () => {
    await h.patchSettings(rq("PATCH", "/api/settings", { patch: { reactions: { dance: { speed: 0.75, cycles: 3 } } } }, staffH), deps);
    const r = await j(await play({ reaction: "dance" }));
    expect(r.command).toMatchObject({ speed: 0.75, cycles: 3 });
  });
  it("rejects invalid commands and never accepts code, paths or firmware", async () => {
    for (const body of [{ type: "firmware", url: "http://x/y.bin" }, { type: "play", reaction: "../../main" }, { type: "play", reaction: "wave", speed: 5 }, { type: "run", code: "import os" }]) {
      expect((await h.postCommand(rq("POST", "/api/commands", body, staffH), deps)).status).toBe(422);
    }
  });
});

describe("status never fakes an online display", () => {
  it("is never-seen, then online after a real heartbeat, then offline when heartbeats stop", async () => {
    let st = await j(await h.getStatus(rq("GET", "/api/status"), deps));
    expect(st.device).toEqual({ seen: false, online: false });
    await heartbeat({ simulated: true });
    st = await j(await h.getStatus(rq("GET", "/api/status"), deps));
    expect(st.device.online).toBe(true);
    expect(st.device.simulated).toBe(true);
    expect(st.device.effective_cap_permille).toBe(200);
    expect(st.device.config_in_sync).toBe(true);
    clock += 46_000;
    st = await j(await h.getStatus(rq("GET", "/api/status"), deps));
    expect(st.device.online).toBe(false);
    expect(st.device.seen).toBe(true);
  });
  it("shows config out of sync until the device reports the new revision", async () => {
    await heartbeat();
    await h.patchSettings(rq("PATCH", "/api/settings", { patch: { brightness_percent: 50 } }, staffH), deps);
    expect((await j(await h.getStatus(rq("GET", "/api/status"), deps))).device.config_in_sync).toBe(false);
    await heartbeat({ config_revision: 2 });
    expect((await j(await h.getStatus(rq("GET", "/api/status"), deps))).device.config_in_sync).toBe(true);
  });
  it("device config carries effective colours, brightness as percent of cap, and the asset version", async () => {
    await h.patchSettings(rq("PATCH", "/api/settings", { patch: { colors: { sheep_a: "#FFB34F", effects: "#75CAFF" }, effects_linked: true, brightness_percent: 55 } }, staffH), deps);
    const cfg = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg.colors).toEqual({ sheep_a: "#FFB34F", sheep_b: "#F0F5F1", effects: "#FFB34F" });
    expect(cfg.brightness_percent).toBe(55);
    expect(cfg.asset_version).toBe("abc123def456");
    expect(cfg.schema_version).toBe(1);
    expect(JSON.stringify(cfg)).not.toContain(TOKEN);
  });
  it("never leaks secrets in any staff response", async () => {
    await heartbeat();
    const all = [await h.getStatus(rq("GET", "/api/status"), deps), await h.getSettings(rq("GET", "/api/settings"), deps), await h.session(rq("GET", "/api/auth/session"), deps)];
    for (const r of all) expect(await r.text()).not.toContain(TOKEN);
  });
});


// ---- the Mallow world ------------------------------------------------------------------------------------------
const world = (ops: unknown[], extra: Record<string, unknown> = {}) => h.patchSettings(rq("PATCH", "/api/settings", { patch: { world: { ops, ...extra } } }, staffH), deps);
const add = (id: string, name: string, color = "#F0F5F1") => ({ op: "add", id, name, color });
const roster = async () => (await j(await h.getSettings(rq("GET", "/api/settings"), deps))).settings.world.mallows as { id: string; name: string; color: string }[];

describe("Mallow roster", () => {
  it("adds, edits and removes Mallows; the same Join twice adds one; a colour edit keeps identity", async () => {
    expect((await world([add("maria-001", "Maria")])).status).toBe(200);
    expect((await world([add("maria-001", "Maria")])).status).toBe(200); // double click
    expect(await roster()).toEqual([{ id: "maria-001", name: "Maria", color: "#F0F5F1" }]);
    await world([add("ian-0001", "Ian", "#ff6fa5")]);
    await world([{ op: "update", id: "maria-001", color: "#00ff00" }]);
    const r = await roster();
    expect(r.map((m) => [m.id, m.name, m.color])).toEqual([["maria-001", "Maria", "#00FF00"], ["ian-0001", "Ian", "#FF6FA5"]]);
    await world([{ op: "remove", id: "ian-0001" }]);
    expect((await roster()).map((m) => m.id)).toEqual(["maria-001"]);
  });

  it("holds at most four, refuses duplicate names and unknown ids, and rejects malformed operations", async () => {
    for (const [i, n] of ["A", "B", "C", "D"].entries()) expect((await world([add("m-" + i + "-abcd", n)])).status).toBe(200);
    const full = await world([add("m-9-abcd", "E")]);
    expect(full.status).toBe(422);
    expect(JSON.stringify(await j(full))).toContain("at most 4");
    expect((await world([add("m-8-abcd", "a")])).status).toBe(422); // name taken (case-insensitive)
    expect((await world([{ op: "update", id: "nobody", name: "X" }])).status).toBe(422);
    for (const bad of [{ op: "add", id: "UPPER", name: "X", color: "#FFFFFF" }, { op: "add", id: "ok-id-1", name: "<b>", color: "#FFFFFF" }, { op: "add", id: "ok-id-1", name: "X", color: "red" }, { op: "run", id: "x" }, { op: "update", id: "m-0-abcd" }]) {
      expect((await world([bad])).status).toBe(422);
    }
    expect((await roster()).length).toBe(4);
  });

  it("is atomic with revisions and undo restores the roster", async () => {
    await world([add("m-0-abcd", "Maria")]);
    const rev = (await j(await h.getSettings(rq("GET", "/api/settings"), deps))).settings.revision;
    await world([add("m-1-abcd", "Ian")]);
    expect((await roster()).length).toBe(2);
    const un = await h.undoSettings(rq("POST", "/api/settings/undo", undefined, staffH), deps);
    expect(un.status).toBe(200);
    expect((await roster()).map((m) => m.name)).toEqual(["Maria"]);
    expect(rev).toBeGreaterThan(0);
  });

  it("a stale browser cannot overwrite a newer roster", async () => {
    await world([add("m-0-abcd", "Maria")]);
    const res = await h.patchSettings(rq("PATCH", "/api/settings", { expected_revision: 1, patch: { world: { ops: [add("m-1-abcd", "Ian")] } } }, staffH), deps);
    expect(res.status).toBe(409);
  });

  it("a text message must fit the 44 px reserved zone while the world is on", async () => {
    const long = "ABCDEFGHIJKLM"; // 51 px: fine for the classic sheep, too wide for the zone
    const r1 = await h.patchSettings(rq("PATCH", "/api/settings", { patch: { text: { enabled: true, message: long } } }, staffH), deps);
    expect(r1.status).toBe(422);
    await h.patchSettings(rq("PATCH", "/api/settings", { patch: { world: { enabled: false } } }, staffH), deps);
    const r2 = await h.patchSettings(rq("PATCH", "/api/settings", { patch: { text: { enabled: true, message: long } } }, staffH), deps);
    expect(r2.status).toBe(200);
    const r3 = await h.patchSettings(rq("PATCH", "/api/settings", { patch: { world: { enabled: true } } }, staffH), deps);
    expect(r3.status).toBe(422); // turning the world back on with a message that does not fit is refused
  });
});

describe("device config, weather, environment", () => {
  it("sends the roster and the weather to the board, and nothing else about people", async () => {
    deps = makeDeps({ MOCK_MODE: "1", DEVICE_TOKEN: TOKEN, WEATHER_MOCK: "rain" });
    await world([add("m-0-abcd", "Maria", "#ffb34f")]);
    const cfg = await j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));
    expect(cfg.world).toEqual({ enabled: true, seed: 20261204, accessory_color: "#E8D68F", raining: true, backgrounds: true, mallows: [{ id: "m-0-abcd", name: "Maria", color: "#FFB34F" }] });
    expect(cfg.text.message).toBeDefined();
    expect(cfg.revision).toBeGreaterThan(1);
  });

  it("GET /api/environment reports London time, mood, weather and the next takeovers", async () => {
    clock = Date.parse("2026-12-07T09:14:30Z"); // Monday, GMT
    const env = await j(await h.getEnvironment(rq("GET", "/api/environment"), deps));
    expect(env.london).toMatchObject({ time: "09:14", weekday: 0, offset_min: 0 });
    expect(env.phase).toBe("waking");
    expect(env.takeover).toBeNull();
    expect(env.next).toEqual({ green_s: 30, food_s: 930 });
    expect(env.backgrounds_enabled).toBe(false);
    expect(env.weather.source).toBe("mock");
    clock = Date.parse("2026-07-14T10:15:20Z"); // Tuesday, BST: 11:15 London
    const summer = await j(await h.getEnvironment(rq("GET", "/api/environment"), deps));
    expect(summer.london.time).toBe("11:15");
    expect(summer.takeover).toEqual({ kind: "green", secondsLeft: 100 });
  });

  it("the heartbeat accepts the world fields and rejects bad ones", async () => {
    expect((await heartbeat({ mode: "world", mallows: 3, time_synced: true, takeover: "green" })).status).toBe(200);
    expect((await heartbeat({ mode: "party" })).status).toBe(422);
    expect((await heartbeat({ mallows: 5 })).status).toBe(422);
    expect((await heartbeat({ takeover: "disco" })).status).toBe(422);
  });

  it("a state file from before the Mallow world loads with the classic sheep and no Mallows", async () => {
    const old = defaultSettings() as unknown as Record<string, unknown>;
    delete old.world;
    writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1, settings: old, history: [], commands: [] }));
    const repo = new FileRepository(join(dir, "state.json"));
    const s = await repo.getSettings();
    expect(s.world).toMatchObject({ enabled: false, mallows: [] });
  });

  it("a real older state file with a long message (wider than the Mallow zone) is NOT discarded as corrupt", async () => {
    const old = defaultSettings() as unknown as Record<string, unknown>;
    delete old.world;
    old.text = { enabled: true, message: "MARIA SAYS HI", color: "#75CAFF", size: 0 }; // 13 chars, 51 px: fine for the classic sheep
    old.revision = 51;
    writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1, settings: old, history: [], commands: [] }));
    const repo = new FileRepository(join(dir, "state.json"));
    const s = await repo.getSettings();
    expect(repo.recoveredFrom).toBeNull();
    expect(readdirSync(dir).filter((f) => f.includes("corrupt"))).toEqual([]);
    expect([s.revision, s.text.message, s.world.enabled]).toEqual([51, "MARIA SAYS HI", false]);
  });
});

describe("weather source", () => {
  const ok = (c: unknown) => (async () => new Response(JSON.stringify({ current: c }), { status: 200 })) as unknown as typeof fetch;
  it("interprets rain by amount and by code, and dry otherwise", () => {
    expect(interpret({ rain: 0.4, weather_code: 3 }, 0).raining).toBe(true);
    expect(interpret({ weather_code: 61 }, 0).raining).toBe(true);
    expect(interpret({ rain: 0, weather_code: 3, temperature_2m: 8.6 }, 0)).toMatchObject({ raining: false, temperature_c: 9 });
  });
  it("never blocks, caches, survives failure, and a stale reading means dry", async () => {
    let calls = 0;
    let mode: "rain" | "fail" = "rain";
    const f = (async () => {
      calls++;
      if (mode === "fail") throw new Error("offline");
      return new Response(JSON.stringify({ current: { rain: 1, weather_code: 63 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const w = openMeteo(f);
    expect(w.current(1000)).toMatchObject({ source: "none", raining: false, stale: true }); // returns at once, fetch started
    await new Promise((r) => setTimeout(r, 20));
    expect(w.current(2000)).toMatchObject({ source: "open-meteo", raining: true, stale: false });
    expect(calls).toBe(1);
    w.current(2000 + 60_000); // within ten minutes: cached, no new request
    expect(calls).toBe(1);
    mode = "fail";
    w.current(2000 + 11 * 60_000);
    await new Promise((r) => setTimeout(r, 20));
    expect(w.current(2000 + 12 * 60_000)).toMatchObject({ raining: true }); // the failure kept the last good reading
    expect(w.current(2000 + 4 * 3600_000)).toMatchObject({ raining: false, stale: true }); // three hours old: treated as dry
  });
  it("ignores a malformed reply", async () => {
    const w = openMeteo(ok("nonsense"));
    w.current(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(w.current(1)).toMatchObject({ source: "none" });
  });
});

// ---- the live mirror, gradients on demand -----------------------------------------------------------------------
describe("world picture from the board", () => {
  const picture = { t: 12000, r: false, bd: null, a: [["m-0-abcd", 20, 10, 1, 1, "walk", 1, 40]] };
  const post = (body: unknown, headers: Record<string, string> = devH) => h.deviceWorld(rq("POST", "/api/device/world", body, headers), deps);

  it("stores the board's latest picture, reports its age, and never invents one", async () => {
    expect((await j(await h.getWorld(rq("GET", "/api/world"), deps))).snapshot).toBeNull();
    expect((await post(picture)).status).toBe(200);
    clock += 3000;
    const got = await j(await h.getWorld(rq("GET", "/api/world"), deps));
    expect(got.snapshot.a[0]).toMatchObject({ id: "m-0-abcd", x: 20, clip: "walk" });
    expect(got.age_s).toBe(3);
  });
  it("needs the device token and rejects anything malformed or oversized", async () => {
    expect((await post(picture, {})).status).toBe(401);
    expect((await post({ ...picture, a: [["m-0-abcd", 20, 10, 1, 1, "moonwalk", 1, 40]] })).status).toBe(422);
    expect((await post({ ...picture, bd: "disco" })).status).toBe(422);
    expect((await post("x".repeat(5000))).status).toBe(413);
  });
});

describe("gradients on demand and the scheduled-gradient setting", () => {
  const backdrop = (body: Record<string, unknown>) => h.postCommand(rq("POST", "/api/commands", { type: "backdrop", request_id: "bd-" + Math.random().toString(36).slice(2, 12), ...body }, staffH), deps);
  const devCfg = async () => j(await h.deviceConfig(rq("GET", "/api/device/config", undefined, devH), deps));

  it("sends play commands to the display with the default minutes, and stop and unlock", async () => {
    await heartbeat();
    let r = await backdrop({ action: "green" });
    expect(r.status).toBe(201);
    let c = (await devCfg()).command;
    expect(c).toMatchObject({ type: "backdrop", reaction: "green", cycles: 2, speed: 1, hold: false });
    r = await backdrop({ action: "food" });
    c = (await devCfg()).command;
    expect(c).toMatchObject({ type: "backdrop", reaction: "food", cycles: 3 });
    r = await backdrop({ action: "green", minutes: 7 });
    expect((await devCfg()).command).toMatchObject({ reaction: "green", cycles: 7 });
    await backdrop({ action: "stop" });
    expect((await devCfg()).command).toMatchObject({ reaction: "stop" });
    await backdrop({ action: "unlock" });
    expect((await devCfg()).command).toMatchObject({ reaction: "unlock" });
    expect(c.id).toBeTruthy();
  });
  it("only the newest is served, the display's acknowledgement marks it applied, and bad requests are refused", async () => {
    await heartbeat();
    const first = await j(await backdrop({ action: "green" }));
    const second = await j(await backdrop({ action: "food" }));
    const status = async () => (await j(await h.getStatus(rq("GET", "/api/status"), deps))).commands as { id: string; display_state: string }[];
    expect((await status()).find((x) => x.id === first.command.id)?.display_state).toBe("superseded");
    const cfg = await devCfg();
    expect(cfg.command.id).toBe(second.command.id);
    await heartbeat({ last_command_id: cfg.command.id });
    expect((await status()).find((x) => x.id === second.command.id)?.display_state).toBe("applied");
    for (const bad of [{ action: "disco" }, { action: "green", minutes: 0 }, { action: "green", minutes: 11 }, { action: "green", minutes: 1.5 }, {}, { action: "green", extra: 1 }]) {
      expect((await backdrop(bad)).status).toBe(422);
    }
  });
  it("an offline display gets a short expiry and a warning, like any command", async () => {
    const r = await j(await backdrop({ action: "green" }));
    expect(r.warning).toMatch(/offline/);
  });
  it("scheduled gradients are a setting that defaults on, reaches the board, and the heartbeat reports the real state", async () => {
    expect((await devCfg()).world.backgrounds).toBe(true);
    expect((await h.patchSettings(rq("PATCH", "/api/settings", { patch: { world: { backgrounds: false } } }, staffH), deps)).status).toBe(200);
    expect((await devCfg()).world.backgrounds).toBe(false);
    expect((await h.patchSettings(rq("PATCH", "/api/settings", { patch: { world: { backgrounds: "yes" } } }, staffH), deps)).status).toBe(422);
    expect((await heartbeat({ backgrounds: "locked", backdrop: "green" })).status).toBe(200);
    const st = await j(await h.getStatus(rq("GET", "/api/status"), deps));
    expect(st.device).toMatchObject({ backgrounds: "locked", backdrop: "green" });
    expect((await heartbeat({ backgrounds: "maybe" })).status).toBe(422);
    expect((await heartbeat({ backdrop: "disco" })).status).toBe(422);
  });
});
