#!/usr/bin/env python3
"""App icons for the home screen: the canonical idle Mallow (never redrawn) scaled by whole pixels on black."""
import os
import struct
import sys
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "firmware"))
import mallowdata as md  # noqa: E402


def png(path, size):
    cell = size * 6 // 10 // 9
    off = (size - cell * 9) // 2
    rows = []
    pose = md.POSES["idle"]
    for y in range(size):
        line = bytearray(b"\x00")
        for x in range(size):
            gx, gy = (x - off) // cell if x >= off else -1, (y - off) // cell if y >= off else -1
            lit = 0 <= gx < 9 and 0 <= gy < 9 and (pose[gy] >> (8 - gx)) & 1
            line += bytes((198, 245, 47) if lit else (12, 12, 11))
        rows.append(bytes(line))

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"".join(rows), 9)) + chunk(b"IEND", b""))


for name, size in (("icon-192.png", 192), ("icon-512.png", 512), ("apple-touch-icon.png", 180)):
    png(os.path.join(ROOT, "web", "public", "icons", name), size)
print("icons written")
