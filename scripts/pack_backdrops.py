#!/usr/bin/env python3
"""Pack the converted gradient frames (assets/backdrops/*.bin, 64 x 64 RGB at 10 fps) for the board.

Every pixel is snapped to 40 steps per channel (the board's output at the background ceiling has 78, so the result differs
from the ideal by at most about one output level): runs become much longer (a frame needs roughly half as many span calls and
draws about twice as fast) and the palette fits one byte.

For each video this writes firmware/assets/backdrops/NAME.bdp, a palette-and-run-length format the board streams one frame
at a time (about 400 KB for both videos instead of 1.8 MB raw), writes the FOOD wordmark as runs into
firmware/wordmarkdata.py, and describes everything in assets/backdrops/manifest.json (hashes, frame counts, the
quantisation error, and what a FULL frame costs against the sheep-era aggregate budget; those cost numbers are computed
from pixel values, not measured current).

BDP2 file: b"BDP2", u16 frames, u8 colours, u32 worst_cost (the largest sum of r+g+b over the 4096 LEDs of any frame at full
colour), colours x 3 bytes of RGB at full video brightness, (frames + 1) u32 byte offsets from the start of the file, then per frame and per row: u8 run count, then (u8 palette index, u8 length) pairs.

    python3 scripts/pack_backdrops.py            # write
    python3 scripts/pack_backdrops.py --check    # fail if anything is stale
"""
import hashlib
import json
import os
import struct
import sys

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = os.path.join(ROOT, "assets", "backdrops")
SRC = {"green": "green-gradient.mp4", "food": "food-gradient.mp4"}
OUT = os.path.join(ROOT, "firmware", "assets", "backdrops")
WORDMARK_PY = os.path.join(ROOT, "firmware", "wordmarkdata.py")
FRAME = 64 * 64 * 3
sys.path.insert(0, os.path.join(ROOT, "firmware"))
import power  # noqa: E402

BG_BUDGET = power.BG_BUDGET
BUDGET = (281 + 120) * 3 * 51  # firmware/power.FRAME_BUDGET: sum of r+g+b over every lit pixel, after scaling


def sha(path):
    return hashlib.sha256(open(path, "rb").read()).hexdigest()[:16]


LEVELS = 40  # steps per channel in the packed file; the board's output at the background ceiling has more (78 at BG_PERMILLE 300), so the error is at most about one output level


