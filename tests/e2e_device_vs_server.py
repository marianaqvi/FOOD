#!/usr/bin/env python3
"""End-to-end check: the REAL firmware modules (app, habitat, renderer, player, network_client, config_store)
talking over real sockets to the REAL control room server, with a fake stacked 128 x 32 display and fake Wi-Fi.

Not part of `unittest discover` (needs a server). Use a SEPARATE server so a real display is not disturbed:

    cd web && DATA_DIR=/tmp/food-e2e MOCK_MODE=1 npm run dev -- -H 127.0.0.1 -p 3100      # terminal 1
    python3 tests/e2e_device_vs_server.py --url http://127.0.0.1:3100 --token-file /tmp/food-e2e/dev-device-token

It proves the firmware's JSON matches the server's validators and that a whole scene (colours, message,
animation) is applied atomically, the sheep make room for the text, acknowledgements are real, blackout and
offline behave. It does NOT prove anything about the board's radio, memory, timing or the panels.
"""
import json
import os
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
for sub in ("tests", "firmware", "scripts"):
    sys.path.insert(0, os.path.join(REPO, sub))

import app as app_mod  # noqa: E402
import config_store  # noqa: E402
import fake_board  # noqa: E402
import habitat  # noqa: E402
import network_client as nc  # noqa: E402
import player as player_mod  # noqa: E402
import power  # noqa: E402
import reference_renderer as rr  # noqa: E402
import renderer as renderer_mod  # noqa: E402
import test_network as tn  # noqa: E402
import textlayout  # noqa: E402

URL = "http://127.0.0.1:3100"
TOKEN_FILE = os.path.join(REPO, "web", ".data", "dev-device-token")
if "--url" in sys.argv:
    URL = sys.argv[sys.argv.index("--url") + 1].rstrip("/")
if "--token-file" in sys.argv:
    TOKEN_FILE = sys.argv[sys.argv.index("--token-file") + 1]
with open(TOKEN_FILE) as _fh:
    TOKEN = _fh.read().strip()
RUN = str(int(time.time()))  # request ids must be unique per run: the server keeps them
PATCHES_MADE = [0]


