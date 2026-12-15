# firmware/world.py
# The Mallow world: up to four independent characters wandering a 64 x 64 canvas. MicroPython and CPython
# compatible, integer only, no randomness beyond the seeded xorshift below, so the browser preview
# (web/src/lib/world.ts, a line-for-line twin) and the board make the SAME decisions from the same seed and
# the same sequence of events. tests/golden/world_hashes.json proves it.
#
# Everything is advanced in fixed 50 ms ticks (step()). Translation (x, y) and pose timing (clip, frame) are
# independent: a walking Mallow moves one pixel every 2 or 3 ticks while its feet alternate every 150 ms.
#
# Rules this module enforces (docs/world-v2.md, Mallow design sheet page 5):
#   * a body is 9 x 9, anchor (4, 8); it is never clipped except while it walks in from or out to an edge;
#   * the text box x 10..53, y 24..39 is never entered by a body or by any accessory;
#   * bodies keep at least one empty pixel between each other while walking;
#   * resting positions live in two bands (top rows y 5..15, bottom rows y 45..55) with headroom for the
#     tallest accessory, and cross between them only through the two side corridors x 0 and x 55;
#   * identity (id), position, facing, behaviour state, clip, colour (kept by the caller) and the environment
#     (activity, rain) are separate; changing one never resets another.
import mallowdata as md

M32 = 0xFFFFFFFF
TICK = 50
CANVAS = 64
XMAX = 55  # largest body x (body is 9 wide)
YMIN = 5  # headroom for the highest accessory (z_high is 5 rows above the body)
YMAX = 55
BANDS = ((5, 15), (45, 55))
CORR = (0, 55)
ZONE = md.EXCLUSION  # (x0, y0, x1, y1) inclusive
MAX_AGENTS = 5  # engine capacity; how many may LIVE here is the server's `places` setting (default 4)

THINK, WALK, CLIP, SLEEP, LINGER, ENTER, LEAVE, APPROACH, HOLD = 0, 1, 2, 3, 4, 5, 6, 7, 8
STATE_NAMES = ("think", "walk", "clip", "sleep", "linger", "enter", "leave", "approach", "hold")

MAX_CLIP_MS = 20000  # no gesture, greeting or dance ever lasts longer than this, whatever the animation data says
MEET_DIST = 16  # approaching Mallow stops when the other body's x is this far away (7 empty pixels between)


class Rng:
    def __init__(self, seed):
        self.s = (seed & M32) or 0x9E3779B9

    def next(self):
        x = self.s
        x ^= (x << 13) & M32
        x ^= x >> 17
        x ^= (x << 5) & M32
        self.s = x
        return x

    def below(self, n):
        return (self.next() >> 8) % n


def mix(a, b):
    h = (a ^ ((b * 0x9E3779B1) & M32)) & M32
    h = (h * 0x85EBCA6B) & M32
    return h ^ (h >> 15)


def hash_id(s):
    h = 5381
    for ch in s:
        h = (h * 33 + ord(ch)) & M32
    return h


def sgn(v):
    return 1 if v > 0 else (-1 if v < 0 else 0)


def hit(a, b):
    return a[0] <= b[2] and b[0] <= a[2] and a[1] <= b[3] and b[1] <= a[3]


def inflate(r, n):
    return (r[0] - n, r[1] - n, r[2] + n, r[3] + n)


def body_rect(x, y):
    return (x, y, x + 8, y + 8)


class Agent:
    def __init__(self, aid, seed, x, y, face):
        self.id = aid
        self.rng = Rng(mix(seed, hash_id(aid)))
        self.x = x
        self.y = y
        self.face = face
        self.st = THINK
        self.clip = "idle"
        self.fi = 0
        self.ft = 0
        self.cycles = 1
        self.timer = 0
        self.path = []
        self.blocked = 0
        self.origin_y = y
        self.pace = 5 + self.rng.below(3)  # ticks per pixel when wandering: 250 to 350 ms, a calm stroll
        self.speed = self.pace
        self.clip_ms = 0
        self.mv = 0
        self.cool_social = 0
        self.cool_dance = 0
        self.cool_expr = 0
        self.wake_thr = 30 + self.rng.below(50)
        self.night = False
        self.partner = None
        self.greet_due = -1
        self.greet_target = None
        self.dance_due = -1
        self.interaction = None
        self.nap_next = False
        self.ghost = False


