import { beforeEach, describe, expect, it } from "vitest";
import {
  BinanceAdapter,
  instrument,
  parseBinanceAggTrade,
  parseBinanceDepth,
  parseBinanceForceOrder,
  parseBinanceMarkPrice,
  type FeedEvent,
} from "../src/index.js";
import depth from "./fixtures/binance-depth.json";
import market from "./fixtures/binance-market.json";
import snapshot from "./fixtures/binance-snapshot.json";
import { FakeSocket, FakeTimers, flush } from "./helpers.js";

type Frame = { stream: string; data: Record<string, unknown> };
const D = depth as Frame[];
const M = market as Frame[];

describe("Binance parsers on recorded frames", () => {
  it("parses diff depth with chained update ids", () => {
    const a = parseBinanceDepth(D[0]!.data);
    const b = parseBinanceDepth(D[1]!.data);
    expect(b.pu).toBe(a.u);
    expect(a.bids.every(([p, q]) => p > 0 && q >= 0)).toBe(true);
  });

  it("parses aggTrade aggressor side from the maker flag", () => {
    const f = M.find((m) => m.stream.endsWith("aggTrade"))!;
    const t = parseBinanceAggTrade(f.data);
    expect(t.side).toBe(f.data.m ? "sell" : "buy");
    expect(t.price).toBeGreaterThan(1000);
    expect(t.symbol).toBe("BTCUSDT");
  });

  it("parses mark price and funding", () => {
    const f = M.find((m) => m.stream.includes("markPrice"))!;
    const k = parseBinanceMarkPrice(f.data);
    expect(k.mark).toBeGreaterThan(1000);
    expect(k.fundingIntervalHours).toBe(8);
    expect(Math.abs(k.funding!)).toBeLessThan(0.01);
  });

  it("parses a liquidation order: SELL closes a long", () => {
    const f = M.find((m) => m.stream.includes("forceOrder"));
    const sample = f?.data ?? {
      e: "forceOrder",
      o: { s: "BTCUSDT", S: "SELL", q: "0.5", p: "40000", ap: "40010", z: "0.5", T: 1 },
    };
    const l = parseBinanceForceOrder(sample);
    expect(["long", "short"]).toContain(l.liquidated);
    expect(l.qty).toBeGreaterThan(0);
    const synthetic = parseBinanceForceOrder({
      e: "forceOrder",
      o: { s: "BTCUSDT", S: "BUY", q: "2", p: "40000", ap: "0", z: "0", T: 5 },
    });
    expect(synthetic).toMatchObject({ liquidated: "short", price: 40000, qty: 2 });
  });

  it("rejects malformed numbers instead of turning them into zero", () => {
    expect(() => parseBinanceDepth({ U: "x", u: 1, pu: 0, T: 1, b: [], a: [] })).toThrow(/bad U/);
  });
});

describe("BinanceAdapter", () => {
  beforeEach(() => FakeSocket.reset());

  function setup(snap: unknown = snapshot, ok = true) {
    const timers = new FakeTimers();
    const events: FeedEvent[] = [];
    const fetches: string[] = [];
    const a = new BinanceAdapter({
      WebSocket: FakeSocket,
      timers,
      random: () => 0,
      snapshotDelayMs: 100,
      fetch: async (url) => {
        fetches.push(url);
        return { ok, status: ok ? 200 : 451, json: async () => snap };
      },
    });
    a.on((e) => events.push(e));
    a.start(instrument("BTC"));
    return {
      a,
      timers,
      events,
      fetches,
      depthSock: FakeSocket.last("/public/"),
      marketSock: FakeSocket.last("/market/"),
    };
  }

  it("buffers diffs, merges the REST snapshot and goes live with a valid book", async () => {
    const { a, timers, events, fetches, depthSock } = setup();
    expect(depthSock.url).toContain("btcusdt@depth@100ms");
    depthSock.open();
    for (const f of D.slice(0, 15)) depthSock.msg(f);
    timers.advance(100);
    await flush();
    expect(fetches[0]).toContain("/fapi/v1/depth?symbol=BTCUSDT&limit=1000");
    for (const f of D.slice(15)) depthSock.msg(f);
    expect(a.book.isValid()).toBe(true);
    const snapEv = events.find((e) => e.type === "book" && e.kind === "snapshot");
    expect(snapEv).toBeTruthy();
    expect(events.filter((e) => e.type === "book" && e.kind === "delta").length).toBe(D.length - 15);
    expect(events.some((e) => e.type === "status" && e.state === "live")).toBe(true);
    expect(a.stats().messages).toBe(D.length);
    a.stop();
  });

  it("detects a missing diff, reports a gap and refetches the snapshot", async () => {
    const { a, timers, events, fetches, depthSock } = setup();
    depthSock.open();
    depthSock.msg(D[0]);
    timers.advance(100);
    await flush();
    depthSock.msg(D[1]);
    depthSock.msg(D[3]); // D[2] lost
    expect(events.some((e) => e.type === "gap")).toBe(true);
    expect(a.stats().gaps).toBe(1);
    timers.advance(2000);
    await flush();
    expect(fetches.length).toBe(2);
    a.stop();
  });

  it("emits trades, liquidations and funding from the market socket", () => {
    const { a, events, marketSock } = setup();
    marketSock.open();
    for (const f of M) marketSock.msg(f);
    marketSock.msg({ stream: "x", data: { e: "unknown" } });
    marketSock.msg({ result: null, id: 1 });
    expect(events.filter((e) => e.type === "trade").length).toBe(M.filter((m) => m.stream.endsWith("aggTrade")).length);
    expect(events.some((e) => e.type === "ticker")).toBe(true);
    a.stop();
  });

  it("reports a blocked snapshot as down and retries", async () => {
    const { a, timers, events, fetches, depthSock } = setup(snapshot, false);
    depthSock.open();
    timers.advance(100);
    await flush();
    expect(events.some((e) => e.type === "status" && e.state === "down" && /451/.test(e.detail ?? ""))).toBe(true);
    timers.advance(2000);
    await flush();
    expect(fetches.length).toBe(2);
    a.stop();
    expect(events.at(-1)).toMatchObject({ type: "status", state: "stopped" });
  });
});
