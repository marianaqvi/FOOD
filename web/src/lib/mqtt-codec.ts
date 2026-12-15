// The small part of MQTT 3.1.1 this project uses (QoS 0 only). Pure functions, shared by the browser client and the
// local relay (scripts/relay.ts). firmware/mqtt.py speaks the same subset. Any standard broker accepts it.
export const CONNECT = 1, CONNACK = 2, PUBLISH = 3, SUBSCRIBE = 8, SUBACK = 9, PINGREQ = 12, PINGRESP = 13, DISCONNECT = 14;

const enc = new TextEncoder();
const dec = new TextDecoder();
function str(s: string): number[] {
  const b = enc.encode(s);
  return [b.length >> 8, b.length & 255, ...b];
}
export function packet(type: number, flags: number, body: number[] | Uint8Array): Uint8Array {
  let n = body.length;
  const len: number[] = [];
  do {
    let d = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) d |= 128;
    len.push(d);
  } while (n > 0);
  const out = new Uint8Array(1 + len.length + body.length);
  out[0] = (type << 4) | flags;
  out.set(len, 1);
  out.set(body, 1 + len.length);
  return out;
}
export interface Will {
  topic: string;
  message: string;
  retain: boolean;
}
export function connectPacket(clientId: string, username: string, password: string, keepalive = 30, will?: Will): Uint8Array {
  const flags = 0x02 | (username ? 0x80 : 0) | (password ? 0x40 : 0) | (will ? 0x04 | (will.retain ? 0x20 : 0) : 0);
  return packet(CONNECT, 0, [...str("MQTT"), 4, flags, keepalive >> 8, keepalive & 255, ...str(clientId), ...(will ? [...str(will.topic), ...str(will.message)] : []), ...(username ? str(username) : []), ...(password ? str(password) : [])]);
}
export const publishPacket = (topic: string, message: string, retain = false) => packet(PUBLISH, retain ? 1 : 0, [...str(topic), ...enc.encode(message)]);
export const subscribePacket = (id: number, topics: string[]) => packet(SUBSCRIBE, 2, [id >> 8, id & 255, ...topics.flatMap((t) => [...str(t), 0])]);

export interface Packet {
  type: number;
  flags: number;
  body: Uint8Array;
}
/** Feed bytes in, get whole packets out. Throws on anything larger than `max` (a broken or hostile peer). */
export class Parser {
  private buf = new Uint8Array(0);
  private max: number;
  constructor(max = 8192) {
    this.max = max;
  }
  push(data: Uint8Array): Packet[] {
    const all = new Uint8Array(this.buf.length + data.length);
    all.set(this.buf);
    all.set(data, this.buf.length);
    this.buf = all;
    const out: Packet[] = [];
    for (;;) {
      if (this.buf.length < 2) break;
      let len = 0, mul = 1, i = 1;
      for (;;) {
        if (i >= this.buf.length) return out;
        const d = this.buf[i++];
        len += (d & 127) * mul;
        mul *= 128;
        if (!(d & 128)) break;
        if (i > 4) throw new Error("bad length");
      }
      if (len > this.max) throw new Error("packet too large");
      if (this.buf.length < i + len) break;
      out.push({ type: this.buf[0] >> 4, flags: this.buf[0] & 15, body: this.buf.slice(i, i + len) });
      this.buf = this.buf.slice(i + len);
    }
    return out;
  }
}
export function readString(b: Uint8Array, at: number): [string, number] {
  const n = (b[at] << 8) | b[at + 1];
  if (at + 2 + n > b.length) throw new Error("short string");
  return [dec.decode(b.slice(at + 2, at + 2 + n)), at + 2 + n];
}
export function readPublish(p: Packet): { topic: string; message: string; retain: boolean } {
  const [topic, at] = readString(p.body, 0);
  const skip = (p.flags >> 1) & 3 ? 2 : 0;
  return { topic, message: dec.decode(p.body.slice(at + skip)), retain: !!(p.flags & 1) };
}
export function topicMatches(filter: string, topic: string): boolean {
  const f = filter.split("/");
  const t = topic.split("/");
  for (let i = 0; i < f.length; i++) {
    if (f[i] === "#") return true;
    if (i >= t.length || (f[i] !== "+" && f[i] !== t[i])) return false;
  }
  return f.length === t.length;
}
