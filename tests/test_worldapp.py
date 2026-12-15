"""The Mallow world inside the networked app: roster, join ceremony, London time, weather, text, blackout, limits."""
import json
import os
import shutil
import sys
import tempfile
import unittest

import _paths  # noqa: F401
import reference_renderer as rr
import test_network as tn
import test_player as tp
import test_world as tw

FW = os.path.join(_paths.REPO, "firmware")
if FW not in sys.path:
    sys.path.insert(0, FW)

import app as app_mod  # noqa: E402
import clockmodel  # noqa: E402
import config_store as cs  # noqa: E402
import isotime  # noqa: E402
import player as player_mod  # noqa: E402
import power  # noqa: E402
import world as w  # noqa: E402

MON_0915 = "2026-12-07T09:15:30.000Z"  # Monday, GMT: a green takeover is on (90 s left)
SAT_NOON = "2026-12-05T12:00:00.000Z"


def mallow(i, name, colour):
    return {"id": i, "name": name, "color": colour}


def world_block(mallows, **over):
    b = {"enabled": True, "seed": 42, "accessory_color": "#E8D68F", "raining": False, "mallows": mallows}
    b.update(over)
    return b


ROSTER = [mallow("maria", "Maria", "#F0F5F1"), mallow("ian", "Ian", "#FF6FA5"), mallow("kay", "Kay", "#7BE08A")]


def twa_block():
    return world_block(ROSTER)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.t = tp.FakeTime()
        self.logs = []
        self.players = []
        self.rev = 10
        self.mk()

    def tearDown(self):
        for p in self.players:
            p.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def mk(self, cache=None):
        if cache is not None:
            with open(os.path.join(self.tmp, "config.json"), "w") as f:
                f.write(json.dumps(cache))
        self.rend, self.i75 = tp.make_renderer("stacked", colours=("#F0F5F1",) * 3)
        self.pl = player_mod.Player(self.rend, tp.ASSETS, clock=self.t.clock, log=self.logs.append)
        self.pl.load()
        self.players.append(self.pl)
        self.store = cs.ConfigStore(self.t.clock, os.path.join(self.tmp, "config.json"), log=self.logs.append)
        self.app = app_mod.App(self.pl, self.rend, self.store, self.t.clock, log=self.logs.append)
        self.app.state_dir = self.tmp  # the background marker files go in the test's own folder, never the real root
        self.app.assets_dir = tp.ASSETS
        self.net = tn.FakeNet()
        self.app.net = self.net
        self.app.boot()

    def cfg(self, world=None, **over):
        self.rev += 1
        c = tn.good_config(revision=self.rev, server_time=over.pop("server_time", MON_0915), **over)
        if world is not None:
            c["world"] = world
        return c

    def send(self, world=None, **over):
        ok = self.app.on_config(self.cfg(world, **over))
        self.assertTrue(ok)

    def run_ms(self, ms, step=10):
        end = self.t.t + ms
        while self.t.t < end:
            self.app.tick()
            self.t.t += step

    def agents(self):
        return {a.id: a for a in self.app.runner.world.agents}


class Config(unittest.TestCase):
    def test_validation(self):
        good = tn.good_config(world=world_block(ROSTER))
        self.assertIsNone(cs.validate_config(good))
        bad = [
            world_block(ROSTER + [mallow("a", "A", "#FFFFFF"), mallow("b", "B", "#FFFFFF"), mallow("c", "C", "#FFFFFF")]),  # six
            world_block([mallow("x", "X", "#FFF")]), world_block([mallow("X", "X", "#FFFFFF")]), world_block([mallow("a", "", "#FFFFFF")]),
            world_block([mallow("a", "<b>", "#FFFFFF")]), world_block([mallow("a", "A", "#FFFFFF"), mallow("a", "B", "#FFFFFF")]),
            world_block(ROSTER, seed=-1), world_block(ROSTER, seed=True), world_block(ROSTER, raining="yes"), world_block(ROSTER, accessory_color="gold"),
            world_block(ROSTER, enabled="yes"), "world", [],
        ]
        for b in bad:
            cfg = tn.good_config(world=b)
            self.assertIsNotNone(cs.validate_config(cfg), b)

    def test_text_must_fit_the_reserved_zone_only_in_the_world(self):
        long = {"enabled": True, "message": "ABCDEFGHIJKLM", "color": "#F0F5F1", "size": 1, "auto_size": True}
        self.assertIsNone(cs.validate_config(tn.good_config(text=long)))  # 13 chars = 51 px: fine for the classic sheep
        self.assertEqual(cs.validate_config(tn.good_config(text=long, world=world_block(ROSTER))), "text message")
        ok = dict(long, message="HELLO WORLD")
        self.assertIsNone(cs.validate_config(tn.good_config(text=ok, world=world_block(ROSTER))))


