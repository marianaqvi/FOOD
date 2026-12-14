// London weather for the Mallow world. The SERVER fetches it; the board only ever receives "raining: true/false"
// in its config, so the board makes no weather requests and shares nothing. Open-Meteo needs no key and receives
// only the public coordinates of central London (no user data). Its free tier is for non-commercial use: revisit
// before a commercial deployment (docs/world-v2.md).
// The device poll never waits for this: current() returns what is cached and starts a refresh in the background.
export interface WeatherState {
  raining: boolean;
  description: string;
  temperature_c: number | null;
  observed_at: string | null;
  stale: boolean;
  source: "open-meteo" | "mock" | "none";
}
export interface WeatherSource {
  current(now: number): WeatherState;
}

const LONDON = { lat: 51.5074, lon: -0.1278 };
const URL_BASE = "https://api.open-meteo.com/v1/forecast";
const REFRESH_MS = 10 * 60_000;
const STALE_MS = 3 * 3600_000;
const TIMEOUT_MS = 4000;

const RAIN_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);
const WORDS: Record<number, string> = {
  0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Overcast", 45: "Fog", 48: "Fog", 51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle",
  61: "Light rain", 63: "Rain", 65: "Heavy rain", 71: "Light snow", 73: "Snow", 75: "Heavy snow", 80: "Showers", 81: "Showers", 82: "Heavy showers", 95: "Thunderstorm",
};

export interface OpenMeteoCurrent {
  time?: string;
  temperature_2m?: number;
  rain?: number;
  showers?: number;
  precipitation?: number;
  weather_code?: number;
}
/** Pure: turn one Open-Meteo "current" block into our state. */
export function interpret(c: OpenMeteoCurrent, fetchedAt: number): Omit<WeatherState, "stale" | "source"> {
  const code = typeof c.weather_code === "number" ? c.weather_code : -1;
  const wet = (c.rain ?? 0) + (c.showers ?? 0) > 0.1 || RAIN_CODES.has(code);
  return {
    raining: wet,
    description: wet ? WORDS[code] ?? "Rain" : WORDS[code] ?? "Dry",
    temperature_c: typeof c.temperature_2m === "number" ? Math.round(c.temperature_2m) : null,
    observed_at: new Date(fetchedAt).toISOString(),
  };
}

export function mockWeather(mode: string): WeatherSource {
  const raining = mode === "rain";
  return {
    current: (now) => ({ raining, description: raining ? "Rain (mock)" : "Dry (mock)", temperature_c: 9, observed_at: new Date(now).toISOString(), stale: false, source: "mock" }),
  };
}

export function openMeteo(fetcher: typeof fetch = fetch): WeatherSource {
  let last: { at: number; state: Omit<WeatherState, "stale" | "source"> } | null = null;
  let inflight = false;
  let nextTry = 0;
  async function refresh(now: number) {
    inflight = true;
    try {
      const url = `${URL_BASE}?latitude=${LONDON.lat}&longitude=${LONDON.lon}&current=temperature_2m,rain,showers,precipitation,weather_code&timezone=UTC`;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
      const res = await fetcher(url, { signal: ctl.signal, headers: { accept: "application/json" } });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`weather ${res.status}`);
      const body = (await res.json()) as { current?: OpenMeteoCurrent };
      if (!body.current || typeof body.current !== "object") throw new Error("weather: unexpected shape");
      last = { at: now, state: interpret(body.current, now) };
      nextTry = now + REFRESH_MS;
    } catch {
      nextTry = now + 60_000; // keep the last good reading and try again in a minute
    } finally {
      inflight = false;
    }
  }
  return {
    current(now) {
      if (!inflight && now >= nextTry) void refresh(now);
      if (!last) return { raining: false, description: "Weather unavailable", temperature_c: null, observed_at: null, stale: true, source: "none" };
      const stale = now - last.at > STALE_MS;
      return { ...last.state, raining: stale ? false : last.state.raining, stale, source: "open-meteo" };
    },
  };
}
