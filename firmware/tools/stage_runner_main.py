# firmware/tools/stage_runner_main.py  (installed on the board as /main.py)
#
# STAGE RUNNER for the hardware proof. NOT the animation player and NOT the final autoboot
# program. It exists so a sparse test can run with the board on the wall adapter and the Mac
# unplugged. It never animates, never touches the network and lights at most 4 pixels.
#
# On boot: open the display ONCE (variant 1 = single 64 x 32 by default), keep it black, wait. Nothing is lit
# until you do two deliberate things with the two buttons on the board:
#
#   B (tap)               choose stage 1, 2, 3 or 4; the status LED flashes amber N times
#   A + B held 3 seconds  ARM: status LED goes green; armed for 60 seconds, then disarms
#   B held 3 s, released  next DISPLAY VARIANT (1..4, wraps): saved, then the board reboots
#   A held 1 s, released  RUN the chosen stage (only while armed). Disarms again afterwards.
#   any button, mid-run   ABORT: panel goes black at once
#
#   stage 1: one dim pixel at (32,16)        needs ONE panel on the board
#   stage 2: red, green, blue pixels         needs ONE panel on the board
#   stage 3: four marker pixels              needs BOTH panels chained
#   stage 4: VISIBILITY check, a 2 x 2 block at (31..32, 15..16), brighter than stages 1-3
#            (channel 96 of 255, 4 pixels, 8 s; see DIAG_* in hwtest_common.py)
#   stage 5: ANIMATION CLIP: the real idle animation, 30 s, through firmware/player.py and
#            firmware/renderer.py at power.RUN_PERMILLE (up to 281 lit pixels per frame)
#   stage 6: ANIMATION CLIP: sleep once, then morph once, then idle, about 20 s in total
#   stage 8: TEXT DEMO: "HELLO WORLD" on one line across the centre of the square for 30 s (90 lit pixels).
#   stage 9: SQUARE MARKER TEST: 8 dim dots on the logical canvas (4 corners and the two rows either side of
#            the join, on both edges) to check which panel is the top half and how each is turned. Needs the two-panel layout; any button aborts.
#            Stages 5 and 6 need the animation files in /assets and, in chained variants (5-8), /layout.py;
#            they refuse to run otherwise. Any button aborts and blanks the panel.
#   stage 7: NETWORK APP, supervised: Wi-Fi, polls the control room, plays what it sends (needs
#            /secrets.py, never in Git). Runs until you press any button, then blanks.
#
# AUTOSTART (opt-in, off by default): if the file /autostart exists the board runs the network app
# at boot instead of waiting here. Hold A and B while powering on to skip it; hold A and B for 3 s
# while it runs to stop it and come back to this menu. Three crashes in a row remove /autostart.
#
# Display variants 1-4 = ONE panel (single 64 x 32): generic, FM6126A init, inverted strobe, both.
# Variants 5-8 = the same four setups for TWO chained panels (128 x 32). Default is variant 1.
# After each reboot the LED flashes cyan once per variant number. Kept in /panel_variant.
# A lone panel must use variants 1-4; stage 3 (panel order) only works in variants 5-8.
#
# Status LED (a short red, green, blue, white sweep at boot proves it works):
# blue = disarmed, green = armed, white = running, red = refused/error.
# The status LED is on the board, not on the panels. Ctrl-C from a serial connection stops
# the runner, blanks the panel and returns to the REPL.

import time

import hwtest_common as hw

try:
    import gc
except ImportError:  # pragma: no cover
    gc = None

ARM_HOLD_MS = 3000
ARM_WINDOW_MS = 60000
RUN_HOLD_MS = 1000
POLL_MS = 20
TAP_MAX_MS = 1000
VARIANT_HOLD_MS = 3000
STAGES = 9
MARKER_MS = 15000
TEXT_MS = 30000
ASSETS_DIR = "/assets"
REPORT_FILE = "/last_run.txt"  # last clip run summary, so it can be read later without the Mac attached
AUTOSTART_FILE = "/autostart"
CRASH_FILE = "/crashes"
CRASH_LIMIT = 3
HEALTHY_MS = 120000
STOP_HOLD_MS = 3000
CLIP_MS = {5: 30000, 6: 20000}
CLIP_SCRIPT = {5: (), 6: ("sleep", "morph")}
VARIANT_FILE = "/panel_variant"

