"""CPU reference renderer for the sheep habitat on the SQUARE canvas. The executable spec that the
browser compositor (web/src/lib/sprites.ts) and the firmware renderer (firmware/renderer.py) must match.

Three sizes are kept separate on purpose:
  * ASSET     64 x 32  every source animation frame and mask (never resized)
  * LOGICAL   64 x 64  the creative canvas: two panels stacked, top panel rows 0-31, bottom rows 32-63
              (64 x 32 in the isolated single-panel test mode)
  * HARDWARE  32 x 128 (rows x columns) what the HUB75 driver exposes for two chained panels
              (32 x 64 in single-panel mode). Only `to_hardware` knows about it.

All colour maths is integer-only so firmware can match it exactly:
    scaled = (channel * scale_permille + 500) // 1000
"""
import json
import os

ASSET_W, ASSET_H = 64, 32
ROW_BYTES = ASSET_W // 8
LOGICAL_W = 64
STACKED_H, SINGLE_H = 64, 32
MIDLINE = 32  # source columns 0-31 belong to sheep A, 32-63 to sheep B

_LIMITS_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "shared", "limits.json")
with open(_LIMITS_PATH, "r", encoding="utf-8") as _fh:
    LIMITS = json.load(_fh)

HARD_MAX_PERMILLE = LIMITS["rgb_scale"]["hard_max_permille"]
STACKED = "stacked"
SINGLE = "single"
BLACK = (0, 0, 0)
HOME_A = tuple(LIMITS["layout"]["home"]["a"])  # (32, 0): left-half block -> upper right
HOME_B = tuple(LIMITS["layout"]["home"]["b"])  # (-32, 32): right-half block -> lower left


def canvas_height(mode):
    if mode == STACKED:
        return STACKED_H
    if mode == SINGLE:
        return SINGLE_H
    raise ValueError("unknown mode %r" % (mode,))


def home_offsets(mode):
    return (HOME_A, HOME_B) if mode == STACKED else ((0, 0), (0, 0))


def pixel_set(mask, x, y):
    return bool(mask[y * ROW_BYTES + (x >> 3)] & (0x80 >> (x & 7)))


def lit_set(mask):
    """Set of (x, y) lit in one 256-byte mask (source coordinates)."""
    return {(x, y) for y in range(ASSET_H) for x in range(ASSET_W) if pixel_set(mask, x, y)}


def unique_lit_count(a, b, fx):
    """Distinct lit pixels across the three source layers (what a source frame is capped at)."""
    return len(lit_set(a) | lit_set(b) | lit_set(fx))


def parse_hex(colour):
    if not (isinstance(colour, str) and len(colour) == 7 and colour[0] == "#"):
        raise ValueError("colour must be #RRGGBB: %r" % (colour,))
    v = int(colour[1:], 16)
    return (v >> 16) & 255, (v >> 8) & 255, v & 255


def clamp_scale(permille):
    return max(0, min(int(permille), HARD_MAX_PERMILLE))


