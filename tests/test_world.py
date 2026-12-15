"""Mallow world: canonical assets, the deterministic simulation (invariants over many seeds), the join
ceremony, and the renderer's final-scene power checks against the independent reference."""
import json
import os
import subprocess
import sys
import unittest

import _paths  # noqa: F401
import fake_board
import reference_renderer as rr

REPO = _paths.REPO
FW = os.path.join(REPO, "firmware")
if FW not in sys.path:
    sys.path.insert(0, FW)

import mallowdata as md  # noqa: E402
import power  # noqa: E402
import renderer as renderer_mod  # noqa: E402
import world as w  # noqa: E402

with open(os.path.join(REPO, "assets", "mallow_sprite_assets.json")) as _fh:
    SRC = json.load(_fh)
BLACK = (0, 0, 0)
COLOURS = {"a": "#F0F5F1", "b": "#FF6FA5", "c": "#7BE08A", "d": "#6FC3FF"}


def in_zone(p):
    return w.ZONE[0] <= p[0] <= w.ZONE[2] and w.ZONE[1] <= p[1] <= w.ZONE[3]


def make_world(seed, names=("a", "b", "c"), ceremony=False):
    world = w.World(seed)
    for n in names:
        world.add(n, ceremony)
    return world


class Assets(unittest.TestCase):
    def test_generated_module_is_current(self):
        r = subprocess.run([sys.executable, os.path.join(REPO, "scripts", "pack_mallow.py"), "--check"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_poses_round_trip(self):
        for name, rows in SRC["poses"].items():
            self.assertEqual(["".join(str((v >> (8 - x)) & 1) for x in range(9)) for v in md.POSES[name]], rows, name)

    def test_effects_round_trip(self):
        for name, e in SRC["effects"].items():
            ox, oy, width, rows = md.EFFECTS[name]
            self.assertEqual((ox, oy), tuple(e["offset"]))
            self.assertEqual(["".join(str((v >> (width - 1 - c)) & 1) for c in range(width)) for v in rows], e["rows"], name)

    def test_animation_timing_round_trip(self):
        self.assertEqual(sorted(md.ANIMS), sorted(SRC["animations"]))
        for name, a in SRC["animations"].items():
            loop, frames, _env = md.ANIMS[name]
            self.assertEqual(loop, a["loop"])
            self.assertEqual([(f[0], f[1], list(f[2:4]), list(f[4])) for f in frames], [(f["pose"], f["duration_ms"], f["body_offset"], f["effects"]) for f in a["frames"]], name)

    def test_budget_facts_from_the_design_sheet(self):
        self.assertEqual(sum(bin(v).count("1") for v in md.POSES["idle"]), 55)
        self.assertLessEqual(4 * max(sum(bin(v).count("1") for v in p) for p in md.POSES.values()), 220)
        self.assertEqual(md.EXCLUSION, (10, 24, 53, 39))
        self.assertEqual(md.MAX_AGENTS, 4)
        self.assertLessEqual(4 * SRC["budget"]["max_single_agent_frame_pixels"], 272)

    def test_envelopes_cover_every_pixel(self):
        for name, (loop, frames, env) in md.ANIMS.items():
            for pose, dur, dx, dy, fx in frames:
                self.assertTrue(env[0] <= dx and env[2] >= 8 + dx and env[1] <= dy and env[3] >= 8 + dy)
                for n in fx:
                    ox, oy, ww, rows = md.EFFECTS[n]
                    self.assertTrue(env[0] <= ox + dx and env[2] >= ox + dx + ww - 1 and env[1] <= oy + dy and env[3] >= oy + dy + len(rows) - 1)


def run_checked(seed, ticks, events, names=("a", "b", "c")):
    """Step a world with scripted events and check every invariant each tick. Returns summary stats."""
    world = make_world(seed, names)
    prev = {}
    seen_clips = set()
    seen_states = set()
    peak_union = 0
    for t in range(ticks):
        if t in events:
            events[t](world)
        world.step()
        for a in world.agents:
            rect = w.body_rect(a.x, a.y)
            seen_clips.add(a.clip)
            seen_states.add(w.STATE_NAMES[a.st])
            assert not w.hit(rect, w.ZONE), (seed, t, a.id, "body in text zone")
            if a.st not in (w.ENTER, w.LEAVE):
                assert 0 <= a.x <= w.XMAX and w.YMIN <= a.y <= w.YMAX, (seed, t, a.id, "body out of bounds")
            for b in world.agents:
                if b is not a and not (a.ghost or b.ghost):
                    assert not w.hit(rect, w.body_rect(b.x, b.y)), (seed, t, a.id, b.id, "bodies overlap")
            if a.id in prev:
                assert abs(prev[a.id][0] - a.x) <= 1 and abs(prev[a.id][1] - a.y) <= 1, (seed, t, a.id, "teleported")
            prev[a.id] = (a.x, a.y)
        groups = w.layers(world, COLOURS)
        bodies = 0
        for pts, _c, trim in groups:
            if trim == 0:
                bodies += len(pts)
            for p in pts:
                if trim == 0:
                    assert not in_zone(p), (seed, t, "body pixel in zone")
        assert bodies <= 220
        px, info = rr.compose_world(groups, None, None, 200, zone=w.ZONE)
        assert px is not None and not info["rejected"], (seed, t)
        assert info["lit"] <= 281 and info["cost"] <= power.FRAME_BUDGET
        peak_union = max(peak_union, info["lit"])
        for p in px:
            assert not in_zone(p)
    return seen_clips, seen_states, peak_union


EVENTS = {
    0: lambda W: None,
    400: lambda W: W.add("d", True),
    3000: lambda W: W.set_env(100, True),
    5000: lambda W: W.set_env(10, False),
    9000: lambda W: W.set_env(100, False),
    9500: lambda W: W.remove("b"),
}


class Simulation(unittest.TestCase):
    def test_invariants_over_many_seeds(self):
        clips = set()
        states = set()
        for seed in range(1, 9):
            c, s, peak = run_checked(seed, 12000, EVENTS)
            clips |= c
            states |= s
            self.assertLessEqual(peak, 281)
        for needed in ("walk", "idle", "sleep", "wake", "greet", "arrive", "dance"):
            self.assertIn(needed, clips)
        for needed in ("enter", "leave", "approach", "hold", "sleep", "clip", "walk"):
            self.assertIn(needed, states)

    def test_a_played_clip_always_ends_even_when_the_animation_data_says_loop(self):
        """Regression: `dance` is a looping animation in the canonical data; two Mallows that began one danced for
        minutes because only cycles of NON-looping clips were counted."""
        world = make_world(3, ("a", "b"))
        a, b = world.agents
        a.x, a.y, b.x, b.y, a.face, b.face = 10, 10, 28, 10, 1, -1
        self.assertTrue(world._clip(a, "dance", 3) and world._clip(b, "dance", 3))
        for _ in range(20 * 8):  # eight seconds is plenty for three cycles of 0.9 s
            world.step()
        self.assertTrue(a.st != w.CLIP and b.st != w.CLIP, (a.clip, b.clip))

    def test_no_gesture_or_interaction_ever_lasts_longer_than_the_cap(self):
        longest = 0
        for seed in (1, 2, 3, 7, 11):
            world = make_world(seed, ("a", "b", "c", "d"))
            run = {}
            for _ in range(20 * 60 * 15):  # fifteen minutes
                world.step()
                for ag in world.agents:
                    key = (ag.id, ag.clip)
                    if ag.st == w.CLIP:
                        run[ag.id] = run.get(ag.id, 0) + w.TICK
                        longest = max(longest, run[ag.id])
                        self.assertLessEqual(run[ag.id], w.MAX_CLIP_MS + w.TICK, (seed, ag.id, ag.clip))
                    else:
                        run[ag.id] = 0
        self.assertLess(longest, w.MAX_CLIP_MS, "normal clips end on their own, long before the safety cap")

    def test_walking_is_a_calm_stroll(self):
        fastest = 0
        for seed in (1, 5, 9):
            world = make_world(seed, ("a", "b", "c", "d"))
            history = {}
            for _ in range(20 * 60 * 6):
                world.step()
                for ag in world.agents:
                    h = history.setdefault(ag.id, [])
                    h.append((ag.x, ag.y, ag.st))
                    if len(h) > 20:
                        x0, y0, _s = h[-21]
                        if all(s[2] not in (w.ENTER, w.LEAVE) for s in h[-21:]):
                            fastest = max(fastest, abs(ag.x - x0), abs(ag.y - y0))
                        h.pop(0)
        self.assertLessEqual(fastest, 4, "no more than 4 pixels in any second")

    def test_deterministic(self):
        def trace(seed):
            world = make_world(seed)
            out = []
            for t in range(3000):
                if t == 500:
                    world.add("d", True)
                if t == 1500:
                    world.set_env(30, True)
                world.step()
                out.append(world.snapshot())
            return out
        self.assertEqual(trace(5), trace(5))
        self.assertNotEqual(trace(5), trace(6))

    def test_engine_capacity_is_five(self):
        world = make_world(1, ("a", "b", "c", "d", "e"))  # the server's `places` setting (default 4) is the usual limit
        with self.assertRaises(ValueError):
            world.add("f", True)
        self.assertIs(world.add("a", True), world.get("a"))  # adding an existing identity is a no-op

    def test_join_ceremony(self):
        world = make_world(3)
        for _ in range(400):
            world.step()
        before = {a.id: (a.x, a.y) for a in world.agents}
        new = world.add("d", True)
        self.assertEqual(w.STATE_NAMES[new.st], "enter")
        self.assertTrue(new.x < 0 or new.x >= 64 or new.y < 0 or new.y >= 64, "walks in from outside the canvas")
        moved = {a.id: 0 for a in world.agents}
        last = dict(before)
        greeted = set()
        arrive_frames = []
        for _ in range(500):
            world.step()
            for a in world.agents:
                if a.id in last:
                    moved[a.id] = max(moved[a.id], abs(a.x - last[a.id][0]), abs(a.y - last[a.id][1]))
                last[a.id] = (a.x, a.y)
                if a.id != "d" and a.clip == "greet":
                    greeted.add(a.id)
            if world.get("d").clip == "arrive":
                arrive_frames.append(world.get("d").fi)
        self.assertTrue(all(v <= 1 for v in moved.values()), "existing Mallows are never moved or reset: %r" % moved)
        self.assertTrue(arrive_frames and min(arrive_frames) >= 4, "the newcomer waves (frames 4+ of arrive)")
        awake = [a for a in ("a", "b", "c")]
        self.assertGreaterEqual(len(greeted), 1, "someone waved back")
        self.assertTrue(greeted <= set(awake))
        self.assertEqual(len(world.agents), 4)

    def test_remove_walks_off_and_resets_nothing(self):
        world = make_world(2, ("a", "b", "c", "d"))
        for _ in range(200):
            world.step()
        world.remove("c")
        last = {a.id: (a.x, a.y) for a in world.agents}
        for _ in range(3000):
            world.step()
            for a in world.agents:
                if a.id != "c":
                    self.assertLessEqual(abs(a.x - last[a.id][0]) + abs(a.y - last[a.id][1]), 2)
                last[a.id] = (a.x, a.y)
        self.assertEqual(sorted(world.ids()), ["a", "b", "d"])

    def test_evening_sleep_and_morning_wake(self):
        world = make_world(4, ("a", "b", "c", "d"))
        world.set_env(5, False)
        for _ in range(2400):
            world.step()
        asleep = sum(1 for a in world.agents if a.st == w.SLEEP)
        self.assertGreaterEqual(asleep, 3)
        wakes = set()
        for act in range(5, 101, 5):  # gradual wake-up: each Mallow has its own threshold
            world.set_env(act, False)
            for _ in range(200):
                world.step()
                for a in world.agents:
                    if a.clip == "wake":
                        wakes.add(a.id)
        self.assertEqual(len(wakes), 4)
        ts = sorted(a.wake_thr for a in world.agents)
        self.assertGreater(len(set(ts)), 1, "wake thresholds differ so they do not wake in unison")

    def test_pair_interactions_and_cooldowns(self):
        social = ("greet", "friend", "dance", "clap")
        seeds_with_pairs = 0
        for seed in (7, 1, 2, 3):
            world = make_world(seed, ("a", "b", "c", "d"))
            together = 0
            for _ in range(20000):
                world.step()
                if sum(1 for a in world.agents if a.clip in social and a.st == w.CLIP) >= 2:
                    together += 1
                for a in world.agents:
                    self.assertGreaterEqual(a.cool_social, 0)
            seeds_with_pairs += 1 if together else 0
        self.assertGreaterEqual(seeds_with_pairs, 3, "Mallows regularly socialise in pairs")

    def test_rain_umbrellas_and_drops(self):
        world = make_world(1, ("a", "b"))
        for _ in range(200):
            world.step()
        dry = [w.World.agent_pixels(world, a) for a in world.agents]
        world.set_env(100, True)
        wet = [w.World.agent_pixels(world, a) for a in world.agents]
        self.assertTrue(all(len(b[1]) > len(d[1]) for d, b in zip(dry, wet)), "umbrella accessory appears")
        self.assertEqual([d[0] for d in dry], [b[0] for b in wet], "bodies are untouched by rain")
        drops = world.rain_pixels()
        n = sum(len(x) for x in drops)
        self.assertGreater(n, 0)
        self.assertTrue(all(not in_zone(p) for lvl in drops for p in lvl))
        world.set_env(100, False)
        self.assertEqual(sum(len(x) for x in world.rain_pixels()), 0)

    def test_facing_left_mirrors_the_whole_group(self):
        world = make_world(1, ("a",))
        a = world.agents[0]
        a.x, a.y, a.clip, a.fi = 20, 10, "wave", 2
        a.face = 1
        right = world.agent_pixels(a)
        a.face = -1
        left = world.agent_pixels(a)
        for r, l in zip(right, left):
            self.assertEqual(sorted(((2 * 20 + 8 - x), y) for x, y in r), sorted(l))


def make_renderer(mode="stacked", permille=200):
    fake, _ = fake_board.make_module()
    name = "DISPLAY_INTERSTATE75_64X32" if mode == "single" else "DISPLAY_INTERSTATE75_128X32"
    i75 = fake.Interstate75(display=name)
    return renderer_mod.Renderer(i75, i75.display, mode, permille), i75


def reference_hw(pixels, topology=(True, True, False)):
    rows = [[BLACK] * 64 for _ in range(64)]
    for (x, y), rgb in pixels.items():
        rows[y][x] = rgb
    hw = rr.to_hardware(rows, "stacked", top_is_far=topology[0], rotate_far=topology[1], rotate_board=topology[2])
    return {(x, y): px for y, row in enumerate(hw) for x, px in enumerate(row) if px != BLACK}


class RendererWorld(unittest.TestCase):
    def draw(self, groups, text=None, permille=200):
        rend, i75 = make_renderer(permille=permille)
        if text:
            rend.set_text(text[0], text[1])
            rend.set_text_visible(True)
        n = rend.draw_world(groups, w.ZONE)
        snap = i75.snapshots[-1]
        self.assertEqual(snap.fill, BLACK)
        return rend, n, snap.lit()

    def test_world_frames_match_the_reference_on_the_hardware_buffer(self):
        world = make_world(9, ("a", "b", "c", "d"))
        world.set_env(100, True)
        text = [(x, 30) for x in range(14, 50)]
        for t in range(1500):
            world.step()
            if t % 25:
                continue
            groups = w.layers(world, COLOURS)
            rend, n, lit = self.draw(groups, (text, "#F0F5F1"))
            ref, info = rr.compose_world(groups, text, "#F0F5F1", 200, zone=w.ZONE)
            self.assertEqual(lit, reference_hw(ref), t)
            self.assertEqual(n, info["lit"])
            self.assertEqual(rend.last_cost, info["cost"])

    def test_over_the_cap_removes_rain_then_accessories_never_bodies(self):
        bodies = [([(x, 5) for x in range(0, 55)] + [(x, 6) for x in range(0, 55)], "#F0F5F1", 0)]  # 110
        bodies.append(([(x, 7) for x in range(0, 55)] + [(x, 8) for x in range(0, 55)], "#FF6FA5", 0))  # 110 -> 220
        acc = [([(x, 50) for x in range(0, 30)], "#E8D68F", 3)]  # 30
        rain = [([(x, 60) for x in range(0, 50)], "#9CC8FF", 6)]  # 50: total 300 > 281
        _, n, lit = self.draw(bodies + acc + rain)
        self.assertEqual(n, 281)
        ref, info = rr.compose_world(bodies + acc + rain, None, None, 200, zone=w.ZONE)
        self.assertEqual(info["lit"], 281)
        self.assertEqual(sum(1 for p in ref if p[1] == 60), 31, "the rain pixels were removed first")
        self.assertEqual(sum(1 for p in ref if p[1] == 50), 30, "accessories survive while rain remains to remove")
        self.assertEqual(sum(1 for p in ref if p[1] <= 8), 220, "bodies are never touched")
        self.assertEqual(lit, reference_hw(ref))

    def test_bodies_alone_over_the_cap_reject_the_frame(self):
        bodies = [([(x, y) for x in range(0, 40) for y in range(0, 8)], "#F0F5F1", 0)]  # 320
        rend, n, lit = self.draw(bodies)
        self.assertEqual((n, lit), (0, {}))
        self.assertEqual(rend.rejected, 1)
        ref, info = rr.compose_world(bodies, None, None, 200, zone=w.ZONE)
        self.assertIsNone(ref)

    def test_budget_is_enforced_on_the_final_composed_scene(self):
        # a bright, small-count scene can pass the pixel cap and still break the cost budget
        rend, i75 = make_renderer(permille=200)
        rend.frame_budget = 1000
        groups = [([(x, 5) for x in range(0, 30)], "#FFFFFF", 0), ([(x, 50) for x in range(0, 30)], "#9CC8FF", 6)]
        n = rend.draw_world(groups, w.ZONE)
        self.assertLessEqual(rend.last_cost, 1000)
        self.assertEqual(sum(1 for p in i75.snapshots[-1].lit()), n)

    def test_text_zone_is_never_drawn_by_the_world(self):
        pts = [(x, y) for x in range(8, 56) for y in range(22, 42)]
        _, n, lit = self.draw([(pts, "#F0F5F1", 0)])
        ref, _ = rr.compose_world([(pts, "#F0F5F1", 0)], None, None, 200, zone=w.ZONE)
        self.assertTrue(all(not in_zone(p) for p in ref))
        self.assertEqual(lit, reference_hw(ref))

    def test_blackout_and_colour_clamp(self):
        rend, i75 = make_renderer(permille=900)  # asked for far more than the hard cap
        rend.draw_world([([(3, 3)], "#FFFFFF", 0)], w.ZONE)
        for rgb in i75.snapshots[-1].lit().values():
            self.assertLessEqual(max(rgb), power.MAX_CHANNEL)
        rend.set_blackout(True)
        self.assertEqual(rend.draw_world([([(3, 3)], "#FFFFFF", 0)], w.ZONE), 0)
        self.assertEqual(i75.snapshots[-1].lit(), {})


if __name__ == "__main__":
    unittest.main()