def quantise(frames):
    """Snap every pixel to LEVELS steps per channel. Deterministic, no clustering. Raise LEVELS (and the palette index
    width) if the background ceiling is ever raised far beyond power.BG_PERMILLE 300."""
    q = np.rint(frames.astype(np.float64) * LEVELS / 255.0).astype(np.int32)  # 0..LEVELS per channel
    key = (q[..., 0] * 64 + q[..., 1]) * 64 + q[..., 2]
    uniq, inverse = np.unique(key.reshape(-1), return_inverse=True)
    if len(uniq) > 255:
        raise SystemExit("more than 255 distinct colours: lower LEVELS or widen the palette index")
    pal = np.stack([(uniq // 4096) % 64, (uniq // 64) % 64, uniq % 64], axis=1)
    pal = np.minimum(255, np.rint(pal * 255.0 / LEVELS)).astype(np.uint8)
    return pal, inverse.reshape(len(frames), 4096).astype(np.uint8)


def encode(pal, idx):
    n = len(idx)
    worst = int(pal.astype(np.int64).sum(1)[idx].sum(1).max())
    body, offs, pos = [], [], 0
    head_len = 4 + 2 + 1 + 4 + len(pal) * 3 + (n + 1) * 4
    for f in idx:
        offs.append(head_len + pos)
        out = bytearray()
        for y in range(64):
            row = f[y * 64:(y + 1) * 64]
            runs, x = [], 0
            while x < 64:
                x2 = x
                while x2 < 64 and row[x2] == row[x]:
                    x2 += 1
                runs.append((int(row[x]), x2 - x))
                x = x2
            out.append(len(runs))
            for c, ln in runs:
                out.append(c)
                out.append(ln)
        body.append(bytes(out))
        pos += len(out)
    offs.append(head_len + pos)
    return b"BDP2" + struct.pack("<HBI", n, len(pal), worst) + pal.tobytes() + struct.pack("<%dI" % (n + 1), *offs) + b"".join(body)


def decode(data):
    """The reference decoder the tests use: -> (palette array, indexes [frames][4096])."""
    n, k, _worst = struct.unpack_from("<HBI", data, 4)
    pal = np.frombuffer(data, dtype=np.uint8, count=k * 3, offset=11).reshape(k, 3)
    offs = struct.unpack_from("<%dI" % (n + 1), data, 11 + k * 3)
    frames = []
    for i in range(n):
        p = offs[i]
        f = []
        for _ in range(64):
            runs = data[p]
            p += 1
            for _ in range(runs):
                f.extend([data[p]] * data[p + 1])
                p += 2
        frames.append(f)
    return pal, np.array(frames, dtype=np.uint8)


def wordmark_module():
    wm = json.load(open(os.path.join(ROOT, "shared", "food_wordmark.json")))
    w, h = wm["width"], wm["height"]
    x0, y0 = (64 - w) // 2, (64 - h) // 2
    runs = []
    for y, row in enumerate(wm["rows"]):
        x = 0
        while x < w:
            if row[x] == "1":
                x2 = x
                while x2 < w and row[x2] == "1":
                    x2 += 1
                runs.append((x0 + x, y0 + y, x2 - x))
                x = x2
            else:
                x += 1
    return ("# firmware/wordmarkdata.py  (GENERATED by scripts/pack_backdrops.py from shared/food_wordmark.json, do not edit)\n"
            "# The FOOD wordmark centred on the 64 x 64 canvas as horizontal runs (x, y, length).\n"
            "WIDTH = %d\nHEIGHT = %d\nORIGIN = (%d, %d)\nRUNS = %r\n") % (w, h, x0, y0, tuple(runs))


def build_files():
    """-> {path: bytes} for everything this script owns."""
    files = {}
    info = {"width": 64, "height": 64, "fps": 10, "frame_bytes": FRAME, "frame_budget": BUDGET, "backdrops": {}}
    for name, video in SRC.items():
        raw = open(os.path.join(D, name + ".bin"), "rb").read()
        assert len(raw) % FRAME == 0, name
        n = len(raw) // FRAME
        frames = np.frombuffer(raw, dtype=np.uint8).reshape(n, 64, 64, 3)
        sums = [int(raw_sum) for raw_sum in frames.reshape(n, -1).astype(np.int64).sum(1)]  # r+g+b over all 4096 pixels, unscaled
        worst = max(sums)
        pal, idx = quantise(frames)
        data = encode(pal, idx)
        approx = pal[idx].reshape(n, 64, 64, 3).astype(np.int16)
        err = np.abs(approx - frames.astype(np.int16))  # at full brightness; at the ceiling the output is within one level of the ideal
        files[os.path.join(OUT, name + ".bdp")] = data
        info["backdrops"][name] = {
            "frames": n, "seconds": n / 10, "bytes": len(raw), "sha256": sha(os.path.join(D, name + ".bin")),
            "source": video, "source_sha256": sha(os.path.join(ROOT, "reference", "backdrop-videos", video)),
            "mean_cost_full": sum(sums) // n, "worst_cost_full": worst,
            "scale_that_fits_budget_permille": BUDGET * 1000 // worst,
            "board_worst_cost": int(pal.astype(np.int64).sum(1)[idx].sum(1).max()),
            "board_fit_permille": min(800, BG_BUDGET * 1000 // int(pal.astype(np.int64).sum(1)[idx].sum(1).max())),
            "board_file": "firmware/assets/backdrops/%s.bdp" % name, "board_bytes": len(data), "board_sha256": hashlib.sha256(data).hexdigest()[:16],
            "palette_colours": int(len(pal)), "quantisation_mean_abs_error": round(float(err.mean()), 3), "quantisation_max_abs_error": int(err.max()),
        }
    files[os.path.join(D, "manifest.json")] = (json.dumps(info, indent=1, sort_keys=True) + "\n").encode()
    files[WORDMARK_PY] = wordmark_module().encode()
    return files


if __name__ == "__main__":
    files = build_files()
    if "--check" in sys.argv:
        stale = [p for p, b in files.items() if not os.path.exists(p) or open(p, "rb").read() != b]
        print("backdrops are up to date" if not stale else "STALE: " + ", ".join(os.path.relpath(p, ROOT) for p in stale) + " (run scripts/pack_backdrops.py)")
        sys.exit(1 if stale else 0)
    os.makedirs(OUT, exist_ok=True)
    for p, b in files.items():
        open(p, "wb").write(b)
    print(files[os.path.join(D, "manifest.json")].decode())
