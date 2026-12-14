"""Full-panel gradient backgrounds on the board: packed assets, the renderer's span drawing and ceiling, the fade, manual play,
the schedule, and the lock that follows an unexpected restart. Software only: no current has been measured."""
import json
import os
import sys
import unittest

import _paths  # noqa: F401
import numpy as np
import pack_backdrops as pb
import reference_renderer as rr
import test_network as tn
import test_player as tp
import test_world as tw
import test_worldapp as twa

FW = os.path.join(_paths.REPO, "firmware")
if FW not in sys.path:
    sys.path.insert(0, FW)

import backdrop  # noqa: E402
import config_store as cs  # noqa: E402
import power  # noqa: E402
import renderer as renderer_mod  # noqa: E402
import world as w  # noqa: E402
import wordmarkdata  # noqa: E402

BLACK = (0, 0, 0)
BD = os.path.join(FW, "assets", "backdrops")


def read(path, mode="rb"):
    with open(path, mode) as fh:
        return fh.read()


def frame_pixels(bd):
    out, p = [], 0
    for _y in range(64):
        n = bd.buf[p]
        p += 1
        for _ in range(n):
            out.extend([bd.buf[p]] * bd.buf[p + 1])
            p += 2
    return out


class Assets(unittest.TestCase):
    def test_packed_files_are_current_and_decode_to_the_converted_video_closely(self):
        self.assertEqual(os.popen("python3 %s --check" % os.path.join(_paths.REPO, "scripts", "pack_backdrops.py")).read().strip(), "backdrops are up to date")
        for name in ("green", "food"):
            raw = np.frombuffer(read(os.path.join(_paths.REPO, "assets", "backdrops", name + ".bin")), dtype=np.uint8).reshape(-1, 64, 64, 3)
            data = read(os.path.join(BD, name + ".bdp"))
            pal, idx = pb.decode(data)
            self.assertLessEqual(len(pal), 255)
            self.assertEqual(idx.shape, (len(raw), 4096))
            err = np.abs(pal[idx].reshape(-1, 64, 64, 3).astype(int) - raw.astype(int))
            self.assertLess(err.mean(), 3.0, name)  # full-brightness colours differ by at most half a step of 32
            self.assertLessEqual(int(err.max()), 5, name)
            # at the background ceiling the board's output is within one level of the ideal scaled video
            fit = backdrop.Backdrop(os.path.join(BD, name + ".bdp")).fit_permille
            scaled = np.array([power.scale_rgb(tuple(int(v) for v in c), fit) for c in pal])
            ideal = (raw.astype(int) * fit + 500) // 1000
            self.assertLessEqual(int(np.abs(scaled[idx].reshape(-1, 64, 64, 3) - ideal).max()), 3, name)  # at most 3 output levels of 204: under 2%
            # the power fit: no frame of the video costs more than the background budget at that brightness (1% for rounding)
            cost = scaled[idx].sum(2).sum(1)
            self.assertLessEqual(int(cost.max()), power.BG_BUDGET * 1.01, name)
            self.assertGreater(int(cost.max()), power.BG_BUDGET * 0.9, name + ": the fit uses the budget, it does not waste it")
            self.assertLess(len(data), 400000, "small enough for the board's flash")

    def test_the_board_loader_matches_the_reference_decoder_for_every_frame(self):
        for name in ("green", "food"):
            path = os.path.join(BD, name + ".bdp")
            _pal, idx = pb.decode(read(path))
            bd = backdrop.Backdrop(path)
            self.assertEqual(bd.frames, len(idx))
            for i in range(bd.frames):
                bd.load(i)
                self.assertEqual(frame_pixels(bd), idx[i].tolist(), (name, i))
            bd.load(bd.frames + 3)  # wraps
            self.assertEqual(bd.index, 3)

    def test_a_damaged_or_foreign_file_is_refused(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "x.bdp")
            for blob in (b"", b"NOPE" + b"\0" * 20, b"BDP1" + b"\x00\x00\x01"):
                with open(p, "wb") as fh:
                    fh.write(blob)
                with self.assertRaises(Exception):
                    backdrop.Backdrop(p)
            good = read(os.path.join(BD, "food.bdp"))
            with open(p, "wb") as fh:
                fh.write(good[:2000])  # truncated: the header may parse but a frame cannot be read
            try:
                bd = backdrop.Backdrop(p)
            except Exception:
                return
            with self.assertRaises(ValueError):
                bd.load(10)

    def test_wordmark_runs_equal_the_supplied_logo(self):
        wm = json.loads(read(os.path.join(_paths.REPO, "shared", "food_wordmark.json"), "r"))
        want = {(wordmarkdata.ORIGIN[0] + x, wordmarkdata.ORIGIN[1] + y) for y, row in enumerate(wm["rows"]) for x, c in enumerate(row) if c == "1"}
        got = {(x + i, y) for x, y, n in wordmarkdata.RUNS for i in range(n)}
        self.assertEqual(got, want)
        self.assertEqual(wordmarkdata.ORIGIN, (4, 21))


