"""Tests for the CPU reference renderer: the executable spec of the square canvas."""
import unittest

import _paths  # noqa: F401
import pack_assets as pa
import reference_renderer as rr

HARD = rr.HARD_MAX_PERMILLE
WHITE3 = ["#FFFFFF"] * 3
EMPTY = bytes(256)


def mask_with(*pixels):
    m = bytearray(256)
    for x, y in pixels:
        m[y * 8 + (x >> 3)] |= 0x80 >> (x & 7)
    return bytes(m)


def lit(buf):
    return {(x, y) for y, row in enumerate(buf) for x, px in enumerate(row) if px != rr.BLACK}


class Sizes(unittest.TestCase):
    def test_three_sizes_are_distinct_and_agree_with_the_shared_limits(self):
        lim = rr.LIMITS
        self.assertEqual((rr.ASSET_W, rr.ASSET_H), (lim["asset"]["width"], lim["asset"]["height"]))
        self.assertEqual((lim["logical_display"]["width"], lim["logical_display"]["height"]), (64, 64))
        self.assertEqual((lim["hardware_framebuffer"]["width"], lim["hardware_framebuffer"]["height"]), (128, 32))
        self.assertEqual((rr.LOGICAL_W, rr.STACKED_H), (64, 64))
        self.assertEqual(rr.hardware_size(rr.STACKED), (128, 32))
        self.assertEqual(rr.hardware_size(rr.SINGLE), (64, 32))
        self.assertEqual(rr.canvas_height(rr.SINGLE), 32)


class ColourMaths(unittest.TestCase):
    def test_default_scale_golden(self):
        self.assertEqual(rr.scale_colour((0xF0, 0xF5, 0xF1), 100), (24, 25, 24))
        self.assertEqual(rr.scale_colour((0xFF, 0xB3, 0x4F), 100), (26, 18, 8))

    def test_scale_is_hard_clamped(self):
        self.assertEqual(rr.scale_colour((255, 255, 255), 1000), rr.scale_colour((255, 255, 255), HARD))
        self.assertEqual(rr.clamp_scale(5000), HARD)
        self.assertEqual(rr.clamp_scale(-5), 0)

    def test_hex_validation(self):
        for bad in ("F0F5F1", "#FFF", "#GGGGGG", "", None):
            with self.assertRaises(ValueError):
                rr.parse_hex(bad)