class World:
    def __init__(self, seed=1):
        self.seed = seed & M32
        self.t = 0
        self.agents = []
        self.activity = 100
        self.raining = False
        self.rng = Rng(mix(self.seed, 0x57))

    # ---- environment and roster ----
    def set_env(self, activity, raining):
        self.activity = 0 if activity < 0 else (100 if activity > 100 else int(activity))
        self.raining = bool(raining)

    def get(self, aid):
        for a in self.agents:
            if a.id == aid:
                return a
        return None

    def ids(self):
        return [a.id for a in self.agents]

    def add(self, aid, ceremony=True):
        """Add a Mallow. ceremony=True: it walks in from a free edge, waves and the others greet it. False
        (device boot, reload): it simply appears at a free resting place, asleep if the day is over."""
        if self.get(aid) is not None:
            return self.get(aid)
        if len(self.agents) >= MAX_AGENTS:
            raise ValueError("the world holds at most %d Mallows" % MAX_AGENTS)
        if ceremony:
            a = self._spawn_walkin(aid)
        else:
            a = self._place(aid)
        self.agents.append(a)
        return a

    def remove(self, aid):
        """The Mallow walks off the nearest side and is then deleted. Nothing else is reset."""
        a = self.get(aid)
        if a is None or a.st == LEAVE:
            return
        a.partner = None
        a.interaction = None
        a.st = LEAVE
        a.clip = "walk"
        a.fi = 0
        a.ft = 0
        a.speed = 4
        out = -9 if a.x < 28 else CANVAS
        if a.y < BANDS[0][1] + 1 or a.y > BANDS[1][0] - 1:  # resting in a band: straight out
            a.path = [(out, a.y)]
        else:  # in a corridor: finish the crossing to the nearer band, then out
            ty = 10 if a.y < 30 else 50
            a.path = [(a.x, ty), (out, ty)]

    # ---- placement ----
    def _lane_clear(self, rect):
        for o in self.agents:
            if hit(rect, inflate(body_rect(o.x, o.y), 3)):
                return False
        return True

    def _spawn_walkin(self, aid):
        a = Agent(aid, self.seed, 0, 0, 1)
        r = a.rng
        edges = [0, 1, 2, 3]
        for i in range(3, 0, -1):  # deterministic shuffle
            j = r.below(i + 1)
            edges[i], edges[j] = edges[j], edges[i]
        chosen = None
        for e in edges:
            sx, sy, tx, ty = self._entry(a, e)
            box = (min(sx, tx), min(sy, ty), max(sx, tx) + 8, max(sy, ty) + 8)
            if self._lane_clear(box):
                chosen = (sx, sy, tx, ty)
                break
            if chosen is None:
                chosen = (sx, sy, tx, ty)
        sx, sy, tx, ty = chosen
        a.x, a.y = sx, sy
        a.face = 1 if tx > sx else (-1 if tx < sx else 1)
        a.origin_y = ty
        a.st = ENTER
        a.clip = "walk"
        a.path = [(tx, ty)]
        a.speed = 4
        a.interaction = "ceremony"
        return a

    def _entry(self, a, edge):
        r = a.rng
        band = BANDS[r.below(2)]
        ty = band[0] + r.below(band[1] - band[0] + 1)
        if edge == 0:  # left
            return (-9, ty, 4 + r.below(10), ty)
        if edge == 1:  # right
            return (CANVAS, ty, XMAX - 4 - r.below(10), ty)
        tx = 4 + r.below(44)
        if edge == 2:  # top
            return (tx, -9, tx, BANDS[0][0] + r.below(11))
        return (tx, CANVAS, tx, BANDS[1][0] + r.below(11))  # bottom

    def _place(self, aid):
        a = Agent(aid, self.seed, 0, 0, 1)
        r = a.rng
        best = None
        for _ in range(40):
            band = BANDS[r.below(2)]
            x = r.below(XMAX + 1)
            y = band[0] + r.below(band[1] - band[0] + 1)
            ok = True
            for o in self.agents:
                if hit(body_rect(x, y), inflate(body_rect(o.x, o.y), 4)):
                    ok = False
                    break
            if ok:
                best = (x, y)
                break
            if best is None:
                best = (x, y)
        a.x, a.y = best
        a.origin_y = a.y
        a.face = 1 if r.below(2) else -1
        if self.activity < a.wake_thr:
            a.st = SLEEP
            a.night = True
            a.clip = "sleep"
        else:
            a.st = THINK
        return a

    # ---- paths and movement ----
    def _plan(self, a, tx, ty):
        """Waypoints from (a.x, a.y) to (tx, ty). Same band: straight. Different bands: via a side corridor."""
        x0, y0 = a.x, a.y
        if (y0 < 30) == (ty < 30):
            return [(tx, ty)]
        c0 = x0 + tx
        c1 = (XMAX - x0) + (XMAX - tx)
        if c0 < c1:
            cx = CORR[0]
        elif c1 < c0:
            cx = CORR[1]
        else:
            cx = CORR[a.rng.below(2)]
        a.origin_y = y0
        return [(cx, y0), (cx, ty), (tx, ty)]

    def _can_move(self, a, nx, ny):
        if a.st != ENTER and a.st != LEAVE:
            if nx < 0 or nx > XMAX or ny < YMIN or ny > YMAX:
                return False
        r = body_rect(nx, ny)
        if hit(r, ZONE):
            return False
        if a.ghost:
            return True
        if a.blocked > 60 and (a.st == ENTER or a.st == LEAVE):
            a.ghost = True  # a walker-in or walker-out waits six seconds, then passes whoever stands in its lane (rare)
            return True
        for o in self.agents:
            if o is a:
                continue
            if hit(r, inflate(body_rect(o.x, o.y), 1)):
                return False
        return True

    def _move_step(self, a):
        """One pixel along the path. Returns True when the path is finished."""
        if not a.path:
            return True
        wx, wy = a.path[0]
        sx = sgn(wx - a.x)
        sy = sgn(wy - a.y)
        if sx == 0 and sy == 0:
            a.path.pop(0)
            return not a.path
        nx = a.x + sx
        ny = a.y + sy
        if not self._can_move(a, nx, ny):
            if sx and sy:
                if self._can_move(a, nx, a.y):
                    ny = a.y
                    sy = 0
                elif self._can_move(a, a.x, ny):
                    nx = a.x
                    sx = 0
                else:
                    a.blocked += 1
                    return False
            else:
                a.blocked += 1
                return False
        a.blocked = 0
        if sx:
            a.face = sx
        a.x = nx
        a.y = ny
        if a.x == wx and a.y == wy:
            a.path.pop(0)
        return not a.path

    # ---- animation ----
    def _fits(self, a, name):
        env = md.ANIMS[name][2]
        if a.face < 0:
            x0, x1 = a.x + 8 - env[2], a.x + 8 - env[0]
        else:
            x0, x1 = a.x + env[0], a.x + env[2]
        r = (x0, a.y + env[1], x1, a.y + env[3])
        if hit(r, ZONE):
            return False
        for o in self.agents:
            if o is not a and hit(r, body_rect(o.x, o.y)):
                return False
        return True

    def _clip(self, a, name, cycles=1, start=0, st=CLIP):
        if not self._fits(a, name):
            return False
        a.clip = name
        a.fi = start
        a.ft = 0
        a.cycles = cycles
        a.clip_ms = 0
        a.st = st
        return True

    def _advance(self, a):
        """Advance the pose clock one tick. Returns True when a one-shot clip has just finished."""
        anim = md.ANIMS[a.clip]
        frames = anim[1]
        a.ft += TICK
        done = False
        while a.ft >= frames[a.fi][1]:
            a.ft -= frames[a.fi][1]
            a.fi += 1
            if a.fi >= len(frames):
                if anim[0] and a.st != CLIP:  # walk, idle and sleep loop for as long as their STATE lasts; a played clip counts cycles
                    a.fi = 0
                elif a.cycles > 1:
                    a.cycles -= 1
                    a.fi = 0
                else:
                    a.fi = len(frames) - 1
                    a.ft = 0
                    done = True
                    break
        return done

    # ---- decisions ----
    def _pick(self, a, opts):
        total = 0
        for o in opts:
            total += o[0]
        r = a.rng.below(total)
        for o in opts:
            if r < o[0]:
                return o[1]
            r -= o[0]
        return opts[-1][1]

    def _target(self, a):
        r = a.rng
        cur = 0 if a.y < 30 else 1
        band = BANDS[cur if r.below(100) < 70 else 1 - cur]
        tx = ty = 0
        for _ in range(6):
            tx = r.below(XMAX + 1)
            ty = band[0] + r.below(band[1] - band[0] + 1)
            ok = True
            for o in self.agents:
                if o is not a and hit(body_rect(tx, ty), inflate(body_rect(o.x, o.y), 3)):
                    ok = False
                    break
            if ok:
                break
        return tx, ty

    def _linger(self, a, ms):
        a.st = LINGER
        a.clip = "idle"
        a.fi = a.rng.below(3)
        a.ft = 0
        a.timer = ms

    def _think(self, a):
        A = self.activity
        opts = [(10 + A // 3 if A >= 15 else 4, "wander"), (30, "linger")]
        if a.cool_expr == 0:
            opts.append((6, "bored"))
            opts.append((4, "thought"))
            opts.append((3, "morph"))
            opts.append((2, "clap"))
            if a.cool_dance == 0:
                opts.append((1 + A // 25, "dance"))
            if a.cool_social == 0 and A >= 30:
                opts.append((12, "social"))
        opts.append((1 + (100 - A) // 3, "nap"))
        kind = self._pick(a, opts)
        r = a.rng
        if kind == "wander":
            tx, ty = self._target(a)
            if tx == a.x and ty == a.y:
                self._linger(a, 1200)
                return
            a.path = self._plan(a, tx, ty)
            a.speed = a.pace + (100 - A) // 25  # sleepier means slower
            a.st = WALK
            a.clip = "walk"
            a.fi = 0
            a.ft = 0
            a.blocked = 0
        elif kind == "linger":
            self._linger(a, 1500 + r.below(3000))
        elif kind == "nap":
            a.night = A < 40
            a.timer = 8000 + r.below(12000)
            if not self._clip(a, "sunset"):
                self._linger(a, 1500)
                return
            a.nap_next = True
        elif kind == "social":
            self._social(a)
        else:
            cycles = 1
            if kind == "dance":
                cycles = 3 + r.below(3)
                a.cool_dance = 20000 + r.below(20000)
                self._alert_dance(a)
            if not self._clip(a, kind, cycles):
                if not self._clip(a, "morph"):
                    self._linger(a, 1200)

    def _alert_dance(self, a):
        for o in self.agents:
            if o is a or o.st in (SLEEP, ENTER, LEAVE, APPROACH, HOLD, CLIP):
                continue
            if o.cool_dance > 0 or o.dance_due >= 0:
                continue
            if abs(o.x - a.x) <= 24 and abs(o.y - a.y) <= 24 and o.rng.below(100) < 50:
                o.dance_due = self.t + 300 + o.rng.below(600)

    def _social(self, a):
        cand = []
        for o in self.agents:
            if o is a or o.cool_social > 0 or o.partner is not None:
                continue
            if o.st not in (THINK, WALK, LINGER):
                continue
            if (o.y < 30) != (a.y < 30):
                continue
            cand.append(o)
        if not cand:
            a.cool_social = 4000
            self._linger(a, 1500)
            return
        b = cand[a.rng.below(len(cand))]
        side = -1 if (b.x >= MEET_DIST and (a.x <= b.x or b.x + MEET_DIST > XMAX)) else 1
        tx = b.x + side * MEET_DIST
        if tx < 0 or tx > XMAX:
            side = -side
            tx = b.x + side * MEET_DIST
        if tx < 0 or tx > XMAX:
            a.cool_social = 4000
            self._linger(a, 1500)
            return
        a.partner = b.id
        b.partner = a.id
        b.path = []
        b.st = HOLD
        b.clip = "idle"
        b.timer = 9000
        b.face = -side
        a.st = APPROACH
        a.clip = "walk"
        a.fi = 0
        a.ft = 0
        a.timer = 9000
        a.blocked = 0
        a.path = [(tx, b.y)]

    def _release(self, a, cool):
        b = self.get(a.partner) if a.partner is not None else None
        a.partner = None
        a.cool_social = cool
        if b is not None and b.partner == a.id:
            b.partner = None
            b.cool_social = cool
            if b.st == HOLD:
                b.st = THINK

    def _meet(self, a, b):
        """Both stand facing each other: play a pair interaction."""
        a.face = sgn(b.x - a.x) or a.face
        b.face = -a.face
        k = a.rng.below(100)
        if k < 45:
            ca, cb, cyc = "greet", "greet", 1
        elif k < 70:
            ca, cb, cyc = "friend", "greet", 1
        elif k < 85:
            ca, cb, cyc = "dance", "dance", 3
        else:
            ca, cb, cyc = "clap", "clap", 1
        a.partner = None
        b.partner = None
        a.cool_social = 15000 + a.rng.below(15000)
        b.cool_social = 15000 + b.rng.below(15000)
        if ca == "dance":
            a.cool_dance = b.cool_dance = 20000
        if not self._clip(a, ca, cyc):
            self._clip(a, "morph")
        if not self._clip(b, cb, cyc):
            self._clip(b, "morph")

    def _finish_clip(self, a):
        a.cool_expr = 3000 + a.rng.below(5000)
        if a.nap_next:
            a.nap_next = False
            a.st = SLEEP
            a.clip = "sleep"
            a.fi = 0
            a.ft = 0
            return
        if a.interaction == "ceremony":
            a.interaction = None
        a.st = THINK

    # ---- the tick ----
    def step(self):
        self.t += TICK
        gone = []
        for a in self.agents:
            if self._update(a):
                gone.append(a)
        for a in gone:
            self.agents.remove(a)

    def _update(self, a):
        for name in ("cool_social", "cool_dance", "cool_expr"):
            v = getattr(a, name)
            if v > 0:
                setattr(a, name, v - TICK if v > TICK else 0)
        st = a.st
        # interrupts from the environment: greetings and dance contagion
        if st in (THINK, WALK, LINGER):
            if a.greet_due >= 0 and self.t >= a.greet_due:
                a.greet_due = -1
                tgt = self.get(a.greet_target) if a.greet_target is not None else None
                a.path = []
                if tgt is not None:
                    a.face = sgn(tgt.x - a.x) or a.face
                if not self._clip(a, "greet"):
                    self._clip(a, "morph")
                st = a.st
            elif a.dance_due >= 0 and self.t >= a.dance_due:
                a.dance_due = -1
                a.path = []
                a.cool_dance = 20000 + a.rng.below(20000)
                if not self._clip(a, "dance", 2 + a.rng.below(3)):
                    self._clip(a, "morph")
                st = a.st
        if st == THINK:
            self._think(a)
        elif st == WALK:
            a.mv += 1
            if a.mv >= a.speed:
                a.mv = 0
                if self._move_step(a):
                    a.st = THINK
                elif a.blocked > 12:
                    a.blocked = 0
                    if a.y < BANDS[0][1] + 1 or a.y > BANDS[1][0] - 1:
                        a.st = THINK
                        a.path = []
                    else:  # blocked in a corridor: go back where we came from
                        a.path = [(a.x, a.origin_y)]
            self._advance(a)
        elif st == ENTER or st == LEAVE:
            a.mv += 1
            if a.mv >= a.speed:
                a.mv = 0
                if self._move_step(a):
                    if st == LEAVE:
                        return True
                    self._arrived(a)
                    return False
            self._advance(a)
        elif st == LINGER:
            a.timer -= TICK
            self._advance(a)
            if a.timer <= 0:
                a.st = THINK
        elif st == HOLD:
            a.timer -= TICK
            self._advance(a)
            if a.timer <= 0:
                self._release(a, 4000)
                a.st = THINK
        elif st == APPROACH:
            b = self.get(a.partner) if a.partner is not None else None
            a.timer -= TICK
            if b is None or a.timer <= 0 or b.st != HOLD:
                self._release(a, 4000)
                a.st = THINK
            else:
                if abs(b.x - a.x) <= MEET_DIST and abs(b.y - a.y) <= 5:
                    self._meet(a, b)
                    return False
                a.mv += 1
                if a.mv >= a.speed:
                    a.mv = 0
                    self._move_step(a)
                    if a.blocked > 12 or not a.path:
                        self._release(a, 4000)
                        a.st = THINK
                self._advance(a)
        elif st == CLIP:
            a.clip_ms += TICK
            if self._advance(a) or a.clip_ms >= MAX_CLIP_MS:
                self._finish_clip(a)
        elif st == SLEEP:
            self._advance(a)
            if a.night:
                if self.activity >= a.wake_thr:
                    a.night = False
                    if not self._clip(a, "wake"):
                        a.st = THINK
            else:
                a.timer -= TICK
                if a.timer <= 0:
                    if not self._clip(a, "wake"):
                        a.st = THINK
        return False

    def _arrived(self, a):
        """A walker-in has reached its place: wave, and ask everyone else to greet it."""
        a.ghost = False
        a.speed = a.pace
        a.origin_y = a.y
        if not self._clip(a, "arrive", 1, 4):
            self._clip(a, "wave")
        for o in self.agents:
            if o is a or o.st in (SLEEP, ENTER, LEAVE, APPROACH, HOLD):
                continue
            o.greet_due = self.t + 700 + o.rng.below(1500)
            o.greet_target = a.id

    # ---- drawing ----
    def frame_of(self, a):
        return md.ANIMS[a.clip][1][a.fi]

    def agent_pixels(self, a):
        """(body_points, accessory_points) in canvas coordinates, mirrored when facing left. Bodies are not
        clipped here (only while walking in or out); accessories are clipped to the canvas and kept out of the
        text zone."""
        f = self.frame_of(a)
        pose = md.POSES[f[0]]
        dy = f[3]
        mir = a.face < 0
        body = []
        for y in range(9):
            row = pose[y]
            for x in range(9):
                if (row >> (8 - x)) & 1:
                    body.append((a.x + (8 - x if mir else x), a.y + dy + y))
        names = f[4]
        if self.raining and a.st != SLEEP and a.clip not in ("sleep", "wake", "sunset"):
            neg = False
            for n in names:
                if md.EFFECTS[n][1] < 0:
                    neg = True
            if not neg:
                names = names + ("umbrella",)
        acc = []
        for n in names:
            e = md.EFFECTS[n]
            w = e[2]
            for r in range(len(e[3])):
                row = e[3][r]
                for c in range(w):
                    if (row >> (w - 1 - c)) & 1:
                        xr = e[0] + c
                        px = a.x + (8 - xr if mir else xr)
                        py = a.y + dy + e[1] + r
                        if 0 <= px < CANVAS and 0 <= py < CANVAS and not (ZONE[0] <= px <= ZONE[2] and ZONE[1] <= py <= ZONE[3]):
                            acc.append((px, py))
        return body, acc

    def rain_pixels(self):
        """Sparse falling drops that fade towards the bottom: four lists (brightest first) of canvas pixels."""
        levels = ([], [], [], [])
        if not self.raining:
            return levels
        for i in range(14):
            h = mix(self.seed, 0x5000 + i)
            col = h % CANVAS
            period = CANVAS + 8
            head = ((self.t // 60) + (h >> 8) % period) % period - 4
            for k in range(3):
                y = head - k
                if 0 <= y < CANVAS and not (ZONE[0] <= col <= ZONE[2] and ZONE[1] <= y <= ZONE[3]):
                    lvl = 0 if y < 16 else (1 if y < 32 else (2 if y < 48 else 3))
                    levels[lvl].append((col, y))
        return levels

    def snapshot(self):
        return [(a.id, a.x, a.y, a.face, a.st, a.clip, a.fi) for a in self.agents]


def layers(world, colours, accessory="#E8D68F", rain="#9CC8FF"):
    """Draw groups for Renderer.draw_world(): [(points, '#RRGGBB', trim)] back to front. trim 0 = never removed;
    larger numbers are removed first when the frame is over a limit (rain first, then accessories of the
    last Mallows, never a body). colours maps Mallow id to its colour."""
    groups = []
    r = world.rain_pixels()
    base = (int(rain[1:3], 16), int(rain[3:5], 16), int(rain[5:7], 16))
    for lvl in (3, 2, 1, 0):
        if r[lvl]:
            pct = (100, 70, 45, 25)[lvl]
            col = "#%02X%02X%02X" % (base[0] * pct // 100, base[1] * pct // 100, base[2] * pct // 100)
            groups.append((r[lvl], col, 6 + lvl))
    accs = []
    for i in range(len(world.agents)):
        a = world.agents[i]
        body, acc = world.agent_pixels(a)
        groups.append((body, colours.get(a.id, "#F0F5F1"), 0))
        if acc:
            accs.append((acc, accessory, 5 - i))
    return groups + accs
