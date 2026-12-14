# firmware/power.py
# Hard limits enforced on the device. Runs on MicroPython and CPython (no f-strings,
# no typing). These are conservative SOFTWARE limits, not measured electrical limits.
# tests/test_hwscripts.py asserts these agree with shared/limits.json.

ASSET_W = 64  # source animation frames and masks, never resized
ASSET_H = 32
LOGICAL_W = 64  # the creative canvas: 64 x 64 stacked (two panels), 64 x 32 in single-panel mode
LOGICAL_H = 64

MAX_LIT_PIXELS = 281  # distinct lit habitat pixels in the supplied library
MAX_TEXT_PIXELS = 120  # extra pixels the text overlay may light on top of a sheep frame (owner-approved 2026-12-04)

# Software RGB scale in permille (100 = 0.10). Hard-clamped in firmware; never raised remotely.
# HARD_MAX_PERMILLE is the ceiling for the animation player. It was 100 for the first hardware
# runs and was raised to 200 on 2026-11-26 at the owner's request (the sheep were too dim to read
# comfortably), a 2x step with NO current measurement behind it. Raise further only in small
# steps, recorded in docs/test-log.md. DEFAULT_PERMILLE is the scale the sparse proof stages use.
# RUN_PERMILLE is the scale the animation clips run at.
HARD_MAX_PERMILLE = 800  # 2026-12-07: 200 -> 400 -> 800 at the owner's request ("way too dim", twice), still no current measurement
DEFAULT_PERMILLE = 100
RUN_PERMILLE = 800

# Largest value any channel may take after scaling, derived so it cannot drift.
MAX_CHANNEL = (255 * HARD_MAX_PERMILLE + 500) // 1000  # 204

# Full-panel backgrounds (the green and FOOD gradients) light all 4096 LEDs, which the sheep-era frame budget below
# was never meant for. They have their OWN ceiling: every channel of every LED is held at or below BG_MAX_CHANNEL, so
# the worst possible background frame is every LED white at that level (4096 x 3 x BG_MAX_CHANNEL). Current draw has
# not been measured: BG_PERMILLE is half the sheep ceiling and is raised only in small, recorded steps (owner
# request 2026-12-07: play the gradients on the panels; first 100, then 200 the same day). Backgrounds fade in and out over BG_RAMP_MS, never switch.
BG_PERMILLE = 800  # the most any gradient may ever use: the same ceiling as the sprites (owner: sprites perfect, gradients "way too dim")
BG_MAX_CHANNEL = (255 * BG_PERMILLE + 500) // 1000  # 204
# What actually limits a gradient is its POWER, not its ceiling: each packed video stores the sum of r+g+b over all 4096 LEDs
# of its most expensive frame at full colour (worst_cost), and it plays at BG_BUDGET * 1000 // worst_cost permille at most
# (never above BG_PERMILLE or the staff brightness), the same scale for every frame so nothing pumps. BG_BUDGET is a software
# proxy for current in the same units as FRAME_BUDGET below: on the typical figure of 4 A per panel for full white it is
# about 3.6 A, above what a 5 V / 3 A USB-C port is rated to give, and it is a GUESS: nothing has been measured. It is an
# experiment the owner asked for (2026-12-07, third request): if the board restarts while a gradient is on, the restart
# lock engages and the budget must come back down. It was 1,000,000 until then.
BG_BUDGET = 1400000  # 2026-12-07: 1,000,000 -> 1,400,000 ("still could be brighter"), est. 3.6 A for the worst frame: past a 3 A port on paper
BG_RAMP_MS = 2000


# Aggregate per-frame budget: sum over distinct lit pixels of (r*WR + g*WG + b*WB) after scaling.
# UNCALIBRATED: weights are 1 (no measured per-channel current yet) and the budget is simply
# (MAX_LIT_PIXELS + MAX_TEXT_PIXELS) * 3 * MAX_CHANNEL, so with the limits above it cannot trip. It exists so a
# measured, stricter value can be dropped in later; the stricter of all limits always wins.
CHANNEL_WEIGHTS = (1, 1, 1)
FRAME_BUDGET = (MAX_LIT_PIXELS + MAX_TEXT_PIXELS) * 3 * MAX_CHANNEL  # 61353


def rgb_cost(rgb):
    return rgb[0] * CHANNEL_WEIGHTS[0] + rgb[1] * CHANNEL_WEIGHTS[1] + rgb[2] * CHANNEL_WEIGHTS[2]


def clamp_permille(p):
    p = int(p)
    if p < 0:
        return 0
    if p > HARD_MAX_PERMILLE:
        return HARD_MAX_PERMILLE
    return p


def scale_channel(c, permille):
    return (int(c) * clamp_permille(permille) + 500) // 1000


def scale_rgb(rgb, permille=DEFAULT_PERMILLE):
    return (
        scale_channel(rgb[0], permille),
        scale_channel(rgb[1], permille),
        scale_channel(rgb[2], permille),
    )


def parse_hex(s):
    if not isinstance(s, str) or len(s) != 7 or s[0] != "#":
        raise ValueError("colour must be #RRGGBB")
    return (int(s[1:3], 16), int(s[3:5], 16), int(s[5:7], 16))
