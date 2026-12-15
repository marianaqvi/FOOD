#!/usr/bin/env python3
"""A pretend board for trying things with no hardware: the REAL firmware modules (app, world, renderer, network and live
clients) talking to the real server and relay, drawing on a fake display. It says nothing about the radio or panels.

    python3 scripts/sim_board.py --url http://127.0.0.1:3000 --mqtt 127.0.0.1:1883
"""
import argparse
import os
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for sub in ("tests", "firmware", "scripts"):
    sys.path.insert(0, os.path.join(ROOT, sub))

import app as app_mod  # noqa: E402
import config_store  # noqa: E402
import fake_board  # noqa: E402
import mqtt  # noqa: E402
import network_client as nc  # noqa: E402
import player as player_mod  # noqa: E402
import power  # noqa: E402
import renderer as renderer_mod  # noqa: E402
import test_network as tn  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--url", default="http://127.0.0.1:3000")
ap.add_argument("--mqtt", default="127.0.0.1:1883")
ap.add_argument("--token-file", default=os.path.join(ROOT, "web", ".data", "dev-device-token"))
args = ap.parse_args()
with open(args.token_file) as fh:
    token = fh.read().strip()

tmp = tempfile.mkdtemp()
fake, _ = fake_board.make_module()
i75 = fake.Interstate75(display="DISPLAY_INTERSTATE75_128X32")
clock = player_mod.Clock()
rend = renderer_mod.Renderer(i75, i75.display, "stacked", power.DEFAULT_PERMILLE)
pl = player_mod.Player(rend, os.path.join(ROOT, "firmware", "assets"), clock=clock, log=lambda m: None)
pl.load()
app = app_mod.App(pl, rend, config_store.ConfigStore(clock, os.path.join(tmp, "config.json"), log=print), clock, log=print)
app.assets_dir, app.state_dir = os.path.join(ROOT, "firmware", "assets"), tmp
wlan = tn.FakeWlan()
wlan.up = True
host, port = args.url.split("//")[1].split(":")
app.net = nc.NetClient(nc.Http(host, int(port), token, clock), nc.Wifi(wlan, "ssid", "pw", clock, log=print), clock, app.on_config, lambda: dict(app.heartbeat(), simulated=True), print)  # the page says "Simulated display"
app.net.state_payload = app.world_state
mhost, mport = args.mqtt.split(":")
app.live = mqtt.Mqtt(mhost, int(mport), "sim-board", "board", token, clock, app.on_live, (app.live_prefix + "/phone/#",), (app.live_prefix + "/board/online", "0"), log=print)
app.boot()
print("pretend board running (Ctrl-C to stop)")
while True:
    app.tick()
    del i75.snapshots[:-1]  # keep memory flat
    time.sleep(0.002)
