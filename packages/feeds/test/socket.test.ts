import { beforeEach, describe, expect, it } from "vitest";
import { ManagedSocket, type SocketState } from "../src/index.js";
import { FakeSocket, FakeTimers } from "./helpers.js";

describe("ManagedSocket", () => {
  beforeEach(() => FakeSocket.reset());

  it("subscribes on open, counts traffic, pings and reconnects with backoff", () => {
    const timers = new FakeTimers();
    const got: string[] = [];
    const states: SocketState[] = [];
    let opens = 0;
    const s = new ManagedSocket({
      url: "wss://x",
      WebSocket: FakeSocket,
      timers,
      random: () => 0,
      ping: "ping",
      pingIntervalMs: 1000,
      onOpen: (send, re) => {
        opens++;
        send(re ? "resub" : "sub");
      },
      onMessage: (d) => got.push(d),
      onState: (st) => states.push(st),
    });
    s.start();
    s.start(); // idempotent
    const a = FakeSocket.last();
    a.open();
    expect(a.sent).toEqual(["sub"]);
    a.msg("hello");
    expect(got).toEqual(["hello"]);
    expect(s.messages).toBe(1);
    expect(s.bytes).toBe(5);
    timers.advance(1000);
    expect(a.sent).toContain("ping");
    a.drop();
    expect(s.state).toBe("reconnecting");
    // backoff with jitter 0.5 and random 0: first delay = 250 ms
    timers.advance(249);
    expect(FakeSocket.all.length).toBe(1);
    timers.advance(1);
    const b = FakeSocket.last();
    expect(b).not.toBe(a);
    b.open();
    expect(b.sent).toEqual(["resub"]);
    expect(opens).toBe(2);
    expect(s.reconnects).toBe(1);
    expect(states).toContain("connecting");
    expect(states).toContain("open");
    s.stop();
    expect(s.state).toBe("closed");
    expect(b.closed?.code).toBe(1000);
  });

  it("treats a silent socket as dead and reconnects", () => {
    const timers = new FakeTimers();
    const s = new ManagedSocket({
      url: "wss://x",
      WebSocket: FakeSocket,
      timers,
      random: () => 0,
      staleMs: 5000,
      onMessage: () => {},
    });
    s.start();
    FakeSocket.last().open();
    timers.advance(5000);
    expect(FakeSocket.last().closed?.reason).toBe("stale");
    timers.advance(300);
    expect(FakeSocket.all.length).toBe(2);
    s.stop();
  });

  it("retries when the constructor throws, and send is a no-op while closed", () => {
    const timers = new FakeTimers();
    let n = 0;
    class Throws extends FakeSocket {
      constructor(url: string) {
        super(url);
        if (n++ === 0) throw new Error("blocked");
      }
    }
    const s = new ManagedSocket({ url: "wss://x", WebSocket: Throws, timers, random: () => 0, onMessage: () => {} });
    s.send("nothing");
    s.start();
    expect(s.state).toBe("reconnecting");
    timers.advance(300);
    expect(n).toBe(2);
    s.restart("x");
    s.stop();
    s.restart("after stop");
  });

  it("refuses to start without any WebSocket implementation", () => {
    const g = globalThis as { WebSocket?: unknown };
    const saved = g.WebSocket;
    g.WebSocket = undefined;
    try {
      expect(() => new ManagedSocket({ url: "wss://x", onMessage: () => {} })).toThrow(/WebSocket/);
    } finally {
      g.WebSocket = saved;
    }
  });
});
