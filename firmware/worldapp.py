# firmware/worldapp.py
# Runs the Mallow world on the board: roster sync from the server, London time and weather into the world's
# environment, fixed 50 ms simulation ticks, drawing through Renderer.draw_world. MicroPython and CPython
# compatible. Never blocks and never touches the network; app.py feeds it validated config and time.
#
# Rules:
#   * the first roster applied after a boot never plays a join ceremony (nothing is replayed on reboot); a
#     Mallow that appears in a LATER config walks in, waves, and the others greet it;
#   * editing a Mallow's name or colour only changes its colour entry: nothing restarts, no ceremony;
#   * removing a Mallow makes it walk off; the others carry on;
#   * scheduled green and FOOD takeovers are KNOWN to this module (takeover()) but the full-panel backgrounds
#     are not drawn on the hardware until their power has been measured (BACKGROUNDS_ENABLED): the world simply
#     carries on underneath, and the status says what is scheduled;
#   * a text message is drawn last, inside the reserved zone x 10..53, and nothing else is ever drawn there.
import os
import time

import backdrop
import clockmodel
import power
import textlayout
import world as worldmod

try:
    import gc
except ImportError:  # pragma: no cover
    gc = None

if hasattr(time, "ticks_us"):
    def _now_us():
        return time.ticks_us()

    def _since_us(t0):
        return time.ticks_diff(time.ticks_us(), t0)
else:  # CPython (tests)
    def _now_us():
        return int(time.perf_counter() * 1000000)

    def _since_us(t0):
        return int(time.perf_counter() * 1000000) - t0

# Full-panel gradient backgrounds (docs/world-v2.md). Owner decision 2026-12-07: play them on the panels, supervised, at
# a ceiling of power.BG_PERMILLE (half the sheep ceiling) with a 2 s fade in and out. Safety net: a marker file exists
# while a background is on the panels; if the board restarts while it is there (a brownout, a reset, a crash) the next
# boot locks backgrounds (/bg_locked) until staff unlock them, so a power problem can never become a restart loop.
ACTIVE_MARK = "/bg_active"
LOCK_MARK = "/bg_locked"
FRAME_MS = 100  # the videos are 10 frames a second
ZONE_X0 = worldmod.ZONE[0]
TEXT_W = worldmod.ZONE[2] - worldmod.ZONE[0] + 1  # 44
MIN_DRAW_MS = 50
ENV_EVERY_MS = 1000
MAX_STEPS = 4
LOW_RAM = 60000  # collect garbage early: each frame builds lists, and the heap should never run to its end mid-draw
STATS_EVERY_MS = 30000  # one log line with the measured drawing cost, so the first run on the board gives real numbers


def text_points(message, size, canvas_h):
    """The message centred in the reserved zone (so centred on the canvas), or ValueError."""
    return [(x + ZONE_X0, y) for x, y in textlayout.layout(message, size, TEXT_W, canvas_h)]


def _exists(path):
    try:
        os.stat(path)
        return True
    except OSError:
        return False


def _touch(path):
    try:
        f = open(path, "w")
        f.write("1")
        f.close()
        return True
    except OSError:
        return False


def _remove(path):
    try:
        os.remove(path)
    except OSError:
        pass


