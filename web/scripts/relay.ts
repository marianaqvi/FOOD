// A tiny MQTT relay for the office LAN and for development: plain TCP for the board (port 1883) and WebSocket for
// phones (port 9001). Run with `npm run relay`. Hosted deployments use a hosted MQTT broker instead (docs/phones.md);
// nothing else changes. QoS 0, retained messages, last will. Every client must give the relay key (phones, from
// /api/live) or the device token (the board) as its password.
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as httpServer } from "node:http";
import { createServer as tcpServer } from "node:net";
import type { Duplex } from "node:stream";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { CONNACK, CONNECT, DISCONNECT, PINGREQ, PINGRESP, PUBLISH, SUBACK, SUBSCRIBE, Parser, packet, publishPacket, readPublish, readString, topicMatches } from "../src/lib/mqtt-codec.ts";

export interface RelayOptions {
  tcpPort: number;
  wsPort: number;
  host?: string;
  passwords: string[];
}
interface Client {
  id: string;
  subs: string[];
  send: (b: Uint8Array) => void;
  kill: () => void;
  will?: { topic: string; message: string; retain: boolean };
  authed: boolean;
  role: "phone" | "board"; // phones may only send under .../phone/ and listen under .../board/
  keepalive: number;
  seen: number;
}
const MAX_CLIENTS = 64;
/** Whose side of the conversation a topic belongs to: the first "phone" or "board" level in it. */
const lane = (topic: string) => topic.split("/").find((p) => p === "phone" || p === "board");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function startRelay(opts: RelayOptions) {
  const clients = new Set<Client>();
  const retained = new Map<string, string>();

  function publish(topic: string, message: string, retain: boolean) {
    if (retain) {
      if (message) retained.set(topic, message);
      else retained.delete(topic);
    }
    const out = publishPacket(topic, message);
    for (const c of clients) if (c.authed && c.subs.some((f) => topicMatches(f, topic))) c.send(out);
  }
  function gone(c: Client, clean: boolean) {
    if (!clients.delete(c)) return;
    if (!clean && c.authed && c.will) publish(c.will.topic, c.will.message, c.will.retain);
    c.kill();
  }
  function handle(c: Client, type: number, flags: number, body: Uint8Array) {
    c.seen = Date.now();
    if (type === CONNECT) {
      let [, at] = readString(body, 0);
      const f = body[at + 1];
      c.keepalive = (body[at + 2] << 8) | body[at + 3];
      at += 4;
      [c.id, at] = readString(body, at);
      if (f & 0x04) {
        const [topic, a] = readString(body, at);
        const [message, b] = readString(body, a);
        c.will = { topic, message, retain: !!(f & 0x20) };
        at = b;
      }
      if (f & 0x80) [, at] = readString(body, at);
      const password = f & 0x40 ? readString(body, at)[0] : "";
      const which = opts.passwords.findIndex((p) => p && same(p, password)); // the first password is the phones'
      if (which < 0) {
        c.send(packet(CONNACK, 0, [0, 5]));
        return gone(c, true);
      }
      for (const other of clients) if (other !== c && other.authed && other.id === c.id) gone(other, false);
      c.authed = true;
      c.role = which === 0 ? "phone" : "board";
      if (c.role === "phone") c.will = undefined;
      c.send(packet(CONNACK, 0, [0, 0]));
      return;
    }
    if (!c.authed) return gone(c, true);
    if (type === PUBLISH) {
      const m = readPublish({ type, flags, body });
      if (c.role === "phone" && lane(m.topic) !== "phone") return; // a phone cannot pretend to be the display
      publish(m.topic, m.message, c.role === "board" && m.retain);
    } else if (type === SUBSCRIBE) {
      let at = 2;
      const codes: number[] = [];
      const added: string[] = [];
      while (at < body.length && c.subs.length < 16) {
        const [f, a] = readString(body, at);
        at = a + 1;
        if (c.role === "phone" && lane(f) !== "board") {
          codes.push(0x80); // a phone cannot listen in on other phones' arrows
          continue;
        }
        c.subs.push(f);
        added.push(f);
        codes.push(0);
      }
      c.send(packet(SUBACK, 0, [body[0], body[1], ...codes]));
      for (const [topic, message] of retained) if (added.some((f) => topicMatches(f, topic))) c.send(publishPacket(topic, message, true));
    } else if (type === PINGREQ) c.send(packet(PINGRESP, 0, []));
    else if (type === DISCONNECT) gone(c, true);
  }
  function attach(send: (b: Uint8Array) => void, kill: () => void) {
    const c: Client = { id: "", subs: [], send, kill, authed: false, role: "phone", keepalive: 10, seen: Date.now() };
    if (clients.size >= MAX_CLIENTS) {
      kill();
      return null;
    }
    clients.add(c);
    const parser = new Parser();
    return {
      data(d: Uint8Array) {
        try {
          for (const p of parser.push(d)) handle(c, p.type, p.flags, p.body);
        } catch {
          gone(c, false);
        }
      },
      closed: () => gone(c, false),
    };
  }

  const tcp = tcpServer((sock) => {
    sock.setNoDelay(true);
    const s = attach((b) => sock.writable && sock.write(b), () => sock.destroy());
    if (!s) return;
    sock.on("data", (d) => s.data(d));
    sock.on("close", s.closed);
    sock.on("error", () => sock.destroy());
  });

  const web = httpServer((_req, res) => {
    res.writeHead(426).end("websocket only");
  });
  web.on("upgrade", (req, sock: Duplex) => {
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") return sock.destroy();
    const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    const proto = String(req.headers["sec-websocket-protocol"] ?? "").includes("mqtt") ? "Sec-WebSocket-Protocol: mqtt\r\n" : "";
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${proto}\r\n`);
    (sock as unknown as { setNoDelay?: (v: boolean) => void }).setNoDelay?.(true);
    const frame = (op: number, d: Uint8Array) => {
      const head = d.length < 126 ? [0x80 | op, d.length] : [0x80 | op, 126, d.length >> 8, d.length & 255];
      if (sock.writable) sock.write(Buffer.concat([Buffer.from(head), d]));
    };
    const s = attach((b) => frame(2, b), () => sock.destroy());
    if (!s) return;
    let buf = Buffer.alloc(0);
    sock.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        let len = buf[1] & 127;
        let at = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          at = 4;
        } else if (len === 127) return void sock.destroy();
        if (!(buf[1] & 128) || len > 8192) return void sock.destroy(); // clients must mask
        if (buf.length < at + 4 + len) return;
        const mask = buf.subarray(at, at + 4);
        const payload = Buffer.from(buf.subarray(at + 4, at + 4 + len));
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        const op = buf[0] & 15;
        buf = buf.subarray(at + 4 + len);
        if (op === 8) return void sock.destroy();
        if (op === 9) frame(10, payload);
        else if (op <= 2) s.data(payload);
      }
    });
    sock.on("close", s.closed);
    sock.on("error", () => sock.destroy());
  });

  const sweep = setInterval(() => {
    for (const c of clients) if (Date.now() - c.seen > Math.max(c.keepalive, 10) * 1500) gone(c, false);
  }, 2000);
  sweep.unref();

  const ready = Promise.all([new Promise<void>((r) => tcp.listen(opts.tcpPort, opts.host, r)), new Promise<void>((r) => web.listen(opts.wsPort, opts.host, r))]);
  return {
    ready,
    ports: () => ({ tcp: (tcp.address() as { port: number }).port, ws: (web.address() as { port: number }).port }),
    close() {
      clearInterval(sweep);
      for (const c of [...clients]) gone(c, true);
      tcp.close();
      web.close();
    },
  };
}

if (process.argv[1]?.endsWith("relay.ts")) {
  const dataDir = process.env.DATA_DIR || join(process.cwd(), ".data");
  mkdirSync(dataDir, { recursive: true });
  const secret = (name: string, bytes: number) => {
    const f = join(dataDir, name);
    if (!existsSync(f)) writeFileSync(f, randomBytes(bytes).toString("hex"), { mode: 0o600 });
    return readFileSync(f, "utf8").trim();
  };
  const relay = startRelay({
    tcpPort: Number(process.env.RELAY_TCP_PORT || 1883),
    wsPort: Number(process.env.RELAY_WS_PORT || 9001),
    host: process.env.RELAY_HOST,
    passwords: [process.env.LIVE_PASSWORD || secret("relay-key", 18), process.env.DEVICE_TOKEN || secret("dev-device-token", 24)],
  });
  void relay.ready.then(() => console.log(`[relay] board: tcp ${relay.ports().tcp}   phones: ws ${relay.ports().ws}`));
}
