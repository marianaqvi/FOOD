#!/usr/bin/env python3
"""Scripted Bounce games and This or That scenes run by the firmware, saved as hashes the web tests must reproduce.

    python3 scripts/export_games_golden.py          write tests/golden/games_hashes.json
    python3 scripts/export_games_golden.py --check  fail if the file is out of date
"""
import hashlib
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "firmware"))
import bounce  # noqa: E402
import vote  # noqa: E402

OUT = os.path.join(ROOT, "tests", "golden", "games_hashes.json")
COLOUR = "#C5F66B"


def digest(value):
    return hashlib.sha256(json.dumps(value, separators=(",", ":")).encode()).hexdigest()[:16]


def tidy(groups):
    return [[sorted(set(p)), c, t] for p, c, t in groups]


def follow(m):
    """A player that chases the ball, so the game lasts and speeds up."""
    ball = m.ball[0] + bounce.SUB
    mine = m.x + 9 * bounce.SUB // 2
    return bounce.RIGHT if ball > mine + 128 else bounce.LEFT if ball < mine - 128 else 0


def run_bounce(seed, name, steps, script):
    m = bounce.Bounce(seed, name)
    hashes, held, most = [], [], 0
    for i in range(steps):
        mask = follow(m) if script == "follow" else [1, 4, 0, 8, 8, 4][(i // 11) % 6]
        held.append(mask)
        m.set_input(0, mask)
        if i == 70 and script != "follow":
            m.pause(True)
        if i == 95 and script != "follow":
            m.pause(False)
        m.step()
        most = max(most, len(set(p for g in bounce.groups(m.view(), [COLOUR]) for p in g[0])))
        if i % 25 == 24:
            v = m.view()
            hashes.append(digest([v["p"], v["t"], v["a"], v["o"], v["s"], v["y"], v["c"], v["n"], tidy(bounce.groups(v, [COLOUR]))]))
    assert most <= 281
    return {"seed": seed, "name": name, "steps": steps, "script": script, "held": held, "hashes": hashes, "final": {"p": m.phase, "s": m.score}}


PEOPLE = [{"c": "#C5F66B", "s": -1}, {"c": "#6FC3FF", "s": -1}, {"c": "#B59AE8", "s": -1}, {"c": "#FF6FA5", "s": -1}]


def run_vote(question, left, right, changes, people, steps):
    s = vote.Vote("0a0b0c0d")
    data = {"q": question, "l": left, "r": right, "m": [dict(p) for p in PEOPLE[:people]]}
    s.set(data)
    hashes = []
    for i in range(steps):
        for who, side in changes.get(i, []):
            data["m"][who]["s"] = side
            s.set(data)
        s.step()
        g, q = s.groups()
        lit = len(set(p for x in g for p in x[0]))
        assert lit <= 281 and len(q) <= 120, (lit, len(q))
        if i % 10 == 9:
            hashes.append(digest([tidy(g), sorted(set(q))]))
    return {"question": question, "left": left, "right": right, "people": PEOPLE[:people], "steps": steps,
            "changes": {str(k): v for k, v in changes.items()}, "hashes": hashes}


def build():
    return {
        "colour": COLOUR,
        "bounce": [run_bounce(3, "Maria", 2400, "follow"), run_bounce(20261214, "A very long name indeed", 400, "fixed")],
        "vote": [
            run_vote("PIZZA OR SUSHI?", "NO", "YES", {20: [[0, 1]], 40: [[1, 0]], 60: [[2, 1], [3, 1]], 120: [[0, 0]]}, 4, 260),
            run_vote("SHOULD WE HAVE THE BIG LUNCH ON FRIDAY", "WWWWW", "MMMMM", {30: [[1, 1]]}, 4, 300),
            run_vote("TEA?", "TEA", "NO", {10: [[0, 0]]}, 1, 80),
        ],
    }


if __name__ == "__main__":
    data = json.dumps(build(), indent=None, separators=(",", ":")) + "\n"
    if "--check" in sys.argv:
        with open(OUT) as fh:
            same = fh.read() == data
        print("games golden up to date" if same else "games golden is OUT OF DATE")
        sys.exit(0 if same else 1)
    with open(OUT, "w") as fh:
        fh.write(data)
    for s in build()["bounce"]:
        print("bounce seed %s: %s" % (s["seed"], s["final"]))
