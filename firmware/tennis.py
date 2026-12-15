# firmware/tennis.py
# Tennis. The board runs the match; phones only send which arrows are held. MicroPython and CPython.
# web/src/lib/tennis.ts is a LINE-FOR-LINE TWIN (practice mode and drawing the live view);
# tests/golden/tennis_hashes.json fails the web tests if they ever disagree. Integer arithmetic only.
#
# Drawing stays inside the same limits as the rest of the world: draw_world() computes the caps on the final
# frame, and the court is deliberately sparse (dots, not solid lines) so a full frame is well under 281 pixels.
import mallowdata
import textlayout
import world as worldmod

TICK = 50  # ms per step
SUB = 16  # positions are in sixteenths of a pixel
WIN = 5

UP, DOWN, LEFT, RIGHT = 1, 2, 4, 8

SPEED_X = 19
SPEED_Y = 24
CPU_SPEED = 13
SERVE_VX = 21
MAX_VX = 34
SPEED_UP = 2
MAX_VY = 22

SIDE_X = ((1, 20), (34, 52))  # where each Mallow may stand (its left edge), left player then right player
Y_MIN, Y_MAX = 9, 53
BALL_Y_MIN, BALL_Y_MAX = 8, 60
BALL_X_MAX = 62

COUNT_TICKS = 60  # 3 s countdown
POINT_TICKS = 24
OVER_TICKS = 120  # GAME OVER stays for 6 s
SHORT_OVER_TICKS = 60

COURT = "#3C5A28"
BALL = "#FFFFFF"
CHALK = "#F1F2EB"
CPU_COLOUR = "#B59AE8"


def clamp(v, lo, hi):
    return lo if v < lo else hi if v > hi else v


