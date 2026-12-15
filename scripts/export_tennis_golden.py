#!/usr/bin/env python3
"""Scripted tennis matches run by firmware/tennis.py, saved as hashes the web tests must reproduce exactly.

    python3 scripts/export_tennis_golden.py          write tests/golden/tennis_hashes.json
    python3 scripts/export_tennis_golden.py --check  fail if the file is out of date
"""
import hashlib
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "firmware"))
import tennis  # noqa: E402

OUT = os.path.join(ROOT, "tests", "golden", "tennis_hashes.json")
COLOURS = ["#C5F66B", "#B59AE8"]


def inputs(step, side, pattern):
    """A repeatable 'player': holds each mask of the pattern for 14 steps."""
    return pattern[(step // 14 + side * 3) % len(pattern)]


def digest(view):
    g = [[sorted(set(p)), c, t] for p, c, t in tennis.groups(view, COLOURS)]
    text = json.dumps([view["p"], view["t"], view["a"], view["b"], view["o"], view["s"], view["w"], view["y"], view["c"], g], separators=(",", ":"))
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def run(seed, solo, pattern, steps, actions):
    m = tennis.Match(seed, solo)
    hashes = []
    for i in range(steps):
        for side in (0, 1):
            m.set_input(side, inputs(i, side, pattern))
        a = actions.get(i)
        if a == "pause":
            m.pause(True)
        elif a == "resume":
            m.pause(False)
        elif a:
            m.end(a)
        m.step()
        if i % 25 == 24:
            hashes.append(digest(m.view()))
    v = m.view()
    return {"seed": seed, "solo": solo, "pattern": pattern, "steps": steps, "actions": {str(k): v for k, v in actions.items()}, "hashes": hashes, "final": {"p": v["p"], "s": v["s"], "w": v["w"]}}


def build():
    return {"colours": COLOURS, "scenarios": [
        run(1, True, [1, 0, 2, 9, 6, 2, 1, 0], 3000, {}),
        run(20261214, False, [2, 2, 1, 0, 4, 8, 1, 10], 3000, {}),
        run(77, False, [0], 400, {90: "pause", 130: "resume", 300: "left"}),
    ]}


if __name__ == "__main__":
    data = json.dumps(build(), indent=1) + "\n"
    if "--check" in sys.argv:
        with open(OUT) as fh:
            same = fh.read() == data
        print("tennis golden up to date" if same else "tennis golden is OUT OF DATE")
        sys.exit(0 if same else 1)
    with open(OUT, "w") as fh:
        fh.write(data)
    for s in build()["scenarios"]:
        print("seed %s: %s" % (s["seed"], s["final"]))
