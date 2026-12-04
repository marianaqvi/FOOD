# firmware/textlayout.py
# Turns a short message into lit pixels on the LOGICAL canvas. MicroPython and CPython compatible.
# The browser has a TypeScript twin (web/src/lib/text.ts); tests/golden keeps them pixel-identical.
# Rules (shared by both):
#   - capitals only: the message is upper-cased; only characters in fontdata.GLYPHS are allowed;
#   - 3 x 5 font, 1 pixel between letters, scaled by `size` (1 or 2) in both directions; size 0 means
#     AUTOMATIC: the largest supported size that fits on one line within the pixel budget;
#   - one horizontal line, centred on the canvas: horizontally across its width and vertically on the
#     middle, which on the 64 x 64 square is the join between the two panels (rows 29-33 at size 1);
#   - at most power.MAX_TEXT_PIXELS lit pixels; never clipped, split or scrolled: if it does not fit
#     it is refused with a reason.
import fontdata
import power

AUTO = 0


def normalise(message):
    if not isinstance(message, str):
        raise ValueError("message must be text")
    msg = message.strip().upper()
    if not msg or len(msg) > fontdata.MAX_CHARS:
        raise ValueError("message must be 1 to %d characters" % fontdata.MAX_CHARS)
    for c in msg:
        if c not in fontdata.GLYPHS:
            raise ValueError("character %r is not in the font" % (c,))
    return msg


def text_width(msg, size=1):
    w = 0
    for c in msg:
        w += len(fontdata.GLYPHS[c][0])
    return (w + fontdata.GAP * (len(msg) - 1)) * size


def _pixels(msg, size, display_w, display_h):
    total = text_width(msg, size)
    h = fontdata.HEIGHT * size
    if total > display_w:
        raise ValueError("text is too wide for the display")
    if h > display_h:
        raise ValueError("text is too tall for the display")
    x0 = (display_w - total) // 2
    y0 = (display_h - h) // 2
    pts = []
    x = x0
    for c in msg:
        rows = fontdata.GLYPHS[c]
        for gy in range(fontdata.HEIGHT):
            row = rows[gy]
            for gx in range(len(row)):
                if row[gx] == "X":
                    for dy in range(size):
                        for dx in range(size):
                            pts.append((x + gx * size + dx, y0 + gy * size + dy))
        x += (len(rows[0]) + fontdata.GAP) * size
    if len(pts) > power.MAX_TEXT_PIXELS:
        raise ValueError("text lights %d pixels, the limit is %d" % (len(pts), power.MAX_TEXT_PIXELS))
    return pts


def layout_sized(message, size=AUTO, display_w=64, display_h=64):
    """([(x, y), ...], size_used). Raises ValueError with a reason if the message cannot be shown."""
    msg = normalise(message)
    if size == AUTO:
        err = None
        for s in (2, 1):
            try:
                return _pixels(msg, s, display_w, display_h), s
            except ValueError as e:
                if err is None or s == 1:
                    err = e
        raise err
    if size not in fontdata.SIZES:
        raise ValueError("size must be automatic, 1 or 2")
    return _pixels(msg, size, display_w, display_h), size


def layout(message, size=AUTO, display_w=64, display_h=64):
    return layout_sized(message, size, display_w, display_h)[0]
