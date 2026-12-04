# firmware/habitat.py
# The text-aware layout of the sheep on the square canvas. MicroPython and CPython compatible, integer
# maths only, deterministic: web/src/lib/habitat.ts is its twin and tests/golden keeps them identical.
#
#   * Characters keep their original pixels. Each sheep's block of the 64 x 32 source frame (sheep A =
#     left half, sheep B = right half, plus the effects that sit with it) is only SHIFTED, by whole
#     pixels, never scaled or stretched. Home positions put sheep A in the upper right and sheep B in the
#     lower left of the 64 x 64 canvas, shared effects halfway between them (the centre).
#   * When a message is present, the text's bounding box plus padding is RESERVED. A sheep whose movement
#     envelope (every pose it ever takes) would touch it is moved up or down, as little as needed, towards
#     its outer corner. Shared effects are relocated clear of the box the same way. Whatever still
#     conflicts is suppressed by the renderer, so the text itself is never covered.
#   * LayoutController animates between positions with eased integer steps, a small hop and a tiny
#     anticipation, in four states: normal -> making_room -> text_visible -> returning -> normal. The text
#     appears only once the sheep have made room.

MIDLINE = 32
PAD = 3
HOP = 2
REDRAW_MS = 50
DUR_MIN, DUR_MAX, DUR_PER_PX = 250, 700, 60
CANVAS_W = 64
CANVAS_H = {"stacked": 64, "single": 32}
HOME = {"stacked": ((32, 0), (-32, 32)), "single": ((0, 0), (0, 0))}
ZERO = (0, 0)


def components(points):
    left = set(points)
    out = []
    while left:
        seed = left.pop()
        comp = {seed}
        stack = [seed]
        while stack:
            x, y = stack.pop()
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    q = (x + dx, y + dy)
                    if q in left:
                        left.remove(q)
                        comp.add(q)
                        stack.append(q)
        out.append(comp)
    return out


def split_effects(points):
    """(owned_by_a, owned_by_b, shared) as lists of source (x, y). A connected shape that spans the
    midline between the sheep is shared; otherwise it follows the sheep whose half it is in."""
    a, b, s = [], [], []
    for comp in components(points):
        lo = min(p[0] for p in comp)
        hi = max(p[0] for p in comp)
        if lo < MIDLINE <= hi:
            s.extend(comp)
        elif hi < MIDLINE:
            a.extend(comp)
        else:
            b.extend(comp)
    return a, b, s


