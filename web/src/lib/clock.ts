// London local time, the working-day schedule and the activity level. TWIN of firmware/clockmodel.py (integer
// maths, same rules); tests/golden/clock_hashes.json keeps them identical, including across daylight saving.
export const QUIET = 10;
export const WEEKEND = 20;
export const GREEN_S = 120;
export const FOOD_S = 180;

const DAY_MS = 86400000;
const floorDiv = (a: number, b: number) => Math.floor(a / b);

export function daysFromCivil(y: number, m: number, d: number): number {
  if (m <= 2) y -= 1;
  const era = floorDiv(y >= 0 ? y : y - 399, 400);
  const yoe = y - era * 400;
  const mp = m > 2 ? m - 3 : m + 9;
  const doy = floorDiv(153 * mp + 2, 5) + d - 1;
  const doe = yoe * 365 + floorDiv(yoe, 4) - floorDiv(yoe, 100) + doy;
  return era * 146097 + doe - 719468;
}
export function civilFromDays(z: number): [number, number, number] {
  z += 719468;
  const era = floorDiv(z >= 0 ? z : z - 146096, 146097);
  const doe = z - era * 146097;
  const yoe = floorDiv(doe - floorDiv(doe, 1460) + floorDiv(doe, 36524) - floorDiv(doe, 146096), 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + floorDiv(yoe, 4) - floorDiv(yoe, 100));
  const mp = floorDiv(5 * doy + 2, 153);
  const d = doy - floorDiv(153 * mp + 2, 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [m <= 2 ? y + 1 : y, m, d];
}
const weekday = (days: number) => (((days + 3) % 7) + 7) % 7; // 0 = Monday
function lastSunday(y: number, m: number): number {
  return 31 - ((weekday(daysFromCivil(y, m, 31)) + 1) % 7);
}
export function londonOffsetMin(utcMs: number): number {
  const y = civilFromDays(floorDiv(utcMs, DAY_MS))[0];
  const start = (daysFromCivil(y, 3, lastSunday(y, 3)) * 24 + 1) * 3600000;
  const end = (daysFromCivil(y, 10, lastSunday(y, 10)) * 24 + 1) * 3600000;
  return utcMs >= start && utcMs < end ? 60 : 0;
}
export interface London {
  year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number; offsetMin: number;
}
export function london(utcMs: number): London {
  const off = londonOffsetMin(utcMs);
  const local = utcMs + off * 60000;
  const days = floorDiv(local, DAY_MS);
  const rem = floorDiv(local - days * DAY_MS, 1000);
  const [year, month, day] = civilFromDays(days);
  return { year, month, day, hour: floorDiv(rem, 3600), minute: floorDiv(rem, 60) % 60, second: rem % 60, weekday: weekday(days), offsetMin: off };
}
export function activity(hour: number, minute: number, wd: number): number {
  if (wd >= 5) return WEEKEND;
  const m = hour * 60 + minute;
  if (m < 540) return QUIET;
  if (m < 570) return QUIET + floorDiv((m - 540) * 90, 30);
  if (m < WIND_START) return 100;
  if (m < WIND_START + 45) return 100 - floorDiv((m - WIND_START) * 90, 45);
  return QUIET;
}
export type Phase = "asleep" | "waking" | "active" | "winding_down" | "weekend";
export function phase(hour: number, minute: number, wd: number): Phase {
  if (wd >= 5) return "weekend";
  const m = hour * 60 + minute;
  if (m < 540 || m >= WIND_START + 45) return "asleep";
  if (m < 570) return "waking";
  if (m < WIND_START) return "active";
  return "winding_down";
}
export type Takeover = { kind: "green" | "food"; secondsLeft: number } | null;
export function takeover(hour: number, minute: number, second: number, wd: number): Takeover {
  if (wd >= 5) return null;
  const m = hour * 60 + minute;
  if (m < 555 || m >= 1020) return null;
  const r = minute % 15;
  const slot = minute - r;
  let length: number, kind: "green" | "food";
  if (slot === 15 || slot === 45) {
    length = GREEN_S;
    kind = "green";
  } else {
    length = FOOD_S;
    kind = "food";
    if (m - r === 540) return null;
  }
  const into = r * 60 + second;
  return into < length ? { kind, secondsLeft: length - into } : null;
}
export function nextStart(utcMs: number, kind: "green" | "food"): number | null {
  let t = (floorDiv(utcMs, 900000) + 1) * 900000;
  for (let i = 0; i < 10 * 96; i++) {
    const L = london(t);
    const m = L.hour * 60 + L.minute;
    if (L.weekday < 5 && m >= 555 && m < 1020) {
      if ((kind === "green" && (L.minute === 15 || L.minute === 45)) || (kind === "food" && (L.minute === 0 || L.minute === 30) && m !== 540)) return floorDiv(t - utcMs, 1000);
    }
    t += 900000;
  }
  return null;
}
export const nowActivity = (utcMs: number) => {
  const L = london(utcMs);
  return activity(L.hour, L.minute, L.weekday);
};
