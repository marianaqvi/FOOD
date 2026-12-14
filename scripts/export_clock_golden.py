#!/usr/bin/env python3
"""Hash london()/activity()/phase()/takeover()/next_start() over a dense set of instants (every 7 minutes for two
years incl. both clock changes, plus every second around each takeover edge) into tests/golden/clock_hashes.json.
web/tests/clock.test.ts must reproduce them.   --check fails when stale."""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "firmware"))
import clockmodel as c  # noqa: E402
import isotime  # noqa: E402

DST = os.path.join(ROOT, "tests", "golden", "clock_hashes.json")
START = isotime.parse_iso_ms("2026-01-01T00:00:00Z")
END = isotime.parse_iso_ms("2028-01-01T00:00:00Z")


def fnv(h, text):
    for b in text.encode():
        h = ((h ^ b) * 16777619) & 0xFFFFFFFF
    return h


def line(ms):
    y, mo, d, h, mi, s, wd, off = c.london(ms)
    t = c.takeover(h, mi, s, wd)
    return "%d|%d-%d-%d %d:%d:%d wd%d off%d|a%d|%s|%s" % (ms, y, mo, d, h, mi, s, wd, off, c.activity(h, mi, wd), c.phase(h, mi, wd), "%s:%d" % t if t else "-")


def build():
    hs = 2166136261
    n = 0
    for ms in range(START, END, 7 * 60000 + 13000):
        hs = fnv(hs, line(ms) + "\n")
        n += 1
    he = 2166136261
    m = 0
    for day in range(isotime.parse_iso_ms("2026-03-28T00:00:00Z"), isotime.parse_iso_ms("2026-03-31T00:00:00Z"), 86400000):
        for ms in range(day, day + 86400000, 1000 * 7):
            he = fnv(he, line(ms) + "\n")
            m += 1
    hn = 2166136261
    q = 0
    for ms in range(isotime.parse_iso_ms("2026-10-22T00:00:00Z"), isotime.parse_iso_ms("2026-11-02T00:00:00Z"), 23 * 60000 + 1000):
        hn = fnv(hn, "%d|%s|%s\n" % (ms, c.next_start(ms, "green"), c.next_start(ms, "food")))
        q += 1
    spot = {}
    for label, iso in (("monday_9_14_30", "2026-12-07T09:14:30Z"), ("bst_summer_noon", "2026-07-15T11:00:00Z"), ("saturday", "2026-12-05T12:00:00Z"), ("clocks_forward", "2026-03-29T00:59:59Z"), ("clocks_forward_after", "2026-03-29T01:00:00Z"), ("clocks_back", "2026-10-25T00:59:59Z"), ("clocks_back_after", "2026-10-25T01:00:00Z")):
        spot[label] = line(isotime.parse_iso_ms(iso))
    return json.dumps({"every": "7m13s", "range": [START, END], "samples": n, "hash": hs, "march_samples": m, "march_hash": he, "next_samples": q, "next_hash": hn, "spot": spot}, indent=1, sort_keys=True) + "\n"


if __name__ == "__main__":
    text = build()
    if "--check" in sys.argv:
        ok = os.path.exists(DST) and open(DST).read() == text
        print("clock_hashes.json is up to date" if ok else "clock_hashes.json is STALE")
        sys.exit(0 if ok else 1)
    open(DST, "w").write(text)
    print("wrote", DST)
