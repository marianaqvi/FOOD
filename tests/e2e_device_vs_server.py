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


def patch(p):
    """PATCH /api/settings and remember it for restore_settings() when it really made a new revision."""
    cur = staff("GET", "/api/settings")["settings"]["revision"]
    r = staff("PATCH", "/api/settings", {"patch": p})
    assert "settings" in r, r
    if r["settings"]["revision"] != cur:
        PATCHES_MADE[0] += 1
    return r["settings"]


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
    application.net.state_payload = application.world_state  # as firmware/app.py build() does on the board
    application.assets_dir = os.path.join(REPO, "firmware", "assets")
    application.state_dir = tmp  # background marker files go in this run's own folder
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

        # 0. this part of the run exercises the CLASSIC sheep; the Mallow world is exercised at the end
        patch({"world": {"enabled": False}})
        wait(lambda: not application.world_on and application.revision == staff("GET", "/api/settings")["settings"]["revision"], 8, "device to switch to the classic sheep")

        # 1. ONE scene: colours + message + animation applied together; the sheep make room, then the text appears
        cur = staff("GET", "/api/settings")["settings"]
        look = {"colors": {"sheep_a": "#ffb34f", "sheep_b": "#75caff"}, "brightness_percent": 60, "text": {"enabled": True, "message": "hello world", "color": "#ff729d", "size": 0}}
        r = scene({"expected_revision": cur["revision"], "scene": look, "play": {"type": "play", "reaction": "dance"}}, "e2e-scene-a")
        assert "command" in r and r["command"]["settings_revision"] == r["settings"]["revision"], r
        rev, cid = r["settings"]["revision"], r["command"]["id"]
        wait(lambda: application.revision == rev and pl.cur == "dance", 8, "device to apply the scene (settings and animation)")
        assert application.last_command == cid
        assert rend.rgbs[0] == power.scale_rgb(power.parse_hex("#FFB34F"), power.HARD_MAX_PERMILLE * 60 // 100) and rend.permille == power.HARD_MAX_PERMILLE * 60 // 100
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

        # 6. the Mallow world: roster from the server, join ceremony, message in the reserved zone, heartbeat, environment
        http.host, http.port, http.addr = host, int(port), None
        s6 = patch({"world": {"enabled": True, "ops": [
            {"op": "add", "id": "e2e-maria-" + RUN, "name": "Maria", "color": "#ff6fa5"},
            {"op": "add", "id": "e2e-ian-" + RUN, "name": "Ian", "color": "#6fc3ff"}]}, "text": {"enabled": True, "message": "hello world", "color": "#f0f5f1", "size": 0}})
        wait(lambda: application.world_on and application.revision == s6["revision"] and len(application.runner.world.agents) == 2, 10, "device to start the Mallow world")
        n0 = len(i75.snapshots)
        time.sleep(2.5)
        assert len(i75.snapshots) - n0 >= 8, "the world must keep drawing"
        inv = {rr.logical_to_hardware(x, y): (x, y) for x in range(64) for y in range(64)}
        for snap in i75.snapshots[-6:]:
            inside = [inv[hw] for hw in snap.lit() if hw in inv and 10 <= inv[hw][0] <= 53 and 24 <= inv[hw][1] <= 39]
            assert len(inside) == 90, ("only the 90 message pixels may be lit inside the reserved zone", len(inside))
        print("ok  Mallow world: 2 Mallows from the server, 90 message pixels alone inside the reserved zone")
        st = wait(lambda: (lambda d: d if d.get("mode") == "world" and d.get("mallows") == 2 else None)(staff("GET", "/api/status").get("device", {})), 20, "heartbeat to report world mode with 2 Mallows")
        print("ok  heartbeat reports mode=%s mallows=%s time_synced=%s takeover=%s" % (st["mode"], st["mallows"], st.get("time_synced"), st.get("takeover")))
        s7 = patch({"world": {"ops": [{"op": "add", "id": "e2e-sam-" + RUN, "name": "Sam", "color": "#7be08a"}]}})
        saw_enter = []
        wait(lambda: saw_enter.append(1) if application.runner.world.get("e2e-sam-" + RUN) is not None and application.runner.world.get("e2e-sam-" + RUN).st == 5 else (len(application.runner.world.agents) == 3 and saw_enter), 10, "a newcomer to walk in")
        patch({"world": {"ops": [{"op": "update", "id": "e2e-sam-" + RUN, "color": "#ffffff"}]}})
        wait(lambda: application.runner.colours.get("e2e-sam-" + RUN) == "#FFFFFF", 10, "the recolour to reach the display")
        assert len(application.runner.world.agents) == 3
        print("ok  a third Mallow walked in; recolouring it changed only its colour")
        env = staff("GET", "/api/environment")
        assert env["backgrounds_enabled"] is False and "london" in env and "weather" in env, env
        print("ok  environment: London %s, %s, weather %s (%s)" % (env["london"]["time"], env["phase"], env["weather"]["description"], env["weather"]["source"]))
        assert application.rend.rejected == 0

        # 7. the live mirror and a gradient played on demand
        wait(lambda: staff("GET", "/api/world").get("snapshot"), 10, "the board's world picture to reach the server")
        pic = staff("GET", "/api/world")
        assert len(pic["snapshot"]["a"]) == 3 and pic["age_s"] <= 6, pic
        print("ok  the control room has the display's own picture: %d Mallows, %ds old" % (len(pic["snapshot"]["a"]), pic["age_s"]))
        patch({"world": {"backgrounds": False}})
        r7 = staff("POST", "/api/commands", {"type": "backdrop", "action": "green", "minutes": 1, "request_id": "e2e-bd-" + RUN})
        assert "command" in r7, r7
        wait(lambda: application.runner.bg_kind == "green" and application.runner.bg_level == 100, 12, "the gradient to fade in on the display")
        time.sleep(0.6)
        top = max(max(c) for c in i75.snapshots[-1].lit().values())
        assert top <= power.BG_MAX_CHANNEL and len(i75.snapshots[-1].lit()) > 3500, top
        assert top <= power.scale_rgb((255, 255, 255), min(rend.permille, power.BG_PERMILLE, application.runner._backdrop('green').fit_permille))[0], top
        st7 = wait(lambda: (lambda d: d if d.get("backdrop") == "green" else None)(staff("GET", "/api/status").get("device", {})), 20, "heartbeat to report the gradient")
        print("ok  gradient played on demand: whole panel lit, brightest channel %d (ceiling %d), heartbeat backdrop=%s backgrounds=%s" % (top, power.BG_MAX_CHANNEL, st7["backdrop"], st7["backgrounds"]))
        staff("POST", "/api/commands", {"type": "backdrop", "action": "stop", "request_id": "e2e-bdstop-" + RUN})
        wait(lambda: application.runner.bg_kind is None, 12, "the gradient to fade out")
        assert not os.path.exists(os.path.join(tmp, "bg_active")) and not os.path.exists(os.path.join(tmp, "bg_locked"))
        print("ok  stopped with a fade; no lock marker left behind")

        print("longest single tick() %.1f ms (frame period 150 ms; host machine, not the board)" % (worst[0] * 1000))
        assert worst[0] < 0.08, "a tick blocked for too long"
        for s in i75.snapshots:
            assert s.fill == (0, 0, 0)
            lit = s.lit()
            if len(lit) > power.MAX_LIT_PIXELS + power.MAX_TEXT_PIXELS:  # only a gradient may light this many, and only up to its own ceiling
                assert max(max(c) for c in lit.values()) <= power.BG_MAX_CHANNEL
    finally:
        restore_settings()
        stop.set()
        th.join(2)
        pl.close()
    print("E2E PASSED")


if __name__ == "__main__":
    main()
