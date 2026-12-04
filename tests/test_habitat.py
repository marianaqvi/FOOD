"""Tests for the text-aware layout engine (firmware/habitat.py) and its inputs."""
import json
import os
import sys
import unittest

import _paths  # noqa: F401
import pack_assets as pa
import reference_renderer as rr

FW = os.path.join(_paths.REPO, "firmware")
if FW not in sys.path:
    sys.path.insert(0, FW)

import habitat  # noqa: E402
import textlayout  # noqa: E402

with open(os.path.join(FW, "assets", "manifest.json")) as _fh:
    MANIFEST = json.load(_fh)
ENV_A, ENV_B = MANIFEST["layout"]["a"], MANIFEST["layout"]["b"]
SHARED = MANIFEST["layout"]["shared"]
HELLO = textlayout.layout("HELLO WORLD")
HELLO_BOX = habitat.text_box(HELLO, 64)


def rect_hits(r, box):
    return r[0] <= box[2] and box[0] <= r[2] and r[1] <= box[3] and box[1] <= r[3]


def shifted(env, off):
    return (env[0] + off[0], env[1] + off[1], env[2] + off[0], env[3] + off[1])


class Envelopes(unittest.TestCase):
    def test_the_manifest_envelopes_are_what_the_source_animations_actually_cover(self):
        reactions, _ = pa.load_and_validate()
        pa_, pb_ = set(), set()
        for r in reactions:
            ps = set()
            for _d, a, b, fx in r["frames"]:
                pa_ |= rr.lit_set(a)
                pb_ |= rr.lit_set(b)
                ps |= rr.split_effects(rr.lit_set(fx))[2]
            got = SHARED[r["id"]]
            if not ps:
                self.assertIsNone(got, r["id"])
            else:
                self.assertEqual(got, [min(p[0] for p in ps), min(p[1] for p in ps), max(p[0] for p in ps), max(p[1] for p in ps)], r["id"])
        self.assertEqual(ENV_A, [min(p[0] for p in pa_), min(p[1] for p in pa_), max(p[0] for p in pa_), max(p[1] for p in pa_)])
        self.assertEqual(ENV_B, [min(p[0] for p in pb_), min(p[1] for p in pb_), max(p[0] for p in pb_), max(p[1] for p in pb_)])
        self.assertEqual((ENV_A, ENV_B), ([0, 4, 31, 27], [32, 4, 63, 27]))

    def test_the_sheep_never_cross_the_midline_so_each_keeps_its_own_block(self):
        self.assertLess(ENV_A[2], habitat.MIDLINE)
        self.assertGreaterEqual(ENV_B[0], habitat.MIDLINE)

    def test_home_positions_keep_every_sheep_pose_inside_the_square(self):
        ra = shifted(ENV_A, habitat.HOME["stacked"][0])
        rb = shifted(ENV_B, habitat.HOME["stacked"][1])
        for r in (ra, rb):
            self.assertTrue(0 <= r[0] and r[2] <= 63 and 0 <= r[1] and r[3] <= 63, r)
        self.assertEqual((ra, rb), ((32, 4, 63, 27), (0, 36, 31, 59)))  # upper right and lower left


class Text(unittest.TestCase):
    def test_hello_world_is_one_centred_line_across_the_join(self):
        xs = [p[0] for p in HELLO]
        ys = [p[1] for p in HELLO]
        self.assertEqual(len(set(HELLO)), 90)
        self.assertEqual((min(xs), max(xs)), (11, 52))
        self.assertEqual((min(ys), max(ys)), (29, 33))           # the rows the owner confirmed
        self.assertEqual((min(xs) + max(xs)) / 2, 31.5)           # centred across the 64 columns
        self.assertTrue(min(ys) <= 31 < 32 <= max(ys))           # letters straddle the panel join
        # HELLO is to the left of WORLD: the widest gap in the columns is the space between the words
        cols = sorted(set(xs))
        gaps = [(b - a, a, b) for a, b in zip(cols, cols[1:])]
        # HELLO is 5 letters x 3 + 4 gaps = 19 columns from x=11, so it ends on column 29. Then a 1 column gap, the
        # 2 column space and another gap put the W on column 34. The only large gap is between the words.
        self.assertEqual(max(gaps)[1:], (29, 34))

    def test_size_two_is_too_wide_for_hello_world_so_auto_picks_one(self):
        pts, size = textlayout.layout_sized("HELLO WORLD")
        self.assertEqual(size, 1)
        with self.assertRaises(ValueError):
            textlayout.layout("HELLO WORLD", 2)
        self.assertEqual(textlayout.layout_sized("HI")[1], 2)

    def test_messages_that_cannot_fit_are_refused_with_a_reason(self):
        for msg in ("A" * 24, "HELLO WORLD HELLO WORLD", "X" * 25, "", "NO <B>"):
            with self.assertRaises(ValueError):
                textlayout.layout(msg)


