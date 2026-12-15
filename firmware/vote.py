# firmware/vote.py
# This or That on the panels: the Mallows gather in the middle; a voter's own Mallow walks to its side (left answer
# on the left, right answer on the right). The server holds the votes; this only draws them.
# web/src/lib/vote.ts is a LINE-FOR-LINE TWIN; tests/golden/vote_hashes.json holds them equal.
import fontdata
import tennis

TICK = 100
MAX_MALLOWS = 4
MAX_TEXT = 120
MAX_LIT = 281
GATHER = {
    1: ((27, 30),),
    2: ((21, 30), (34, 30)),
    3: ((21, 24), (34, 24), (27, 36)),
    4: ((21, 24), (34, 24), (21, 36), (34, 36)),
}
LEFT_SPOTS = ((2, 24), (2, 36), (13, 24), (13, 36))
RIGHT_SPOTS = ((53, 24), (53, 36), (42, 24), (42, 36))
QUESTION_Y = 4
LABEL_Y = 52


def glyphs(message):
    """(pixels, width) of one line of the 3 x 5 font, starting at (0, 0), with no width limit."""
    pts = []
    x = 0
    for c in message.upper():
        rows = fontdata.GLYPHS.get(c)
        if rows is None:
            continue
        for gy in range(fontdata.HEIGHT):
            for gx in range(len(rows[gy])):
                if rows[gy][gx] == "X":
                    pts.append((x + gx, gy))
        x += len(rows[0]) + fontdata.GAP
    return pts, max(0, x - fontdata.GAP)


class Vote:
    def __init__(self, vid):
        self.id = vid
        self.t = 0
        self.question = ""
        self.left = "NO"
        self.right = "YES"
        self.colours = []
        self.sides = []
        self.pos = []
        self.moving = []

    def set(self, data, starts=None):
        """data = {q, l, r, m: [{c, s}]} with s -1 (not voted), 0 (left) or 1 (right)."""
        self.question = data["q"]
        self.left = data["l"]
        self.right = data["r"]
        people = data["m"][:MAX_MALLOWS]
        self.colours = [p["c"] for p in people]
        self.sides = [p["s"] for p in people]
        n = len(people)
        if len(self.pos) != n:
            self.pos = [list(starts[i]) if starts and i < len(starts) else list(GATHER[n][i]) for i in range(n)]
            self.moving = [False] * n

    def targets(self):
        n = len(self.pos)
        out = []
        count = [0, 0]
        for i in range(n):
            s = self.sides[i]
            if s in (0, 1):
                out.append((LEFT_SPOTS if s == 0 else RIGHT_SPOTS)[count[s]])
                count[s] += 1
            else:
                out.append(GATHER[n][i])
        return out

    def step(self):
        self.t += 1
        for i, (tx, ty) in enumerate(self.targets()):
            p = self.pos[i]
            self.moving[i] = p[0] != tx or p[1] != ty
            if p[0] != tx:
                p[0] += 1 if tx > p[0] else -1
            elif p[1] != ty:
                p[1] += 1 if ty > p[1] else -1

    def question_pixels(self):
        pts, width = glyphs(self.question)
        x0 = (64 - width) // 2 if width <= 64 else 63 - (self.t % (width + 64))  # a long question scrolls
        shown = [(x + x0, y + QUESTION_Y) for x, y in pts if 0 <= x + x0 < 64]
        right = 63
        while len(shown) > MAX_TEXT:  # never over the text limit: trim from the right
            shown = [p for p in shown if p[0] < right]
            right -= 1
        return shown

    def signature(self):
        scroll = self.t if glyphs(self.question)[1] > 64 else 0
        return (scroll, (self.t // 20) % 2, tuple((p[0], p[1]) for p in self.pos), tuple(self.sides), tuple(self.colours), self.question)

    def groups(self):
        """(draw groups for the Mallows and answers, pixels of the question)."""
        out = []
        lit = 0
        for i, (x, y) in enumerate(self.pos):
            pose = ("walk_a" if (self.t // 2) % 2 else "walk_b") if self.moving[i] else "idle"
            pts = tennis._mallow(pose, x, y)
            lit += len(pts)
            out.append((pts, self.colours[i], 0))
        labels = []
        for message, centre in ((self.left, 12), (self.right, 52)):
            pts, width = glyphs(message)
            x0 = max(0, min(64 - width, centre - width // 2))
            labels.append([(x + x0, y + LABEL_Y) for x, y in pts])
        if len(labels[0]) + len(labels[1]) > MAX_LIT - lit:  # not room for both at once: show them in turn
            labels = [labels[(self.t // 20) % 2]]
        for pts in labels:
            out.append((pts, tennis.CHALK, 0))
        return out, self.question_pixels()
