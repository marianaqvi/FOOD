import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_MALLOWS } from "../src/lib/schema";
import { closesAt } from "../src/lib/server/ballot";
import { loadEnv } from "../src/lib/server/env";
import { FileRepository } from "../src/lib/server/file-repository";
import * as h from "../src/lib/server/handlers";
import { RateLimiter } from "../src/lib/server/rate-limit";
import { mockWeather } from "../src/lib/server/weather";

const A = "phone-aaaaaaaaaaaaaaaa";
const B = "phone-bbbbbbbbbbbbbbbb";

let now = 0;
let d: h.Deps;
let token = "";
let path = "";

const env = () => loadEnv({ MOCK_MODE: "1", DATA_DIR: join(path, "..") });
const deps = (): h.Deps => ({ env: env(), repo: new FileRepository(path), limiter: new RateLimiter(), now: () => now, assetVersion: () => "x".repeat(12), weather: mockWeather("clear") });
const config = async () => (await h.deviceConfig(new Request("http://x/api/device/config", { headers: { authorization: `Bearer ${token}` } }), d)).json();
const staffReq = (phone: string, body?: unknown, url = "/api/vote") =>
  new Request(`http://x${url}`, {
    method: body ? "POST" : "GET",
    headers: { "x-phone": phone, "x-requested-with": "control-room", "content-type": "application/json", origin: "http://x", host: "x" },
    body: body ? JSON.stringify(body) : undefined,
  });
const view = async (phone: string) => (await h.getVote(staffReq(phone), d)).json();
const act = async (phone: string, body: unknown) => {
  const r = await h.postVote(staffReq(phone, body), d);
  return { status: r.status, body: await r.json() };
};
const claim = async (phone: string, id: string) => expect((await h.postRoster(staffReq(phone, { action: "claim", id }, "/api/roster"), d)).status).toBe(200);
const ask = async (q = "Pizza on Friday?") => (await act(A, { action: "add", q, left: "no", right: "yes" })).body.questions.at(-1).id as string;

beforeEach(async () => {
  now = Date.UTC(2026, 11, 14, 10, 0, 0); // 10:00 in London
  path = join(mkdtempSync(join(tmpdir(), "vote-")), "state.json");
  token = env().deviceToken!;
  d = deps();
  await d.repo.patchSettings({ world: { ops: [{ op: "add", id: "zoe", name: "Zoe", color: "#FF6FA5" }, { op: "add", id: "john", name: "John", color: "#6FC3FF" }] } }, { actor: "t", now });
});

