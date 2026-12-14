#!/usr/bin/env python3
"""Replay scripted Mallow-world scenarios through firmware/world.py and the reference composer, and write
tests/golden/world_hashes.json. web/tests/world-parity.test.ts replays the SAME scenarios through the TypeScript
twin and must reproduce every hash: the browser preview and the board make identical decisions and frames.

    python3 scripts/export_world_golden.py            # regenerate
    python3 scripts/export_world_golden.py --check    # fail if the file is stale
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
sys.path.insert(0, os.path.join(ROOT, "firmware"))
import reference_renderer as rr  # noqa: E402
import world as w  # noqa: E402

DST = os.path.join(ROOT, "tests", "golden", "world_hashes.json")
COLOURS = {"a": "#F0F5F1", "b": "#FF6FA5", "c": "#7BE08A", "d": "#6FC3FF"}
TEXT = [[x, 30] for x in range(14, 50)] + [[x, 32] for x in range(20, 44)]
FRAME_EVERY = 25

SCENARIOS = [
    {"name": "boot_four", "seed": 7, "ticks": 6000, "events": [[0, "add", "a", False], [0, "add", "b", False], [0, "add", "c", False], [0, "add", "d", False]], "text_from": 3000},
    {"name": "day_with_join", "seed": 1, "ticks": 12000, "events": [
        [0, "add", "a", False], [0, "add", "b", False], [0, "add", "c", False], [400, "add", "d", True],
        [3000, "env", 100, True], [5000, "env", 10, False], [9000, "env", 100, False], [9500, "remove", "b"]], "text_from": 6000},
    {"name": "evening_start", "seed": 3, "ticks": 5000, "events": [[0, "env", 5, False], [0, "add", "a", False], [0, "add", "b", False],
        [1500, "env", 40, False], [2500, "env", 70, False], [3500, "env", 100, True]], "text_from": 99999},
]


def fnv(h, text):
    for b in text.encode():
        h = ((h ^ b) * 16777619) & 0xFFFFFFFF
    return h


def snap_str(world):
    return ";".join("%s,%d,%d,%d,%d,%s,%d" % row for row in world.snapshot())


def frame_str(world, text):
    groups = w.layers(world, COLOURS)
    px, info = rr.compose_world(groups, text, "#F0F5F1", 200, zone=w.ZONE)
    if px is None:
        return "REJECTED"
    body = ";".join("%d,%d,%d,%d,%d" % (x, y, c[0], c[1], c[2]) for (x, y), c in sorted(px.items(), key=lambda kv: (kv[0][1], kv[0][0])))
    return "L%d,T%d,C%d|%s" % (info["lit"], info["text"], info["cost"], body)


def run(sc):
    world = w.World(sc["seed"])
    ev = {}
    for e in sc["events"]:
        ev.setdefault(e[0], []).append(e[1:])
    trace = 2166136261
    frames = 2166136261
    checkpoints = {}
    peak = 0
    for t in range(sc["ticks"]):
        for op in ev.get(t, []):
            if op[0] == "add":
                world.add(op[1], op[2])
            elif op[0] == "env":
                world.set_env(op[1], op[2])
            elif op[0] == "remove":
                world.remove(op[1])
        world.step()
        s = snap_str(world)
        trace = fnv(trace, s + "\n")
        if t % 1000 == 999:
            checkpoints[str(t)] = s
        if t % FRAME_EVERY == 0:
            text = TEXT if t >= sc["text_from"] else None
            f = frame_str(world, text)
            frames = fnv(frames, f + "\n")
            if f != "REJECTED":
                peak = max(peak, int(f.split(",")[0][1:]))
    return {"trace_hash": trace, "frames_hash": frames, "checkpoints": checkpoints, "peak_lit": peak, "final": snap_str(world)}


def build():
    out = {"colours": COLOURS, "text": TEXT, "frame_every": FRAME_EVERY, "scenarios": []}
    for sc in SCENARIOS:
        d = dict(sc)
        d.update(run(sc))
        out["scenarios"].append(d)
    return json.dumps(out, indent=1, sort_keys=True) + "\n"


if __name__ == "__main__":
    text = build()
    if "--check" in sys.argv:
        ok = os.path.exists(DST) and open(DST).read() == text
        print("world_hashes.json is up to date" if ok else "world_hashes.json is STALE: run scripts/export_world_golden.py")
        sys.exit(0 if ok else 1)
    open(DST, "w").write(text)
    print("wrote", DST)