def staff(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(URL + path, data=data, method=method, headers={"x-requested-with": "control-room", "content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        return {"http_error": e.code, **json.loads(e.read() or b"{}")}


def scene(body, rid):
    r = staff("POST", "/api/scene", {"request_id": rid + "-" + RUN, **body})
    if "settings" in r and not r.get("replayed"):
        PATCHES_MADE[0] += 1
    return r


def restore_settings():
    """Undo the settings changes this run made, so the server is left as found."""
    for _ in range(PATCHES_MADE[0]):
        staff("POST", "/api/settings/undo", {})
    PATCHES_MADE[0] = 0


def wait(cond, secs, what):
    end = time.time() + secs
    while time.time() < end:
        v = cond()
        if v:
            return v
        time.sleep(0.1)
    raise SystemExit("FAILED waiting for: " + what)


def main():
    tmp = tempfile.mkdtemp()
    fake, _ = fake_board.make_module()
    i75 = fake.Interstate75(display="DISPLAY_INTERSTATE75_128X32")
    clock = player_mod.Clock()
    rend = renderer_mod.Renderer(i75, i75.display, "stacked", power.DEFAULT_PERMILLE)
    logs = []
    pl = player_mod.Player(rend, os.path.join(REPO, "firmware", "assets"), clock=clock, log=logs.append)
    pl.load(verify_crc=True)
    store = config_store.ConfigStore(clock, os.path.join(tmp, "config.json"), log=logs.append)
    application = app_mod.App(pl, rend, store, clock, log=logs.append)
    wlan = tn.FakeWlan()
    wlan.up = True
    wifi = nc.Wifi(wlan, "ssid", "pw", clock, log=logs.append)
    host, port = URL.split("//")[1].split(":")
    http = nc.Http(host, int(port), TOKEN, clock)
    application.net = nc.NetClient(http, wifi, clock, application.on_config, application.heartbeat, logs.append)
    application.boot()

    stop = threading.Event()
    worst = [0.0]

    def loop():
        while not stop.is_set():
            t0 = time.perf_counter()
            application.tick()
            worst[0] = max(worst[0], time.perf_counter() - t0)
            time.sleep(0.002)

    th = threading.Thread(target=loop, daemon=True)
    th.start()
    try:
        st = wait(lambda: (lambda s: s if s.get("device", {}).get("online") else None)(staff("GET", "/api/status")), 12, "device to appear online")
        assert st["device"]["simulated"] is False and st["device"]["effective_cap_permille"] == power.HARD_MAX_PERMILLE, st["device"]
        print("ok  device online, real (not simulated), cap", st["device"]["effective_cap_permille"])

        # 1. ONE scene: colours + message + animation applied together; the sheep make room, then the text appears
        cur = staff("GET", "/api/settings")["settings"]
        look = {"colors": {"sheep_a": "#ffb34f", "sheep_b": "#75caff"}, "brightness_percent": 60, "text": {"enabled": True, "message": "hello world", "color": "#ff729d", "size": 0}}
        r = scene({"expected_revision": cur["revision"], "scene": look, "play": {"type": "play", "reaction": "dance"}}, "e2e-scene-a")
        assert "command" in r and r["command"]["settings_revision"] == r["settings"]["revision"], r
        rev, cid = r["settings"]["revision"], r["command"]["id"]
        wait(lambda: application.revision == rev and pl.cur == "dance", 8, "device to apply the scene (settings and animation)")
        assert application.last_command == cid
        assert rend.rgbs[0] == power.scale_rgb(power.parse_hex("#FFB34F"), 120) and rend.permille == power.HARD_MAX_PERMILLE * 60 // 100
        wait(lambda: rend.text_on, 6, "text to appear once the sheep have made room")
        assert rend.off_a == (32, -2) and rend.off_b == (-32, 33), (rend.off_a, rend.off_b)
        time.sleep(0.4)
        text_rgb = rend._text_rgb
        want_text = {rr.logical_to_hardware(x, y) for x, y in textlayout.layout("HELLO WORLD")}
        shown = {p for p, c in i75.snapshots[-1].lit().items() if c == text_rgb}
        assert shown == want_text, "all 90 text pixels, on one line across the middle, none covered"
        wait(lambda: staff("GET", "/api/status")["last_command"]["display_state"] == "applied", 8, "server to show the scene applied")
        print("ok  one scene applied atomically (revision %d), sheep moved to %s / %s, 90 text pixels visible, acknowledged by id" % (rev, rend.off_a, rend.off_b))

        # 2. a different animation while the text is up: the text stays, the reserved area is respected
        r2 = scene({"scene": {}, "play": {"type": "play", "reaction": "birthday"}}, "e2e-scene-b")
        wait(lambda: pl.cur == "birthday", 6, "device to play birthday")
        time.sleep(1.0)
        assert rend.text_on and rend.off_a == (32, -2), "text must stay while the animation changes"
        for s in i75.snapshots[-5:]:
            assert {p for p, c in s.lit().items() if c == text_rgb} == want_text
        print("ok  changing the animation keeps the message and its reserved area")

        # 3. return to idle: message cleared and idle together; the sheep go home
        r3 = scene({"scene": {"text": {"enabled": False}}, "play": {"type": "idle"}}, "e2e-scene-c")
        wait(lambda: not rend.text_pts and pl.cur == "idle", 6, "device to clear the text and idle")
        wait(lambda: (rend.off_a, rend.off_b) == ((32, 0), (-32, 32)), 6, "sheep to return to their habitat positions")
        assert not rend.text_on
        print("ok  return to idle cleared the message and the sheep walked home")

        # 4. blackout is black and resumes explicitly
        staff("POST", "/api/commands", {"type": "blackout", "request_id": "e2e-blackout-" + RUN})
        wait(lambda: rend.blackout, 6, "device to black out")
        time.sleep(0.6)
        assert i75.snapshots[-1].lit() == {}
        staff("POST", "/api/commands", {"type": "resume", "request_id": "e2e-resume-" + RUN})
        wait(lambda: not rend.blackout, 6, "device to resume")
        print("ok  blackout black on the panels; resume restores")

        # 5. backend unreachable: the animation keeps going
        n0 = len(i75.snapshots)
        http.host, http.port, http.addr = "127.0.0.1", 9, None
        time.sleep(3.2)
        n1 = len(i75.snapshots)
        assert n1 - n0 >= 18, ("animation stalled while the backend was unreachable", n1 - n0)
        print("ok  backend unreachable for 3 s: %d frames still drawn" % (n1 - n0))
        print("longest single tick() %.1f ms (frame period 150 ms; host machine, not the board)" % (worst[0] * 1000))
        assert worst[0] < 0.08, "a tick blocked for too long"
        for s in i75.snapshots:
            assert s.fill == (0, 0, 0)
            assert len(s.lit()) <= power.MAX_LIT_PIXELS + power.MAX_TEXT_PIXELS
    finally:
        restore_settings()
        stop.set()
        th.join(2)
        pl.close()
    print("E2E PASSED")


if __name__ == "__main__":
    main()
