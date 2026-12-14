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
import wordmarkdata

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
        self._bg_key = None
        self._bg_pens_cache = []
        self._has_span = hasattr(gfx, "pixel_span")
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

    def _pix_span(self, x, y, n):
        if self._has_span:
            self.gfx.pixel_span(x, y, n)
        else:  # an older graphics build without pixel_span
            for i in range(n):
                self.gfx.pixel(x + i, y)

    def _span(self, x, y, n):
        """A horizontal run of LOGICAL pixels through the same panel mapping as _plot."""
        if self.mode == "single":
            self._pix_span(x, y, n)
            return
        top = y < 32
        ly = y if top else y - 32
        far = top == self.top_is_far
        rot = self.rot_far if far else self.rot_board
        base = 0 if far else 64
        if rot:
            self._pix_span(base + 64 - x - n, 31 - ly, n)
        else:
            self._pix_span(base + x, ly, n)

    def _bg_pens(self, palette, level, fit=power.BG_PERMILLE):
        """One pen per palette colour at the BACKGROUND ceiling (power.BG_PERMILLE), scaled by the fade level 0..100.
        Every channel of every LED stays at or below power.BG_MAX_CHANNEL whatever the video or the server says."""
        p = min(self.permille, power.BG_PERMILLE, fit) * level // 100
        if self._bg_key != (id(palette), p):
            self._bg_pens_cache = [self.gfx.create_pen(*power.scale_rgb(c, p)) for c in palette]
            self._bg_key = (id(palette), p)
        return self._bg_pens_cache

    def draw_backdrop(self, groups, zone, bd, level, wordmark=False, show_text=True):
        """A full-panel gradient video frame (already loaded into bd.buf) with the lit Mallow, accessory, rain and message
        pixels punched out as black silhouettes, or, with wordmark=True, the FOOD wordmark in black and nothing else.
        The brightness is the staff setting, capped by power.BG_PERMILLE and by the video's own power fit (power.BG_BUDGET over
        its most expensive frame), never by the sheep-era budget. Returns the gradient pixel count."""
        gfx = self.gfx
        gfx.set_pen(self._black)
        gfx.clear()
        self.last_lit = self.last_text = self.last_cost = 0
        if self.blackout or level <= 0:
            self._update()
            return 0
        pens = self._bg_pens(bd.palette, level, bd.fit_permille)
        buf = bd.buf
        i = 0
        last = -1
        set_pen = gfx.set_pen
        pix_span = self._pix_span
        stacked = self.mode != "single"
        for y in range(self.canvas_h):
            runs = buf[i]
            i += 1
            if stacked:  # the panel mapping is the same for the whole row: work it out once
                top = y < 32
                ly = y if top else y - 32
                far = top == self.top_is_far
                rot = self.rot_far if far else self.rot_board
                base = 0 if far else 64
                hy = 31 - ly if rot else ly
            else:
                rot = False
                base = 0
                hy = y
            x = 0
            for _ in range(runs):
                c = buf[i]
                n = buf[i + 1]
                i += 2
                if c != last:
                    set_pen(pens[c])
                    last = c
                pix_span(base + 64 - x - n if rot else base + x, hy, n)
                x += n
        gfx.set_pen(self._black)
        h = self.canvas_h
        if wordmark:
            for x, y, n in wordmarkdata.RUNS:
                self._span(x, y, n)
        else:
            for g in groups:
                for p in g[0]:
                    x = p[0]
                    y = p[1]
                    if 0 <= x < LOGICAL_W and 0 <= y < h and not (zone is not None and zone[0] <= x <= zone[2] and zone[1] <= y <= zone[3]):
                        self._plot(y * LOGICAL_W + x)
            if show_text and self.text_on:
                for x, y in self.text_pts:
                    if 0 <= x < LOGICAL_W and 0 <= y < h:
                        self._plot(y * LOGICAL_W + x)
        self.last_lit = LOGICAL_W * h
        self._update()
        return LOGICAL_W * h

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

    def draw_world(self, groups, zone=None):
        """Compose the Mallow world: groups = [(points, '#RRGGBB', trim)] back to front (later over earlier),
        plus the message (self.text_pts, drawn last, only when self.text_on). Everything is clipped to the canvas;
        non-text pixels inside `zone` (x0, y0, x1, y1) are dropped. The caps are computed on the FINAL composed
        scene: while it is over the lit-pixel cap or the aggregate budget, pixels are removed from groups with
        trim > 0 (largest trim first, later group first, last pixel first), never from trim 0 (bodies) or the
        text. If bodies and text alone are over a limit the whole frame is replaced by black. Returns the lit
        non-text pixel count (0 for blackout or a rejected frame)."""
        gfx = self.gfx
        gfx.set_pen(self._black)
        gfx.clear()
        self.last_lit = self.last_text = self.last_cost = 0
        if self.blackout:
            self._update()
            return 0
        canvas = self._canvas
        h = self.canvas_h
        n = len(groups)
        lists = []
        costs = []
        rgbs = []
        for g in range(n):
            pts, hexcol, _trim = groups[g]
            rgb = power.scale_rgb(power.parse_hex(hexcol), self.permille)
            rgbs.append(rgb)
            costs.append(power.rgb_cost(rgb))
            code = g + 1
            lst = []
            for p in pts:
                x = p[0]
                y = p[1]
                if 0 <= x < LOGICAL_W and 0 <= y < h and not (zone is not None and zone[0] <= x <= zone[2] and zone[1] <= y <= zone[3]):
                    idx = y * LOGICAL_W + x
                    if canvas[idx] != code:
                        canvas[idx] = code
                        lst.append(idx)
            lists.append(lst)
        tcode = n + 1
        tlist = []
        if self.text_on:
            for x, y in self.text_pts:
                if 0 <= x < LOGICAL_W and 0 <= y < h:
                    idx = y * LOGICAL_W + x
                    if canvas[idx] != tcode:
                        canvas[idx] = tcode
                        tlist.append(idx)
        live = []
        for g in range(n):
            code = g + 1
            live.append([i for i in lists[g] if canvas[i] == code])
        total = 0
        cost = len(tlist) * self._costs[3]
        for g in range(n):
            total += len(live[g])
            cost += len(live[g]) * costs[g]
        ok = len(tlist) <= power.MAX_TEXT_PIXELS
        while ok and (total > power.MAX_LIT_PIXELS or cost > self.frame_budget):
            pick = -1
            best = 0
            for g in range(n):
                t = groups[g][2]
                if t > 0 and live[g] and (t > best or (t == best and pick >= 0)):
                    best = t
                    pick = g
            if pick < 0:
                ok = False
                break
            idx = live[pick].pop()
            canvas[idx] = 0
            total -= 1
            cost -= costs[pick]
        if not ok:
            self.rejected += 1
            for g in range(n):
                for i in lists[g]:
                    canvas[i] = 0
            for i in tlist:
                canvas[i] = 0
            self._update()
            return 0
        for g in range(n):
            if live[g]:
                gfx.set_pen(gfx.create_pen(rgbs[g][0], rgbs[g][1], rgbs[g][2]))
                for idx in live[g]:
                    self._plot(idx)
                    canvas[idx] = 0
        if tlist:
            gfx.set_pen(self._pens[3])
            for idx in tlist:
                self._plot(idx)
                canvas[idx] = 0
        for g in range(n):  # clear pixels that were overwritten or removed
            for i in lists[g]:
                canvas[i] = 0
        self.last_lit = total
        self.last_text = len(tlist)
        self.last_cost = cost
        self._update()
        return total