class WorldInApp(Base):
    def test_world_starts_from_the_server_and_draws_only_outside_the_text_zone(self):
        self.send(world_block(ROSTER))
        self.assertTrue(self.app.world_on)
        self.assertTrue(all(a.st != w.ENTER for a in self.app.runner.world.agents), "first roster of a boot: no ceremony")
        self.run_ms(6000)
        self.assertGreater(len(self.i75.snapshots), 20)
        self.assertEqual(self.rend.rejected, 0)
        z = w.ZONE
        for snap in self.i75.snapshots[-60:]:
            self.assertEqual(snap.fill, (0, 0, 0))
            for rgb in snap.lit().values():
                self.assertLessEqual(max(rgb), power.MAX_CHANNEL)

    def test_hardware_frame_equals_the_reference_for_the_same_world(self):
        self.send(world_block(ROSTER, raining=True))
        self.run_ms(4000)
        rn = self.app.runner
        # render the current world state again through the reference composer and compare to the board buffer
        n = len(self.i75.snapshots)
        rn.mark_dirty()
        self.app.tick()
        self.assertEqual(len(self.i75.snapshots), n + 1)
        groups = w.layers(rn.world, rn.colours, rn.accessory)  # the world as it was when that frame was drawn
        ref, info = rr.compose_world(groups, None, None, self.rend.permille, zone=w.ZONE)
        self.assertEqual(self.i75.snapshots[-1].lit(), tw.reference_hw(ref))
        self.assertEqual(self.rend.last_lit, info["lit"])

    def test_a_new_mallow_walks_in_and_nobody_else_is_reset_and_edits_do_not_restart_anything(self):
        self.send(world_block(ROSTER))
        self.run_ms(3000)
        world = self.app.runner.world
        before = {a.id: (a.x, a.y) for a in world.agents}
        self.send(world_block(ROSTER + [mallow("sam", "Sam", "#6FC3FF")]))
        self.assertIs(self.app.runner.world, world, "the same world object: no reset")
        sam = world.get("sam")
        self.assertEqual(w.STATE_NAMES[sam.st], "enter")
        self.assertTrue({a.id: (a.x, a.y) for a in world.agents if a.id != "sam"} == before)
        self.run_ms(15000)
        self.assertNotEqual(w.STATE_NAMES[world.get("sam").st], "enter")
        # recolour and rename Ian: no new agent, no ceremony, position untouched
        pos = (world.get("ian").x, world.get("ian").y)
        edited = [dict(m, name="Ian R", color="#00FF00") if m["id"] == "ian" else m for m in ROSTER] + [mallow("sam", "Sam", "#6FC3FF")]
        self.send(world_block(edited))
        self.assertEqual(self.app.runner.colours["ian"], "#00FF00")
        self.assertEqual(sorted(world.ids()), ["ian", "kay", "maria", "sam"])
        self.assertNotEqual(w.STATE_NAMES[world.get("ian").st], "enter")
        self.assertLessEqual(abs(world.get("ian").x - pos[0]) + abs(world.get("ian").y - pos[1]), 2)

    def test_removing_a_mallow_makes_it_walk_off_and_the_others_carry_on(self):
        self.send(world_block(ROSTER))
        self.run_ms(2000)
        self.send(world_block(ROSTER[:2]))
        self.assertEqual(w.STATE_NAMES[self.app.runner.world.get("kay").st], "leave")
        self.run_ms(40000)
        self.assertEqual(sorted(self.app.runner.world.ids()), ["ian", "maria"])

    def test_a_reboot_does_not_replay_the_ceremony(self):
        self.send(world_block(ROSTER))
        self.store.flush()
        self.t.t += 40000
        self.store.flush()
        with open(os.path.join(self.tmp, "config.json")) as fh:
            cached = json.load(fh)
        self.assertIn("world", cached)
        self.mk(cache=cached)
        self.assertTrue(self.app.world_on)
        self.assertTrue(all(a.st != w.ENTER for a in self.app.runner.world.agents))
        self.assertEqual(len(self.app.runner.world.agents), 3)

    def test_london_time_schedule_and_weather_reach_the_world(self):
        self.send(world_block(ROSTER, raining=True))
        rn = self.app.runner
        self.run_ms(1500)
        self.assertEqual(rn.phase, "waking")
        self.assertEqual(rn.takeover[0], "green")
        self.assertTrue(rn.world.raining)
        self.assertEqual(rn.activity, 10 + (9 * 60 + 15 - 540) * 90 // 30)
        # a green takeover is scheduled; the gradient is only drawn when staff have switched backgrounds on
        self.assertEqual(rn.backgrounds_state(), "off")
        self.assertIsNone(rn.bg_kind)
        self.assertLessEqual(self.rend.last_lit, power.MAX_LIT_PIXELS)
        self.send(world_block(ROSTER), server_time=SAT_NOON)
        self.run_ms(1500)
        self.assertEqual((rn.phase, rn.takeover, rn.activity), ("weekend", None, clockmodel.WEEKEND))

    def test_unsynced_clock_means_an_ordinary_day_with_no_takeover(self):
        cfg = self.cfg(world_block(ROSTER))
        self.app._apply(cfg)  # as a cached config at boot: no server time yet
        self.run_ms(1500)
        self.assertEqual((self.app.runner.phase, self.app.runner.takeover), ("unsynced", None))
        self.assertEqual(self.app.runner.activity, clockmodel.UNSYNCED_ACTIVITY)

    def test_text_sits_in_the_zone_and_nothing_else_is(self):
        txt = {"enabled": True, "message": "HELLO WORLD", "color": "#F0F5F1", "size": 1, "auto_size": True}
        self.send(world_block(ROSTER + [mallow("sam", "Sam", "#6FC3FF")], raining=True), text=txt)
        self.run_ms(20000)
        self.assertEqual(self.rend.rejected, 0)
        text_px = None
        for snap in self.i75.snapshots[-40:]:
            lit = snap.lit()
            self.assertGreaterEqual(len(lit), 90)
        self.assertEqual(self.rend.last_text, 90)
        # map the hardware buffer back to the canvas: every lit pixel inside the zone must be message text
        inv = {}
        for y in range(64):
            for x in range(64):
                hx = self.rend.mode == "stacked"
                top = y < 32
                ly = y if top else y - 32
                far = top == self.rend.top_is_far
                rot = self.rend.rot_far if far else self.rend.rot_board
                base = 0 if far else 64
                inv[(base + 63 - x, 31 - ly) if rot else (base + x, ly)] = (x, y)
        inside = 0
        for hw in self.i75.snapshots[-1].lit():
            x, y = inv[hw]
            if w.ZONE[0] <= x <= w.ZONE[2] and w.ZONE[1] <= y <= w.ZONE[3]:
                inside += 1
        self.assertEqual(inside, 90, "only the message is lit inside the reserved zone")

    def test_blackout_and_resume(self):
        self.send(world_block(ROSTER))
        self.run_ms(1000)
        self.send(world_block(ROSTER), blackout=True)
        self.run_ms(500)
        self.assertEqual(self.i75.snapshots[-1].lit(), {})
        self.send(world_block(ROSTER), blackout=False)
        self.run_ms(500)
        self.assertTrue(self.i75.snapshots[-1].lit())

    def test_reaction_commands_are_ignored_and_the_classic_sheep_return_when_the_world_is_off(self):
        self.send(world_block(ROSTER))
        cmd = tn.good_command(expires_at="2026-12-07T09:16:30.000Z")
        self.app.on_config(self.cfg(world_block(ROSTER), command=cmd))
        self.assertTrue(any("runs itself" in l for l in self.logs))
        self.assertEqual(self.app.state(), "idle")
        self.send(world_block(ROSTER, enabled=False))
        self.assertFalse(self.app.world_on)
        self.run_ms(800)
        self.assertEqual(self.pl.cur, "idle")
        self.assertTrue(self.i75.snapshots[-1].lit())

    def test_four_mallows_rain_and_text_never_break_the_power_limits(self):
        txt = {"enabled": True, "message": "HELLO WORLD", "color": "#F0F5F1", "size": 1, "auto_size": True}
        four = ROSTER + [mallow("sam", "Sam", "#6FC3FF")]
        self.send(world_block(four, raining=True), text=txt)
        peak = 0
        for _ in range(900):
            self.run_ms(100)
            snap = self.i75.snapshots[-1]
            lit = snap.lit()
            self.assertLessEqual(len(lit), power.MAX_LIT_PIXELS + power.MAX_TEXT_PIXELS)
            for rgb in lit.values():
                self.assertLessEqual(max(rgb), power.MAX_CHANNEL)
            peak = max(peak, len(lit))
        self.assertEqual(self.rend.rejected, 0)
        self.assertLessEqual(self.rend.last_cost, power.FRAME_BUDGET)

    def test_the_measured_drawing_cost_is_logged_for_the_first_run_on_the_board(self):
        self.send(world_block(ROSTER))
        self.run_ms(70000)
        lines = [l for l in self.logs if l.startswith("world: ") and "draws" in l]
        self.assertGreaterEqual(len(lines), 2)
        self.assertRegex(lines[-1], r"world: \d+ draws, compose\+draw avg \d+ ms max \d+ ms, lit \d+, rejected 0, free RAM")

    def test_memory_is_collected_before_the_heap_runs_low(self):
        calls = []

        class FakeGc:
            free = 30000

            def mem_free(self):
                return self.free

            def collect(self):
                calls.append(1)
                self.free = 300000

        fake = FakeGc()
        old = app_mod.worldapp.gc
        app_mod.worldapp.gc = fake
        try:
            self.send(world_block(ROSTER))
            self.run_ms(3000)
        finally:
            app_mod.worldapp.gc = old
        self.assertGreaterEqual(len(calls), 1)

    def test_the_world_picture_the_control_room_mirrors(self):
        self.assertIsNone(self.app.world_state())  # not in world mode yet
        self.send(twa_block())
        self.run_ms(3000)
        snap = self.app.world_state()
        self.assertEqual(sorted(snap), ["a", "bd", "r", "t"])
        self.assertEqual(len(snap["a"]), 3)
        self.assertIsNone(snap["bd"])
        for row in snap["a"]:
            self.assertEqual(len(row), 8)
        self.assertLess(len(json.dumps(snap)), 700, "small enough to post every two seconds over a weak link")

    def test_heartbeat_describes_the_world(self):
        self.send(world_block(ROSTER))
        self.run_ms(1500)
        hb = self.app.heartbeat()
        self.assertEqual((hb["mode"], hb["mallows"], hb["time_synced"], hb["takeover"]), ("world", 3, True, "green"))

    def test_the_network_never_blocks_the_world(self):
        self.send(world_block(ROSTER))
        self.app.net = None  # offline from here on
        before = len(self.i75.snapshots)
        self.run_ms(5000)
        self.assertGreater(len(self.i75.snapshots), before + 10)

    def test_single_panel_boards_stay_classic(self):
        rend, i75 = tp.make_renderer("single", colours=("#F0F5F1",) * 3)
        pl = player_mod.Player(rend, tp.ASSETS, clock=self.t.clock, log=lambda m: None)
        pl.load()
        self.players.append(pl)
        store = cs.ConfigStore(self.t.clock, os.path.join(self.tmp, "c3.json"), log=lambda m: None)
        a = app_mod.App(pl, rend, store, self.t.clock, log=lambda m: None)
        a.net = tn.FakeNet()
        a.boot()
        a.on_config(self.cfg(world_block(ROSTER)))
        self.assertFalse(a.world_on)


if __name__ == "__main__":
    unittest.main()