def mid_offset(off_a, off_b):
    return ((off_a[0] + off_b[0]) // 2, (off_a[1] + off_b[1]) // 2)


def text_box(pts, canvas_h, pad=PAD):
    """(x0, y0, x1, y1) of the text plus padding, clamped to the canvas; None for no text."""
    if not pts:
        return None
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return (max(0, min(xs) - pad), max(0, min(ys) - pad), min(CANVAS_W - 1, max(xs) + pad), min(canvas_h - 1, max(ys) + pad))


def _shift(r, off):
    return (r[0] + off[0], r[1] + off[1], r[2] + off[0], r[3] + off[1])


def _overlaps(r, box):
    return r[0] <= box[2] and box[0] <= r[2] and r[1] <= box[3] and box[1] <= r[3]


def solve(mode, box, env_a, env_b, env_s):
    """Target (off_a, off_b, extra_s) for a reserved box. env_a / env_b are the characters' movement
    envelopes (source coordinates, inclusive rects, every pose of every reaction), env_s the current
    reaction's shared-effect envelope or None. Stacked mode only; single-panel mode never moves."""
    home_a, home_b = HOME[mode]
    off_a, off_b, extra = home_a, home_b, ZERO
    if box is None or mode != "stacked":
        return off_a, off_b, extra
    h = CANVAS_H[mode]
    if env_a is not None:
        ra = _shift(env_a, home_a)
        if _overlaps(ra, box):
            up = min(ra[3] - box[1] + 1, ra[1])  # up to the top edge of the canvas
            off_a = (home_a[0], home_a[1] - up)
    if env_b is not None:
        rb = _shift(env_b, home_b)
        if _overlaps(rb, box):
            down = min(box[3] - rb[1] + 1, (h - 1) - rb[3])
            off_b = (home_b[0], home_b[1] + down)
    if env_s is not None:
        rs = _shift(env_s, mid_offset(off_a, off_b))
        if _overlaps(rs, box):
            up = rs[3] - box[1] + 1
            down = box[3] - rs[1] + 1
            up_ok = up <= rs[1]
            down_ok = down <= (h - 1) - rs[3]
            if up_ok and (not down_ok or up <= down):
                extra = (0, -up)
            elif down_ok:
                extra = (0, down)
    return off_a, off_b, extra


def _lerp(a, b, e):
    return a + (((b - a) * e + 500) // 1000)


def _sign(v):
    return 1 if v > 0 else (-1 if v < 0 else 0)


def ease(p):
    """Ease-out, p and result in permille."""
    return p * (2000 - p) // 1000


class LayoutController:
    NORMAL, MAKING_ROOM, TEXT_VISIBLE, RETURNING = "normal", "making_room", "text_visible", "returning"

    def __init__(self, mode):
        self.mode = mode
        home_a, home_b = HOME[mode]
        self.src = (home_a, home_b, ZERO)
        self.dst = self.src
        self.t0 = 0
        self.dur = 1
        self.state = self.NORMAL
        self.want_text = False
        self.moving = False

    def _raw(self, now):
        """(offsets, progress permille) without hop or anticipation."""
        if not self.moving:
            return self.dst, 1000
        p = (now - self.t0) * 1000 // self.dur
        if p >= 1000:
            return self.dst, 1000
        if p < 0:
            p = 0
        e = ease(p)
        s, d = self.src, self.dst
        cur = tuple((_lerp(s[i][0], d[i][0], e), _lerp(s[i][1], d[i][1], e)) for i in range(3))
        return cur, p

    def offsets(self, now):
        """(off_a, off_b, extra_s) at `now`, including the hop and anticipation while moving."""
        cur, p = self._raw(now)
        if not self.moving or p >= 1000:
            return cur
        out = []
        for i in range(3):
            x, y = cur[i]
            if i < 2:  # only the sheep hop
                dy = self.dst[i][1] - self.src[i][1]
                if dy != 0 or self.dst[i][0] != self.src[i][0]:
                    y -= (HOP * 4 * p * (1000 - p)) // 1000000
                    if p < 150:
                        y -= _sign(dy)  # a one pixel anticipation the opposite way
            out.append((x, y))
        return tuple(out)

    def text_visible(self):
        return self.want_text and self.state == self.TEXT_VISIBLE

    def settle(self, now):
        """Finish a transition whose time is up. Returns True if the state changed."""
        if self.moving and (now - self.t0) * 1000 // self.dur >= 1000:
            self.moving = False
            self.src = self.dst
            self.state = self.TEXT_VISIBLE if self.want_text else self.NORMAL
            return True
        return False

    def set_scene(self, now, box, env_a, env_b, env_s):
        """A message appeared, changed or went away, or the reaction (and so env_s) changed."""
        self.settle(now)
        cur_raw = self._raw(now)[0]
        dst = solve(self.mode, box, env_a, env_b, env_s)
        had_text = self.want_text
        self.want_text = box is not None
        self.src = cur_raw
        self.dst = dst
        if dst == cur_raw:
            self.moving = False
            self.state = self.TEXT_VISIBLE if self.want_text else self.NORMAL
            return
        delta = 0
        for i in range(3):
            delta = max(delta, abs(dst[i][0] - cur_raw[i][0]), abs(dst[i][1] - cur_raw[i][1]))
        self.dur = max(DUR_MIN, min(DUR_MAX, DUR_MIN + DUR_PER_PX * delta))
        self.t0 = now
        self.moving = True
        sheep_move = dst[0] != cur_raw[0] or dst[1] != cur_raw[1]
        if not self.want_text:
            self.state = self.RETURNING
        elif sheep_move or not had_text:
            self.state = self.MAKING_ROOM
        else:
            self.state = self.TEXT_VISIBLE  # only the shared effects relocate: keep the text up

    def step(self, now):
        """Advance; returns (off_a, off_b, extra_s, text_visible)."""
        self.settle(now)
        o = self.offsets(now)
        return o[0], o[1], o[2], self.text_visible()
