// Phones: places, regulars and guests, one phone per Mallow, midnight, and "you are too far".
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { loadEnv } from "@/lib/server/env";
import { FileRepository } from "@/lib/server/file-repository";
import * as h from "@/lib/server/handlers";
import { atOffice, clientIp, sameNetwork } from "@/lib/server/office";
import { RateLimiter } from "@/lib/server/rate-limit";
import { mockWeather } from "@/lib/server/weather";

const TOKEN = "t".repeat(40);
let clock: number;
let deps: h.Deps;
let dir: string;
const phone = (c: string) => c.repeat(32);
const make = (extra: Record<string, string> = {}): h.Deps => {
  dir = mkdtempSync(join(tmpdir(), "fr-"));
  const env = loadEnv({ DATA_DIR: dir, MOCK_MODE: "1", DEVICE_TOKEN: TOKEN, ...extra });
  return { env, repo: new FileRepository(join(dir, "state.json")), limiter: new RateLimiter(), now: () => clock, assetVersion: () => "abc", weather: mockWeather("clear") };
};
const rq = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost:3000" + path, { method, headers: { "x-requested-with": "control-room", "content-type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
const act = (who: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => h.postRoster(rq("POST", "/api/roster", body, { "x-phone": phone(who), ...headers }), deps);
const view = async (who: string) => (await h.getRoster(rq("GET", "/api/roster", undefined, { "x-phone": phone(who) }), deps)).json();
const enter = async (who: string, name: string) => act(who, { action: "join", name, color: "#ff6fa5" });

beforeEach(() => {
  clock = Date.parse("2026-12-14T10:00:00Z");
  deps = make();
});

describe("places: three regulars and one guest", () => {
  it("a new person takes the guest place first, then regular places, then the world is full", async () => {
    for (const [who, name] of [["a", "Maria"], ["b", "Ian"], ["c", "Zoe"], ["d", "John"]]) expect((await enter(who, name)).status).toBe(200);
    const v = await view("a");
    expect(v.mallows.map((m: { role: string }) => m.role)).toEqual(["guest", "regular", "regular", "regular"]);
    expect([v.full, v.places]).toEqual([true, 4]);
    const late = await enter("e", "Kay");
    expect(late.status).toBe(409);
    expect((await late.json()).errors[0]).toMatch(/full/);
    expect((await view("e")).me).toBeNull();
  });
  it("entering twice from one phone keeps one Mallow; duplicate names are refused", async () => {
    await enter("a", "Maria");
    await enter("a", "Someone else");
    expect((await view("a")).mallows.length).toBe(1);
    expect((await enter("b", "maria")).status).toBe(422);
  });
  it("places is a setting that can become five, and regulars stay capped at places minus one", async () => {
    await h.patchSettings(rq("PATCH", "/api/settings", { patch: { world: { places: 5 } } }), deps);
    for (const [who, name] of [["a", "A"], ["b", "B"], ["c", "C"], ["d", "D"], ["e", "E"]]) expect((await enter(who, name)).status).toBe(200);
    expect((await view("a")).full).toBe(true);
    const guest = (await view("a")).mallows.find((m: { role: string }) => m.role === "guest");
    expect((await act("b", { action: "role", id: guest.id, role: "regular" })).status).toBe(422); // four regulars already: one place is for a guest
    expect((await h.patchSettings(rq("PATCH", "/api/settings", { patch: { world: { places: 3 } } }), deps)).status).toBe(422); // five live there
  });
  it("marking works both ways, and a guest can leave but a regular cannot", async () => {
    await enter("a", "Maria");
    const id = (await view("a")).me;
    expect((await act("a", { action: "role", id, role: "regular" })).status).toBe(200);
    expect((await act("a", { action: "leave" })).status).toBe(403);
    await act("a", { action: "role", id, role: "guest" });
    expect((await act("a", { action: "leave" })).status).toBe(200);
    expect((await view("a")).mallows).toEqual([]);
  });
  it("guests are gone after midnight London time, regulars stay", async () => {
    await enter("a", "Guest");
    await enter("b", "Regular");
    clock = Date.parse("2026-12-14T23:59:00Z");
    expect((await view("a")).mallows.length).toBe(2);
    clock = Date.parse("2026-12-15T00:00:30Z");
    expect((await view("b")).mallows.map((m: { name: string }) => m.name)).toEqual(["Regular"]);
    clock = Date.parse("2026-07-01T22:59:00Z"); // summer: London midnight is 23:00 UTC
    deps = make();
    await enter("a", "Guest");
    clock = Date.parse("2026-07-01T23:00:30Z");
    expect((await view("a")).mallows).toEqual([]);
  });
});

describe("one phone per Mallow", () => {
  it("is taken while the phone is alive, free after 60 silent seconds, and a phone holds only one", async () => {
    await enter("a", "Maria");
    await enter("b", "Ian");
    const maria = (await view("a")).me;
    expect((await act("c", { action: "claim", id: maria })).status).toBe(409);
    clock += 30_000;
    await act("a", { action: "heartbeat" });
    clock += 45_000;
    expect((await act("c", { action: "claim", id: maria })).status).toBe(409); // heard from 45 s ago
    clock += 20_000;
    expect((await view("c")).mallows.find((m: { id: string }) => m.id === maria).taken).toBe(false);
    expect((await act("c", { action: "claim", id: maria })).status).toBe(200);
    expect((await view("a")).me).toBeNull();
    const ian = (await view("c")).mallows.find((m: { name: string }) => m.name === "Ian").id;
    clock += 61_000;
    await act("c", { action: "claim", id: ian });
    expect((await view("c")).mallows.filter((m: { mine: boolean }) => m.mine).length).toBe(1);
    await act("c", { action: "release" });
    expect((await view("c")).me).toBeNull();
  });
  it("rejects a missing phone id, unknown actions and extra fields", async () => {
    expect((await h.postRoster(rq("POST", "/api/roster", { action: "join", name: "x", color: "#ffffff" }), deps)).status).toBe(422);
    expect((await act("a", { action: "explode" })).status).toBe(422);
    expect((await act("a", { action: "release", extra: 1 })).status).toBe(422);
    expect((await act("a", { action: "claim", id: "nobody" })).status).toBe(404);
  });
});

describe("only from the office", () => {
  const board = () => h.deviceConfig(rq("GET", "/api/device/config", undefined, { authorization: `Bearer ${TOKEN}`, "x-forwarded-for": "203.0.113.7" }), deps);
  it("same network as the display is in; anywhere else is told it is too far", async () => {
    deps = make({ ACCESS: "office" });
    await board();
    expect((await act("a", { action: "join", name: "Maria", color: "#ffffff" }, { "x-forwarded-for": "203.0.113.7" })).status).toBe(200);
    const away = await act("b", { action: "join", name: "Ian", color: "#ffffff" }, { "x-forwarded-for": "198.51.100.20" });
    expect(away.status).toBe(403);
    expect((await away.json()).error).toBe("too_far");
    const s = await (await h.session(rq("GET", "/api/auth/session", undefined, { "x-forwarded-for": "198.51.100.20" }), deps)).json();
    expect(s).toMatchObject({ authenticated: false, too_far: true });
    expect((await h.getSettings(rq("GET", "/api/settings", undefined, { "x-forwarded-for": "198.51.100.20" }), deps)).status).toBe(403);
    expect((await h.getLive(rq("GET", "/api/live", undefined, { "x-forwarded-for": "198.51.100.20" }), deps)).status).toBe(403); // no relay password for outsiders
  });
  it("network rules: LAN by /24, public by address, IPv6 by /64, unknown is not the office", () => {
    expect(sameNetwork("192.168.0.20", "192.168.0.150")).toBe(true);
    expect(sameNetwork("192.168.1.20", "192.168.0.150")).toBe(false);
    expect(sameNetwork("2a00:23c4:1:2::5", "2a00:23c4:1:2:aaaa:bbbb:cccc:dddd")).toBe(true);
    expect(sameNetwork("2a00:23c4:1:3::5", "2a00:23c4:1:2::5")).toBe(false);
    expect(atOffice(null, "203.0.113.7")).toBe(false);
    expect(atOffice("198.51.100.1", null)).toBe(false);
    expect(atOffice("192.168.0.9", null)).toBe(true);
    expect(atOffice("2a00:23c4:9:9::1", "203.0.113.7", ["2a00:23c4:9:9"])).toBe(true);
    expect(clientIp(new Request("http://x", { headers: { "x-forwarded-for": "::ffff:192.168.0.9, 10.0.0.1" } }))).toBe("192.168.0.9");
  });
});
