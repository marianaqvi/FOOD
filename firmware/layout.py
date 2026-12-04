# firmware/layout.py  (firmware-only; NOT a staff setting and never sent over the network)
# How the two panels are physically arranged. Used when the display variant is chained (5-8); the
# single-panel variants 1-4 ignore it and use a 64 x 32 canvas.
#
# The installation is a SQUARE: two 64 x 32 panels stacked vertically make one 64 x 64 canvas
# (top panel = logical rows 0-31, bottom panel = rows 32-63). The HUB75 driver still exposes the two
# chained panels as one 128 x 32 buffer; the FAR panel (not plugged into the board) is columns 0-63 and
# the BOARD panel is columns 64-127 (measured 2026-12-04). Panels are rotated one by one, never the
# canvas as a whole.
#
# Starting values come from the owner's photo and the earlier left/right test, where the far panel
# lay on top turned 180 degrees from the board panel. They are NOT proven for the stacked canvas until
# the corner-marker test (runner stage 9, docs/hardware-proof.md Part G) has been looked at.

MODE = "stacked"

# Which physical panel is the TOP half of the canvas: "far" or "board".
TOP_PANEL = "far"

# True for a panel that is mounted turned 180 degrees from its natural orientation.
ROTATE_FAR_PANEL = True
ROTATE_BOARD_PANEL = False
