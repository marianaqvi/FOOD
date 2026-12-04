#!/usr/bin/env python3
"""Export golden expectations from the Python reference renderer and the firmware layout engine so the
browser (web/tests/parity.test.ts) can be checked against them. Run after any intentional change:

    python3 scripts/export_golden.py            # rewrite tests/golden/render_hashes.json
    python3 scripts/export_golden.py --check    # fail if the file is stale

The file is NOT edited to make a failing test pass: every value is computed from the reference renderer
(composition, ownership, panel mapping) or the firmware layout engine (solver and controller).
"""
import hashlib
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "firmware"))
import fontdata  # noqa: E402,F401
import habitat  # noqa: E402
import pack_assets as pa  # noqa: E402
import reference_renderer as rr  # noqa: E402
import textlayout  # noqa: E402

OUT = os.path.join(os.path.dirname(HERE), "tests", "golden", "render_hashes.json")
COLOURS = ["#F0F5F1", "#FFB34F", "#75CAFF"]  # three distinct colours so layer order matters
SCALE = 100
TEXT_COLOUR = "#FF729D"
SAMPLES = [("idle", 0), ("birthday", 5), ("weather_rain", 3), ("dance", 9), ("weather_sun", 4), ("celebrate", 12), ("sunset", 7)]
MESSAGES = ["HELLO WORLD", "HI", "HAPPY BIRTHDAY", "OK!", "A-Z 0-9!?"]
TEXT_CASES = ["HELLO WORLD", "Hello World", "HI", "A-Z 0-9!?", "BIRTHDAY, SAM!", "OPEN: 9/5 + MORE", "HAPPY FRIDAY", "OK!", "WOW"]


def digest_rows(buf):
    return hashlib.sha256(bytes(c for row in buf for px in row for c in px)).hexdigest()[:16]


def digest_pts(pts):
    return hashlib.sha256(",".join(sorted("%d:%d" % p for p in pts)).encode()).hexdigest()[:16]


def controller_trace(script, samples, manifest):
    env_a, env_b = manifest["layout"]["a"], manifest["layout"]["b"]
    ctl = habitat.LayoutController("stacked")
    events = sorted([(t, 0, e) for t, e in script] + [(t, 1, None) for t in samples], key=lambda r: (r[0], r[1]))
    out = []
    for t, kind, e in events:
        if kind == 0:
            msg, rid = e
            pts = textlayout.layout(msg) if msg else []
            ctl.set_scene(t, habitat.text_box(pts, 64) if msg else None, env_a, env_b, manifest["layout"]["shared"].get(rid))
        else:
            a, b, s, vis = ctl.step(t)
            out.append([t, [list(a), list(b), list(s), vis], ctl.state])
    return out


def build():
    reactions, sha = pa.load_and_validate()
    with open(os.path.join(os.path.dirname(HERE), "firmware", "assets", "manifest.json")) as fh:
        manifest = json.load(fh)
    frames = {}
    by = {r["id"]: r for r in reactions}
    for r in reactions:
        for n, (_d, a, b, fx) in enumerate(r["frames"]):
            m = (a, b, fx)
            frames["%s:%d" % (r["id"], n)] = [
                digest_rows(rr.compose_logical(m, COLOURS, SCALE, rr.STACKED)),
                digest_rows(rr.compose_logical(m, COLOURS, SCALE, rr.SINGLE)),
            ]
    mapping = {}
    for top in (True, False):
        for rf in (True, False):
            for rb in (True, False):
                pts = [rr.logical_to_hardware(x, y, top_is_far=top, rotate_far=rf, rotate_board=rb) for y in range(64) for x in range(64)]
                mapping["%d%d%d" % (top, rf, rb)] = hashlib.sha256(",".join("%d:%d" % p for p in pts).encode()).hexdigest()[:16]
    env_a, env_b = manifest["layout"]["a"], manifest["layout"]["b"]
    scenes = []
    solver = []
    for msg in MESSAGES:
        pts = textlayout.layout(msg)
        box = habitat.text_box(pts, 64)
        for rid, n in SAMPLES:
            env_s = manifest["layout"]["shared"].get(rid)
            oa, ob, ex = habitat.solve("stacked", box, env_a, env_b, env_s)
            _d, a, b, fx = by[rid]["frames"][n]
            h = digest_rows(rr.compose_logical((a, b, fx), COLOURS, SCALE, rr.STACKED, oa, ob, ex, (pts, TEXT_COLOUR, box)))
            scenes.append({"message": msg, "reaction": rid, "frame": n, "hash": h})
            solver.append({"message": msg, "reaction": rid, "a": list(oa), "b": list(ob), "s": list(ex)})
    for rid, n in SAMPLES:  # no text, but sheep and shared effects displaced: a pure layout case
        _d, a, b, fx = by[rid]["frames"][n]
        h = digest_rows(rr.compose_logical((a, b, fx), COLOURS, SCALE, rr.STACKED, (32, -3), (-32, 35), (0, -9)))
        scenes.append({"message": None, "reaction": rid, "frame": n, "hash": h})
    t = [i * 25 for i in range(0, 120)]
    traces = {
        "appear": controller_trace([(0, ("HELLO WORLD", "idle"))], t, manifest),
        "appear_then_clear": controller_trace([(0, ("HELLO WORLD", "birthday")), (1000, (None, "birthday"))], t, manifest),
        "replace": controller_trace([(0, ("HELLO WORLD", "idle")), (1000, ("HI", "idle")), (1900, ("HELLO WORLD", "birthday"))], t, manifest),
        "clear_mid_transition": controller_trace([(0, ("HI", "idle")), (200, (None, "idle"))], t, manifest),
        "reaction_change": controller_trace([(0, ("HELLO WORLD", "idle")), (1000, ("HELLO WORLD", "weather_sun")), (2000, ("HELLO WORLD", "birthday"))], t, manifest),
    }
    texts = []
    for msg in TEXT_CASES:
        pts, size = textlayout.layout_sized(msg)
        texts.append({"message": msg, "size": size, "count": len(pts), "hash": digest_pts(pts)})
    return {
        "asset_version": sha[:12],
        "colours": COLOURS,
        "scale_permille": SCALE,
        "text_colour": TEXT_COLOUR,
        "columns": ["stacked_home", "single_home"],
        "hashes": frames,
        "mapping": mapping,
        "scenes": scenes,
        "solver": solver,
        "traces": traces,
        "text": texts,
        "envelopes": manifest["layout"],
    }


def main():
    text = json.dumps(build(), indent=0, sort_keys=False) + "\n"
    if "--check" in sys.argv:
        ok = os.path.exists(OUT) and open(OUT, encoding="utf-8").read() == text
        print("golden up to date" if ok else "golden STALE or missing: run scripts/export_golden.py")
        return 0 if ok else 1
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write(text)
    print("wrote %s (%d frames, %d scenes, %d traces)" % (OUT, len(json.loads(text)["hashes"]), len(json.loads(text)["scenes"]), len(json.loads(text)["traces"])))
    return 0


if __name__ == "__main__":
    sys.exit(main())
