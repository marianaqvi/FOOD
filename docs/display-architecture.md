# Display architecture: the square canvas and the adaptive layout

Updated 2026-12-04. Supersedes the 128 x 32 / habitat-origin description in the original brief.

## Three sizes, never interchangeable

| Name | Size | Where it appears |
| --- | --- | --- |
| Source asset | 64 x 32 | every frame of the 18 reactions (three 256-byte masks: sheep A, sheep B, effects); never resized |
| Logical canvas | 64 x 64 stacked (64 x 32 single-panel test mode) | all creative coordinates: layout, text, the browser preview |
| Hardware framebuffer | 128 x 32 chained (64 x 32 single) | only `Renderer._plot` / `reference_renderer.logical_to_hardware` know about it |

## Physical arrangement and the coordinate mapping

Two 64 x 32 panels are stacked: top panel = logical rows 0-31, bottom panel = rows 32-63. The driver exposes the
chain as one 128 x 32 buffer: the FAR panel (not plugged into the board) is columns 0-63, the BOARD panel is
columns 64-127 (measured 2026-12-04). For a logical pixel (x, y):

1. choose the panel: rows 0-31 are the top panel (local row y), rows 32-63 the bottom panel (local row y - 32);
2. `layout.TOP_PANEL` says whether the top panel is the far or the board panel;
3. that panel's half of the buffer is columns 0-63 (far) or 64-127 (board);
4. if that panel is mounted upside down, its pixel goes to (63 - x, 31 - local_y) inside its half, per panel.

Starting values (`firmware/layout.py`): top panel = far, far panel rotated 180 degrees, board panel not rotated.
They come from the owner's photo and the earlier left/right test and are **proven only after the marker test**
(runner stage 9 lights the four corners and the rows either side of the join). The expected hardware positions
are in `tests/test_render.py::TopologyMapping` and `tests/golden/render_hashes.json` (`mapping`).

## Where each sheep lives

The source frame has sheep A always in columns 0-31 and sheep B always in columns 32-63 (checked over all 624
frames). Each character's block is shifted by whole pixels, never scaled:

* sheep A (left half) by (+32, 0): the upper right quadrant;
* sheep B (right half) by (-32, +32): the lower left quadrant;
* effects follow the sheep they sit with. A connected effect shape that lies in one half follows that sheep; a
  shape that spans the midline (sun, cloud, birthday cake, celebration, dance, launch, sunset) is SHARED and
  follows the point halfway between the two sheep, which is the centre of the canvas.

Layer order, later over earlier: sheep A, sheep B, effects, text. Everything is clipped to the canvas.

## Text

One line, capitals, 3 x 5 font, 1 pixel between letters, automatic size (largest of 2 or 1 that fits one line and
the 120-pixel text budget), centred on the canvas: for HELLO WORLD 90 pixels, columns 11-52, rows 29-33, across
the join. Refused with a reason (never clipped, split or scrolled) if it does not fit. Python
`firmware/textlayout.py` and TypeScript `web/src/lib/text.ts` are identical; the golden test checks it.

## Text-aware layout (`firmware/habitat.py`, mirrored in `web/src/lib/habitat.ts`)

* The text box plus 3 pixels of padding is reserved (HELLO WORLD: columns 8-55, rows 26-36).
* Each sheep has a movement envelope: every pixel it ever lights over all 18 reactions (A: columns 0-31, rows
  4-27; B: columns 32-63, rows 4-27), written into the manifest by `scripts/pack_assets.py`. Using all reactions
  means the positions do not change when the reaction does.
* If an envelope would touch the box the sheep moves up (A) or down (B) as little as needed, towards its outer
  corner (HELLO WORLD: A up 2, B down 1; a two-letter size-2 message: 4 and 4). Shared effects relocate the
  same way using the current reaction's shared envelope.
* Whatever still conflicts is suppressed by the renderer: while text is visible no other pixel is drawn inside
  the box, so the text is never covered and only the conflicting pixels are lost.
* `LayoutController` states: normal -> making_room -> text_visible -> returning -> normal. Moves are eased,
  whole-pixel, with a 2-pixel hop and a 1-pixel anticipation; the text appears only after the sheep have made
  room; clearing hides it at once and the sheep walk home; replacing a message that needs the same room swaps it
  immediately; changing the reaction only relocates shared effects and keeps the text up.
* The firmware redraws the retained current frame every 50 ms during a move (`Player.redraw`) without advancing
  or restarting the reaction. Animation frames are still streamed one record at a time.

## Safety on the final scene

`Renderer._flush` computes pixel counts and the aggregate budget on the FINAL composed scene (after shifts,
clipping, overlaps and the reserved box): at most 281 sheep and effect pixels, 120 text pixels and the
frame budget (281 + 120) x 3 x 51; otherwise a black frame, never a partial one. The browser preview and the
tests apply the same final-scene rules. Brightness caps are unchanged.

## One source of truth, two implementations

Python (`firmware/`) and TypeScript (`web/src/lib/`) implement the layout, text and composition independently.
`scripts/export_golden.py` computes expectations from the Python reference renderer and the firmware layout
engine; `web/tests/parity.test.ts` checks the browser against them: every frame, the panel mapping for all
eight arrangements, scenes with text and displaced sheep, solver results and controller traces over time.
Expected values are never edited to make a test pass.