class TopologyMapping(unittest.TestCase):
    """The expected hardware positions below were worked out by hand from the measured facts:
    far panel = hardware columns 0-63, board panel = 64-127, the far panel lies turned 180 degrees."""

    def test_the_four_corners_and_both_rows_beside_the_join(self):
        m = rr.logical_to_hardware
        self.assertEqual(m(0, 0), (63, 31))    # top-left     -> far panel, rotated: bottom-right of its half
        self.assertEqual(m(63, 0), (0, 31))    # top-right    -> far panel
        self.assertEqual(m(0, 31), (63, 0))    # row above the join, left edge
        self.assertEqual(m(63, 31), (0, 0))    # row above the join, right edge
        self.assertEqual(m(0, 32), (64, 0))    # row below the join: board panel, upright
        self.assertEqual(m(63, 32), (127, 0))
        self.assertEqual(m(0, 63), (64, 31))   # bottom-left
        self.assertEqual(m(63, 63), (127, 31))  # bottom-right

    def test_mapping_is_a_bijection_onto_the_hardware_buffer(self):
        seen = {rr.logical_to_hardware(x, y) for y in range(64) for x in range(64)}
        self.assertEqual(len(seen), 64 * 64)
        self.assertEqual({p[0] for p in seen}, set(range(128)))
        self.assertEqual({p[1] for p in seen}, set(range(32)))

    def test_top_rows_go_to_the_top_panel_and_bottom_rows_to_the_bottom_panel(self):
        for top_is_far in (True, False):
            for y in range(64):
                hx, _ = rr.logical_to_hardware(5, y, top_is_far=top_is_far)
                on_far = hx < 64
                self.assertEqual(on_far, (y < 32) == top_is_far)

    def test_panels_are_rotated_one_by_one_never_the_whole_canvas(self):
        # no rotation at all: logical (x, y) is simply the panel-local position in that panel's half
        self.assertEqual(rr.logical_to_hardware(3, 5, rotate_far=False, rotate_board=False), (3, 5))
        self.assertEqual(rr.logical_to_hardware(3, 37, rotate_far=False, rotate_board=False), (67, 5))
        # rotating only the board panel leaves the top panel alone
        self.assertEqual(rr.logical_to_hardware(3, 5, rotate_far=False, rotate_board=True), (3, 5))
        self.assertEqual(rr.logical_to_hardware(3, 37, rotate_far=False, rotate_board=True), (64 + 60, 26))
        # the other way round (board panel on top)
        self.assertEqual(rr.logical_to_hardware(3, 5, top_is_far=False, rotate_far=False, rotate_board=False), (67, 5))

    def test_content_crosses_the_join_in_order_and_unmirrored(self):
        # a vertical line down column 10 across the join must stay a straight, contiguous run on the canvas
        # and come out as two mirrored runs on the two panels (the far panel is turned 180 degrees)
        pts = [rr.logical_to_hardware(10, y) for y in range(28, 36)]
        far = [p for p in pts if p[0] < 64]
        board = [p for p in pts if p[0] >= 64]
        self.assertEqual([p[1] for p in far], [3, 2, 1, 0])      # rows 28..31 read bottom-up on the far panel
        self.assertEqual([p[1] for p in board], [0, 1, 2, 3])    # rows 32..35 read top-down on the board panel
        self.assertEqual({p[0] for p in far}, {63 - 10})
        self.assertEqual({p[0] for p in board}, {64 + 10})

    def test_single_panel_mode_is_the_identity_and_clips(self):
        self.assertEqual(rr.logical_to_hardware(7, 9, rr.SINGLE), (7, 9))
        self.assertIsNone(rr.logical_to_hardware(7, 40, rr.SINGLE))
        self.assertIsNone(rr.logical_to_hardware(64, 0))
        self.assertIsNone(rr.logical_to_hardware(0, 64))
        self.assertIsNone(rr.logical_to_hardware(-1, 0))


class EffectOwnership(unittest.TestCase):
    def test_shapes_follow_the_sheep_they_sit_with_and_shared_ones_span_the_midline(self):
        left = [(5, 5), (6, 5)]
        right = [(40, 8)]
        shared = [(30, 2), (31, 2), (32, 2), (33, 2)]
        a, b, s = rr.split_effects(left + right + shared)
        self.assertEqual((a, b, s), (set(left), set(right), set(shared)))

    def test_every_pixel_is_owned_exactly_once_for_all_624_frames(self):
        reactions, _ = pa.load_and_validate()
        for r in reactions:
            for _d, _a, _b, fx in r["frames"]:
                pts = rr.lit_set(fx)
                a, b, s = rr.split_effects(pts)
                self.assertEqual(a | b | s, pts)
                self.assertEqual(len(a) + len(b) + len(s), len(pts))


