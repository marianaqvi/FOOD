# firmware/app.py
# The networked player: ties the renderer/player to the backend. MicroPython and CPython compatible.
#
# Principles (CLAUDE.md milestone 4):
#   - Animation never waits for the network: player.tick() and net.step() are both non-blocking.
#   - Everything from the server is validated (config_store) before use; a bad payload is dropped
#     and the last-known-good config stays in force.
#   - Brightness arrives as a percentage of the FIRMWARE cap (power.HARD_MAX_PERMILLE) and is
#     clamped again by power.py/renderer.py. The server can never raise the cap.
#   - Commands are never cached or replayed. A command is played once per id, only if it has not
#     expired. Expiry is judged against the server_time in the SAME response (no RTC, no NTP):
#     remaining = expires_at - server_time. Nothing about wall-clock time is trusted offline.
#   - Blackout is part of the cached config, so it survives a reboot until the server says resume.
#   - Offline (or on a corrupt/unreachable backend) the device keeps playing idle and ambient from
#     the last-known-good config.
import json

import clockmodel
import config_store
import habitat
import isotime
import power
import bounce
import tennis
import vote
import textlayout
import worldapp

TEST_DOT_MS = 15000  # the phone test pixel disappears this long after the last press
TEST_MOVES = {"left": (-2, 0), "right": (2, 0), "up": (0, -2), "down": (0, 2), "tap": (0, 0)}
GAME_RELEASE_MS = 700  # no news from a phone: its arrows are let go
GAME_GONE_MS = 10000  # no news for this long: that player has left and the match ends
GAME_IDLE_MS = 60000  # nobody has pressed anything: the match ends
GAME_SEND_MS = 50  # how often the court is sent to the phones

FW_VERSION = "i75w-0.6"
STATUS_FILE = "/net_status.txt"  # last log lines + link state, so a run can be inspected afterwards
STATUS_EVERY_MS = 30000
RECENT_MAX = 14
# status LED while supervised (stage 7): blue = no Wi-Fi, amber = Wi-Fi up but the control room is unreachable, green = talking to it
LED_COLOURS = ((0, 0, 48), (112, 40, 0), (0, 64, 0))

try:
    import gc
except ImportError:  # pragma: no cover
    gc = None


