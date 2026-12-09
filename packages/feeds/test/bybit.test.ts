import { beforeEach, describe, expect, it } from "vitest";
import {
  BybitAdapter,
  instrument,
  mergeBybitTicker,
  parseBybitLiquidations,
  parseBybitTrades,
  type FeedEvent,
} from "../src/index.js";
import frames from "./fixtures/bybit.json";
import { FakeSocket, FakeTimers } from "./helpers.js";

type Frame = Record<string, unknown> & { topic?: string; data?: unknown };
const F = frames as Frame[];

describe("Bybit parsers", () => {
  it("parses public trades with the taker side", () => {
    const f = F.find((m) => m.topic?.startsWith("publicTrade"))!;
    const ts = parseBybitTrades(f);
    expect(ts.length).toBeGreaterThan(0);
    for (const t of ts) expect(["buy", "sell"]).toContain(t.side);
  });

  it("parses allLiquidation: S = Buy means a long was liquidated", () => {
    const m = {
      topic: "allLiquidation.BTCUSDT",
      ts: 10,
      data: [
        { T: 9, s: "BTCUSDT", S: "Buy", v: "0.25", p: "48000" },
        { T: 9, s: "BTCUSDT", S: "Sell", v: "1", p: "48100" },
      ],
    };
    expect(parseBybitLiquidations(m).map((l) => l.liquidated)).toEqual(["long", "short"]);
    const legacy = {
      topic: "liquidation.BTCUSDT",
      ts: 10,
      data: { updatedTime: 9, symbol: "BTCUSDT", side: "Sell", size: "2", price: "1" },
    };
    expect(parseBybitLiquidations(legacy)[0]).toMatchObject({ liquidated: "short", qty: 2 });
  });

  it("merges ticker deltas into the snapshot", () => {
    const snap = {
      topic: "tickers.BTCUSDT",
      type: "snapshot",
      ts: 1,
      data: {
        symbol: "BTCUSDT",
        markPrice: "100",
        indexPrice: "101",
        fundingRate: "0.0001",
        fundingIntervalHour: "8",
        nextFundingTime: "5",
        openInterest: "7",
      },
    };
    const a = mergeBybitTicker({}, snap);
    const b = mergeBybitTicker(a.state, {
      topic: "tickers.BTCUSDT",
      type: "delta",
      ts: 2,
      data: { symbol: "BTCUSDT", markPrice: "102", fundingRate: "" },
    });
    expect(b.event).toMatchObject({ mark: 102, index: 101, fundingIntervalHours: 8, openInterest: 7, ts: 2 });
    expect(b.event.funding).toBeUndefined();
  });
});

describe("BybitAdapter", () => {
  beforeEach(() => FakeSocket.reset());

  function setup() {
    const timers = new FakeTimers();
    const events: FeedEvent[] = [];
    const a = new BybitAdapter({ WebSocket: FakeSocket, timers, random: () => 0, depth: 50 });
    a.on((e) => events.push(e));
    a.start(instrument("BTC"));
    const s = FakeSocket.last();
    s.open();
    return { a, s, timers, events };
  }

  it("subscribes to book, trades, liquidations and ticker, and keeps a valid book", () => {
    const { a, s, events } = setup();
    expect(JSON.parse(s.sent[0]!).args).toEqual([
      "orderbook.50.BTCUSDT",
      "publicTrade.BTCUSDT",
      "allLiquidation.BTCUSDT",
      "tickers.BTCUSDT",
    ]);
    for (const f of F) s.msg(f);
    s.msg({ op: "pong", success: true });
    expect(a.book.isValid()).toBe(true);
    expect(events.filter((e) => e.type === "book").length).toBe(
      F.filter((m) => m.topic?.startsWith("orderbook")).length,
    );
    expect(events.some((e) => e.type === "status" && e.state === "live")).toBe(true);
    expect(events.some((e) => e.type === "trade")).toBe(true);
    expect(events.some((e) => e.type === "ticker")).toBe(true);
    s.msg({ topic: "allLiquidation.BTCUSDT", ts: 1, data: [{ T: 1, s: "BTCUSDT", S: "Buy", v: "1", p: "1" }] });
    expect(events.some((e) => e.type === "liquidation")).toBe(true);
    expect(a.stats().messages).toBeGreaterThan(0);
    a.stop();
  });

  it("resubscribes the book topic after an update-id gap", () => {
    const { a, s, events } = setup();
    const books = F.filter((m) => m.topic?.startsWith("orderbook"));
    s.msg(books[0]);
    s.msg(books[1]);
    s.msg(books[3]);
    expect(events.some((e) => e.type === "gap")).toBe(true);
    const ops = s.sent.slice(1).map((x) => JSON.parse(x));
    expect(ops).toEqual([
      { op: "unsubscribe", args: ["orderbook.50.BTCUSDT"] },
      { op: "subscribe", args: ["orderbook.50.BTCUSDT"] },
    ]);
    a.stop();
  });

  it("pings every 20 s and reports a failed subscription", () => {
    const { a, s, timers, events } = setup();
    timers.advance(20_000);
    expect(s.sent).toContain(JSON.stringify({ op: "ping" }));
    s.msg({ op: "subscribe", success: false, ret_msg: "invalid topic" });
    expect(events.some((e) => e.type === "status" && e.state === "down")).toBe(true);
    a.stop();
  });

  it("reconnects after a drop and resyncs from the new snapshot", () => {
    const { a, s, timers, events } = setup();
    s.drop();
    expect(events.some((e) => e.type === "status" && e.state === "reconnecting")).toBe(true);
    timers.advance(1000);
    const s2 = FakeSocket.last();
    expect(s2).not.toBe(s);
    s2.open();
    expect(s2.sent.length).toBe(1);
    a.stop();
  });
});
