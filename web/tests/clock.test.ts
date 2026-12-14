import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { activity, london, nextStart, phase, takeover } from "../src/lib/clock";

const g = JSON.parse(readFileSync(resolve(__dirname, "../../tests/golden/clock_hashes.json"), "utf8"));
function fnv(h: number, text: string): number {
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h;
}
function line(ms: number): string {
  const L = london(ms);
  const t = takeover(L.hour, L.minute, L.second, L.weekday);
  return `${ms}|${L.year}-${L.month}-${L.day} ${L.hour}:${L.minute}:${L.second} wd${L.weekday} off${L.offsetMin}|a${activity(L.hour, L.minute, L.weekday)}|${phase(L.hour, L.minute, L.weekday)}|${t ? `${t.kind}:${t.secondsLeft}` : "-"}`;
}
const iso = (s: string) => Date.parse(s);

describe("London clock model, twin of firmware/clockmodel.py", () => {
  it("matches Python over two years, both clock changes and every takeover edge", () => {
    let h = 2166136261;
    let n = 0;
    for (let ms = g.range[0]; ms < g.range[1]; ms += 7 * 60000 + 13000) {
      h = fnv(h, line(ms) + "\n");
      n++;
    }
    expect(n).toBe(g.samples);
    expect(h).toBe(g.hash);
    let he = 2166136261;
    let m = 0;
    for (let day = iso("2026-03-28T00:00:00Z"); day < iso("2026-03-31T00:00:00Z"); day += 86400000) for (let ms = day; ms < day + 86400000; ms += 7000) {
      he = fnv(he, line(ms) + "\n");
      m++;
    }
    expect([m, he]).toEqual([g.march_samples, g.march_hash]);
    let hn = 2166136261;
    let q = 0;
    for (let ms = iso("2026-10-22T00:00:00Z"); ms < iso("2026-11-02T00:00:00Z"); ms += 23 * 60000 + 1000) {
      hn = fnv(hn, `${ms}|${nextStart(ms, "green")}|${nextStart(ms, "food")}\n`.replace(/null/g, "None"));
      q++;
    }
    expect([q, hn]).toEqual([g.next_samples, g.next_hash]);
  });

  it("spot checks agree with the exported lines and with the real clock changes", () => {
    for (const [label, expected] of Object.entries(g.spot as Record<string, string>)) {
      const ms = Number(expected.split("|")[0]);
      expect(line(ms), label).toBe(expected);
    }
    expect(london(iso("2026-03-29T01:00:00Z")).hour).toBe(2); // 01:00 GMT became 02:00 BST
    expect(london(iso("2026-10-25T01:00:00Z")).hour).toBe(1); // 02:00 BST became 01:00 GMT
  });

  it("schedule: green at :15 and :45 for 2 min, FOOD at :00 and :30 for 3 min, none at 09:00 or 17:00 or weekends", () => {
    expect(takeover(9, 0, 30, 0)).toBeNull();
    expect(takeover(9, 15, 0, 0)).toEqual({ kind: "green", secondsLeft: 120 });
    expect(takeover(9, 17, 0, 0)).toBeNull();
    expect(takeover(9, 30, 0, 0)).toEqual({ kind: "food", secondsLeft: 180 });
    expect(takeover(9, 33, 0, 0)).toBeNull();
    expect(takeover(16, 45, 0, 0)?.kind).toBe("green");
    expect(takeover(17, 0, 0, 0)).toBeNull();
    expect(takeover(10, 15, 0, 5)).toBeNull();
  });
});