def reference_backdrop(bd, level, permille, black_pts):
    p = min(permille, power.BG_PERMILLE, bd.fit_permille) * level // 100
    rows = [[BLACK] * 64 for _ in range(64)]
    for i, c in enumerate(frame_pixels(bd)):
        rows[i // 64][i % 64] = power.scale_rgb(bd.palette[c], p)
    for x, y in black_pts:
        rows[y][x] = BLACK
    hw = rr.to_hardware(rows, "stacked", top_is_far=True, rotate_far=True, rotate_board=False)
    return {(x, y): px for y, row in enumerate(hw) for x, px in enumerate(row) if px != BLACK}


class RendererBackdrop(unittest.TestCase):
    def setUp(self):
        self.rend, self.i75 = tw.make_renderer("stacked", 200)

    def test_every_frame_on_the_hardware_buffer_equals_the_reference_and_respects_the_ceiling(self):
        for name in ("green", "food"):
            bd = backdrop.Backdrop(os.path.join(BD, name + ".bdp"))
            wm = [(x + i, y) for x, y, n in wordmarkdata.RUNS for i in range(n)]
            for i in range(0, bd.frames, 7):
                bd.load(i)
                for level in (100, 50, 3):
                    self.rend.draw_backdrop([], w.ZONE, bd, level, wordmark=(name == "food"), show_text=False)
                    lit = self.i75.snapshots[-1].lit()
                    self.assertEqual(lit, reference_backdrop(bd, level, 200, wm if name == "food" else []), (name, i, level))
                    self.assertLessEqual(max((max(v) for v in lit.values()), default=0), power.scale_rgb((255, 255, 255), bd.fit_permille)[0])

    def test_the_ceiling_follows_the_staff_brightness_and_never_exceeds_the_background_cap(self):
        bd = backdrop.Backdrop(os.path.join(BD, "food.bdp"))
        bd.load(10)
        for permille in (0, 50, 100, 200, 900):
            rend, i75 = tw.make_renderer("stacked", permille)
            rend.draw_backdrop([], w.ZONE, bd, 100)
            lit = i75.snapshots[-1].lit()
            top = max((max(v) for v in lit.values()), default=0)
            self.assertLessEqual(top, power.BG_MAX_CHANNEL)
            self.assertLessEqual(top, power.scale_rgb((255, 255, 255), min(rend.permille, power.BG_PERMILLE, bd.fit_permille))[0])

    def test_silhouettes_and_message_are_black_and_blackout_and_level_zero_are_black(self):
        bd = backdrop.Backdrop(os.path.join(BD, "green.bdp"))
        bd.load(0)
        pts = [(x, 5) for x in range(10, 20)] + [(12, 60)]
        self.rend.set_text([(30, 30), (31, 30)], "#FFFFFF")
        self.rend.set_text_visible(True)
        self.rend.draw_backdrop([(pts, "#FFFFFF", 0)], w.ZONE, bd, 100)
        lit = self.i75.snapshots[-1].lit()
        ref = reference_backdrop(bd, 100, 200, pts + [(30, 30), (31, 30)])
        self.assertEqual(lit, ref)
        self.rend.draw_backdrop([], w.ZONE, bd, 0)
        self.assertEqual(self.i75.snapshots[-1].lit(), {})
        self.rend.set_blackout(True)
        self.rend.draw_backdrop([], w.ZONE, bd, 100)
        self.assertEqual(self.i75.snapshots[-1].lit(), {})


class Runner(twa.Base):
    def setUp(self):
        super().setUp()
        self.send(twa.world_block(twa.ROSTER, backgrounds=False), server_time="2026-12-05T12:00:00.000Z")  # a Saturday noon: nothing scheduled
        self.rn = self.app.runner

    def backdrop_cmd(self, reaction, minutes=1, **over):
        self.cmd_n = getattr(self, "cmd_n", 0) + 1
        cmd = tn.good_command(id="%08d-1234-1234-1234-123456789abc" % self.cmd_n, type="backdrop", reaction=reaction, cycles=minutes, expires_at="2026-12-05T12:00:30.000Z")
        cmd.update(over)
        self.assertIsNone(cs.validate_command(cmd), cmd)
        self.app.on_config(self.cfg(twa.world_block(twa.ROSTER, backgrounds=False), command=cmd, server_time="2026-12-05T12:00:00.000Z"))

    def marker(self, name):
        return os.path.exists(os.path.join(self.tmp, name))

    def test_manual_play_fades_in_over_two_seconds_plays_then_fades_out_and_leaves_no_marker(self):
        self.backdrop_cmd("green", 1)
        self.assertTrue(self.marker("bg_active") is False)  # nothing yet: starts on the next tick
        self.run_ms(300)
        self.assertEqual(self.rn.bg_kind, "green")
        self.assertTrue(self.marker("bg_active"))
        levels = []
        for _ in range(30):
            self.run_ms(100)
            levels.append(self.rn.bg_level)
        self.assertEqual(levels, sorted(levels), "fades in monotonically")
        self.assertEqual(levels[-1], 100)
        self.assertLess(levels[1], 25, "no sudden jump to full")
        self.assertLess(levels[5], 60)
        peak = 0
        for s in self.i75.snapshots[-20:]:
            peak = max(peak, max(max(v) for v in s.lit().values()))
        self.assertLessEqual(peak, power.scale_rgb((255, 255, 255), min(self.rend.permille, power.BG_PERMILLE, self.rn._backdrop("green").fit_permille))[0])
        self.assertGreater(len(self.i75.snapshots[-1].lit()), 3500, "the whole panel is the gradient")
        self.run_ms(60000)  # the minute ends, then the fade-out
        self.run_ms(3000)
        self.assertIsNone(self.rn.bg_kind)
        self.assertFalse(self.marker("bg_active"), "a clean finish leaves nothing to lock")
        self.assertFalse(self.marker("bg_locked"))
        self.assertTrue(self.i75.snapshots[-1].lit() and len(self.i75.snapshots[-1].lit()) < 500, "the Mallows are back")

    def test_food_hides_the_world_and_shows_only_the_black_wordmark(self):
        self.backdrop_cmd("food", 1)
        self.run_ms(3000)
        lit = self.i75.snapshots[-1].lit()
        wm = {rr.logical_to_hardware(x + i, y) for x, y, n in wordmarkdata.RUNS for i in range(n)}
        for p in wm:
            self.assertNotIn(p, lit)
        self.assertGreater(len(lit), 3000)
        # the world kept running underneath
        before = {a.id: (a.x, a.y) for a in self.rn.world.agents}
        self.run_ms(5000)
        self.assertTrue(self.rn.world.t > 0 and {a.id for a in self.rn.world.agents} == set(before))

    def test_stop_and_return_to_idle_end_a_manual_gradient_with_a_fade(self):
        self.backdrop_cmd("green", 5)
        self.run_ms(3000)
        self.assertEqual(self.rn.bg_level, 100)
        self.backdrop_cmd("stop")
        self.run_ms(300)
        self.assertLess(self.rn.bg_level, 100)
        self.run_ms(2500)
        self.assertIsNone(self.rn.bg_kind)

    def test_the_schedule_plays_green_at_quarter_past_only_when_staff_have_switched_it_on(self):
        mon = "2026-12-07T09:15:30.000Z"
        self.send(twa.world_block(twa.ROSTER, backgrounds=False), server_time=mon)
        self.run_ms(4000)
        self.assertIsNone(self.rn.bg_kind)
        self.assertEqual(self.rn.backgrounds_state(), "off")
        self.send(twa.world_block(twa.ROSTER, backgrounds=True), server_time=mon)
        self.run_ms(4000)
        self.assertEqual((self.rn.bg_kind, self.rn.backgrounds_state()), ("green", "on"))
        hb = self.app.heartbeat()
        self.assertEqual((hb["backgrounds"], hb["backdrop"], hb["takeover"]), ("on", "green", "green"))
        # staff stop it: it stays stopped for the rest of that slot
        self.backdrop_cmd("stop")
        self.run_ms(4000)
        self.assertIsNone(self.rn.bg_kind)

    def test_an_unexpected_restart_locks_backgrounds_until_staff_unlock_them(self):
        self.backdrop_cmd("green", 5)
        self.run_ms(1500)
        self.assertTrue(self.marker("bg_active"))
        # power is cut mid-gradient: the marker file survives; a new boot finds it
        self.mk()
        self.assertTrue(self.marker("bg_locked"))
        self.app.state_dir = self.tmp
        self.send(twa.world_block(twa.ROSTER, backgrounds=True), server_time="2026-12-07T09:15:30.000Z")
        self.run_ms(3000)
        self.assertEqual((self.app.runner.backgrounds_state(), self.app.runner.bg_kind), ("locked", None))
        self.assertFalse(self.app.runner.play_backdrop("green", 60000))
        self.assertTrue(any("LOCKED" in m for m in self.logs))
        self.cmd_n = 100
        cmd = tn.good_command(id="%08d-1234-1234-1234-123456789abc" % 101, type="backdrop", reaction="unlock", cycles=1, expires_at="2026-12-07T09:16:30.000Z")
        self.app.on_config(self.cfg(twa.world_block(twa.ROSTER, backgrounds=True), command=cmd, server_time="2026-12-07T09:15:30.000Z"))
        self.assertFalse(self.marker("bg_locked"))
        self.run_ms(4000)
        self.assertEqual(self.app.runner.bg_kind, "green")

    def test_missing_files_mean_no_backgrounds_but_the_world_carries_on(self):
        self.rn.assets_dir = os.path.join(self.tmp, "nope")
        self.backdrop_cmd("green", 1)
        self.run_ms(3000)
        self.assertIsNone(self.rn.bg_kind)
        self.assertEqual(self.rn.backgrounds_state(), "fault")
        self.assertTrue(self.i75.snapshots[-1].lit())

    def test_expired_backdrop_commands_are_ignored_and_blackout_wins(self):
        self.cmd_n = 50
        cmd = tn.good_command(id="%08d-1234-1234-1234-123456789abc" % 51, type="backdrop", reaction="green", cycles=1, expires_at="2026-12-05T11:59:00.000Z")
        self.app.on_config(self.cfg(twa.world_block(twa.ROSTER, backgrounds=False), command=cmd, server_time="2026-12-05T12:00:00.000Z"))
        self.run_ms(2000)
        self.assertIsNone(self.rn.bg_kind)
        self.backdrop_cmd("green", 2)
        self.run_ms(2500)
        self.assertEqual(self.rn.bg_level, 100)
        self.app.on_config(self.cfg(twa.world_block(twa.ROSTER, backgrounds=False), blackout=True, server_time="2026-12-05T12:00:00.000Z"))
        self.run_ms(3000)
        self.assertEqual(self.i75.snapshots[-1].lit(), {})
        self.assertIsNone(self.rn.bg_kind)

    def test_validation_of_backdrop_commands(self):
        ok = tn.good_command(type="backdrop", reaction="food", cycles=3)
        self.assertIsNone(cs.validate_command(ok))
        for bad in (dict(reaction="disco"), dict(reaction=None), dict(cycles=0), dict(cycles=99), dict(type="paint")):
            self.assertIsNotNone(cs.validate_command(dict(ok, **bad)), bad)


if __name__ == "__main__":
    unittest.main()