# Status LED levels (0-255). The first version used 16-24 and the LED was not visible on the
# real board (2026-11-25 dry run), so these are brighter. It is one small LED on the board.
BLUE = (0, 0, 48)
GREEN = (0, 64, 0)
WHITE = (48, 48, 48)
RED = (112, 0, 0)
AMBER = (112, 40, 0)
CYAN = (0, 64, 64)
OFF = (0, 0, 0)


class Abort(Exception):
    pass


APP_BUILDER = None  # tests install a builder here; on the board the default imports /secrets.py
LAYOUT_LOADER = None  # tests install a loader here; on the board /layout.py is imported


def layout_for(variant):
    """(mode, topology) for a display variant. Single-panel variants (1-4) use a 64 x 32 canvas.
    Chained variants (5-8) are the stacked 64 x 64 square and need /layout.py (which panel is on top and
    which panels are mounted upside down). topology = (top_is_far, rotate_far, rotate_board)."""
    mode = hw.variant_parts(variant)[0]
    if mode == "single":
        return ("single", (True, True, False))
    try:
        lay = LAYOUT_LOADER() if LAYOUT_LOADER else __import__("layout")
    except ImportError:
        raise ValueError("chained variants need /layout.py (panel placement not chosen yet)")
    if lay.MODE != "stacked":
        raise ValueError("/layout.py is not a stacked layout")
    return ("stacked", (lay.TOP_PANEL == "far", bool(lay.ROTATE_FAR_PANEL), bool(lay.ROTATE_BOARD_PANEL)))


def _default_builder(i75, gfx, log, lay=("single", (True, True, False))):
    import app as app_mod
    import secrets  # /secrets.py on the board, created by scripts/make_secrets.py, never committed

    return app_mod.build(i75, gfx, secrets, lay, ASSETS_DIR, log)


def _ms():
    return time.ticks_ms() if hasattr(time, "ticks_ms") else int(time.time() * 1000)


def _diff(a, b):
    return time.ticks_diff(a, b) if hasattr(time, "ticks_diff") else a - b


def _sleep_ms(ms):
    if hasattr(time, "sleep_ms"):
        time.sleep_ms(ms)
    else:
        time.sleep(ms / 1000)