def scale_colour(rgb, permille):
    p = clamp_scale(permille)
    return tuple((c * p + 500) // 1000 for c in rgb)


# ---- effect ownership ------------------------------------------------------------------------

def components(points):
    """8-connected components of a set of (x, y): a list of sets."""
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


def split_effects(fx_points):
    """Effects belong to the sheep they sit with. A whole connected shape that lies in the left half
    follows sheep A, one in the right half follows sheep B, and one that spans the midline between the
    sheep (sun, cloud, cake, ...) is SHARED and follows the point halfway between them.
    Returns (owned_by_a, owned_by_b, shared), three sets of source (x, y)."""
    a, b, s = set(), set(), set()
    for comp in components(fx_points):
        xs = [p[0] for p in comp]
        if min(xs) < MIDLINE <= max(xs):
            s |= comp
        elif max(xs) < MIDLINE:
            a |= comp
        else:
            b |= comp
    return a, b, s


def mid_offset(off_a, off_b):
    return ((off_a[0] + off_b[0]) // 2, (off_a[1] + off_b[1]) // 2)


# ---- composition on the logical canvas ---------------------------------------------------------

def compose_logical(masks, colours, scale_permille, mode=STACKED, off_a=None, off_b=None, extra_s=(0, 0),
                    text=None, blackout=False):
    """One frame on the logical canvas (rows of (r, g, b)).

    masks   (sheep_a, sheep_b, effects) 256-byte masks of a 64 x 32 source frame
    colours three '#RRGGBB': sheep A, sheep B, effects
    off_a, off_b  integer (dx, dy) shifts of the two characters' blocks (default: home positions)
    extra_s extra shift for shared effects on top of the midpoint of the two characters
    text    None or (pixels, '#RRGGBB', box); pixels are LOGICAL (x, y), box is (x0, y0, x1, y1) or None.
            Text is drawn last. Every NON-text pixel inside `box` is suppressed so the text stays clean.
    Layer order, later overwrites earlier: sheep A, sheep B, effects (A-owned, B-owned, shared), text.
    Everything is clipped to the canvas.
    """
    h = canvas_height(mode)
    home_a, home_b = home_offsets(mode)
    off_a = home_a if off_a is None else off_a
    off_b = home_b if off_b is None else off_b
    buf = [[BLACK] * LOGICAL_W for _ in range(h)]
    if blackout:
        return buf
    rgb_a, rgb_b, rgb_fx = [scale_colour(parse_hex(c), scale_permille) for c in colours]
    box = text[2] if text is not None else None

    def blocked(x, y):
        return box is not None and box[0] <= x <= box[2] and box[1] <= y <= box[3]

    def put(points, off, rgb):
        for sx, sy in points:
            x, y = sx + off[0], sy + off[1]
            if 0 <= x < LOGICAL_W and 0 <= y < h and not blocked(x, y):
                buf[y][x] = rgb

    put(lit_set(masks[0]), off_a, rgb_a)
    put(lit_set(masks[1]), off_b, rgb_b)
    fa, fb, fs = split_effects(lit_set(masks[2]))
    mid = mid_offset(off_a, off_b)
    put(fa, off_a, rgb_fx)
    put(fb, off_b, rgb_fx)
    put(fs, (mid[0] + extra_s[0], mid[1] + extra_s[1]), rgb_fx)
    if text is not None:
        rgb_t = scale_colour(parse_hex(text[1]), scale_permille)
        for x, y in text[0]:
            if 0 <= x < LOGICAL_W and 0 <= y < h:
                buf[y][x] = rgb_t
    return buf


# ---- logical canvas -> hardware framebuffer ---------------------------------------------------

def hardware_size(mode):
    if mode == STACKED:
        return LIMITS["hardware_framebuffer"]["width"], LIMITS["hardware_framebuffer"]["height"]
    if mode == SINGLE:
        return ASSET_W, ASSET_H
    raise ValueError("unknown mode %r" % (mode,))


def logical_to_hardware(x, y, mode=STACKED, top_is_far=True, rotate_far=True, rotate_board=False):
    """Hardware (column, row) for a logical pixel, or None if it is off the canvas.

    The driver exposes two chained panels as one 128 x 32 buffer: the FAR panel (not plugged into the
    board) is columns 0-63 and the BOARD panel is columns 64-127. The upper logical rows 0-31 are the top
    panel, rows 32-63 the bottom panel; `top_is_far` says which physical panel is on top. Each panel is
    rotated 180 degrees on its own if it is mounted upside down; the canvas as a whole is never rotated.
    """
    if mode == SINGLE:
        return (x, y) if 0 <= x < ASSET_W and 0 <= y < ASSET_H else None
    if not (0 <= x < LOGICAL_W and 0 <= y < STACKED_H):
        return None
    top = y < ASSET_H
    ly = y if top else y - ASSET_H
    far = top == top_is_far
    rot = rotate_far if far else rotate_board
    base = 0 if far else 64
    return (base + (ASSET_W - 1 - x), ASSET_H - 1 - ly) if rot else (base + x, ly)


def to_hardware(logical, mode=STACKED, **topology):
    """Hardware buffer (32 rows x 128 or 64 columns of rgb) for a logical frame."""
    hw_w, hw_h = hardware_size(mode)
    out = [[BLACK] * hw_w for _ in range(hw_h)]
    for y, row in enumerate(logical):
        for x, px in enumerate(row):
            if px != BLACK:
                m = logical_to_hardware(x, y, mode, **topology)
                out[m[1]][m[0]] = px
    return out


def lit_columns(buf):
    """Set of columns containing any non-black pixel."""
    return {x for row in buf for x, px in enumerate(row) if px != BLACK}


# ---------------------------------------------------------------------------------------------------------
# Mallow world: the executable spec of Renderer.draw_world() (written independently, with sets and dicts).
# ---------------------------------------------------------------------------------------------------------
WORLD_MAX_LIT = 281
WORLD_MAX_TEXT = 120
WORLD_BUDGET = (281 + 120) * 3 * ((255 * HARD_MAX_PERMILLE + 500) // 1000)  # firmware/power.FRAME_BUDGET


def compose_world(groups, text_pts, text_hex, scale_permille, zone=None, canvas_h=64, blackout=False, budget=WORLD_BUDGET):
    """groups = [(points, '#RRGGBB', trim)] back to front. Returns (pixels {(x, y): rgb}, info) where pixels is
    None when the frame is rejected (black). Survivors of a group are its distinct, on-canvas, outside-zone
    pixels not overwritten by a later group or the text. While the scene is over MAX_LIT or the budget, remove
    the last survivor of the group with the largest trim > 0 (later group wins ties)."""
    if blackout:
        return {}, {"lit": 0, "text": 0, "cost": 0, "rejected": False}
    rgbs, cost_px, surv = [], [], []
    seen_later = set()
    text = []
    for p in (text_pts or ()):
        if 0 <= p[0] < 64 and 0 <= p[1] < canvas_h and p not in text:
            text.append(tuple(p))
    tset = set(text)
    for pts, hexcol, _ in groups:
        rgb = scale_colour(parse_hex(hexcol), scale_permille)
        rgbs.append(rgb)
        cost_px.append(sum(rgb))
        own = []
        for p in pts:
            p = tuple(p)
            if not (0 <= p[0] < 64 and 0 <= p[1] < canvas_h):
                continue
            if zone and zone[0] <= p[0] <= zone[2] and zone[1] <= p[1] <= zone[3]:
                continue
            if p not in own:
                own.append(p)
        surv.append(own)
    covered = set(tset)
    for g in range(len(groups) - 1, -1, -1):
        surv[g] = [p for p in surv[g] if p not in covered]
        covered |= set(surv[g]) | {p for p in surv[g]}
    # (a pixel owned by several groups survives only in the LAST one; the loop above walks back to front)
    text_rgb = scale_colour(parse_hex(text_hex or "#F0F5F1"), scale_permille)
    lit = sum(len(s) for s in surv)
    cost = sum(len(surv[g]) * cost_px[g] for g in range(len(groups))) + len(text) * sum(text_rgb)
    ok = len(text) <= WORLD_MAX_TEXT
    while ok and (lit > WORLD_MAX_LIT or cost > budget):
        pick = -1
        for g in range(len(groups)):
            t = groups[g][2]
            if t > 0 and surv[g] and (pick < 0 or t >= groups[pick][2]):
                pick = g
        if pick < 0:
            ok = False
            break
        surv[pick].pop()
        lit -= 1
        cost -= cost_px[pick]
    if not ok:
        return None, {"lit": 0, "text": 0, "cost": 0, "rejected": True}
    out = {}
    for g in range(len(groups)):
        for p in surv[g]:
            out[p] = rgbs[g]
    for p in text:
        out[p] = text_rgb
    return out, {"lit": lit, "text": len(text), "cost": cost, "rejected": False}
