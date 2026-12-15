# firmware/bounce.py
# Bounce: keep the ball up with your Mallow's head, left and right only. One player. Same shape as tennis.Match so
# the app can run either. web/src/lib/bounce.ts is a LINE-FOR-LINE TWIN; tests/golden/bounce_hashes.json holds them
# equal. Integer arithmetic only.
import fontdata
import tennis
import textlayout
import world as worldmod

TICK = tennis.TICK
SUB = 64
LEFT, RIGHT = tennis.LEFT, tennis.RIGHT

X_MIN, X_MAX = 1, 54  # the Mallow's left edge
MALLOW_Y = 53
SPEED = 96
BALL_X_MIN, BALL_X_MAX = 1, 61
CEIL_Y = 8
FACE = (MALLOW_Y - 2) * SUB  # where the ball's top is when it rests on the Mallow's head
HEIGHT = 40 * SUB  # how high a bounce goes
G_START, G_MAX = 8, 24  # gravity grows with the score, so the game gets faster but never higher
MAX_VX = 80
REACH = 6 * SUB
MAX_SCORE = 999


def isqrt(n):
    x = n
    y = (x + 1) // 2
    while y < x:
        x = y
        y = (x + n // x) // 2
    return x


def fit_name(name):
    """The player's name as the pixel font can show it on one line."""
    s = "".join(c for c in str(name).upper() if c in fontdata.GLYPHS).strip()
    while s:
        try:
            textlayout.layout(s, 1, 64, 64)
            return s
        except ValueError:
            s = s[:-1].strip()
    return ""


class Bounce:
    def __init__(self, seed, name):
        self.rng = worldmod.Rng(seed)
        self.solo = True
        self.name = fit_name(name)
        self.t = 0
        self.phase = "count"
        self.timer = tennis.COUNT_TICKS
        self.resume_phase = None
        self.score = 0
        self.why = None
        self.held = [0, 0]
        self.moving = False
        self.x = 27 * SUB
        self.ball = [31 * SUB, 14 * SUB]
        self.vel = [0, 0]
        self.g = G_START

    def set_input(self, side, mask):
        if side == 0:
            self.held[0] = mask & 15

    def pause(self, on):
        if on and self.phase in ("count", "play"):
            self.resume_phase = self.phase
            self.phase = "paused"
        elif not on and self.phase == "paused":
            self.phase = self.resume_phase

    def end(self, why):
        if self.phase in ("over", "done"):
            return
        self.phase = "over"
        self.why = why
        self.timer = tennis.SHORT_OVER_TICKS
        self.moving = False

    def _ball(self):
        x, y = self.ball
        vx, vy = self.vel
        vy += self.g
        nx = x + vx
        ny = y + vy
        if nx < BALL_X_MIN * SUB:
            nx = BALL_X_MIN * SUB
            vx = -vx
        elif nx > BALL_X_MAX * SUB:
            nx = BALL_X_MAX * SUB
            vx = -vx
        if ny < CEIL_Y * SUB:
            ny = CEIL_Y * SUB
            vy = -vy
        if vy > 0 and y <= FACE <= ny:
            diff = (nx + SUB) - (self.x + 9 * SUB // 2)  # ball centre against Mallow centre
            if -REACH <= diff <= REACH:
                ny = FACE
                self.score = min(MAX_SCORE, self.score + 1)
                self.g = min(G_MAX, G_START + self.score // 2)
                vy = -isqrt(2 * self.g * HEIGHT)
                vx = tennis.clamp((diff * MAX_VX) // REACH + self.rng.below(21) - 10, -MAX_VX, MAX_VX)
        self.ball = [nx, ny]
        self.vel = [vx, vy]
        if ny > 62 * SUB:
            self.phase = "over"
            self.why = "miss"
            self.timer = tennis.OVER_TICKS
            self.moving = False

    def step(self):
        self.t += 1
        if self.phase in ("done", "paused"):
            return
        if self.phase == "over":
            self.timer -= 1
            if self.timer <= 0:
                self.phase = "done"
            return
        m = self.held[0]
        dx = (SPEED if m & RIGHT else 0) - (SPEED if m & LEFT else 0)
        x = tennis.clamp(self.x + dx, X_MIN * SUB, X_MAX * SUB)
        self.moving = x != self.x
        self.x = x
        if self.phase == "count":
            self.timer -= 1
            if self.timer <= 0:
                self.phase = "play"
                self.vel = [self.rng.below(41) - 20, 0]
        else:
            self._ball()

    def view(self):
        return {
            "p": self.phase,
            "t": self.t,
            "a": [self.x // SUB, MALLOW_Y, 1 if self.moving else 0],
            "o": [self.ball[0] // SUB, self.ball[1] // SUB],
            "s": [self.score, 0],
            "w": -1,
            "y": self.why,
            "c": (self.timer * TICK + 999) // 1000 if self.phase == "count" else 0,
            "n": self.name,
        }


def groups(view, colours):
    """Draw groups for Renderer.draw_world()."""
    phase = view["p"]
    x, y, moving = view["a"]
    floor = [(fx, 63) for fx in range(1, 63, 3)]
    out = [(floor, tennis.COURT, 1), (tennis._text(str(view["s"][0]), 1, 32, 1), tennis.CHALK, 0)]
    pose = tennis._pose(view, moving)
    out.append((tennis._mallow(pose, x, y), colours[0], 0))
    if phase == "count":
        if view["n"]:
            out.append((tennis._text(view["n"], 1, 32, 18), colours[0], 0))
        out.append((tennis._text(str(view["c"]), 2, 32, 27), tennis.CHALK, 0))
    elif phase in ("over", "done"):
        if view["t"] % 20 < 14:
            out.append((tennis._text("GAME OVER", 1, 32, 27), tennis.CHALK, 0))
    elif phase == "paused":
        out.append((tennis._text("PAUSE", 1, 32, 29), tennis.CHALK, 0))
    else:
        bx, by = view["o"]
        out.append(([(bx, by), (bx + 1, by), (bx, by + 1), (bx + 1, by + 1)], tennis.BALL, 0))
    return out