class Solver(unittest.TestCase):
    def test_no_message_means_home_positions_and_nothing_moves(self):
        self.assertEqual(habitat.solve("stacked", None, ENV_A, ENV_B, SHARED["birthday"]), ((32, 0), (-32, 32), (0, 0)))
        self.assertEqual(habitat.solve("single", HELLO_BOX, ENV_A, ENV_B, None), ((0, 0), (0, 0), (0, 0)))  # test mode never moves

    def test_hello_world_moves_the_sheep_only_as_much_as_needed_towards_their_outer_corners(self):
        # box rows 26-36. Sheep A's lowest pose reaches row 27: up 2. Sheep B's highest pose is row 36: down 1.
        oa, ob, ex = habitat.solve("stacked", HELLO_BOX, ENV_A, ENV_B, None)
        self.assertEqual(HELLO_BOX, (8, 26, 55, 36))
        self.assertEqual((oa, ob, ex), ((32, -2), (-32, 33), (0, 0)))

    def test_a_taller_message_moves_them_further_and_a_tiny_one_less(self):
        hi = textlayout.layout("HI")  # size 2, rows 27-36
        oa, ob, _ = habitat.solve("stacked", habitat.text_box(hi, 64), ENV_A, ENV_B, None)
        self.assertEqual((oa, ob), ((32, -4), (-32, 36)))  # exactly the room the canvas has left
        self.assertGreater(abs(oa[1]), 2)

    def test_after_solving_no_sheep_pose_touches_the_reserved_box_for_any_message(self):
        for msg in ("HELLO WORLD", "HI", "OK", "HAPPY FRIDAY", "HAPPY BIRTHDAY", "A", "WOW", "12:30"):
            pts = textlayout.layout(msg)
            box = habitat.text_box(pts, 64)
            oa, ob, _ = habitat.solve("stacked", box, ENV_A, ENV_B, None)
            self.assertFalse(rect_hits(shifted(ENV_A, oa), box), msg)
            self.assertFalse(rect_hits(shifted(ENV_B, ob), box), msg)
            for r in (shifted(ENV_A, oa), shifted(ENV_B, ob)):
                self.assertTrue(0 <= r[1] and r[3] <= 63)

    def test_shared_effects_are_relocated_clear_of_the_box_towards_the_nearer_side(self):
        oa, ob, ex = habitat.solve("stacked", HELLO_BOX, ENV_A, ENV_B, SHARED["birthday"])
        mid = habitat.mid_offset(oa, ob)
        r = shifted(SHARED["birthday"], (mid[0] + ex[0], mid[1] + ex[1]))
        self.assertFalse(rect_hits(r, HELLO_BOX))
        self.assertEqual(ex[0], 0)  # only ever vertical
        sun = habitat.solve("stacked", HELLO_BOX, ENV_A, ENV_B, SHARED["weather_sun"])[2]
        self.assertEqual(sun, (0, 0))  # the sun already sits above the box at the midpoint: it stays put

    def test_shared_effects_that_already_clear_the_box_stay_where_they_are(self):
        for rid, env in SHARED.items():
            if env is None:
                continue
            oa, ob, ex = habitat.solve("stacked", HELLO_BOX, ENV_A, ENV_B, env)
            r = shifted(env, habitat.mid_offset(oa, ob))
            if not rect_hits(r, HELLO_BOX):
                self.assertEqual(ex, (0, 0), rid)

    def test_text_box_is_the_bounding_box_plus_padding_clamped_to_the_canvas(self):
        self.assertEqual(habitat.text_box([(2, 2), (4, 3)], 64), (0, 0, 7, 6))
        self.assertEqual(habitat.text_box([(60, 60), (63, 63)], 64), (57, 57, 63, 63))
        self.assertIsNone(habitat.text_box([], 64))