class App:
    def __init__(self, player, rend, store, clock, log=print):
        self.player, self.rend, self.store, self.clock = player, rend, store, clock
        self._out = log
        self.net = None
        self.cfg = None
        self.revision = None
        self.last_command = None
        self.enabled = set(config_store.REACTION_IDS)
        self.ambient = {"mode": "idle", "rotation": [], "interval_s": 120}
        self.next_rotate = None
        self.rot_idx = 0
        self.rejected = 0
        self.applied = 0
        self.booted_at = clock.ms()
        self.max_tick_us = 0
        self.wifi_rssi = None
        self.rssi_at = None
        self.layout = habitat.LayoutController(rend.mode)
        self.timekeeper = clockmodel.TimeKeeper(clock)
        self.assets_dir = "/assets"  # where backdrops/*.bdp live
        self.state_dir = ""  # where the background marker files live (the board's root)
        self.runner = None  # the Mallow world, created when the server enables it
        self.world_on = False
        self.live = None  # the two-way channel to phones (mqtt.Mqtt), set up by build()
        self.live_prefix = "mallow/reception-1"
        self.dot = [31, 10, False]  # test pixel: x, y, colour toggle
        self.dot_until = None
        self.acks = []  # replies sent only AFTER the frame with the pixel has been drawn, so the phone times the whole trip
        self.layout_dirty = False
        # This or That (vote.py): the open vote, drawn whenever no match and no gradient has the panels
        self.vote = None
        self.vote_held = False  # the vote is what is on the panels
        self.vote_last = 0
        self.vote_acc = 0
        self.vote_sig = None
        # arcade (tennis.py, bounce.py): game is what the server asked for, match is the running engine
        self.game = None
        self.match = None
        self.game_done = None  # the report of the last finished match, sent until the next one starts
        self.game_input = [0, 0]  # when each side was last heard from
        self.game_active = 0
        self.game_last = 0
        self.game_acc = 0
        self.game_sent = None
        self.game_phase = None
        self.last_draw = None
        self.last_cur = None
        self.redraws = 0
        self.led = None  # optional callable(rgb); set by the supervised runner stage only
        self.led_state = None
        self.led_at = None
        self.status_path = None  # set on the board; None (no file) in tests unless asked
        self.recent = []
        self.status_at = None
        self.status_sig = None

    def log(self, msg):
        self.recent.append(msg)
        if len(self.recent) > RECENT_MAX:
            del self.recent[0]
        self._out(msg)

    def _housekeeping(self, now):
        net = self.net
        if net is not None and self.led is not None and (self.led_at is None or self.clock.diff(now, self.led_at) >= 500):
            self.led_at = now
            st = 2 if net.reachable() else (1 if net.wifi.connected else 0)
            if st != self.led_state:
                self.led_state = st
                self.led(LED_COLOURS[st])
        if self.status_path and (self.status_at is None or self.clock.diff(now, self.status_at) >= STATUS_EVERY_MS):
            self.status_at = now
            sig = (len(self.recent), self.recent[-1] if self.recent else "", net is not None and net.wifi.connected, net is not None and net.reachable(), net.fails if net is not None else 0)
            if sig != self.status_sig:  # rewrite only when the link state or the log changed (flash wear)
                self.status_sig = sig
                try:
                    lines = list(self.recent)
                    if net is not None:
                        lines.append("link: wifi=%s reachable=%s fails=%s requests=%s revision=%s uptime=%ds" % (net.wifi.connected, net.reachable(), net.fails, net.requests, self.revision, self.clock.diff(now, self.booted_at) // 1000))
                    with open(self.status_path, "w") as f:
                        f.write("\n".join(lines) + "\n")
                except Exception:
                    pass

    # ---- boot ----
    def boot(self):
        """Load the cached config (or defaults) and start from it, before any network."""
        cfg = self.store.load()
        self._apply(cfg)
        self.player.stop()  # start in idle immediately; a blackout in the cache is already applied above
        self.log("app: started from %s config, revision %s, blackout %s" % ("cached" if self.store.saved_revision is not None else "default", cfg["revision"], cfg["blackout"]))

    # ---- applying server data ----
    def _apply(self, cfg):
        c = cfg["colors"]
        permille = power.clamp_permille(power.HARD_MAX_PERMILLE * cfg["brightness_percent"] // 100)
        self.rend.set_colours((c["sheep_a"], c["sheep_b"], c["effects"]), permille)
        self.player.set_blackout(cfg["blackout"])
        w = cfg.get("world")
        want = bool(w) and w["enabled"] and self.rend.mode == "stacked"  # the world needs the 64 x 64 square
        if want and not self.world_on:
            self.log("app: Mallow world on")
        elif self.world_on and not want:
            self.log("app: Mallow world off, classic sheep")
            self.player.stop()
        self.world_on = want
        if not want and self.game is not None:
            self._game_finish("display")
        if not want:
            self._vote_config(None)
        self._apply_text(cfg.get("text"))
        if want:
            if self.runner is None:
                self.runner = worldapp.WorldRunner(self.rend, self.clock, self.timekeeper, self.log, self.assets_dir, self.state_dir)
            self.runner.apply(w)
        self.enabled = set(cfg["enabled_reactions"])
        self.ambient = cfg["ambient"]
        self.next_rotate = None
        self.revision = cfg["revision"]
        self.cfg = cfg
        self.applied += 1

    def _apply_text(self, txt):
        """Show the configured message, or clear it. The text is laid out on the logical canvas; the sheep
        then make room (see habitat.py) before it appears. A message that cannot be laid out on THIS
        canvas is dropped with a log line, never half drawn."""
        pts = None
        if txt and txt["enabled"]:
            try:
                if self.world_on:  # inside the reserved zone; nothing else is ever drawn there
                    pts = worldapp.text_points(txt["message"], config_store.text_size(txt), self.rend.canvas_h)
                else:
                    pts = textlayout.layout(txt["message"], config_store.text_size(txt), 64, self.rend.canvas_h)
            except ValueError as e:
                self.log("app: text not shown (%s)" % (e,))
        self.rend.set_text(pts, txt["color"] if txt else "#F0F5F1")
        if self.world_on:
            self.rend.set_text_visible(bool(pts))
            if self.runner is not None:
                self.runner.mark_dirty()
        else:
            self._retarget()

    def _retarget(self):
        """Tell the layout controller what is reserved and what the current reaction needs."""
        rend = self.rend
        box = habitat.text_box(rend.text_pts, rend.canvas_h) if rend.text_pts else None
        env_a, env_b = self.player.sheep_envelopes()
        env_s = self.player.shared_envelope(self.player.cur)
        self.layout.set_scene(self.clock.ms(), box, env_a, env_b, env_s)
        self.layout_dirty = True

    def on_config(self, cfg):
        """Called with the parsed JSON of every successful config poll."""
        why = config_store.validate_config(cfg)
        if why:
            self.rejected += 1
            self.log("app: rejected config (%s), keeping revision %s" % (why, self.revision))
            return False
        if self.net is not None:
            self.net.set_intervals(cfg["poll_interval_s"], cfg["heartbeat_interval_s"])
        self.timekeeper.set(isotime.parse_iso_ms(cfg["server_time"]))  # London time and the schedule follow the server's clock
        if cfg["revision"] != self.revision:
            self._apply(cfg)
            self.store.note(cfg)
            if self.net is not None:
                self.net.request_heartbeat()
            self.log("app: applied config revision %d" % cfg["revision"])
        self._game_config(cfg.get("game"))
        self._vote_config(cfg.get("vote"))
        cmd = cfg["command"]
        if cmd is not None:
            self._command(cmd, cfg["server_time"])
        return True

    # ---- This or That ----
    def _vote_config(self, v):
        """Called with every poll: the open vote, or None."""
        if v is None or not self.world_on or self.runner is None:
            if self.vote is not None:
                self.vote = None
                if self.vote_held:
                    self.vote_held = False
                    self.runner.resume()
                self.log("app: vote over, back to the farm")
            return
        try:
            vid, q, left, right, people = v["id"], v["q"], v["l"], v["r"], v["m"]
            if not (isinstance(vid, str) and len(vid) == 8 and isinstance(q, str) and 0 < len(q) <= 40):
                return
            if not (isinstance(left, str) and isinstance(right, str) and len(left) <= 5 and len(right) <= 5):
                return
            if not isinstance(people, list) or not 1 <= len(people) <= vote.MAX_MALLOWS:
                return
            for p in people:
                power.parse_hex(p["c"])
                if p["s"] not in (-1, 0, 1):
                    return
        except Exception:
            return
        starts = None
        if self.vote is None or self.vote.id != vid:
            self.vote = vote.Vote(vid)
            self.vote_sig = None
            here = {a.id: (a.x, a.y) for a in self.runner.world.agents} if self.runner.world is not None else {}
            if all(p.get("i") in here for p in people):
                starts = [here[p["i"]] for p in people]  # they walk to the middle from where they are
            self.log("app: vote %s open" % vid)
        self.vote.set(v, starts)

    def _vote_tick(self):
        """One loop step while a vote is open. Returns True if a frame was drawn."""
        now = self.clock.ms()
        if self.runner.backdrop_due():  # scheduled gradients still play over a vote
            if self.vote_held:
                self.vote_held = False
                self.runner.resume()
            return self.runner.tick()
        self.runner.hold = True
        if not self.vote_held:
            self.vote_held = True
            self.vote_last = now
            self.vote_acc = 0
            self.vote_sig = None
        self.vote_acc = min(self.vote_acc + self.clock.diff(now, self.vote_last), vote.TICK * 4)
        self.vote_last = now
        while self.vote_acc >= vote.TICK:
            self.vote.step()
            self.vote_acc -= vote.TICK
        sig = (self.vote.signature(), self.rend.blackout, self.rend.permille)
        if sig == self.vote_sig:
            return False
        self.vote_sig = sig
        groups, question = self.vote.groups()
        text = (self.rend.text_pts, self.rend.text_hex, self.rend.text_on)
        self.rend.set_text(question, tennis.CHALK)  # the question takes the message's place
        self.rend.set_text_visible(True)
        self.rend.draw_world(groups, None)
        self.rend.set_text(text[0], text[1])
        self.rend.set_text_visible(text[2])
        return True

    # ---- arcade ----
    def _game_config(self, g):
        """Called with every poll: the match the server has arranged, or None."""
        if g is None:
            if self.game is not None:
                if self.match is None:
                    self._game_finish("exit")
                else:
                    self.match.end("exit")
            return
        try:
            gid, mode, players = g["id"], g["mode"], g["p"]
            kind = g.get("kind", "tennis")
            if not (isinstance(gid, str) and len(gid) == 8 and mode in ("solo", "versus")):
                return
            if kind not in ("tennis", "bounce") or (kind == "bounce" and mode != "solo"):
                return
            name = str(players[0].get("n", ""))[:24]
            if not isinstance(players, list) or len(players) != (1 if mode == "solo" else 2):
                return
            keys, colours = [], []
            for p in players:
                power.parse_hex(p["c"])
                if not isinstance(p["k"], str) or not 8 <= len(p["k"]) <= 40:
                    return
                keys.append(p["k"])
                colours.append(p["c"])
        except Exception:
            return
        if (self.game is not None and self.game["id"] == gid) or (self.game_done is not None and self.game_done["id"] == gid):
            return
        if not self.world_on or self.runner is None or self.rend.blackout:
            return
        if self.game is not None:
            self._game_finish("exit")
        self.game = {"id": gid, "kind": kind, "solo": mode == "solo", "keys": keys, "colours": colours, "name": name}
        self.log("app: %s match %s (%s)" % (kind, gid, mode))

    def _game_report(self):
        if self.game is None:
            return self.game_done
        m = self.match
        if m is None:
            return {"id": self.game["id"], "phase": "count", "score": [0, 0], "winner": -1, "why": None}
        v = m.view()
        return {"id": self.game["id"], "phase": v["p"], "score": v["s"], "winner": v["w"], "why": v["y"]}

    def _game_finish(self, why=None):
        """Give the panels back to the world."""
        if self.game is None:
            return
        report = self._game_report()
        report["phase"] = "done"
        if why is not None and report["why"] is None:
            report["why"] = why
        self.game_done = report
        self.game = None
        self.match = None
        self.game_phase = None
        if self.runner is not None:
            self.runner.resume()
        self.vote_held = False  # an open vote comes back next step
        if self.world_on:
            self.rend.set_text_visible(bool(self.rend.text_pts))
        if self.net is not None:
            self.net.request_heartbeat()
        self.log("app: match over (%s)" % (report["why"],))

    def _game_tick(self):
        """One loop step while a match owns the panels. Returns True if a frame was drawn."""
        now = self.clock.ms()
        if self.match is None:
            self.runner.hold = True
            drew = self.runner.tick()  # let any gradient fade out first, never cut it
            if self.runner.bg_kind is not None:
                return drew
            g = self.game
            seed = (now ^ int(g["id"], 16)) & 0xFFFFFFFF
            self.match = bounce.Bounce(seed, g["name"]) if g["kind"] == "bounce" else tennis.Match(seed, g["solo"])
            self.game_input = [now, now]
            self.game_active = now
            self.game_last = now
            self.game_acc = 0
            self.game_sent = None
        m = self.match
        self.game_acc += self.clock.diff(now, self.game_last)
        self.game_last = now
        if self.game_acc > tennis.TICK * 4:
            self.game_acc = tennis.TICK * 4
        if m.phase not in ("over", "done"):
            if self.rend.blackout:
                m.end("display")
            for side in (0, 1):
                if self.game["solo"] and side == 1:
                    continue
                quiet = self.clock.diff(now, self.game_input[side])
                if quiet > GAME_GONE_MS:
                    m.end("left")
                elif quiet > GAME_RELEASE_MS:
                    m.held[side] = 0
            if self.clock.diff(now, self.game_active) > GAME_IDLE_MS:
                m.end("idle")
        steps = 0
        while self.game_acc >= tennis.TICK and steps < 4:
            m.step()
            self.game_acc -= tennis.TICK
            steps += 1
        if not steps and self.game_sent is not None:
            return False
        if m.phase != self.game_phase:
            self.game_phase = m.phase
            if self.net is not None:
                self.net.request_heartbeat()
        view = m.view()
        colours = self.game["colours"] if len(self.game["colours"]) == 2 else [self.game["colours"][0], tennis.CPU_COLOUR]
        text_on = self.rend.text_on
        self.rend.set_text_visible(False)  # no message over a match
        engine = bounce if self.game["kind"] == "bounce" else tennis
        self.rend.draw_world(engine.groups(view, colours), None)
        self.rend.set_text_visible(text_on)
        if self.live is not None and (self.game_sent is None or self.clock.diff(now, self.game_sent) >= GAME_SEND_MS):
            self.game_sent = now
            view["i"] = self.game["id"]
            self.live.publish(self.live_prefix + "/board/game", json.dumps(view))
        if m.phase == "done":
            self._game_finish()
        return True

    def _on_game_input(self, message):
        g, m = self.game, self.match
        if g is None or m is None or len(message) > 120:
            return
        try:
            msg = json.loads(message)
            side = g["keys"].index(msg["k"])
            mask = msg["d"]
            if not isinstance(mask, int) or not 0 <= mask <= 15:
                return
            action = msg.get("a")
        except Exception:
            return
        now = self.clock.ms()
        self.game_input[side] = now
        if mask or action:
            self.game_active = now
        m.set_input(side, mask)
        if action == "pause":
            m.pause(True)
        elif action == "resume":
            m.pause(False)
        elif action == "quit":
            m.end("exit")

    def _command(self, cmd, server_time):
        if cmd["id"] == self.last_command:
            return  # duplicate: already played, never replay
        try:
            remaining = isotime.parse_iso_ms(cmd["expires_at"]) - isotime.parse_iso_ms(server_time)
        except Exception:
            return
        if remaining <= 0:
            self.log("app: ignoring expired command %s" % cmd["id"][:8])
            return
        need = cmd.get("requires_revision")
        if need is not None and (self.revision or 0) < need:
            self.log("app: command %s waits for settings revision %d" % (cmd["id"][:8], need))
            return  # never play a scene with settings older than the ones it was sent with
        if self.world_on:
            self.last_command = cmd["id"]
            if cmd["type"] == "backdrop" and self.game is not None and cmd["reaction"] in ("green", "food"):
                self.log("app: gradient ignored during a match")
                return
            if cmd["type"] == "backdrop" and self.runner is not None:
                r = cmd["reaction"]
                if r == "unlock":
                    self.runner.unlock()
                elif r == "stop":
                    self.runner.stop_backdrop()
                elif self.runner.play_backdrop(r, cmd["cycles"] * 60000):
                    self.log("app: backdrop %s for %d min [%s]" % (r, cmd["cycles"], cmd["id"][:8]))
            elif cmd["type"] == "idle" and self.runner is not None:
                self.runner.stop_backdrop()  # "return to idle" also ends a gradient that was started by hand
            else:
                self.log("app: ignoring reaction command %s: the Mallow world runs itself" % cmd["id"][:8])
            if self.net is not None:
                self.net.request_heartbeat()
            return
        if cmd["type"] == "backdrop":
            self.log("app: ignoring backdrop command: the Mallow world is off")
            return
        if self.rend.blackout:
            self.log("app: ignoring command during blackout")
            return
        if cmd["type"] == "idle":
            self.player.stop()
        else:
            r = cmd["reaction"]
            if r not in self.enabled:
                self.log("app: ignoring disabled reaction %s" % r)
                return
            if not self.player.play(r, int(cmd["speed"] * 1000 + 0.5), cmd["cycles"], cmd["hold"]):
                self.log("app: cannot play %s" % r)
                return
        self.last_command = cmd["id"]
        self.next_rotate = None
        if self.net is not None:
            self.net.request_heartbeat()
        self.log("app: %s %s [%s]" % (cmd["type"], cmd["reaction"], cmd["id"][:8]))

    # ---- the live channel ----
    def on_live(self, topic, message):
        """A message from a phone: tennis arrows or the connection test move. Anything else is ignored."""
        if topic == self.live_prefix + "/phone/game":
            self._on_game_input(message)
            return
        if topic != self.live_prefix + "/phone/test" or not self.world_on or self.runner is None or len(message) > 200:
            return
        try:
            m = json.loads(message)
            move = TEST_MOVES[m["d"]]
            who, n = m["c"], m["n"]
            if not isinstance(who, str) or not (1 <= len(who) <= 40) or not isinstance(n, int):
                return
        except Exception:
            return
        d = self.dot
        d[0] = max(0, min(62, d[0] + move[0]))
        d[1] = max(0, min(20, d[1] + move[1]))  # the strip above the message zone
        if m["d"] == "tap":
            d[2] = not d[2]
        x, y = d[0], d[1]
        self.runner.overlay = [([(x, y), (x + 1, y), (x, y + 1), (x + 1, y + 1)], "#FF6FA5" if d[2] else "#FFFFFF", 1)]
        self.runner.mark_dirty()
        self.dot_until = self.clock.add(self.clock.ms(), TEST_DOT_MS)
        if len(self.acks) < 8:
            self.acks.append('{"c":%s,"n":%d,"x":%d,"y":%d}' % (json.dumps(who), n, x, y))

    def _live_step(self, drew):
        if self.acks and (drew or self.rend.blackout):
            for a in self.acks:
                self.live.publish(self.live_prefix + "/board/test", a)
            self.acks = []
        if self.net is None or self.net.wifi.connected:
            self.live.step()
        if self.dot_until is not None and self.clock.diff(self.clock.ms(), self.dot_until) >= 0:
            self.dot_until = None
            if self.runner is not None:
                self.runner.overlay = []
                self.runner.mark_dirty()

    # ---- ambient rotation ----
    def _rotate(self):
        amb = self.ambient
        p = self.player
        if amb.get("mode") != "rotation" or not amb["rotation"] or self.rend.blackout or p.fault is not None or p.cur != "idle":
            self.next_rotate = None
            return
        now = self.clock.ms()
        if self.next_rotate is None:
            self.next_rotate = self.clock.add(now, amb["interval_s"] * 1000)
            return
        if self.clock.diff(now, self.next_rotate) < 0:
            return
        self.next_rotate = self.clock.add(now, amb["interval_s"] * 1000)
        rot = amb["rotation"]
        for _ in range(len(rot)):
            r = rot[self.rot_idx % len(rot)]
            self.rot_idx += 1
            if r in self.enabled and r != "idle" and p.play(r, 1000, 1, False):
                self.log("app: ambient %s" % r)
                return

    # ---- heartbeat ----
    def state(self):
        if self.player.fault is not None:
            return "fallback"
        if self.rend.blackout:
            return "blackout"
        if self.world_on:
            return "idle"
        return "idle" if self.player.cur in (None, "idle") else "playing"

    def world_state(self):
        if self.game is not None or self.vote_held:
            return None  # a game or a vote is on the panels, not the world
        return self._world_state()

    def _world_state(self):
        """A compact picture of the world for the control room: [id, x, y, face, state, clip, frame, ms in frame] per
        Mallow, the world's own clock (which also fixes where the rain falls) and which backdrop is showing."""
        if not self.world_on or self.runner is None or self.runner.world is None:
            return None
        w = self.runner.world
        return {
            "t": w.t,
            "r": bool(w.raining),
            "bd": self.runner.bg_kind if self.runner.bg_level > 0 else None,
            "a": [[a.id, a.x, a.y, a.face, a.st, a.clip, a.fi, a.ft] for a in w.agents],
        }

    def heartbeat(self):
        hb = {
            "fw_version": FW_VERSION,
            "asset_version": (self.player.asset_version or "unknown")[:32],
            "config_revision": self.revision or 0,
            "last_command_id": self.last_command,
            "reaction": self.player.cur if self.player.fault is None else None,
            "state": self.state(),
            "blackout": bool(self.rend.blackout),
            "brightness_permille": self.rend.permille,
            "effective_cap_permille": power.HARD_MAX_PERMILLE,
            "uptime_s": self.clock.diff(self.clock.ms(), self.booted_at) // 1000,
        }
        hb["mode"] = "world" if self.world_on else "classic"
        hb["games"] = self.world_on  # this firmware can run tennis, on the square world only
        hb["game"] = self._game_report()
        if self.world_on and self.runner is not None:
            sm = self.runner.summary()
            hb["mallows"] = sm["mallows"]
            hb["time_synced"] = self.timekeeper.base is not None
            hb["takeover"] = self.runner.takeover[0] if self.runner.takeover else None
            hb["backgrounds"] = sm["backgrounds"]
            hb["backdrop"] = sm["backdrop"]
        if gc is not None and hasattr(gc, "mem_free"):
            hb["free_ram"] = gc.mem_free()
        if self.wifi_rssi is not None:
            hb["rssi"] = self.wifi_rssi
        return hb

    # ---- main loop step ----
    def _layout_tick(self, drew):
        now = self.clock.ms()
        if self.player.cur != self.last_cur:  # a new reaction may have different shared effects
            self.last_cur = self.player.cur
            if self.rend.text_pts:
                self._retarget()
        oa, ob, ex, vis = self.layout.step(now)
        rend = self.rend
        if (oa, ob, ex) != (rend.off_a, rend.off_b, rend.extra_s) or vis != rend.text_on:
            rend.set_offsets(oa, ob, ex)
            rend.set_text_visible(vis)
            self.layout_dirty = True
        if drew:
            self.last_draw = now
            self.layout_dirty = False
        elif self.layout_dirty and (self.last_draw is None or self.clock.diff(now, self.last_draw) >= habitat.REDRAW_MS or not self.layout.moving):
            # redraw the retained frame at the new positions; the animation's own timing is untouched
            if self.player.redraw():
                self.redraws += 1
                self.last_draw = now
            self.layout_dirty = False

    def tick(self):
        drew = False
        if self.world_on and self.runner is not None:
            if self.game is not None:
                drew = self._game_tick()
            elif self.vote is not None:
                drew = self._vote_tick()
            else:
                drew = self.runner.tick()
        else:
            self._layout_tick(self.player.tick())
        if self.live is not None:
            self._live_step(drew)
        if self.net is not None:
            self.net.step()
            now = self.clock.ms()
            if self.rssi_at is None or self.clock.diff(now, self.rssi_at) >= 10000:
                self.rssi_at = now
                self.wifi_rssi = self.net.wifi.rssi() if self.net.wifi.connected else None
        self.store.flush()
        if not self.world_on:
            self._rotate()
        self._housekeeping(self.clock.ms())


def build(i75, gfx, secrets, lay=("single", (True, True, False)), assets_dir="/assets", log=print):
    """Create the real objects for the board. The display must already be open (once per boot)."""
    import network
    import urandom

    import mqtt
    import network_client as nc
    import player as player_mod
    import renderer as renderer_mod

    clock = player_mod.Clock()
    rend = renderer_mod.Renderer(i75, gfx, lay[0], power.DEFAULT_PERMILLE, topology=lay[1])
    pl = player_mod.Player(rend, assets_dir, clock=clock, log=log)
    pl.load(verify_crc=True)
    store = config_store.ConfigStore(clock, log=log)
    app = App(pl, rend, store, clock, log)
    app.status_path = STATUS_FILE
    rand = lambda n: urandom.getrandbits(16) % n  # noqa: E731
    wlan = network.WLAN(network.STA_IF)
    wifi = nc.Wifi(wlan, secrets.WIFI_SSID, secrets.WIFI_PASSWORD, clock, log, rand)
    http = nc.Http(secrets.SERVER_HOST, getattr(secrets, "SERVER_PORT", 3000), secrets.DEVICE_TOKEN, clock)
    app.net = nc.NetClient(http, wifi, clock, app.on_config, app.heartbeat, log, rand)
    app.net.state_payload = app.world_state
    app.live_prefix = "mallow/%s" % getattr(secrets, "DEVICE_ID", "reception-1")
    app.live = mqtt.Mqtt(getattr(secrets, "MQTT_HOST", secrets.SERVER_HOST), getattr(secrets, "MQTT_PORT", 1883),
                         "board-" + getattr(secrets, "DEVICE_ID", "reception-1"), "board", secrets.DEVICE_TOKEN, clock,
                         app.on_live, (app.live_prefix + "/phone/#",), (app.live_prefix + "/board/online", "0"), log=log)
    return app


def run(app, abort, sleep_ms, log=print):
    """Run until abort() is true. Blank the panel on the way out."""
    app.boot()
    try:
        while not abort():
            app.tick()
            sleep_ms(2)
    finally:
        app.player.close()
        try:
            app.rend.blank()
        except Exception:
            pass
