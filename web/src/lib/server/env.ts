// Environment and mode. Fails CLOSED: outside explicit mock mode the server refuses to serve
// unless real secrets are configured. No secret has a default and none is ever returned to the browser.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Env {
  mode: "mock" | "prod";
  staffPassword: string | null;
  sessionSecret: string | null;
  deviceToken: string | null;
  deviceId: string;
  dataDir: string;
  allowedOrigins: string[];
  weather: "live" | "rain" | "clear"; // WEATHER_MOCK=rain|clear forces the weather (development and tests)
  /** "office": no sign-in, anyone on the same network as the display (ACCESS=office, the owner's choice); "password": staff sign-in. */
  access: "office" | "password";
  officeNetworks: string[];
  liveUrl: string | null; // the message relay phones connect to (wss://... hosted); null = ws://<this host>:9001
  liveUser: string;
  livePassword: string | null;
  problems: string[]; // why the server is not usable (prod mode only)
}

export function loadEnv(e: Record<string, string | undefined> = process.env): Env {
  const mock = e.MOCK_MODE === "1";
  const dataDir = e.DATA_DIR || join(process.cwd(), ".data");
  const problems: string[] = [];
  let deviceToken = e.DEVICE_TOKEN || null;
  if (mock && !deviceToken) {
    // Dev convenience: a random token kept in the git-ignored data dir, never in the repo.
    const f = join(dataDir, "dev-device-token");
    mkdirSync(dataDir, { recursive: true });
    if (!existsSync(f)) writeFileSync(f, randomBytes(24).toString("hex"), { mode: 0o600 });
    deviceToken = readFileSync(f, "utf8").trim();
  }
  const access: "office" | "password" = e.ACCESS === "office" ? "office" : "password";
  let livePassword = e.LIVE_PASSWORD || null;
  if (mock && !livePassword) {
    const f = join(dataDir, "relay-key");
    mkdirSync(dataDir, { recursive: true });
    if (!existsSync(f)) writeFileSync(f, randomBytes(18).toString("hex"), { mode: 0o600 });
    livePassword = readFileSync(f, "utf8").trim();
  }
  if (!mock) {
    if (access === "password" && (!e.STAFF_PASSWORD || e.STAFF_PASSWORD.length < 12)) problems.push("STAFF_PASSWORD (12+ chars) is not set");
    if (access === "password" && (!e.SESSION_SECRET || e.SESSION_SECRET.length < 32)) problems.push("SESSION_SECRET (32+ chars) is not set");
    if (!deviceToken || deviceToken.length < 32) problems.push("DEVICE_TOKEN (32+ chars) is not set");
  }
  return {
    mode: mock ? "mock" : "prod",
    staffPassword: e.STAFF_PASSWORD || null,
    sessionSecret: e.SESSION_SECRET || null,
    deviceToken,
    deviceId: e.DEVICE_ID || "reception-1",
    dataDir,
    weather: e.WEATHER_MOCK === "rain" ? "rain" : e.WEATHER_MOCK === "clear" ? "clear" : "live",
    access,
    officeNetworks: (e.OFFICE_NETWORKS || "").split(",").map((s) => s.trim()).filter(Boolean),
    liveUrl: e.LIVE_URL || null,
    liveUser: e.LIVE_USER || "phone",
    livePassword,
    allowedOrigins: (e.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),
    problems,
  };
}
