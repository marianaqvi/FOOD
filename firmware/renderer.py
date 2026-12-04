# firmware/renderer.py
# Composes one packed frame (plus optional text) on the LOGICAL canvas and maps it onto the hardware
# framebuffer. MicroPython and CPython compatible. Three sizes are kept apart on purpose:
#   source animation frame  64 x 32  (the three 256-byte masks of a record, never resized)
#   logical canvas          64 x 64  stacked, or 64 x 32 in the isolated single-panel mode
#   hardware framebuffer    128 x 32 chained (far panel = columns 0-63, board panel = 64-127), or 64 x 32
#
# Contract (CLAUDE.md "Physical display contract", amended 2026-12-04 for the stacked square):
#   - the whole hardware buffer is cleared with a black pen first and update() runs once per frame;
#   - sheep A and sheep B are SHIFTED as whole blocks (never scaled); effects follow the sheep they sit
#     with, shared ones follow the midpoint (see habitat.py); everything is clipped to the canvas;
#   - layers draw A, B, effects, then text, later over earlier; while text is visible no other pixel is
#     drawn inside its reserved box, so the text is never covered;
#   - pixel counts and the aggregate power budget are computed on the FINAL composed scene, after the
#     shifts, clipping and overlaps, so they stay valid when characters move;
#   - a scene over the caps is replaced by a black frame (never drawn partly); colours are scaled with
#     power.scale_rgb, which hard-clamps the scale at power.HARD_MAX_PERMILLE;
#   - panel placement (which panel is on top, which panels are mounted upside down) is a firmware-only
#     layout.py choice, applied per panel after the panel is identified, never to the whole canvas.

import habitat
import power

ASSET_W = 64
ASSET_H = 32
LOGICAL_W = 64
MASK_BYTES = 256
RECORD_SIZE = 2 + 3 * MASK_BYTES  # 770
OFF_A = 2
OFF_B = 2 + MASK_BYTES
OFF_FX = 2 + 2 * MASK_BYTES

_POP = bytearray(256)
for _i in range(1, 256):
    _POP[_i] = _POP[_i >> 1] + (_i & 1)