class Match:
    def __init__(self, seed, solo):
        self.rng = worldmod.Rng(seed)
        self.solo = solo
        self.t = 0
        self.phase = "count"
        self.timer = COUNT_TICKS
        self.resume_phase = None
        self.score = [0, 0]
        self.winner = -1
        self.why = None
        self.held = [0, 0]
        self.moving = [False, False]
        self.pos = [[6 * SUB, 28 * SUB], [47 * SUB, 28 * SUB]]
        self.ball = [31 * SUB, 34 * SUB]
        self.vel = [0, 0]
        self.serve_dir = -1

    def set_input(self, side, mask):
        if side in (0, 1) and not (self.solo and side == 1):
            self.held[side] = mask & 15

    def pause(self, on):
        if on and self.phase in ("count", "play", "point"):
            self.resume_phase = self.phase
            self.phase = "paused"
        elif not on and self.phase == "paused":
            self.phase = self.resume_phase

    def end(self, why):
        """Stop early (someone left, nobody playing, the display was switched off). No winner."""
        if self.phase in ("over", "done"):
            return
        self.phase = "over"
        self.why = why
        self.winner = -1
        self.timer = SHORT_OVER_TICKS
        self.moving = [False, False]

    def _serve(self):
        self.ball = [31 * SUB, 34 * SUB]
        up = 1 if self.rng.below(2) else -1
        self.vel = [self.serve_dir * SERVE_VX, up * (6 + self.rng.below(10))]

    def _move(self, side, dx, dy):
        p = self.pos[side]
        x = clamp(p[0] + dx, SIDE_X[side][0] * SUB, SIDE_X[side][1] * SUB)
        y = clamp(p[1] + dy, Y_MIN * SUB, Y_MAX * SUB)
        self.moving[side] = x != p[0] or y != p[1]
        p[0] = x
        p[1] = y

    def _players(self):
        for side in (0, 1):
            if self.solo and side == 1:
                # the computer follows the ball only while it is coming, a bit slower than a person can move
                target = self.ball[1] - 3 * SUB if self.phase == "play" and self.vel[0] > 0 else 28 * SUB
                self._move(1, 0, clamp(target - self.pos[1][1], -CPU_SPEED, CPU_SPEED))
            else:
                m = self.held[side]
                dx = (SPEED_X if m & RIGHT else 0) - (SPEED_X if m & LEFT else 0)
                dy = (SPEED_Y if m & DOWN else 0) - (SPEED_Y if m & UP else 0)
                self._move(side, dx, dy)

    def _point(self, side):
        self.score[side] += 1
        self.ball = [31 * SUB, 34 * SUB]
        self.vel = [0, 0]
        if self.score[side] >= WIN:
            self.winner = side
            self.why = "score"
            self.phase = "over"
            self.timer = OVER_TICKS
            self.moving = [False, False]
        else:
            self.phase = "point"
            self.timer = POINT_TICKS
            self.serve_dir = -1 if side == 1 else 1  # towards whoever lost the point

    def _ball(self):
        x, y = self.ball
        vx, vy = self.vel
        nx = x + vx
        ny = y + vy
        if ny < BALL_Y_MIN * SUB:
            ny = BALL_Y_MIN * SUB
            vy = -vy
        elif ny > BALL_Y_MAX * SUB:
            ny = BALL_Y_MAX * SUB
            vy = -vy
        for side in (0, 1):
            if side == 0:
                face = self.pos[0][0] + 11 * SUB
                crossed = vx < 0 and x >= face >= nx
            else:
                face = self.pos[1][0] - 4 * SUB
                crossed = vx > 0 and x <= face <= nx
            if crossed:
                diff = ny + SUB - (self.pos[side][1] + 4 * SUB)
                if -7 * SUB <= diff <= 7 * SUB:
                    nx = face
                    speed = min(MAX_VX, abs(vx) + SPEED_UP)
                    vx = speed if side == 0 else -speed
                    vy = clamp((diff * MAX_VY) // (7 * SUB), -MAX_VY, MAX_VY)
        self.ball = [nx, ny]
        self.vel = [vx, vy]
        if nx < 0:
            self._point(1)
        elif nx > BALL_X_MAX * SUB:
            self._point(0)

    def step(self):
        self.t += 1
        if self.phase in ("done", "paused"):
            return
        if self.phase == "over":
            self.timer -= 1
            if self.timer <= 0:
                self.phase = "done"
            return
        self._players()
        if self.phase in ("count", "point"):
            self.timer -= 1
            if self.timer <= 0:
                self.phase = "play"
                self._serve()
        else:
            self._ball()

    def view(self):
        """Everything needed to draw the court, in whole pixels. This is what is sent to the phones."""
        a, b = self.pos
        return {
            "p": self.phase,
            "t": self.t,
            "a": [a[0] // SUB, a[1] // SUB, 1 if self.moving[0] else 0],
            "b": [b[0] // SUB, b[1] // SUB, 1 if self.moving[1] else 0],
            "o": [self.ball[0] // SUB, self.ball[1] // SUB],
            "s": [self.score[0], self.score[1]],
            "w": self.winner,
            "y": self.why,
            "c": (self.timer * TICK + 999) // 1000 if self.phase == "count" else 0,
        }


# ---- drawing ------------------------------------------------------------------------------------------------
def _mallow(pose, ox, oy):
    rows = mallowdata.POSES[pose]
    return [(ox + x, oy + y) for y in range(9) for x in range(9) if rows[y] >> (8 - x) & 1]


def _text(message, size, cx, top):
    pts = textlayout.layout(message, size, 64, 64)
    x0 = min(p[0] for p in pts)
    y0 = min(p[1] for p in pts)
    w = max(p[0] for p in pts) - x0 + 1
    return [(x - x0 + cx - w // 2, y - y0 + top) for x, y in pts]


def _racket(x, v):
    return [(x, v[1] + dy) for dy in range(-1, 10)]


def _pose(view, moving):
    # always the same open-eyed face (the walk frames only move the feet): no blinking or other expressions in a game
    if moving:
        return "walk_a" if (view["t"] // 3) % 2 else "walk_b"
    return "idle"


def groups(view, colours):
    """Draw groups for Renderer.draw_world(): [(points, '#RRGGBB', trim)], later over earlier."""
    a, b, o, s, phase = view["a"], view["b"], view["o"], view["s"], view["p"]
    out = []
    score = _text(str(s[0]), 1, 22, 1) + _text(str(s[1]), 1, 42, 1)
    if phase in ("over", "done"):
        if view["t"] % 20 < 14:  # a slow blink, once a second
            out.append((_text("GAME OVER", 1, 32, 18), CHALK, 0))
        w = view["w"]
        if w >= 0:
            out.append((_mallow("idle", 28, 34 - 2 * ((view["t"] // 5) % 2)), colours[w], 0))  # the winner hops
        out.append((score, CHALK, 0))
        return out
    court = []
    for x in range(1, 63, 3):
        court.append((x, 7))
        court.append((x, 62))
    for y in range(10, 61, 5):
        court.append((31, y))
        court.append((31, y + 1))
    out.append((court, COURT, 1))
    out.append((score, CHALK, 0))
    for side, v in ((0, a), (1, b)):
        out.append((_mallow(_pose(view, v[2]), v[0], v[1]), colours[side], 0))
        out.append((_racket(v[0] + 10 if side == 0 else v[0] - 2, v), colours[side], 0))
    if phase == "count":
        out.append((_text(str(view["c"]), 2, 32, 27), CHALK, 0))
    elif phase == "paused":
        out.append((_text("PAUSE", 1, 32, 29), CHALK, 0))
    else:
        x, y = o
        out.append(([(x, y), (x + 1, y), (x, y + 1), (x + 1, y + 1)], BALL, 0))
    return out
