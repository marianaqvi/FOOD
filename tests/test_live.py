"""The board's MQTT client against the REAL office relay (node), and the phone test pixel through the app."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

import _paths  # noqa: F401
import reference_renderer as rr
import test_network as tn
import test_worldapp as twa

FW = os.path.join(_paths.REPO, "firmware")
if FW not in sys.path:
    sys.path.insert(0, FW)

import mqtt  # noqa: E402
import player as player_mod  # noqa: E402

NODE = shutil.which("node") or os.path.expanduser("~/.local/node/bin/node")


@unittest.skipUnless(os.path.exists(NODE), "node is not installed")
class AgainstTheRelay(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        env = dict(os.environ, DATA_DIR=self.tmp, RELAY_TCP_PORT="0", RELAY_WS_PORT="0", RELAY_HOST="127.0.0.1", LIVE_PASSWORD="phones", DEVICE_TOKEN="boardtoken")
        self.proc = subprocess.Popen([NODE, os.path.join(_paths.REPO, "web", "scripts", "relay.ts")], env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        line = self.proc.stdout.readline()
        self.port = int(line.split("tcp")[1].split()[0])
        self.clock = player_mod.Clock()

    def tearDown(self):
        self.proc.kill()
        self.proc.wait()
        self.proc.stdout.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def client(self, name, password, got, subs):
        return mqtt.Mqtt("127.0.0.1", self.port, name, name, password, self.clock, lambda t, m: got.append((t, m)), subs, log=lambda s: None)

    def pump(self, clients, cond, secs=4):
        end = time.time() + secs
        while time.time() < end:
            for c in clients:
                c.step()
            if cond():
                return True
            time.sleep(0.002)
        return False

    def test_connect_publish_receive_and_reconnect(self):
        got_b, got_p = [], []
        board = self.client("board", "boardtoken", got_b, ("m/phone/#",))
        phone = self.client("phone", "phones", got_p, ("m/board/#",))
        self.assertTrue(self.pump([board, phone], lambda: board.online and phone.online))
        self.pump([board, phone], lambda: False, 0.2)
        t0 = time.time()
        phone.publish("m/phone/test", "go")
        self.assertTrue(self.pump([board, phone], lambda: got_b))
        self.assertLess(time.time() - t0, 0.1)
        self.assertEqual(got_b, [("m/phone/test", "go")])
        board.publish("m/board/test", "x" * 300)
        self.assertTrue(self.pump([board, phone], lambda: got_p))
        self.assertEqual(got_p[-1][1], "x" * 300)
        board._drop("test")
        self.assertFalse(board.publish("m/board/test", "lost"), "nothing is queued while offline")
        self.assertTrue(self.pump([board, phone], lambda: board.online, 6), "reconnects by itself")

    def test_a_wrong_password_never_gets_in(self):
        c = self.client("x", "wrong", [], ())
        self.assertFalse(self.pump([c], lambda: c.online, 1.2))


class FakeLive:
    def __init__(self):
        self.sent = []

    def step(self):
        pass

    def publish(self, topic, message, retain=False):
        self.sent.append((topic, message))
        return True


class TestPixel(twa.Base):
    def setUp(self):
        super().setUp()
        self.send(twa.world_block(twa.ROSTER))
        self.run_ms(1000)
        self.app.live = FakeLive()

    def press(self, d, n=1, **over):
        m = dict({"c": "phone-1", "n": n, "d": d}, **over)
        self.app.on_live("mallow/reception-1/phone/test", json.dumps(m))

    def lit_at(self, x, y):
        return rr.logical_to_hardware(x, y) in self.i75.snapshots[-1].lit()

    def test_a_press_moves_a_pixel_on_the_panel_and_replies_after_drawing(self):
        self.press("right", 7)
        self.assertEqual(self.app.live.sent, [], "no reply before the frame is drawn")
        self.run_ms(200)
        self.assertEqual(self.app.live.sent, [("mallow/reception-1/board/test", '{"c":"phone-1","n":7,"x":33,"y":10}')])
        self.assertTrue(self.lit_at(33, 10) and self.lit_at(34, 11))
        for i in range(40):
            self.press("up", 8 + i)
        self.run_ms(200)
        self.assertEqual(self.app.dot[1], 0, "stays on the panel")
        self.run_ms(16000)
        self.assertEqual(self.app.runner.overlay, [], "the test pixel goes away by itself")

    def test_bad_messages_are_ignored(self):
        for m in ("not json", json.dumps({"c": "p", "n": "1", "d": "left"}), json.dumps({"c": "p", "n": 1, "d": "explode"}), json.dumps({"n": 1, "d": "tap"}), "x" * 500):
            self.app.on_live("mallow/reception-1/phone/test", m)
        self.app.on_live("mallow/other/phone/test", json.dumps({"c": "p", "n": 1, "d": "left"}))
        self.run_ms(200)
        self.assertEqual((self.app.acks, self.app.live.sent, self.app.dot[:2]), ([], [], [31, 10]))


if __name__ == "__main__":
    unittest.main()