class Renderer:
    def __init__(self, i75, gfx, mode="single", permille=power.DEFAULT_PERMILLE,
                 colours=("#F0F5F1", "#F0F5F1", "#F0F5F1"), topology=(True, True, False)):
        w, h = gfx.get_bounds()
        if mode == "single":
            if (w, h) != (ASSET_W, ASSET_H):
                raise ValueError("single-panel mode needs a 64 x 32 display, got %d x %d" % (w, h))
        elif mode == "stacked":
            if (w, h) != (2 * ASSET_W, ASSET_H):
                raise ValueError("stacked mode needs the chained 128 x 32 display, got %d x %d" % (w, h))
        else:
            raise ValueError("mode must be 'single' or 'stacked'")
        self.i75, self.gfx = i75, gfx
        self.mode = mode
        self.canvas_h = habitat.CANVAS_H[mode]
        self.top_is_far, self.rot_far, self.rot_board = topology
        self.blackout = False
        self.frame_budget = power.FRAME_BUDGET
        self.last_lit = 0
        self.last_text = 0
        self.last_cost = 0
        self.rejected = 0
        self.off_a, self.off_b = habitat.HOME[mode]
        self.extra_s = (0, 0)
        self.text_pts = ()
        self.text_hex = "#F0F5F1"
        self.text_box = None
        self.text_on = False
        self._black = gfx.create_pen(0, 0, 0)
        self._canvas = bytearray(LOGICAL_W * habitat.CANVAS_H["stacked"])
        self.set_colours(colours, permille)

    # ---- configuration ----
    def set_offsets(self, off_a, off_b, extra_s=(0, 0)):
        self.off_a, self.off_b, self.extra_s = off_a, off_b, extra_s

    def set_text(self, pts, colour_hex="#F0F5F1"):
        """Message pixels in LOGICAL coordinates (None or empty to clear), at most power.MAX_TEXT_PIXELS."""
        pts = tuple(set(pts)) if pts else ()
        if len(pts) > power.MAX_TEXT_PIXELS:
            raise ValueError("too many text pixels: %d" % len(pts))
        power.parse_hex(colour_hex)
        self.text_pts = pts
        self.text_hex = colour_hex
        self.text_box = habitat.text_box(pts, self.canvas_h) if pts else None
        if not pts:
            self.text_on = False
        self._set_text_colour()

    def set_text_visible(self, on):
        self.text_on = bool(on) and bool(self.text_pts)

    def _set_text_colour(self):
        rgb = power.scale_rgb(power.parse_hex(self.text_hex), self.permille)
        self._text_rgb = rgb
        self._costs[3] = power.rgb_cost(rgb)
        self._pens[3] = self.gfx.create_pen(rgb[0], rgb[1], rgb[2])

    def set_colours(self, colours, permille=power.DEFAULT_PERMILLE):
        """colours: three '#RRGGBB' strings (sheep A, sheep B, effects). Scaled and clamped here."""
        if len(colours) != 3:
            raise ValueError("need three colours")
        self.permille = power.clamp_permille(permille)
        rgbs = [power.scale_rgb(power.parse_hex(c), self.permille) for c in colours]
        self.rgbs = rgbs
        self._pens = [self.gfx.create_pen(c[0], c[1], c[2]) for c in rgbs] + [None]
        self._costs = [power.rgb_cost(c) for c in rgbs] + [0]
        self._set_text_colour()

    def set_blackout(self, on):
        self.blackout = bool(on)

    # ---- output ----
    def _update(self):
        try:
            self.i75.update()
        except TypeError:  # some firmware wants update(graphics)
            self.i75.update(self.gfx)

    def blank(self):
        self.gfx.set_pen(self._black)
        self.gfx.clear()
        self._update()

    def _plot(self, idx):
        """Logical canvas index -> hardware pixel."""
        x = idx & 63
        y = idx >> 6
        if self.mode == "single":
            self.gfx.pixel(x, y)
            return
        top = y < 32
        ly = y if top else y - 32
        far = top == self.top_is_far
        rot = self.rot_far if far else self.rot_board
        base = 0 if far else 64
        if rot:
            self.gfx.pixel(base + 63 - x, 31 - ly)
        else:
            self.gfx.pixel(base + x, ly)

    def _put_mask(self, rec, base, dx, dy, code, box, touched):
        canvas = self._canvas
        h = self.canvas_h
        for i in range(MASK_BYTES):
            v = rec[base + i]
            if not v:
                continue
            y = (i >> 3) + dy
            if y < 0 or y >= h:
                continue
            xb = ((i & 7) << 3) + dx
            for bit in range(8):
                if v & (0x80 >> bit):
                    x = xb + bit
                    if 0 <= x < LOGICAL_W and not (box is not None and box[0] <= x <= box[2] and box[1] <= y <= box[3]):
                        idx = y * LOGICAL_W + x
                        canvas[idx] = code
                        touched.append(idx)

    def _put_points(self, pts, dx, dy, code, box, touched):
        canvas = self._canvas
        h = self.canvas_h
        for sx, sy in pts:
            x = sx + dx
            y = sy + dy
            if 0 <= x < LOGICAL_W and 0 <= y < h and not (box is not None and box[0] <= x <= box[2] and box[1] <= y <= box[3]):
                idx = y * LOGICAL_W + x
                canvas[idx] = code
                touched.append(idx)

    def _flush(self, touched):
        """Cap checks on the final composed scene, then draw it. Returns the sheep pixel count."""
        canvas = self._canvas
        seen = set(touched)
        buckets = ([], [], [], [])
        cost = 0
        for idx in seen:
            c = canvas[idx] - 1
            buckets[c].append(idx)
            cost += self._costs[c]
        n_sheep = len(buckets[0]) + len(buckets[1]) + len(buckets[2])
        n_text = len(buckets[3])
        gfx = self.gfx
        if n_sheep > power.MAX_LIT_PIXELS or n_text > power.MAX_TEXT_PIXELS or cost > self.frame_budget:
            self.rejected += 1
            for idx in seen:
                canvas[idx] = 0
            self._update()  # black frame
            return 0
        for c in range(4):
            if buckets[c]:
                gfx.set_pen(self._pens[c])
                for idx in buckets[c]:
                    self._plot(idx)
        for idx in seen:
            canvas[idx] = 0
        self.last_lit = n_sheep
        self.last_text = n_text
        self.last_cost = cost
        self._update()
        return n_sheep

    def draw(self, rec):
        """Compose one frame record and update the panel once. Returns the number of sheep and effect
        pixels drawn (0 for blackout or a rejected frame)."""
        gfx = self.gfx
        gfx.set_pen(self._black)
        gfx.clear()  # the whole hardware buffer
        self.last_lit = self.last_text = self.last_cost = 0
        if self.blackout or len(rec) != RECORD_SIZE:
            self._update()
            return 0
        box = self.text_box if self.text_on else None
        touched = []
        oa, ob = self.off_a, self.off_b
        self._put_mask(rec, OFF_A, oa[0], oa[1], 1, box, touched)
        self._put_mask(rec, OFF_B, ob[0], ob[1], 2, box, touched)
        fx = []
        for i in range(MASK_BYTES):
            v = rec[OFF_FX + i]
            if v:
                y = i >> 3
                xb = (i & 7) << 3
                for bit in range(8):
                    if v & (0x80 >> bit):
                        fx.append((xb + bit, y))
        if fx:
            fa, fb, fs = habitat.split_effects(fx)
            mid = habitat.mid_offset(oa, ob)
            self._put_points(fa, oa[0], oa[1], 3, box, touched)
            self._put_points(fb, ob[0], ob[1], 3, box, touched)
            self._put_points(fs, mid[0] + self.extra_s[0], mid[1] + self.extra_s[1], 3, box, touched)
        if self.text_on:
            canvas = self._canvas
            for x, y in self.text_pts:
                if 0 <= x < LOGICAL_W and 0 <= y < self.canvas_h:
                    idx = y * LOGICAL_W + x
                    canvas[idx] = 4
                    touched.append(idx)
        return self._flush(touched)

    def draw_points(self, pts, colour_index=3):
        """Draw LOGICAL pixels in one colour (0-2 = sheep colours, 3 = text colour) through the same
        mapping, clamp and caps. Used by the hardware marker stages and the text demo."""
        gfx = self.gfx
        gfx.set_pen(self._black)
        gfx.clear()
        self.last_lit = self.last_text = self.last_cost = 0
        if self.blackout:
            self._update()
            return 0
        canvas = self._canvas
        touched = []
        code = 4 if colour_index == 3 else colour_index + 1
        for x, y in pts:
            if 0 <= x < LOGICAL_W and 0 <= y < self.canvas_h:
                idx = y * LOGICAL_W + x
                canvas[idx] = code
                touched.append(idx)
        return self._flush(touched)
