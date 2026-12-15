# firmware/mqtt.py
# The board's end of the live channel: a small, non-blocking MQTT 3.1.1 client (QoS 0 only). MicroPython and CPython.
# step() does a bounded amount of work and never waits, so the animation keeps running; it connects, keeps the link
# alive and reconnects with a growing pause by itself. The same subset is spoken by web/src/lib/mqtt-codec.ts and the
# office relay (web/scripts/relay.ts); a hosted MQTT broker accepts it too (TLS is not handled here yet).
import select
import socket

import network_client as nc

IDLE, CONNECTING, WAIT_ACK, ONLINE = 0, 1, 2, 3
PING_MS = 10000
SILENT_MS = 25000
CONNECT_MS = 6000
MAX_IN = 2048
MAX_OUT = 2048


def _s(text):
    b = text.encode()
    return bytes((len(b) >> 8, len(b) & 255)) + b


def packet(kind, flags, body):
    n = len(body)
    head = bytearray(((kind << 4) | flags,))
    while True:
        d = n % 128
        n //= 128
        head.append(d | 128 if n else d)
        if not n:
            break
    return bytes(head) + body


def publish_packet(topic, message, retain=False):
    return packet(3, 1 if retain else 0, _s(topic) + message.encode())


class Mqtt:
    def __init__(self, host, port, client_id, user, password, clock, on_message, subscriptions, will=None,
                 sock_mod=socket, sel_mod=select, log=print):
        self.host, self.port, self.client_id, self.user, self.password = host, port, client_id, user, password
        self.clock, self.on_message, self.subscriptions, self.will = clock, on_message, subscriptions, will
        self.sock_mod, self.sel_mod, self.log = sock_mod, sel_mod, log
        self.state = IDLE
        self.sock = None
        self.poller = None
        self.addr = None
        self.inbuf = b""
        self.out = b""
        self.retry_at = None
        self.backoff = 1000
        self.started = 0
        self.heard = 0
        self.pinged = 0
        self.received = 0

    @property
    def online(self):
        return self.state == ONLINE

    def publish(self, topic, message, retain=False):
        """Queue a message. Returns False (and drops it) when offline or the queue is full: live data is never replayed."""
        if self.state != ONLINE:
            return False
        p = publish_packet(topic, message, retain)
        if len(self.out) + len(p) > MAX_OUT:
            return False
        self.out += p
        self._flush()
        return True

    def close(self):
        s = self.sock
        self.sock = self.poller = None
        self.state = IDLE
        self.inbuf = self.out = b""
        if s is not None:
            try:
                s.close()
            except Exception:
                pass

    def _drop(self, why):
        was = self.state == ONLINE
        self.close()
        now = self.clock.ms()
        self.retry_at = self.clock.add(now, self.backoff)
        if was:
            self.log("live: lost (%s)" % (why,))
        self.backoff = min(self.backoff * 2, 10000)

    def _open(self):
        try:
            if self.addr is None:
                info = self.sock_mod.getaddrinfo(self.host, self.port, 0, self.sock_mod.SOCK_STREAM)[0]
                self.family, self.addr = info[0], info[-1]
            s = self.sock_mod.socket(self.family, self.sock_mod.SOCK_STREAM)
            s.setblocking(False)
            self.sock = s
            self.poller = self.sel_mod.poll()
            self.poller.register(s, self.sel_mod.POLLOUT)
            try:
                s.connect(self.addr)
            except OSError as e:
                if nc._errno(e) not in nc.WOULD_BLOCK:
                    raise
        except Exception as e:
            self.addr = None
            self._drop("connect: %r" % (e,))
            return
        self.state = CONNECTING
        self.started = self.clock.ms()

    def _connect_packet(self):
        flags = 0x02 | 0x80 | 0x40
        body = b""
        if self.will:
            topic, message = self.will
            flags |= 0x04 | 0x20
            body = _s(topic) + _s(message)
        return packet(1, 0, _s("MQTT") + bytes((4, flags, 0, 20)) + _s(self.client_id) + body + _s(self.user) + _s(self.password))

    def _flush(self):
        while self.out and self.sock is not None:
            try:
                n = self.sock.send(self.out)
            except OSError as e:
                if nc._errno(e) not in nc.WOULD_BLOCK:
                    self._drop("send")
                return
            if not n:
                return
            self.out = self.out[n:]

    def _read(self):
        for _ in range(4):
            try:
                d = self.sock.recv(512)
            except OSError as e:
                if nc._errno(e) not in nc.WOULD_BLOCK:
                    self._drop("recv")
                return
            if d is None:
                return
            if not d:
                self._drop("closed by the relay")
                return
            self.inbuf += d
            self.heard = self.clock.ms()
            if len(self.inbuf) > MAX_IN:
                self._drop("too much data")
                return
            if len(d) < 512:
                return

    def _packets(self):
        while self.sock is not None and len(self.inbuf) >= 2:
            n = 0
            mul = 1
            i = 1
            while True:
                if i >= len(self.inbuf):
                    return
                d = self.inbuf[i]
                i += 1
                n += (d & 127) * mul
                mul *= 128
                if not d & 128:
                    break
                if i > 4:
                    self._drop("bad length")
                    return
            if n > MAX_IN - 5:
                self._drop("packet too large")
                return
            if len(self.inbuf) < i + n:
                return
            kind = self.inbuf[0] >> 4
            body = self.inbuf[i:i + n]
            self.inbuf = self.inbuf[i + n:]
            if kind == 2:  # CONNACK
                if len(body) < 2 or body[1] != 0:
                    self._drop("refused")
                    return
                self.state = ONLINE
                self.backoff = 1000
                self.pinged = self.clock.ms()
                topics = b"".join(_s(t) + b"\x00" for t in self.subscriptions)
                self.out += packet(8, 2, b"\x00\x01" + topics)
                if self.will:
                    self.out += publish_packet(self.will[0], "1", True)
                self.log("live: connected")
            elif kind == 3 and len(body) >= 2:  # PUBLISH
                k = (body[0] << 8) | body[1]
                try:
                    topic = body[2:2 + k].decode()
                    message = body[2 + k:].decode()
                except Exception:
                    continue
                self.received += 1
                self.on_message(topic, message)

    def step(self):
        now = self.clock.ms()
        if self.state == IDLE:
            if self.retry_at is None or self.clock.diff(now, self.retry_at) >= 0:
                self._open()
            return
        if self.state == CONNECTING:
            ev = self.poller.poll(0)
            if ev and ev[0][1] & self.sel_mod.POLLOUT and not ev[0][1] & (self.sel_mod.POLLERR | self.sel_mod.POLLHUP):
                self.out = self._connect_packet()
                self.state = WAIT_ACK
                self.heard = now
            elif ev or self.clock.diff(now, self.started) > CONNECT_MS:
                self.addr = None
                self._drop("no answer")
            return
        self._flush()
        if self.sock is None:
            return
        self._read()
        self._packets()
        if self.sock is None:
            return
        self._flush()
        if self.state == WAIT_ACK and self.clock.diff(now, self.started) > CONNECT_MS:
            self._drop("no reply")
        elif self.state == ONLINE:
            if self.clock.diff(now, self.heard) > SILENT_MS:
                self._drop("silent")
            elif self.clock.diff(now, self.pinged) >= PING_MS:
                self.pinged = now
                self.out += packet(12, 0, b"")
                self._flush()
