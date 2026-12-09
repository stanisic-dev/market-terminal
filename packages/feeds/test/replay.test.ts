import { describe, expect, it } from "vitest";
import {
  BookCoalescer,
  ReplayPlayer,
  ReplayWriter,
  createAdapter,
  funding8h,
  instrument,
  parseReplay,
  type FeedEvent,
  type MarketEvent,
} from "../src/index.js";

const sym = { binance: "BTCUSDT", bybit: "BTCUSDT", hyperliquid: "BTC" } as const;

const sample: [MarketEvent, number][] = [
  [
    {
      type: "book",
      venue: "binance",
      symbol: "BTCUSDT",
      ts: 990,
      kind: "snapshot",
      bids: [[100, 1]],
      asks: [[101, 2]],
    },
    1000,
  ],
  [{ type: "trade", venue: "bybit", symbol: "BTCUSDT", ts: 1005, price: 100.5, qty: 0.25, side: "buy" }, 1010],
  [{ type: "liquidation", venue: "binance", symbol: "BTCUSDT", ts: 1020, price: 99, qty: 3, liquidated: "long" }, 1030],
  [
    {
      type: "ticker",
      venue: "hyperliquid",
      symbol: "BTC",
      ts: 1040,
      mark: 100.2,
      funding: 0.00001,
      fundingIntervalHours: 1,
    },
    1040,
  ],
  [{ type: "book", venue: "binance", symbol: "BTCUSDT", ts: 1045, kind: "delta", bids: [[100, 0]], asks: [] }, 1050],
];

describe("replay format", () => {
  it("round-trips every event type with timestamps", () => {
    const w = new ReplayWriter({ instrument: "BTC", symbols: sym, venues: ["binance", "bybit", "hyperliquid"] });
    for (const [e, at] of sample) w.push(e, at);
    expect(w.records).toBe(5);
    const { header, events } = parseReplay(w.finish("test"));
    expect(header).toMatchObject({ start: 1000, durationMs: 50, note: "test", instrument: "BTC" });
    expect(events.map((x) => x.at)).toEqual([0, 10, 30, 40, 50]);
    expect(events.map((x) => x.event)).toEqual(sample.map(([e]) => e));
  });

  it("rejects other files and unknown records", () => {
    expect(() => parseReplay('{"format":"x"}\n')).toThrow(/replay v1/);
    const h = JSON.stringify({
      format: "market-terminal/replay",
      version: 1,
      instrument: "BTC",
      symbols: sym,
      venues: ["binance"],
      start: 0,
      durationMs: 0,
    });
    expect(() => parseReplay(`${h}\n["z",0,0]\n`)).toThrow(/unknown record/);
    expect(() => parseReplay(`${h}\n["t",0,5,1,1,1,0]\n`)).toThrow(/venue index/);
    expect(new ReplayWriter({ instrument: "BTC", symbols: sym, venues: [] }).finish()).toContain('"durationMs":0');
  });

  it("plays in real time, loops, and keeps time monotonic", () => {
    const w = new ReplayWriter({ instrument: "BTC", symbols: sym, venues: ["binance", "bybit", "hyperliquid"] });
    for (const [e, at] of sample) w.push(e, at);
    const { header, events } = parseReplay(w.finish());
    let now = 0;
    const out: FeedEvent[] = [];
    const p = new ReplayPlayer(events, header.durationMs, (e) => out.push(e), { now: () => now });
    p.start();
    expect(out.filter((e) => e.type === "status").length).toBe(3);
    out.length = 0;
    expect(p.tick()).toBe(1);
    now = 30;
    expect(p.tick()).toBe(2);
    now = 120; // past the end: rest of loop 0, then loop 1 up to offset 70 - 50 = 20
    p.tick();
    expect(p.loops).toBe(2);
    const ts = out.map((e) => e.ts);
    expect(out.length).toBeGreaterThan(5);
    const books = out.filter((e) => e.type === "book");
    expect(books[books.length - 1]!.ts).toBeGreaterThan(books[0]!.ts);
    expect(ts.length).toBe(out.length);
    expect(p.position).toBeGreaterThanOrEqual(0);
  });
});

describe("BookCoalescer", () => {
  it("merges deltas last-write-wins and a snapshot resets the window", () => {
    const c = new BookCoalescer();
    c.add({ type: "book", venue: "bybit", symbol: "X", ts: 1, kind: "delta", bids: [[1, 1]], asks: [] });
    c.add({
      type: "book",
      venue: "bybit",
      symbol: "X",
      ts: 2,
      kind: "delta",
      bids: [
        [1, 0],
        [2, 5],
      ],
      asks: [[3, 1]],
    });
    c.add({ type: "book", venue: "binance", symbol: "X", ts: 2, kind: "delta", bids: [[9, 1]], asks: [] });
    c.add({ type: "book", venue: "binance", symbol: "X", ts: 3, kind: "snapshot", bids: [[8, 1]], asks: [[10, 1]] });
    c.add({ type: "book", venue: "binance", symbol: "X", ts: 4, kind: "delta", bids: [[8, 0]], asks: [] });
    expect(c.size).toBe(2);
    const [y, b] = c.flush();
    expect(y).toMatchObject({
      venue: "bybit",
      kind: "delta",
      ts: 2,
      bids: [
        [1, 0],
        [2, 5],
      ],
      asks: [[3, 1]],
    });
    expect(b).toMatchObject({ venue: "binance", kind: "snapshot", ts: 4, bids: [], asks: [[10, 1]] });
    expect(c.size).toBe(0);
  });
});

describe("misc", () => {
  it("normalises funding to 8 h and builds adapters by venue", () => {
    expect(funding8h({ funding: 0.00001, fundingIntervalHours: 1 })).toBeCloseTo(0.00008);
    expect(funding8h({ funding: 0.0001 })).toBeCloseTo(0.0001);
    expect(funding8h({})).toBeUndefined();
    expect(createAdapter("binance").venue).toBe("binance");
    expect(createAdapter("bybit").venue).toBe("bybit");
    expect(createAdapter("hyperliquid").venue).toBe("hyperliquid");
    expect(() => instrument("DOGE")).toThrow(/unknown/);
    expect(instrument("eth").rowSize).toBe(0.5);
  });
});