class Composition(unittest.TestCase):
    def test_home_positions_are_the_diagonal_quadrants_with_no_scaling(self):
        ma, mb = mask_with((6, 5), (31, 26)), mask_with((32, 5), (60, 26))
        buf = rr.compose_logical((ma, mb, EMPTY), WHITE3, HARD, rr.STACKED)
        self.assertEqual(lit(buf), {(38, 5), (63, 26), (0, 37), (28, 58)})
        self.assertEqual(rr.HOME_A, (32, 0))
        self.assertEqual(rr.HOME_B, (-32, 32))

    def test_asset_pixels_are_only_shifted_never_added_dropped_or_stretched(self):
        reactions, _ = pa.load_and_validate()
        for r in reactions:
            for n in (0, len(r["frames"]) // 2, len(r["frames"]) - 1):
                _d, a, b, fx = r["frames"][n]
                buf = rr.compose_logical((a, b, fx), WHITE3, HARD)
                want = {(x + 32, y) for x, y in rr.lit_set(a)} | {(x - 32, y + 32) for x, y in rr.lit_set(b)}
                fa, fb, fs = rr.split_effects(rr.lit_set(fx))
                mid = rr.mid_offset(rr.HOME_A, rr.HOME_B)
                want |= {(x + 32, y) for x, y in fa} | {(x - 32, y + 32) for x, y in fb} | {(x + mid[0], y + mid[1]) for x, y in fs}
                self.assertEqual(lit(buf), want, "%s frame %d" % (r["id"], n))

    def test_shared_effects_sit_between_the_sheep_at_the_centre(self):
        buf = rr.compose_logical((EMPTY, EMPTY, mask_with((31, 5), (32, 5))), WHITE3, HARD)
        self.assertEqual(lit(buf), {(31, 21), (32, 21)})  # one connected shape across the midline: midpoint offset (0, 16)

    def test_layer_order_sheep_a_then_b_then_effects_then_text(self):
        rgb = ["#FF0000", "#00FF00", "#0000FF"]
        # put all three on the same canvas pixel by choosing offsets
        a, b, fx = mask_with((0, 0)), mask_with((32, 0)), mask_with((1, 0))
        buf = rr.compose_logical((a, b, fx), rgb, HARD, rr.SINGLE, off_a=(5, 5), off_b=(-27, 5))
        # B (green) lands on (5,5) on top of A (red); the effect (blue) at (1,0) is owned by sheep A -> (6,5)
        self.assertEqual(buf[5][5], rr.scale_colour((0, 255, 0), HARD))
        self.assertEqual(buf[5][6], rr.scale_colour((0, 0, 255), HARD))
        t = rr.compose_logical((a, b, fx), rgb, HARD, rr.SINGLE, off_a=(5, 5), off_b=(-27, 5), text=([(5, 5)], "#FFFFFF", None))
        self.assertEqual(t[5][5], rr.scale_colour((255, 255, 255), HARD))

    def test_text_is_never_covered_non_text_pixels_inside_its_box_are_suppressed(self):
        a = mask_with((6, 5), (7, 5), (8, 5))
        box = (38, 4, 38, 6)
        buf = rr.compose_logical((a, EMPTY, EMPTY), WHITE3, HARD, text=([(38, 5)], "#FF0000", box))
        self.assertEqual(lit(buf) & {(38, 5), (39, 5), (40, 5)}, {(38, 5), (39, 5), (40, 5)})
        self.assertEqual(buf[5][38], rr.scale_colour((255, 0, 0), HARD))  # the text colour, not the sheep's
        no_text_pixel = rr.compose_logical((a, EMPTY, EMPTY), WHITE3, HARD, text=([], "#FF0000", box))
        self.assertNotIn((38, 5), lit(no_text_pixel))  # the box alone suppresses the sheep pixel there
        self.assertIn((39, 5), lit(no_text_pixel))

    def test_everything_is_clipped_to_the_canvas(self):
        a = mask_with((0, 0), (31, 31))
        buf = rr.compose_logical((a, EMPTY, EMPTY), WHITE3, HARD, off_a=(-1, -1))
        self.assertEqual(lit(buf), {(30, 30)})
        single = rr.compose_logical((EMPTY, mask_with((40, 20)), EMPTY), WHITE3, HARD, rr.SINGLE, off_b=(0, 20))
        self.assertEqual(lit(single), set())  # row 40 is off a 32-row canvas

    def test_blackout_is_black(self):
        self.assertEqual(lit(rr.compose_logical((mask_with((1, 1)), EMPTY, EMPTY), WHITE3, HARD, blackout=True)), set())

    def test_single_panel_mode_keeps_the_original_64_by_32_layout(self):
        reactions, _ = pa.load_and_validate()
        _d, a, b, fx = reactions[0]["frames"][0]
        buf = rr.compose_logical((a, b, fx), WHITE3, HARD, rr.SINGLE)
        self.assertEqual((len(buf), len(buf[0])), (32, 64))
        self.assertEqual(lit(buf), rr.lit_set(a) | rr.lit_set(b) | rr.lit_set(fx))

    def test_to_hardware_places_every_lit_pixel_on_the_right_panel(self):
        buf = rr.compose_logical((mask_with((6, 5)), mask_with((40, 5)), EMPTY), WHITE3, HARD)
        self.assertEqual(lit(buf), {(38, 5), (8, 37)})
        hw = rr.to_hardware(buf)
        self.assertEqual((len(hw), len(hw[0])), (32, 128))
        self.assertEqual(lit(hw), {(63 - 38, 31 - 5), (64 + 8, 5)})


if __name__ == "__main__":
    unittest.main()