class WorldRunner:
    def __init__(self, rend, clock, timekeeper, log=print, assets_dir="/assets", state_dir=""):
        self.rend = rend
        self.assets_dir = assets_dir
        self.state_dir = state_dir
        self.bd = {}  # kind -> Backdrop, loaded on first use
        self.bd_fault = None
        self.bg_enabled = False  # scheduled gradients (a staff setting from the server)
        self.bg_kind = None  # the backdrop on the panels (or fading), "green" or "food"
        self.hold = False  # a game is waiting for or using the panels: fade any gradient out and start none
        self.bg_level_ms = 0  # fade position 0..power.BG_RAMP_MS
        self.bg_ms = 0  # time into the video
        self.manual_kind = None
        self.manual_end = None
        self.skip_slot = False  # staff stopped a scheduled gradient: stay off until that slot is over
        self.locked = _exists(state_dir + LOCK_MARK)
        if _exists(state_dir + ACTIVE_MARK):  # the last run ended while a background was on the panels
            _remove(state_dir + ACTIVE_MARK)
            _touch(state_dir + LOCK_MARK)
            self.locked = True
            log("world: restarted while a background was on the panels: backgrounds are LOCKED until staff unlock them")
        self.clock = clock
        self.time = timekeeper
        self.log = log
        self.world = None
        self.colours = {}
        self.names = {}
        self.accessory = "#E8D68F"
        self.raining_cfg = False
        self.synced_roster = False  # False until the first roster of this boot has been applied
        self.pending = []  # (id, ceremony) waiting for a free slot (a Mallow is still walking off)
        self.acc = 0
        self.last = None
        self.last_draw = None
        self.sig = None
        self.dirty = True
        self.env_at = None
        self.takeover = None
        self.phase = "unsynced"
        self.activity = clockmodel.UNSYNCED_ACTIVITY
        self.steps = 0
        self.draws = 0
        self.draw_us_total = 0
        self.draw_us_max = 0
        self.stats_at = None
        self.overlay = []  # extra draw groups on top of the world (the phone test pixel; later, games)

    # ---- configuration from the server (already validated by config_store) ----
    def apply(self, w):
        first = self.world is None or w["seed"] != self.world.seed
        if first:
            self.world = worldmod.World(w["seed"])
            self.synced_roster = False
            self.pending = []
        self.accessory = w["accessory_color"]
        self.raining_cfg = w["raining"]
        self.bg_enabled = w.get("backgrounds") is True
        ids = []
        for m in w["mallows"]:
            ids.append(m["id"])
            self.colours[m["id"]] = m["color"]
            self.names[m["id"]] = m["name"]
        for a in list(self.world.agents):
            if a.id not in ids and a.st != worldmod.LEAVE:
                self.world.remove(a.id)
        self.pending = [p for p in self.pending if p[0] in ids]
        for i in ids:
            if self.world.get(i) is None and not any(p[0] == i for p in self.pending):
                self.pending.append((i, self.synced_roster))
        self.synced_roster = True
        self._admit()
        self.dirty = True
        self._environment(force=True)

    def _admit(self):
        keep = []
        for aid, ceremony in self.pending:
            if len(self.world.agents) < worldmod.MAX_AGENTS:
                self.world.add(aid, ceremony)
                self.log("world: %s %s" % ("welcomed" if ceremony else "placed", self.names.get(aid, aid)))
            else:
                keep.append((aid, ceremony))
        self.pending = keep

    def backdrop_due(self):
        """Would a gradient be on the panels now if nothing were holding the world back? (A vote makes way for it.)"""
        if self.world is None:
            return False
        self._environment()
        if self.bg_kind is not None:
            return True
        held, self.hold = self.hold, False
        want = self._want(self.clock.ms())
        self.hold = held
        return want is not None

    def mark_dirty(self):
        self.dirty = True

    def resume(self):
        """The panels are the world's again: carry on from now, without catching up on the time away."""
        self.hold = False
        self.last = None
        self.acc = 0
        self.last_draw = None
        self.dirty = True

    # ---- backgrounds ----
    def _backdrop(self, kind):
        b = self.bd.get(kind)
        if b is None and self.bd_fault is None:
            try:
                b = backdrop.Backdrop("%s/backdrops/%s.bdp" % (self.assets_dir, kind))
                self.bd[kind] = b
            except Exception as e:  # missing or damaged file: no backgrounds, the world carries on
                self.bd_fault = "%s: %r" % (kind, e)
                self.log("world: backdrop unavailable (%s)" % (self.bd_fault,))
        return b

    def play_backdrop(self, kind, ms):
        """Staff pressed play. Returns False (and says why in the log) if it cannot start."""
        if kind not in ("green", "food"):
            return False
        if self.locked:
            self.log("world: backdrop refused: backgrounds are locked after an unexpected restart")
            return False
        if self.rend.blackout or self._backdrop(kind) is None:
            return False
        self.manual_kind = kind
        self.manual_end = self.clock.add(self.clock.ms(), ms)
        self.skip_slot = False
        self.log("world: playing the %s gradient for %d s" % (kind, ms // 1000))
        return True

    def stop_backdrop(self):
        self.manual_kind = None
        if self.takeover is not None and self.bg_kind is not None:
            self.skip_slot = True  # a scheduled slot that staff stopped stays stopped until the slot ends

    def unlock(self):
        _remove(self.state_dir + LOCK_MARK)
        _remove(self.state_dir + ACTIVE_MARK)
        self.locked = False
        self.bd_fault = None
        self.log("world: backgrounds unlocked")

    def backgrounds_state(self):
        if self.locked:
            return "locked"
        if self.bd_fault is not None:
            return "fault"
        return "on" if self.bg_enabled else "off"

    def _want(self, now):
        if self.locked or self.bd_fault is not None or self.rend.blackout or self.hold:
            return None
        if self.manual_kind is not None:
            if self.clock.diff(now, self.manual_end) < 0:
                return self.manual_kind
            self.manual_kind = None
        if self.takeover is None:
            self.skip_slot = False
        elif self.bg_enabled and not self.skip_slot:
            return self.takeover[0]
        return None

    def _fade(self, now, dt):
        want = self._want(now)
        if want is not None and (self.bg_kind is None or self.bg_kind == want):
            if self.bg_kind is None:
                self.bg_kind = want
                self.bg_ms = 0
                _touch(self.state_dir + ACTIVE_MARK)
            self.bg_level_ms = min(power.BG_RAMP_MS, self.bg_level_ms + dt)
        elif self.bg_kind is not None:
            self.bg_level_ms = max(0, self.bg_level_ms - dt)
            if self.bg_level_ms == 0:
                self.bg_kind = None
                _remove(self.state_dir + ACTIVE_MARK)  # a clean finish: nothing to lock
        if self.bg_kind is not None:
            self.bg_ms += dt

    @property
    def bg_level(self):
        return self.bg_level_ms * 100 // power.BG_RAMP_MS

    # ---- environment: London time, activity, weather ----
    def _environment(self, force=False):
        now = self.clock.ms()
        if not force and self.env_at is not None and self.clock.diff(now, self.env_at) < ENV_EVERY_MS:
            return
        self.env_at = now
        utc = self.time.utc_ms()
        if utc is None:
            self.activity = clockmodel.UNSYNCED_ACTIVITY
            self.takeover = None
            self.phase = "unsynced"
        else:
            y, mo, d, h, mi, s, wd, off = clockmodel.london(utc)
            self.activity = clockmodel.activity(h, mi, wd)
            self.phase = clockmodel.phase(h, mi, wd)
            self.takeover = clockmodel.takeover(h, mi, s, wd)
        self.world.set_env(self.activity, self.raining_cfg)

    # ---- the loop step ----
    def tick(self):
        """Advance the simulation by the real time elapsed and redraw when something changed. Returns True if drawn."""
        w = self.world
        if w is None:
            return False
        now = self.clock.ms()
        if self.last is None:
            self.last = now
        dt = self.clock.diff(now, self.last)
        self.acc += dt
        self.last = now
        self._fade(now, dt)
        if self.acc > worldmod.TICK * MAX_STEPS:
            self.acc = worldmod.TICK * MAX_STEPS  # fell behind: drop the lag, never fast-forward
        n = 0
        while self.acc >= worldmod.TICK and n < MAX_STEPS:
            w.step()
            self.acc -= worldmod.TICK
            n += 1
        self.steps += n
        if n:
            self._environment()
            if self.pending:
                self._admit()
        sig = self._signature()
        if sig == self.sig and not self.dirty:
            return False
        if self.last_draw is not None and self.clock.diff(now, self.last_draw) < MIN_DRAW_MS and not self.dirty:
            return False
        self.sig = sig
        self.dirty = False
        self.last_draw = now
        t0 = _now_us()
        shown = False
        if self.bg_kind is not None and self.bg_level > 0:
            bd = self._backdrop(self.bg_kind)
            if bd is not None:
                try:
                    bd.load(self.bg_ms // FRAME_MS)
                    food = self.bg_kind == "food"
                    self.rend.draw_backdrop([] if food else worldmod.layers(w, self.colours, self.accessory) + self.overlay, worldmod.ZONE, bd, self.bg_level, food, not food)
                    shown = True
                except ValueError as e:  # a damaged frame: drop the backgrounds, keep the world
                    self.bd_fault = "frame: %s" % (e,)
                    self.log("world: backdrop frame unusable (%s)" % (e,))
        if not shown:
            self.rend.draw_world(worldmod.layers(w, self.colours, self.accessory) + self.overlay, worldmod.ZONE)
        us = _since_us(t0)
        self.draws += 1
        self.draw_us_total += us
        if us > self.draw_us_max:
            self.draw_us_max = us
        if gc is not None and hasattr(gc, "mem_free") and gc.mem_free() < LOW_RAM:
            gc.collect()
        self._report(now)
        return True

    def _report(self, now):
        if self.stats_at is None:
            self.stats_at = now
            return
        if self.clock.diff(now, self.stats_at) < STATS_EVERY_MS or not self.draws:
            return
        self.stats_at = now
        ram = -1
        if gc is not None and hasattr(gc, "mem_free"):
            gc.collect()  # so the number is what is really free, not what is waiting to be collected
            ram = gc.mem_free()
        self.log("world: %d draws, compose+draw avg %d ms max %d ms, lit %d, rejected %d, free RAM %d" % (
            self.draws, self.draw_us_total // self.draws // 1000, self.draw_us_max // 1000, self.rend.last_lit, self.rend.rejected, ram))
        self.draws = 0
        self.draw_us_total = 0
        self.draw_us_max = 0

    def _signature(self):
        w = self.world
        rain = w.t // 60 if w.raining else -1
        s = [rain, self.rend.blackout, self.rend.text_on, self.bg_kind, self.bg_level_ms // 40, self.bg_ms // FRAME_MS if self.bg_kind is not None else 0]
        for a in w.agents:
            s.append((a.x, a.y, a.face, a.clip, a.fi))
        return tuple(s)

    def close(self):
        pass

    def summary(self):
        return {"mallows": len(self.world.agents) if self.world is not None else 0, "phase": self.phase, "activity": self.activity, "backgrounds": self.backgrounds_state(), "backdrop": self.bg_kind if self.bg_level > 0 else None}
