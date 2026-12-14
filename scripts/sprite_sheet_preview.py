#!/usr/bin/env python3
"""Render the CANDIDATE small-sheep sprites next to the original for owner approval.
Throwaway preview tool: nothing here is installed on the board or used by tests until approved."""
import base64, json, struct, sys, zlib
import numpy as np

ROOT = __file__.rsplit("/scripts/", 1)[0]
orig = json.load(open(ROOT + "/assets/food_sheep_animation_assets.json"))


def omask(reaction, i):
    a = np.frombuffer(base64.b64decode(orig["animations"][reaction][i][1]), dtype=np.uint8).reshape(32, 8)
    m = np.unpackbits(a, axis=1)
    ys, xs = np.nonzero(m)
    return m[ys.min():ys.max() + 1, xs.min():xs.max() + 1]


def rows(s):
    return [[1 if c == "#" else 0 for c in r] for r in s.strip("\n").split("\n")]


# ---- candidate A: 9 x 9, outline sheep, two eyes, scalloped top, two feet -------------------------------
A = {
 "idle": """
##.....##
.#######.
#.......#
#.#...#.#
#.......#
#...#...#
.#.....#.
..#####..
..##.##..""",
 "blink": """
##.....##
.#######.
#.......#
#.......#
#.#...#.#
#...#...#
.#.....#.
..#####..
..##.##..""",
 "walk1": """
##.....##
.#######.
#.......#
#.#...#.#
#.......#
#...#...#
.#.....#.
..#####..
.##...##.""",
 "walk2": """
##.....##
.#######.
#.......#
#.#...#.#
#.......#
#...#...#
.#.....#.
..#####..
..#.#.#..""",
 "wave": """
##.....##.#
.#######.#.
#.......##.
#.#...#.#..
#.......#..
#...#...#..
.#.....#...
..#####....
..##.##....""",
 "dance": """
.##.....##
..#######.
.#.......#
.#.#...#.#
.#.......#
.#...#...#
..#.....#.
...#####..
..##.##...""",
 "bored": """
##.....##
.#######.
#.......#
#.......#
#.##.##.#
#.......#
.#.....#.
..#####..
..##.##..""",
 "sleep": """
...........
.#########.
#.........#
#..##.##..#
.#########.
.##.....##.""",
 "umbrella": """
..#####..
.#######.
....#....
##.....##
.#######.
#.#...#.#
#...#...#
.#.....#.
..#####..
..##.##..""",
}
# ---- candidate B: 11 x 10, closer to the original's proportions (head ring + nose) ---------------------
B = {
 "idle": """
##..#.#..##
.###...###.
#.........#
#..#####..#
#.#.....#.#
#.#.#.#.#.#
#..#####..#
.#.......#.
..#.#.#.#..
..##...##..""",
}
# ---- candidate C: 8 x 8, smallest that still has two eyes ----------------------------------------------
C = {
 "idle": """
#.....#.
.######.
#......#
#.#..#.#
#......#
.#....#.
..####..
..#..#..""".replace("#.....#.", "##....##"),
}


def png(path, img):
    h, w, _ = img.shape
    raw = b"".join(b"\x00" + img[y].tobytes() for y in range(h))
    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    open(path, "wb").write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def draw(canvas, m, ox, oy, S, col=(240, 245, 241)):
    for y, r in enumerate(m):
        for x, v in enumerate(r):
            canvas[oy + y * S + 1:oy + (y + 1) * S, ox + x * S + 1:ox + (x + 1) * S] = col if v else (22, 22, 22)


def sheet(sets, labels, path, S=14, gap=3):
    items = []
    for name, d in sets:
        for k, s in d.items():
            items.append((name + " " + k, rows(s) if isinstance(s, str) else s))
    W = 1400
    canvas = np.full((900, W, 3), 10, dtype=np.uint8)
    x = y = 12
    rowh = 0
    for label, m in items:
        m = np.array(m)
        h, w = m.shape
        if x + w * S > W - 12:
            x = 12
            y += rowh + 12
            rowh = 0
        draw(canvas, m, x, y, S)
        x += w * S + gap * S
        rowh = max(rowh, h * S)
    png(path, canvas[: y + rowh + 12])


if __name__ == "__main__":
    out = ROOT + "/docs/sprite-candidates"
    sheet([("orig", {"idle": omask("idle", 0), "wave": omask("wave", 8), "sleep": omask("sleep", 30), "rain": omask("weather_rain", 10)})], None, out + "/original.png", S=8)
    sheet([("A", A)], None, out + "/candidate_A_9x9.png", S=14)
    sheet([("A", {"idle": A["idle"]}), ("B", B), ("C", C), ("orig", {"o": omask("idle", 0)})], None, out + "/size_compare.png", S=14)
    print("ok")
