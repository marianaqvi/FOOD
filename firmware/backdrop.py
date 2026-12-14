# firmware/backdrop.py
# Streams one frame at a time from a packed gradient video (.bdp, see scripts/pack_backdrops.py). MicroPython and
# CPython compatible. Only the palette (128 colours), the frame offset table and ONE frame of runs (at most about
# 8 KB) are ever in RAM. A frame is 64 rows of (palette index, length) runs, ready for Renderer span drawing.
import struct

import power

MAGIC = b"BDP2"
FRAME_MAX = 64 * (1 + 2 * 64)  # worst case: every pixel its own run


class Backdrop:
    def __init__(self, path, opener=open):
        self.path = path
        self.opener = opener
        self.frames = 0
        self.palette = ()
        self.offsets = ()
        self.buf = bytearray(FRAME_MAX)
        self.index = -1
        self.fps = 10
        self.worst_cost = 0
        f = opener(path, "rb")
        try:
            head = f.read(11)
            if head[:4] != MAGIC:
                raise ValueError("not a backdrop file")
            self.frames, k, self.worst_cost = struct.unpack("<HBI", head[4:11])
            if not (1 <= self.frames <= 600 and 1 <= k <= 255):
                raise ValueError("bad backdrop header")
            pal = f.read(k * 3)
            offs = f.read((self.frames + 1) * 4)
            if len(pal) != k * 3 or len(offs) != (self.frames + 1) * 4:
                raise ValueError("truncated backdrop file")
            self.palette = tuple((pal[i * 3], pal[i * 3 + 1], pal[i * 3 + 2]) for i in range(k))
            self.offsets = struct.unpack("<%dI" % (self.frames + 1), offs)
        finally:
            f.close()

    @property
    def fit_permille(self):
        """The most this video may use: power.BG_BUDGET spread over its most expensive frame, never above power.BG_PERMILLE."""
        if self.worst_cost <= 0:
            return 0
        p = power.BG_BUDGET * 1000 // self.worst_cost
        return p if p < power.BG_PERMILLE else power.BG_PERMILLE

    def load(self, i):
        """Read frame i (wrapped) into self.buf. Returns the number of bytes used. Raises ValueError on a damaged file."""
        i %= self.frames
        if i == self.index:
            return self.size
        a, b = self.offsets[i], self.offsets[i + 1]
        n = b - a
        if n < 64 or n > FRAME_MAX:
            raise ValueError("bad frame size")
        f = self.opener(self.path, "rb")
        try:
            f.seek(a)
            data = f.read(n)
        finally:
            f.close()
        if len(data) != n:
            raise ValueError("truncated frame")
        self.buf[:n] = data
        self.size = n
        self.index = i
        return n