class Controller(unittest.TestCase):
    def make(self, mode="stacked"):
        return habitat.LayoutController(mode)

    def test_starts_in_the_normal_habitat_with_no_text(self):
        c = self.make()
        self.assertEqual(c.step(0), ((32, 0), (-32, 32), (0, 0), False))
        self.assertEqual(c.state, "normal")

    def test_message_makes_room_then_the_text_appears_and_never_before(self):
        c = self.make()
        c.set_scene(1000, HELLO_BOX, ENV_A, ENV_B, None)
        self.assertEqual(c.state, "making_room")
        dur = c.dur
        self.assertEqual(dur, habitat.DUR_MIN + habitat.DUR_PER_PX * 2)  # two pixels of travel: a short, quick move
        for t in range(0, dur, 10):
            self.assertFalse(c.step(1000 + t)[3], "text must not appear while the sheep are still moving (t=%d)" % t)
        oa, ob, ex, vis = c.step(1000 + dur)
        self.assertEqual((oa, ob, ex, vis), ((32, -2), (-32, 33), (0, 0), True))
        self.assertEqual(c.state, "text_visible")

    def test_a_longer_move_takes_longer_but_is_capped(self):
        c = self.make()
        c.set_scene(0, habitat.text_box(textlayout.layout("HI"), 64), ENV_A, ENV_B, None)
        self.assertEqual(c.dur, habitat.DUR_MIN + habitat.DUR_PER_PX * 4)
        self.assertLessEqual(c.dur, habitat.DUR_MAX)

    def test_positions_are_whole_pixels_end_exactly_on_target_and_hop_is_small(self):
        c = self.make()
        c.set_scene(0, HELLO_BOX, ENV_A, ENV_B, None)
        ys = []
        for t in range(0, c.dur + 1, 5):
            oa, ob, ex, _ = c.step(t)
            for off in (oa, ob, ex):
                self.assertTrue(all(isinstance(v, int) for v in off))
            ys.append(oa[1])
        self.assertEqual(ys[-1], -2)
        self.assertGreaterEqual(min(ys), -2 - habitat.HOP - 1)  # a small hop (and a pixel of anticipation), never a jump
        self.assertTrue(all(abs(ys[i + 1] - ys[i]) <= 2 for i in range(len(ys) - 1)), "no teleporting between redraws")

    def test_clearing_the_message_hides_it_at_once_and_the_sheep_return_home(self):
        c = self.make()
        c.set_scene(0, HELLO_BOX, ENV_A, ENV_B, None)
        c.step(c.dur)
        c.set_scene(5000, None, ENV_A, ENV_B, None)
        self.assertEqual(c.state, "returning")
        self.assertFalse(c.step(5000)[3])
        self.assertNotEqual(c.step(5100)[:2], ((32, 0), (-32, 32)))  # still on the way
        oa, ob, _, vis = c.step(5000 + c.dur)
        self.assertEqual((oa, ob, vis, c.state), ((32, 0), (-32, 32), False, "normal"))

    def test_clearing_mid_transition_turns_round_from_where_they_are(self):
        c = self.make()
        c.set_scene(0, HELLO_BOX, ENV_A, ENV_B, None)
        mid = c.step(c.dur // 2)
        self.assertFalse(mid[3])
        c.set_scene(c.dur // 2, None, ENV_A, ENV_B, None)
        self.assertEqual(c.state, "returning")
        self.assertFalse(c.step(c.dur // 2)[3])
        end = c.step(c.dur // 2 + c.dur)
        self.assertEqual(end[:3], ((32, 0), (-32, 32), (0, 0)))

    def test_replacing_a_message_that_needs_the_same_room_swaps_it_instantly(self):
        c = self.make()
        c.set_scene(0, HELLO_BOX, ENV_A, ENV_B, None)
        c.step(c.dur)
        box2 = habitat.text_box(textlayout.layout("HAPPY FRIDAY"), 64)
        c.set_scene(3000, box2, ENV_A, ENV_B, None)
        self.assertTrue(c.step(3000)[3])
        self.assertEqual(c.state, "text_visible")

    def test_replacing_it_with_one_that_needs_more_room_hides_it_while_they_move(self):
        c = self.make()
        c.set_scene(0, HELLO_BOX, ENV_A, ENV_B, None)
        c.step(c.dur)
        c.set_scene(3000, habitat.text_box(textlayout.layout("HI"), 64), ENV_A, ENV_B, None)
        self.assertEqual(c.state, "making_room")
        self.assertFalse(c.step(3050)[3])
        self.assertTrue(c.step(3000 + c.dur)[3])

    def test_a_new_reaction_only_moves_the_shared_effects_and_keeps_the_text_up(self):
        c = self.make()
        c.set_scene(0, HELLO_BOX, ENV_A, ENV_B, None)
        c.step(c.dur)
        c.set_scene(4000, HELLO_BOX, ENV_A, ENV_B, SHARED["birthday"])
        self.assertTrue(c.step(4000)[3], "the text stays visible while only shared effects relocate")
        oa, ob, ex, vis = c.step(4000 + c.dur)
        self.assertEqual((oa, ob, vis), ((32, -2), (-32, 33), True))
        self.assertNotEqual(ex, (0, 0))

    def test_single_panel_mode_never_moves_the_sheep(self):
        c = self.make("single")
        c.set_scene(0, habitat.text_box(textlayout.layout("HELLO", 0, 64, 32), 32), ENV_A, ENV_B, None)
        self.assertFalse(c.moving)
        self.assertEqual(c.step(0), ((0, 0), (0, 0), (0, 0), True))

    def test_rapid_changes_never_leave_the_controller_in_a_broken_state(self):
        c = self.make()
        boxes = [HELLO_BOX, None, habitat.text_box(textlayout.layout("HI"), 64), None, HELLO_BOX, HELLO_BOX]
        t = 0
        for box in boxes:
            c.set_scene(t, box, ENV_A, ENV_B, SHARED["birthday"] if box else None)
            t += 37
            c.step(t)
        end = c.step(t + 2000)
        self.assertEqual((end[3], c.state), (True, "text_visible"))
        self.assertEqual(end[:2], ((32, -2), (-32, 33)))


class EndToEndCollisionFreedom(unittest.TestCase):
    def test_text_is_never_covered_and_no_sheep_pixel_is_lost_in_any_frame(self):
        """With the sheep at their solved positions the reserved box contains no sheep pixel in any of the
        624 frames, so suppression only ever removes (shared or rain) effect pixels."""
        reactions, _ = pa.load_and_validate()
        for msg in ("HELLO WORLD", "HI"):
            pts = textlayout.layout(msg)
            box = habitat.text_box(pts, 64)
            for r in reactions:
                oa, ob, ex = habitat.solve("stacked", box, ENV_A, ENV_B, SHARED[r["id"]])
                for n, (_d, a, b, fx) in enumerate(r["frames"]):
                    sheep = {(x + oa[0], y + oa[1]) for x, y in rr.lit_set(a)} | {(x + ob[0], y + ob[1]) for x, y in rr.lit_set(b)}
                    inside = [p for p in sheep if box[0] <= p[0] <= box[2] and box[1] <= p[1] <= box[3]]
                    self.assertEqual(inside, [], "%s %s frame %d" % (msg, r["id"], n))
                    colours = ("#F0F5F1",) * 3
                    buf = rr.compose_logical((a, b, fx), colours, 100, rr.STACKED, oa, ob, ex, (pts, "#FFFFFF", box))
                    text_rgb = rr.scale_colour((255, 255, 255), 100)
                    painted = {(x, y) for y, row in enumerate(buf) for x, px in enumerate(row) if px == text_rgb}
                    self.assertEqual(painted, set(pts), "%s %s frame %d" % (msg, r["id"], n))
                    for y in range(box[1], box[3] + 1):
                        for x in range(box[0], box[2] + 1):
                            if (x, y) not in painted:
                                self.assertEqual(buf[y][x], rr.BLACK)

    def test_every_frame_stays_within_the_281_pixel_cap_at_home_and_with_text_moved_positions(self):
        reactions, _ = pa.load_and_validate()
        pts = textlayout.layout("HELLO WORLD")
        box = habitat.text_box(pts, 64)
        worst = 0
        for r in reactions:
            for variant in (None, box):
                oa, ob, ex = habitat.solve("stacked", variant, ENV_A, ENV_B, SHARED[r["id"]])
                for _d, a, b, fx in r["frames"]:
                    buf = rr.compose_logical((a, b, fx), ("#FFFFFF",) * 3, 100, rr.STACKED, oa, ob, ex)
                    n = sum(1 for row in buf for px in row if px != rr.BLACK)
                    worst = max(worst, n)
        self.assertLessEqual(worst, 281, "a repositioned frame must not exceed the habitat pixel cap")


if __name__ == "__main__":
    unittest.main()
