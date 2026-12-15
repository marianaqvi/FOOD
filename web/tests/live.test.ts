import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startRelay } from "../scripts/relay";
import { Live } from "../src/lib/live";
import { Parser, publishPacket, readPublish, topicMatches } from "../src/lib/mqtt-codec";

const until = async (fn: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("codec", () => {
  it("survives packets split and joined any way, and matches topic filters", () => {
    const a = publishPacket("a/b", "x".repeat(300), true);
    const two = new Uint8Array([...a, ...publishPacket("c", "y")]);
    const p = new Parser();
    const got = [...p.push(two.slice(0, 1)), ...p.push(two.slice(1, 7)), ...p.push(two.slice(7))].map(readPublish);
    expect(got).toEqual([{ topic: "a/b", message: "x".repeat(300), retain: true }, { topic: "c", message: "y", retain: false }]);
    expect(() => new Parser(100).push(a)).toThrow();
    expect([topicMatches("m/#", "m/a/b"), topicMatches("m/+/x", "m/a/x"), topicMatches("m/a", "m/a/b")]).toEqual([true, true, false]);
  });
});

describe("relay", () => {
  let relay: ReturnType<typeof startRelay>;
  const made: Live[] = [];
  const client = (id: string, password = "key") => {
    const l = new Live({ url: `ws://127.0.0.1:${relay.ports().ws}`, username: "phone", password, prefix: "mallow/r" }, id);
    made.push(l);
    return l;
  };
  beforeAll(async () => {
    relay = startRelay({ tcpPort: 0, wsPort: 0, host: "127.0.0.1", passwords: ["key", "board-key"] });
    await relay.ready;
  });
  afterAll(() => {
    made.forEach((l) => l.close());
    relay.close();
  });

  it("carries a message from one client to another quickly, keeps retained ones, and refuses a wrong password", async () => {
    const a = client("board", "board-key"); // only the display may speak as the display
    const b = client("phone-b");
    const got: string[] = [];
    b.subscribe("board/test", (m) => got.push(m));
    await until(() => a.state === "online" && b.state === "online");
    await new Promise((r) => setTimeout(r, 50));
    const t0 = Date.now();
    a.publish("board/test", "hello");
    await until(() => got.length === 1);
    expect(Date.now() - t0).toBeLessThan(150);
    a.publish("board/online", "1", true);
    await new Promise((r) => setTimeout(r, 50));
    const c = client("phone-c");
    const late: string[] = [];
    c.subscribe("board/online", (m) => late.push(m));
    await until(() => late.length === 1);
    expect(late).toEqual(["1"]);
    const bad = client("phone-x", "nope");
    await new Promise((r) => setTimeout(r, 200));
    expect(bad.state).not.toBe("online");
  });

  it("keeps phones to their own lane: no pretending to be the display, no listening to other phones' arrows", async () => {
    const phone = client("phone-d");
    const other = client("phone-e");
    const board = client("board-2", "board-key");
    const atPhone: string[] = [];
    const atBoard: string[] = [];
    other.subscribe("board/game", (m) => atPhone.push(m));
    other.subscribe("phone/game", (m) => atPhone.push(m));
    board.subscribe("phone/game", (m) => atBoard.push(m));
    await until(() => [phone, other, board].every((c) => c.state === "online"));
    await new Promise((r) => setTimeout(r, 50));
    phone.publish("board/game", "fake court");
    phone.publish("phone/game", "my arrows");
    await until(() => atBoard.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(atBoard).toEqual(["my arrows"]);
    expect(atPhone).toEqual([]);
  });
});