class Runner:
    def __init__(self, i75, gfx, sw_a, sw_b, now=_ms, sleep_ms=_sleep_ms, log=print, variant=1, on_variant=None):
        self.i75, self.gfx = i75, gfx
        self.variant, self.on_variant = variant, on_variant
        self.sw_a, self.sw_b = sw_a, sw_b
        self.now, self.sleep_ms, self.log = now, sleep_ms, log
        self.stage = 1
        self.armed_at = None  # tick when armed; None = disarmed
        self.need_release = False
        self.both_since = None
        self.a_since = None
        self.b_since = None
        self.b_combo = False
        self.led(BLUE)

    def led(self, rgb):
        self.i75.set_led(rgb[0], rgb[1], rgb[2])

    def _pressed(self):
        return self.i75.switch_pressed(self.sw_a), self.i75.switch_pressed(self.sw_b)

    def _disarm(self):
        self.armed_at = None
        self.led(BLUE)

    def _flash(self, colour, n):
        for _ in range(n):
            self.led(colour)
            self.sleep_ms(200)
            self.led(OFF)
            self.sleep_ms(200)
        self.led(GREEN if self.armed_at is not None else BLUE)

    def tick(self):
        t = self.now()
        if self.armed_at is not None and _diff(t, self.armed_at) >= ARM_WINDOW_MS:
            self.log("runner: arm window expired, disarmed")
            self._disarm()
        a, b = self._pressed()

        if self.need_release:
            if not a and not b:
                self.need_release = False
            return

        if a and b:
            self.a_since = self.b_since = None
            self.b_combo = True
            if self.both_since is None:
                self.both_since = t
            elif _diff(t, self.both_since) >= ARM_HOLD_MS:
                self.armed_at = t
                self.led(GREEN)
                self.log("runner: ARMED for %d s, stage %d" % (ARM_WINDOW_MS // 1000, self.stage))
                self.both_since = None
                self.need_release = True
            return
        self.both_since = None

        if b and not a:
            if self.b_since is None:
                self.b_since = t
                self.b_combo = False
            return
        if self.b_since is not None and not b:  # B released
            held = _diff(t, self.b_since)
            self.b_since = None
            if not self.b_combo and not a and held < TAP_MAX_MS:
                self.stage = self.stage % STAGES + 1
                self.log("runner: stage %d" % self.stage)
                self._flash(AMBER, self.stage)
            elif not self.b_combo and not a and held >= VARIANT_HOLD_MS:
                new_variant = self.variant % hw.NUM_VARIANTS + 1
                self.log("runner: display variant %d (%s), saving and rebooting" % (new_variant, hw.VARIANTS[new_variant]))
                self._flash(CYAN, new_variant)
                self._disarm()
                if self.on_variant is not None:
                    self.on_variant(new_variant)
            self.b_combo = False
            return

        if a and not b:
            if self.a_since is None:
                self.a_since = t
            return
        if self.a_since is not None and not a:  # A released
            held = _diff(t, self.a_since)
            self.a_since = None
            if held >= RUN_HOLD_MS:
                if self.armed_at is None:
                    self.log("runner: REFUSED, not armed (hold A+B for 3 s first)")
                    self._flash(RED, 3)
                else:
                    self.run_stage()

    def _save_report(self, lines):
        try:
            with open(REPORT_FILE, "w") as f:
                f.write("\n".join(lines) + "\n")
        except Exception:
            pass  # a report is a convenience, never a reason to fail

    def _refuse(self, why):
        self.log("runner: REFUSED, " + why + "; nothing was lit")
        self._save_report(["runner v4 clip stage %d REFUSED: %s" % (self.stage, why)])
        self._flash(RED, 3)
        self._disarm()
        self.need_release = True

    def run_clip(self):
        """Stages 5 and 6: play real animation frames for a bounded time, through the player."""
        self.armed_at = None
        try:
            lay = layout_for(self.variant)
        except ValueError as e:
            return self._refuse("%s" % (e,))
        try:
            import player
            import power
            import renderer
        except ImportError as e:
            return self._refuse("animation modules missing (%r)" % (e,))
        free0 = gc.mem_free() if gc is not None and hasattr(gc, "mem_free") else None
        try:
            rend = renderer.Renderer(self.i75, self.gfx, lay[0], power.RUN_PERMILLE, topology=lay[1])
        except ValueError as e:
            return self._refuse("display does not match the layout (%s)" % (e,))
        clock = player.Clock() if hasattr(time, "ticks_ms") else player.Clock(self.now)
        p = player.Player(rend, ASSETS_DIR, clock=clock, log=self.log)
        if not p.load(verify_crc=True) or p.fault is not None:
            return self._refuse("animation files not usable (%s)" % (p.fault,))
        script = CLIP_SCRIPT[self.stage]
        limit = CLIP_MS[self.stage]
        self.led(WHITE)
        report = []

        def note(msg):
            report.append(msg)
            self.log(msg)

        note("runner: RUN clip stage %d, %d ms max, asset %s, variant %d, scale %d permille (max channel %d)" % (self.stage, limit, p.asset_version, self.variant, rend.permille, power.MAX_CHANNEL))
        start = self.now()
        idx = 0
        frames = 0
        worst = total = 0
        us = getattr(time, "ticks_us", None)
        try:
            if script:
                p.play(script[0])
                idx = 1
            while _diff(self.now(), start) < limit:
                t0 = us() if us else 0
                if p.tick():
                    frames += 1
                    if us:
                        d = time.ticks_diff(us(), t0)
                        total += d
                        if d > worst:
                            worst = d
                if script and idx < len(script) and p.cur == "idle":
                    p.play(script[idx])
                    idx += 1
                self.sleep_ms(5)
                a, b = self._pressed()
                if a or b:
                    raise Abort()
            note("runner: clip done")
        except Abort:
            note("runner: ABORTED by button, panel blanked")
        finally:
            p.close()
            try:
                rend.blank()
            except Exception:
                pass
        if frames:
            note("runner: clip frames=%d, lit(last)=%d, rejected=%d, avg draw=%s us, worst draw=%s us" % (
                frames, rend.last_lit, rend.rejected, (total // frames) if us else "n/a", worst if us else "n/a"))
        if free0 is not None:
            note("runner: free RAM before %d, after %d" % (free0, gc.mem_free()))
        self._save_report(report)
        self._disarm()
        self.need_release = True

    def run_network_stage(self):
        """Stage 7: the networked app, supervised. Any button stops it."""
        self.armed_at = None
        try:
            lay = layout_for(self.variant)
        except ValueError as e:
            return self._refuse("%s" % (e,))
        try:
            builder = APP_BUILDER or _default_builder
            application = builder(self.i75, self.gfx, self.log, lay)
        except Exception as e:
            return self._refuse("cannot start the network app (%r); is /secrets.py installed?" % (e,))
        application.led = lambda rgb: self.i75.set_led(rgb[0], rgb[1], rgb[2])  # LED: blue no Wi-Fi, amber no server, green connected
        self.log("runner: RUN network app (any button stops it). LED: blue = no Wi-Fi, amber = Wi-Fi but no control room, green = connected")
        import app as app_mod

        def abort():
            a, b = self._pressed()
            return a or b

        try:
            app_mod.run(application, abort, self.sleep_ms, self.log)
            self.log("runner: network app stopped by button, panel blanked")
        except Exception as e:
            self.log("runner: network app ERROR %r, panel blanked" % (e,))
            self._flash(RED, 3)
        self._disarm()
        self.need_release = True

    def run_text(self):
        """Stage 8: Hello World across both panels, bounded and abortable."""
        self.armed_at = None
        try:
            lay = layout_for(self.variant)
        except ValueError as e:
            return self._refuse("%s" % (e,))
        if lay[0] != "stacked":
            return self._refuse("the text demo needs the two-panel square display (variants 5-8)")
        try:
            import power
            import renderer
            import textlayout
            rend = renderer.Renderer(self.i75, self.gfx, lay[0], power.RUN_PERMILLE, topology=lay[1])
            pts = textlayout.layout("HELLO WORLD", 0, 64, rend.canvas_h)
        except Exception as e:
            return self._refuse("cannot start the text demo (%r)" % (e,))
        self.led(WHITE)
        self.log("runner: RUN text demo, %d pixels, %d ms max" % (len(pts), TEXT_MS))
        report = ["runner: text demo, %d pixels, variant %d, scale %d permille" % (len(pts), self.variant, rend.permille)]
        start = self.now()
        try:
            n = rend.draw_points(pts)
            report.append("runner: drew %d pixels, rejected=%d" % (n, rend.rejected))
            while _diff(self.now(), start) < TEXT_MS:
                self.sleep_ms(20)
                a, b = self._pressed()
                if a or b:
                    raise Abort()
            report.append("runner: text demo done")
        except Abort:
            report.append("runner: ABORTED by button")
        finally:
            try:
                rend.blank()
            except Exception:
                pass
        for line in report:
            self.log(line)
        self._save_report(report)
        self._disarm()
        self.need_release = True

    def run_markers(self):
        """Stage 9: sparse corner and join markers on the LOGICAL canvas, mapped through the layout."""
        self.armed_at = None
        try:
            lay = layout_for(self.variant)
        except ValueError as e:
            return self._refuse("%s" % (e,))
        if lay[0] != "stacked":
            return self._refuse("the square marker test needs the two-panel display (variants 5-8)")
        try:
            import power
            import renderer
            rend = renderer.Renderer(self.i75, self.gfx, lay[0], power.DEFAULT_PERMILLE, topology=lay[1])
        except Exception as e:
            return self._refuse("cannot start the marker test (%r)" % (e,))
        self.led(WHITE)
        self.log("runner: RUN square marker test, %d dots, %d ms" % (len(hw.MARKER_POINTS), MARKER_MS))
        report = ["runner: square marker test, topology top_is_far=%s rotate_far=%s rotate_board=%s" % lay[1]]
        start = self.now()
        try:
            n = rend.draw_points(hw.MARKER_POINTS)
            report.append("runner: drew %d dots, rejected=%d" % (n, rend.rejected))
            while _diff(self.now(), start) < MARKER_MS:
                self.sleep_ms(20)
                a, b = self._pressed()
                if a or b:
                    raise Abort()
            report.append("runner: marker test done")
        except Abort:
            report.append("runner: ABORTED by button")
        finally:
            try:
                rend.blank()
            except Exception:
                pass
        for line in report:
            self.log(line)
        self._save_report(report)
        self._disarm()
        self.need_release = True

    def run_stage(self):
        if self.stage == 9:
            return self.run_markers()
        if self.stage == 8:
            return self.run_text()
        if self.stage == 7:
            return self.run_network_stage()
        if self.stage >= 5:
            return self.run_clip()
        pixels, seconds = hw.stage_pixels(self.stage)
        self.armed_at = None  # every run needs a fresh arm
        self.led(WHITE)
        self.log("runner: RUN stage %d, %d pixel(s), %d s" % (self.stage, len(pixels), seconds))

        def sleep(sec):
            for _ in range(int(sec * 1000 // 50)):
                self.sleep_ms(50)
                a, b = self._pressed()
                if a or b:
                    raise Abort()

        # let go of A first so the release itself cannot abort the run
        try:
            hw.show(self.i75, self.gfx, pixels, seconds, sleep, hw.stage_is_diagnostic(self.stage))
            self.log("runner: stage done, panel blanked")
        except Abort:
            self.log("runner: ABORTED by button, panel blanked")
        except ValueError as e:  # checked before anything is lit
            self.log("runner: stage %d cannot run in variant %d (%s); nothing was lit" % (self.stage, self.variant, e))
            self._flash(RED, 3)
        self._disarm()
        self.need_release = True


def _exists(path):
    try:
        import os
        os.stat(path)
        return True
    except OSError:
        return False


def _write_text(path, text):
    try:
        with open(path, "w") as f:
            f.write(text)
    except OSError:
        pass


def _remove(path):
    try:
        import os
        os.remove(path)
    except OSError:
        pass


def _read_int(path):
    try:
        with open(path) as f:
            return int(f.read().strip())
    except Exception:
        return 0


def run_unattended(i75, gfx, variant, sw_a, sw_b, log=print, now=None, sleep_ms=None, reset=None, builder=None):
    """Autostart: run the network app until A and B are held for 3 s. Returns 'stopped', 'refused'
    or 'disabled'. On an unexpected error it reboots (a transient fault recovers by itself), and
    after CRASH_LIMIT consecutive crashes it removes /autostart so the board stays in the menu."""
    now = now or _ms
    sleep_ms = sleep_ms or _sleep_ms
    reset = reset or _reset
    try:
        lay = layout_for(variant)
    except ValueError as e:
        log("autostart: refused, %s" % (e,))
        return "refused"
    try:
        application = (builder or APP_BUILDER or _default_builder)(i75, gfx, log, lay)
    except Exception as e:
        log("autostart: cannot start (%r); staying in the menu" % (e,))
        return "refused"
    import app as app_mod

    held = [None]
    healthy = [False]
    started = now()

    def abort():
        t = now()
        if i75.switch_pressed(sw_a) and i75.switch_pressed(sw_b):
            if held[0] is None:
                held[0] = t
            return _diff(t, held[0]) >= STOP_HOLD_MS
        held[0] = None
        if not healthy[0] and _diff(t, started) >= HEALTHY_MS:
            healthy[0] = True
            _write_text(CRASH_FILE, "0")
        return False

    i75.set_led(0, 0, 0)
    log("autostart: running the network app (hold A+B for 3 s to stop)")
    try:
        app_mod.run(application, abort, sleep_ms, log)
    except Exception as e:
        crashes = _read_int(CRASH_FILE) + 1
        _write_text(CRASH_FILE, str(crashes))
        log("autostart: ERROR %r (crash %d of %d)" % (e, crashes, CRASH_LIMIT))
        if crashes >= CRASH_LIMIT:
            _remove(AUTOSTART_FILE)
            _write_text(CRASH_FILE, "0")
            i75.set_led(RED[0], RED[1], RED[2])
            log("autostart: disabled after repeated crashes; staying in the menu")
            return "disabled"
        sleep_ms(2000)
        reset()
        return "disabled"
    log("autostart: stopped by A+B")
    return "stopped"


def led_selftest(i75, sleep_ms=None):
    """Boot sweep so you can see the status LED works: red, green, blue, white, then blue."""
    sleep_ms = sleep_ms or _sleep_ms
    for colour in (RED, GREEN, BLUE, WHITE):
        i75.set_led(colour[0], colour[1], colour[2])
        sleep_ms(500)
    i75.set_led(BLUE[0], BLUE[1], BLUE[2])


def read_variant():
    try:
        with open(VARIANT_FILE) as f:
            v = int(f.read().strip())
        return v if v in hw.VARIANTS else 1
    except Exception:
        return 1


def write_variant(v):
    with open(VARIANT_FILE, "w") as f:
        f.write(str(v))


def _reset():
    import machine
    machine.reset()


def main(reset=None):
    import interstate75

    reset = reset or _reset
    sw_a = getattr(interstate75, "SWITCH_A", 0)
    sw_b = getattr(interstate75, "SWITCH_B", 1)
    log = print
    variant = read_variant()
    mode, setup = hw.variant_parts(variant)
    log("stage runner v5: opening the display once, variant %d (%s), panel stays black" % (variant, hw.VARIANTS[variant]))
    i75 = gfx = None

    def change_variant(v):
        write_variant(v)
        _sleep_ms(300)
        reset()

    try:
        try:
            i75, gfx = hw.open_display(mode, setup)
        except Exception as e:
            if variant != 1:
                log("runner: variant %d failed to open (%r); falling back to variant 1 and rebooting" % (variant, e))
                write_variant(1)
                reset()
                return
            raise
        hw.blank(i75, gfx)
        led_selftest(i75)
        for _ in range(variant):  # cyan flashes = variant number
            i75.set_led(CYAN[0], CYAN[1], CYAN[2])
            _sleep_ms(250)
            i75.set_led(0, 0, 0)
            _sleep_ms(250)
        i75.set_led(BLUE[0], BLUE[1], BLUE[2])
        runner = Runner(i75, gfx, sw_a, sw_b, variant=variant, on_variant=change_variant)
        if _exists(AUTOSTART_FILE) and not (i75.switch_pressed(sw_a) and i75.switch_pressed(sw_b)):
            run_unattended(i75, gfx, variant, sw_a, sw_b, log, reset=reset)
            i75.set_led(BLUE[0], BLUE[1], BLUE[2])
        log("runner: disarmed. Tap B = stage, hold A+B 3 s = arm, hold A 1 s + release = run, hold B 3 s = next display variant. Stages 5-6 = animation clips, 7 = network app, 8 = text demo, 9 = square marker test.")
        while True:
            runner.tick()
            _sleep_ms(POLL_MS)
    except KeyboardInterrupt:
        log("runner: stopped from serial")
    except Exception as e:
        log("runner: ERROR %r, panel blanked, stopped" % (e,))
        if i75 is not None:
            i75.set_led(RED[0], RED[1], RED[2])
        raise
    finally:
        if i75 is not None:
            try:
                hw.blank(i75, gfx)
            except Exception:
                pass


if __name__ == "__main__":
    main()
