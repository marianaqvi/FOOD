"""firmware/tennis.py and the board's side of a match (firmware/app.py), on a fake display."""
import json
import unittest

import _paths  # noqa: F401
import tennis
import power
import test_worldapp as tw

COLOURS = ["#FF6FA5", "#6FC3FF"]


def lit(view):
    return len({p for pts, _c, _t in tennis.groups(view, COLOURS) for p in pts})


class Engine(unittest.TestCase):
    def test_countdown_then_play_then_first_to_five(self):
        m = tennis.Match(5, True)
        self.assertEqual((m.phase, m.view()["c"]), ("count", 3))
        for _ in range(tennis.COUNT_TICKS):
            m.step()
        self.assertEqual(m.phase, "play")
        for _ in range(20000):
            m.step()
            self.assertLessEqual(lit(m.view()), power.MAX_LIT_PIXELS)
            if m.phase == "done":
                break
        self.assertEqual((m.phase, max(m.score), m.why), ("done", tennis.WIN, "score"))

    def test_paddles_stay_in_their_half(self):
        m = tennis.Match(1, False)
        for mask, x, y in ((tennis.LEFT | tennis.UP, (1, 34), tennis.Y_MIN), (tennis.RIGHT | tennis.DOWN, (20, 52), tennis.Y_MAX)):
            m.set_input(0, mask)
            m.set_input(1, mask)
            for _ in range(60):
                m.step()
            v = m.view()
            self.assertEqual((v["a"][0], v["b"][0]), x)
            self.assertEqual((v["a"][1], v["b"][1]), (y, y))

    def test_the_computer_cannot_be_driven_by_a_phone(self):
        m = tennis.Match(1, True)
        m.set_input(1, tennis.UP)
        self.assertEqual(m.held[1], 0)

    def test_pause_and_early_end(self):
        m = tennis.Match(1, False)
        m.pause(True)
        for _ in range(500):
            m.step()
        self.assertEqual(m.phase, "paused")
        m.pause(False)
        self.assertEqual(m.phase, "count")
        m.end("left")
        self.assertEqual((m.phase, m.winner, m.why), ("over", -1, "left"))

    def test_game_over_blinks_slowly(self):
        m = tennis.Match(1, False)
        m.end("idle")
        shown = []
        for _ in range(40):
            m.step()
            shown.append(any(y == 18 for pts, _c, _t in tennis.groups(m.view(), COLOURS) for _x, y in pts))
        changes = sum(1 for a, b in zip(shown, shown[1:]) if a != b)
        self.assertLessEqual(changes, 5)  # 2 s of GAME OVER: about one blink a second, never a strobe


class FakeLive:
    def __init__(self):
        self.sent = []

    def publish(self, topic, message, retain=False):
        self.sent.append((topic, message))
        return True

    def step(self):
        pass


class Board(tw.Base):
    """The app with a fake display and clock: the match is arranged by config and played by phone messages."""

    KEY = "k" * 18

    def setUp(self):
        super().setUp()
        self.live = FakeLive()
        self.app.live = self.live
        self.send(tw.twa_block())
        self.run_ms(500)

    def game(self, gid="0123abcd", mode="solo", players=1):
        return {"id": gid, "mode": mode, "p": [{"c": COLOURS[i], "k": self.KEY if i == 0 else "j" * 18, "n": "P"} for i in range(players)]}

    def press(self, ms, send=None, every=200):
        for i in range(0, ms, 10):
            if send is not None and i % every == 0:
                self.app.on_live("mallow/reception-1/phone/game", json.dumps(send))
            self.t.t += 10
            self.app.tick()

    def test_a_match_takes_the_panels_and_gives_them_back(self):
        a = self.app
        self.assertIsNone(a.match)
        a._game_config(self.game())
        self.press(3500, {"k": self.KEY, "d": tennis.UP})
        self.assertEqual(a.match.phase, "play")
        self.assertIsNone(a.world_state())
        self.assertEqual(a.heartbeat()["game"]["phase"], "play")
        self.assertLess(a.match.view()["a"][1], 28)
        self.assertTrue(any(t.endswith("/board/game") for t, _ in self.live.sent))
        a._game_config(None)  # the player pressed Exit
        self.press(4000)
        self.assertIsNone(a.game)
        self.assertEqual(a.heartbeat()["game"], {"id": "0123abcd", "phase": "done", "score": a.game_done["score"], "winner": -1, "why": "exit"})
        self.assertIsNotNone(a.world_state())
        a._game_config(self.game())  # the server has not caught up yet: never played twice
        self.assertIsNone(a.game)

    def test_silence_releases_the_arrows_then_ends_the_match(self):
        a = self.app
        a._game_config(self.game())
        self.press(500, {"k": self.KEY, "d": tennis.DOWN})
        self.press(1000)
        self.assertEqual(a.match.held[0], 0)
        self.press(13000)
        self.assertIsNone(a.game)
        self.assertEqual(a.game_done["why"], "left")

    def test_a_paused_match_that_nobody_returns_to_ends_itself(self):
        a = self.app
        a._game_config(self.game(mode="versus", players=2))
        self.press(200)
        a.on_live("mallow/reception-1/phone/game", json.dumps({"k": self.KEY, "d": 0, "a": "pause"}))
        for _ in range(24):  # both phones stay connected, nobody presses
            for key in (self.KEY, "j" * 18):
                a.on_live("mallow/reception-1/phone/game", json.dumps({"k": key, "d": 0}))
            self.press(3000)
        self.assertEqual(a.game_done["why"], "idle")

    def test_a_wrong_key_or_nonsense_moves_nothing(self):
        a = self.app
        a._game_config(self.game())
        self.press(100)
        for bad in ('{"k":"nope","d":1}', '{"k":"%s","d":99}' % self.KEY, "not json", '{"d":1}', "x" * 500):
            a.on_live("mallow/reception-1/phone/game", bad)
        self.assertEqual(a.match.held, [0, 0])

    def test_blackout_ends_the_match_and_no_match_starts_in_the_dark(self):
        a = self.app
        a._game_config(self.game())
        self.press(200)
        a.rend.blackout = True
        self.press(4000, {"k": self.KEY, "d": 0})
        self.assertIsNone(a.game)
        self.assertEqual(a.game_done["why"], "display")
        a._game_config(self.game("ffff0000"))
        self.assertIsNone(a.game)

    def test_nonsense_from_the_server_is_ignored(self):
        for bad in ({}, {"id": "x"}, self.game(players=2), {"id": "0123abcd", "mode": "solo", "p": [{"c": "red", "k": self.KEY}]}):
            self.app._game_config(bad)
        self.assertIsNone(self.app.game)


if __name__ == "__main__":
    unittest.main()