describe("This or That", () => {
  it("takes a question, a vote from each Mallow, and lets them change their mind until Done", async () => {
    await claim(A, "zoe");
    await claim(B, "john");
    const id = await ask();
    await act(A, { action: "start", id });
    await act(A, { action: "vote", side: 1 });
    await act(B, { action: "vote", side: 1 });
    await act(B, { action: "vote", side: 0 });
    const vote = (await config()).vote;
    expect(vote).toMatchObject({ q: "PIZZA ON FRIDAY?", l: "NO", r: "YES" });
    expect(vote.id).toMatch(/^[0-9a-f]{8}$/);
    const side = Object.fromEntries(vote.m.map((m: { i: string; s: number }) => [m.i, m.s]));
    expect([side.zoe, side.john]).toEqual([1, 0]);
    const done = (await act(A, { action: "done" })).body;
    expect(done.active).toBeNull();
    expect(done.last.counts).toEqual([1, 1]);
    expect((await config()).vote).toBeUndefined();
    expect((await act(A, { action: "vote", side: 0 })).status).toBe(409);
  });

  it("closes by itself at midday London, summer or winter, and the time is a setting", async () => {
    expect(new Date(closesAt(now, "12:00")).toISOString()).toBe("2026-12-14T12:00:00.000Z");
    expect(new Date(closesAt(Date.UTC(2026, 6, 1, 14, 0, 0), "12:00")).toISOString()).toBe("2026-07-02T11:00:00.000Z");
    expect(new Date(closesAt(Date.UTC(2027, 2, 27, 13, 0, 0), "12:00")).toISOString()).toBe("2027-03-28T11:00:00.000Z"); // clocks go forward
    const id = await ask();
    await act(A, { action: "start", id });
    now = Date.UTC(2026, 11, 14, 12, 0, 1);
    expect((await view(A)).active).toBeNull();
    await act(A, { action: "time", close_time: "17:30" });
    await act(A, { action: "start", id });
    expect((await view(A)).active.closes_at).toBe(Date.UTC(2026, 11, 14, 17, 30, 0));
    expect((await act(A, { action: "time", close_time: "25:00" })).status).toBe(422);
  });

  it("survives a restart of the server", async () => {
    await claim(A, "zoe");
    await act(A, { action: "start", id: await ask() });
    await act(A, { action: "vote", side: 0 });
    d = deps();
    const v = await view(A);
    expect(v.active.q).toBe("PIZZA ON FRIDAY?");
    expect(v.active.people.find((p: { id: string }) => p.id === "zoe").side).toBe(0);
  });

  it("refuses rude, long, empty or unprintable words, and votes from nobody", async () => {
    for (const q of ["", "Q".repeat(41), "is this shit", "café?"]) expect((await act(A, { action: "add", q, left: "a", right: "b" })).status).toBe(422);
    expect((await act(A, { action: "add", q: "Fine?", left: "TOOLONG", right: "b" })).status).toBe(422);
    expect((await act(A, { action: "add", q: "Fine?", left: "a", right: "A" })).status).toBe(422);
    expect((await act(A, { action: "add", q: "Scunthorpe or Essex?", left: "a", right: "b" })).status).toBe(200);
    expect((await act(A, { action: "explode" })).status).toBe(422);
    expect((await act(A, { action: "constructor" })).status).toBe(422);
    const id = await ask();
    await act(A, { action: "start", id });
    expect((await act(B, { action: "vote", side: 1 })).status).toBe(403);
    await act(A, { action: "delete", id });
    const v = await view(A);
    expect([v.active, v.last]).toEqual([null, null]);
  });

  it("keeps the biggest possible message to the board inside its 4 KB limit", async () => {
    const extra = Array.from({ length: MAX_MALLOWS - 2 }, (_, i) => ({ op: "add" as const, id: `guest-${i}`, name: `WWWWWWWWW${i}`, color: "#7BE08A" }));
    expect(await d.repo.patchSettings({ world: { places: MAX_MALLOWS, ops: extra } }, { actor: "t", now })).toMatchObject({ ok: true });
    await d.repo.patchSettings({ text: { message: "A".repeat(12) } }, { actor: "t", now });
    await claim(A, "zoe");
    await act(A, { action: "start", id: (await act(A, { action: "add", q: "W".repeat(40), left: "WWWWW", right: "MMMMM" })).body.questions[0].id });
    const cfg = await config();
    expect(cfg.vote.m).toHaveLength(4);
    expect(JSON.stringify(cfg).length).toBeLessThan(3500);
  });
});

describe("Bounce", () => {
  const game = async (phone: string, body: unknown) => h.postGame(staffReq(phone, body, "/api/game"), d);
  it("is a one-player match the board is told the name for", async () => {
    await h.deviceHeartbeat(
      new Request("http://x/api/device/heartbeat", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ fw_version: "i75w-0.6", asset_version: "x", config_revision: 1, last_command_id: null, reaction: null, state: "idle", blackout: false, brightness_permille: 800, effective_cap_permille: 800, uptime_s: 5, mode: "world", games: true, game: null }),
      }),
      d,
    );
    await claim(A, "zoe");
    expect((await game(A, { action: "start", mode: "versus", kind: "bounce" })).status).toBe(422);
    expect((await game(A, { action: "start", mode: "solo", kind: "chess" })).status).toBe(422);
    const r = await (await game(A, { action: "start", mode: "solo", kind: "bounce" })).json();
    expect(r.match).toMatchObject({ kind: "bounce", seat: 0 });
    expect(r.match.players).toHaveLength(1);
    expect((await config()).game).toMatchObject({ kind: "bounce", p: [{ n: "Zoe" }] });
  });
});
