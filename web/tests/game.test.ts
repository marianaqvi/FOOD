import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { validateHeartbeat } from "../src/lib/schema";
import { loadEnv } from "../src/lib/server/env";
import { FileRepository } from "../src/lib/server/file-repository";
import * as h from "../src/lib/server/handlers";
import { RateLimiter } from "../src/lib/server/rate-limit";
import { mockWeather } from "../src/lib/server/weather";

const A = "phone-aaaaaaaaaaaaaaaa";
const B = "phone-bbbbbbbbbbbbbbbb";
const C = "phone-cccccccccccccccc";

let now = Date.UTC(2026, 11, 14, 11, 0, 0);
let d: h.Deps;
let token = "";

const beat = (extra: Record<string, unknown> = {}) => ({
  fw_version: "i75w-0.6", asset_version: "x", config_revision: 1, last_command_id: null, reaction: null, state: "idle", blackout: false,
  brightness_permille: 800, effective_cap_permille: 800, uptime_s: 5, mode: "world", games: true, game: null, ...extra,
});
const dev = (path: string, body?: unknown) =>
  new Request(`http://x${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const heartbeat = async (extra?: Record<string, unknown>) => expect((await h.deviceHeartbeat(dev("/api/device/heartbeat", beat(extra)), d)).status).toBe(200);
const config = async () => (await h.deviceConfig(dev("/api/device/config"), d)).json();
const staffReq = (phone: string, body?: unknown, path = "/api/game") =>
  new Request(`http://x${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-phone": phone, "x-requested-with": "control-room", "content-type": "application/json", origin: "http://x", host: "x" },
    body: body ? JSON.stringify(body) : undefined,
  });
const view = async (phone: string) => (await h.getGame(staffReq(phone), d)).json();
const act = async (phone: string, body: unknown) => {
  const r = await h.postGame(staffReq(phone, body), d);
  return { status: r.status, body: await r.json() };
};
const claim = async (phone: string, id: string) => expect((await h.postRoster(staffReq(phone, { action: "claim", id }, "/api/roster"), d)).status).toBe(200);

beforeEach(async () => {
  now = Date.UTC(2026, 11, 14, 11, 0, 0);
  const dir = mkdtempSync(join(tmpdir(), "game-"));
  const env = loadEnv({ MOCK_MODE: "1", DATA_DIR: dir });
  token = env.deviceToken!;
  d = { env, repo: new FileRepository(join(dir, "state.json")), limiter: new RateLimiter(), now: () => now, assetVersion: () => "x", weather: mockWeather("clear") };
  await d.repo.patchSettings({ world: { ops: [{ op: "add", id: "zoe", name: "Zoe", color: "#FF6FA5" }, { op: "add", id: "john", name: "John", color: "#6FC3FF" }, { op: "add", id: "kit", name: "Kit", color: "#7BE08A" }] } }, { actor: "t", now });
});

describe("tennis matches", () => {
  it("will not start until the display can play, and needs a Mallow of your own", async () => {
    expect((await view(A)).board).toBe("offline");
    await heartbeat({ games: undefined });
    expect((await view(A)).board).toBe("old");
    await heartbeat();
    expect((await act(A, { action: "start", mode: "solo" })).status).toBe(403);
    await claim(A, "zoe");
    const r = await act(A, { action: "start", mode: "solo" });
    expect(r.status).toBe(200);
    expect(r.body.match).toMatchObject({ mode: "solo", seat: 0, phase: "starting" });
    expect(r.body.match.players.map((p: { name: string }) => p.name)).toEqual(["Zoe", "Computer"]);
  });

  it("tells the board who plays, with a key only that phone also has", async () => {
    await heartbeat();
    await claim(A, "zoe");
    await claim(B, "john");
    const first = await act(A, { action: "start", mode: "versus" });
    expect(first.body.match.phase).toBe("waiting");
    expect((await config()).game).toBeUndefined();
    expect((await view(B)).match.key).toBeNull();
    const second = await act(B, { action: "join" });
    const game = (await config()).game;
    expect(game.p.map((p: { n: string }) => p.n)).toEqual(["Zoe", "John"]);
    expect(game.p[0].k).toBe(first.body.match.key);
    expect(game.p[1].k).toBe(second.body.match.key);
    expect(JSON.stringify((await view(C)).match)).not.toContain(game.p[0].k);
  });

  it("is one match at a time; only players can end it", async () => {
    await heartbeat();
    await claim(A, "zoe");
    await claim(B, "john");
    await claim(C, "kit");
    await act(A, { action: "start", mode: "versus" });
    await act(B, { action: "join" });
    expect((await act(C, { action: "start", mode: "solo" })).body.errors[0]).toMatch(/in progress/);
    expect((await act(C, { action: "join" })).status).toBe(409);
    await act(C, { action: "exit" });
    expect((await view(C)).match).not.toBeNull();
    await act(B, { action: "exit" });
    expect((await view(C)).match).toBeNull();
    expect((await config()).game).toBeUndefined();
  });

  it("finishes when the board says so and remembers the result for a minute", async () => {
    await heartbeat();
    await claim(A, "zoe");
    const id = (await act(A, { action: "start", mode: "solo" })).body.match.id;
    await heartbeat({ game: { id, phase: "play", score: [2, 1], winner: -1, why: null } });
    expect((await view(A)).match).toMatchObject({ phase: "play", score: [2, 1] });
    await heartbeat({ game: { id, phase: "done", score: [5, 1], winner: 0, why: "score" } });
    const v = await view(A);
    expect(v.match).toBeNull();
    expect(v.last).toMatchObject({ score: [5, 1], winner: 0, why: "score" });
    now += 61_000;
    await heartbeat();
    expect((await view(A)).last).toBeNull();
  });

  it("never gets stuck: nobody joins, a phone vanishes, the display goes quiet", async () => {
    await heartbeat();
    await claim(A, "zoe");
    await act(A, { action: "start", mode: "versus" });
    for (let i = 0; i < 7; i++) {
      now += 10_000;
      await heartbeat();
      await view(A);
    }
    expect((await view(A)).last).toMatchObject({ why: "alone" });

    await act(A, { action: "start", mode: "solo" });
    now += 13_000; // the board never mentions it
    await heartbeat();
    expect((await view(A)).last).toMatchObject({ why: "display" });

    const id = (await act(A, { action: "start", mode: "solo" })).body.match.id;
    await heartbeat({ game: { id, phase: "play", score: [0, 0], winner: -1, why: null } });
    now += 31_000; // the phone has gone
    await heartbeat({ game: { id, phase: "play", score: [0, 0], winner: -1, why: null } });
    expect((await view(C)).match).toBeNull();

    await act(A, { action: "start", mode: "solo" });
    now += 60_000; // the display has gone
    expect((await view(C)).board).toBe("offline");
    expect((await view(C)).match).toBeNull();
  });

  it("accepts only a well-formed game report from the board", () => {
    expect(validateHeartbeat(beat({ game: { id: "../../x", phase: "play", score: [0, 0], winner: -1, why: null } })).ok).toBe(false);
    expect(validateHeartbeat(beat({ game: { id: "0123abcd", phase: "cheat", score: [0, 0], winner: -1, why: null } })).ok).toBe(false);
    expect(validateHeartbeat(beat({ game: { id: "0123abcd", phase: "done", score: [5, 0], winner: 0, why: "score" } })).ok).toBe(true);
  });
});
