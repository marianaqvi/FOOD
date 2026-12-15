"""firmware/bounce.py, firmware/vote.py and how the app shows them, on a fake display."""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "firmware"))
import bounce  # noqa: E402
import power  # noqa: E402
import tennis  # noqa: E402
import test_tennis as tt  # noqa: E402
import test_worldapp as tw  # noqa: E402
import vote  # noqa: E402

LEFT, RIGHT = tennis.LEFT, tennis.RIGHT


def follow(m):
    ball, mine = m.ball[0] + bounce.SUB, m.x + 9 * bounce.SUB // 2
    return RIGHT if ball > mine + 128 else LEFT if ball < mine - 128 else 0


def lit(groups):
    return len({p for pts, _c, _t in groups for p in pts})


class BounceEngine(unittest.TestCase):
    def test_keeping_it_up_scores_and_missing_ends_it(self):
        m = bounce.Bounce(3, "Maria")
        for _ in range(3000):
            m.set_input(0, follow(m))
            m.step()
            self.assertLessEqual(lit(bounce.groups(m.view(), ["#C5F66B"])), power.MAX_LIT_PIXELS)
        self.assertGreater(m.score, 20)
        m.x = 1 * bounce.SUB
        for _ in range(600):
            m.ball[0] = 55 * bounce.SUB  # the ball is where the Mallow is not
            m.set_input(0, LEFT)
            m.step()
        self.assertEqual((m.phase, m.why), ("done", "miss"))

    def test_the_name_is_fitted_to_the_font(self):
        self.assertEqual(bounce.fit_name("zoe é"), "ZOE")
        self.assertTrue(bounce.fit_name("W" * 24))
        self.assertEqual(bounce.fit_name("é"), "")

    def test_the_face_never_changes(self):
        m = bounce.Bounce(1, "A")
        for _ in range(200):
            m.step()
            self.assertIn(tennis._pose(m.view(), 0), ("idle",))


class VoteScene(unittest.TestCase):
    def data(self, sides):
        return {"q": "A VERY LONG QUESTION ABOUT WHAT TO EAT", "l": "WWWWW", "r": "MMMMM", "m": [{"c": "#C5F66B", "s": s} for s in sides]}

    def test_voters_walk_to_their_side_within_the_limits(self):
        s = vote.Vote("0a0b0c0d")
        s.set(self.data([-1, -1, -1, -1]))
        s.set(self.data([0, 1, 0, -1]))
        for _ in range(600):
            s.step()
            groups, question = s.groups()
            self.assertLessEqual(lit(groups), power.MAX_LIT_PIXELS)
            self.assertLessEqual(len(question), power.MAX_TEXT_PIXELS)
        self.assertLess(s.pos[0][0], 20)
        self.assertGreater(s.pos[1][0], 40)
        self.assertEqual(tuple(s.pos[3]), vote.GATHER[4][3])


class Board(tt.Board):
    """The same fake board, driven through votes and Bounce."""

    def ballot(self, sides=(-1, -1), vid="0a0b0c0d"):
        ids = [p["id"] for p in tw.ROSTER]
        return {"id": vid, "q": "PIZZA?", "l": "NO", "r": "YES", "m": [{"i": ids[i], "c": "#C5F66B", "s": s} for i, s in enumerate(sides)]}

    def test_a_vote_takes_the_panels_until_it_closes(self):
        a = self.app
        a._vote_config(self.ballot())
        self.press(500)
        self.assertTrue(a.vote_held)
        self.assertIsNone(a.world_state())
        a._vote_config(self.ballot((1, 0)))
        self.press(8000)
        self.assertGreater(a.vote.pos[0][0], 40)
        self.assertLess(a.vote.pos[1][0], 20)
        a._vote_config(None)
        self.press(500)
        self.assertIsNone(a.vote)
        self.assertIsNotNone(a.world_state())

    def test_a_game_interrupts_a_vote_and_the_vote_comes_back(self):
        a = self.app
        a._vote_config(self.ballot())
        self.press(500)
        a._game_config(dict(self.game(), kind="bounce"))
        self.press(4000, {"k": self.KEY, "d": RIGHT})
        self.assertIsInstance(a.match, bounce.Bounce)
        self.assertGreater(a.match.view()["a"][0], 27)
        self.assertEqual(a.heartbeat()["game"]["score"][1], 0)
        a._game_config(None)
        self.press(5000)
        self.assertIsNone(a.game)
        self.assertTrue(a.vote_held)

    def test_a_vote_arrives_with_the_config_and_is_never_saved(self):
        a = self.app
        self.send(tw.twa_block(), vote=self.ballot())
        self.press(500)
        self.assertTrue(a.vote_held)
        self.assertNotIn("vote", a.store.dirty or {})
        self.send(tw.twa_block())
        self.press(200)
        self.assertIsNone(a.vote)

    def test_nonsense_votes_are_ignored(self):
        a = self.app
        for bad in ({}, {"id": "x"}, dict(self.ballot(), q="Q" * 50), dict(self.ballot(), m=[]), self.ballot((7,))):
            a._vote_config(bad)
            self.assertIsNone(a.vote)
        for bad in (dict(self.game(), kind="chess"), dict(self.game(mode="versus", players=2), kind="bounce")):
            a._game_config(bad)
            self.assertIsNone(a.game)


# the match tests of the parent class already run in test_tennis
for _name in [n for n in vars(tt.Board) if n.startswith("test_")]:
    setattr(Board, _name, None)

if __name__ == "__main__":
    unittest.main()
