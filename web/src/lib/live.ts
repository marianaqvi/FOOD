// The phone's end of the live channel: MQTT over a WebSocket, to the relay the server names (/api/live). Reconnects
// by itself (a locked screen or a dropped Wi-Fi drops the socket), with a short, growing pause.
import { CONNACK, CONNECT, PINGRESP, PUBLISH, Parser, connectPacket, packet, publishPacket, readPublish, subscribePacket, topicMatches } from "./mqtt-codec";

export interface LiveInfo {
  url: string;
  username: string;
  password: string;
  prefix: string;
}
export type LiveState = "connecting" | "online" | "offline";

export class Live {
  private ws: WebSocket | null = null;
  private parser = new Parser();
  private subs: { filter: string; fn: (msg: string, topic: string) => void }[] = [];
  private closed = false;
  private retry = 500;
  private ping: ReturnType<typeof setInterval> | null = null;
  private lastSeen = 0;
  state: LiveState = "connecting";
  onState: (s: LiveState) => void = () => {};
  private info: LiveInfo;
  private clientId: string;

  constructor(info: LiveInfo, clientId: string) {
    this.info = info;
    this.clientId = clientId;
    this.open();
  }
  topic(suffix: string) {
    return `${this.info.prefix}/${suffix}`;
  }
  private set(s: LiveState) {
    if (s !== this.state) {
      this.state = s;
      this.onState(s);
    }
  }
  private open() {
    if (this.closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.info.url, "mqtt");
    } catch {
      return this.drop();
    }
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    this.parser = new Parser();
    ws.onopen = () => ws.send(connectPacket(this.clientId, this.info.username, this.info.password, 20));
    ws.onmessage = (e) => {
      this.lastSeen = Date.now();
      let packets;
      try {
        packets = this.parser.push(new Uint8Array(e.data as ArrayBuffer));
      } catch {
        return ws.close();
      }
      for (const p of packets) {
        if (p.type === CONNACK) {
          if (p.body[1] !== 0) return ws.close();
          this.retry = 500;
          if (this.subs.length) ws.send(subscribePacket(1, this.subs.map((s) => s.filter)));
          this.set("online");
          this.ping = setInterval(() => {
            if (Date.now() - this.lastSeen > 25_000) return ws.close();
            ws.send(packet(12, 0, []));
          }, 8_000);
        } else if (p.type === PUBLISH) {
          const m = readPublish(p);
          for (const s of this.subs) if (topicMatches(s.filter, m.topic)) s.fn(m.message, m.topic);
        } else if (p.type === PINGRESP || p.type === CONNECT) continue;
      }
    };
    ws.onclose = () => this.drop();
    ws.onerror = () => ws.close();
  }
  private drop() {
    if (this.ping) clearInterval(this.ping);
    this.ping = null;
    this.ws = null;
    this.set("offline");
    if (this.closed) return;
    setTimeout(() => this.open(), this.retry);
    this.retry = Math.min(this.retry * 2, 5000);
  }
  subscribe(suffix: string, fn: (msg: string, topic: string) => void) {
    const filter = this.topic(suffix);
    this.subs.push({ filter, fn });
    if (this.state === "online") this.ws?.send(subscribePacket(2, [filter]));
  }
  publish(suffix: string, message: string, retain = false): boolean {
    if (this.state !== "online" || !this.ws) return false;
    this.ws.send(publishPacket(this.topic(suffix), message, retain));
    return true;
  }
  close() {
    this.closed = true;
    this.ws?.close();
    if (this.ping) clearInterval(this.ping);
  }
}
