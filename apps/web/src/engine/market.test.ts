import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { instrument, parseReplay, type FeedEvent } from "@market-terminal/feeds";
import { MarketEngine } from "./market.js";
import type { HeatSource } from "./protocol.js";

const file = fileURLToPath(new URL("../../public/replay/btc.ndjson.gz", import.meta.url));
const replay = parseReplay(gunzipSync(readFileSync(file)).toString("utf8"));
const BTC = instrument("BTC");

/** Drive the engine with the bundled recording, sampling every 100 ms of session time. */
function run(heat: HeatSource, untilMs = 60_000) {
  const e = new MarketEngine(BTC, heat);
  for (const v of replay.header.venues) e.onEvent({ type: "status", venue: v, state: "live" } as FeedEvent);
  const ticks = [];
  let next = 100;
  let trades = 0;
  for (const { at, event } of replay.events) {
    if (at > untilMs) break;
    while (at >= next) {
      const t = e.sample(replay.header.start + next, next);
      if (t) ticks.push(t);
      next += 100;
    }
    if (event.type === "trade") trades++;
    e.onEvent(event);
  }
  return { e, ticks, trades };
}

describe("MarketEngine on the bundled replay", { timeout: 30_000 }, () => {
  it("is a valid v1 recording of all three venues", () => {
    expect(replay.header.instrument).toBe("BTC");
    expect(replay.header.venues).toEqual(["binance", "bybit", "hyperliquid"]);
    expect(replay.events.length).toBeGreaterThan(10_000);
  });

  it.each(["binance", "bybit", "hyperliquid", "all"] as const)("produces consistent ticks for heat=%s", (heat) => {
    const { ticks, trades } = run(heat);
    expect(ticks.length).toBeGreaterThan(500);
    let seenTrades = 0;
    let warmup = 0;
    for (const t of ticks) {
      seenTrades += t.trades.length;
      // until the source has a book the grid is anchored on the last trade of any venue
      if (!Number.isFinite(t.bestBid) || !Number.isFinite(t.bestAsk)) {
        warmup++;
        continue;
      }
      expect(t.bids).toHaveLength(400);
      expect(t.asks).toHaveLength(400);
      // origin sits on the row grid and the window contains the touch
      expect(Math.abs(t.origin / BTC.rowSize - Math.round(t.origin / BTC.rowSize))).toBeLessThan(1e-6);
      // venues can trade a few dollars apart, so only a single book is guaranteed uncrossed
      if (heat !== "all") expect(t.bestBid).toBeLessThan(t.bestAsk);
      expect(t.bestBid).toBeGreaterThan(t.origin);
      expect(t.bestAsk).toBeLessThan(t.origin + 400 * BTC.rowSize);
      // DOM: bids descending, asks ascending, never crossed
      const db = t.domBids;
      const da = t.domAsks;
      for (let i = 2; i < db.length; i += 2) expect(db[i]!).toBeLessThan(db[i - 2]!);
      for (let i = 2; i < da.length; i += 2) expect(da[i]!).toBeGreaterThan(da[i - 2]!);
      if (db.length && da.length) expect(db[0]!).toBeLessThan(da[0]!);
      for (const x of t.bids) expect(x).toBeGreaterThanOrEqual(0);
    }
    expect(warmup).toBeLessThan(30);
    // every trade is delivered exactly once (all venues, whatever the heat source)
    expect(seenTrades).toBeGreaterThan(trades * 0.95);
    expect(seenTrades).toBeLessThanOrEqual(trades);
  });

  it("reports every venue with a sane spread and mid", () => {
    const { ticks } = run("all");
    const last = ticks.at(-1)!;
    const mids = last.venues.map((v) => v.mid);
    for (const v of last.venues) {
      expect(v.state).toBe("live");
      expect(v.spreadBps).toBeGreaterThanOrEqual(0);
      expect(v.spreadBps).toBeLessThan(5);
    }
    expect(Math.max(...mids) / Math.min(...mids) - 1).toBeLessThan(0.002);
  });
});

describe("MarketEngine state handling", () => {
  const snap = (bid: number, ask: number): FeedEvent => ({
    type: "book",
    venue: "binance",
    symbol: "BTCUSDT",
    ts: 1,
    kind: "snapshot",
    bids: [[bid, 1]],
    asks: [[ask, 2]],
  });

  it("returns null until the heat source has a price", () => {
    const e = new MarketEngine(BTC);
    expect(e.sample(0, 0)).toBeNull();
    e.onEvent(snap(100, 101));
    expect(e.sample(1, 1)).not.toBeNull();
  });

  it("clears a venue book when it reconnects and counts gaps", () => {
    const e = new MarketEngine(BTC);
    e.onEvent(snap(100, 101));
    e.onEvent({ type: "gap", venue: "binance", symbol: "BTCUSDT", ts: 2, detail: "pu mismatch" } as FeedEvent);
    e.onEvent({ type: "status", venue: "binance", state: "reconnecting" } as FeedEvent);
    expect(e.book("binance").isValid()).toBe(false);
    e.onEvent(snap(100, 101));
    const t = e.sample(3, 3)!;
    expect(t.venues.find((v) => v.venue === "binance")!.gaps).toBe(1);
  });

  it("hands out trades and liquidations once", () => {
    const e = new MarketEngine(BTC);
    e.onEvent(snap(100, 101));
    e.onEvent({ type: "trade", venue: "bybit", symbol: "BTCUSDT", ts: 5, price: 100.5, qty: 2, side: "sell" });
    e.onEvent({
      type: "liquidation",
      venue: "binance",
      symbol: "BTCUSDT",
      ts: 6,
      price: 99,
      qty: 1,
      liquidated: "long",
    });
    const a = e.sample(10, 10)!;
    expect(a.trades).toEqual([{ t: 5, p: 100.5, q: 2, s: -1, v: "bybit" }]);
    expect(a.liqs).toEqual([{ t: 6, p: 99, q: 1, side: "long", v: "binance" }]);
    const b = e.sample(20, 20)!;
    expect(b.trades).toHaveLength(0);
    expect(b.liqs).toHaveLength(0);
  });

  it("converts funding to 8 h and APR", () => {
    const e = new MarketEngine(BTC);
    e.onEvent(snap(100, 101));
    e.onEvent({
      type: "ticker",
      venue: "hyperliquid",
      symbol: "BTC",
      ts: 1,
      funding: 0.0000125,
      fundingIntervalHours: 1,
    });
    const hl = e.sample(1, 1)!.venues.find((v) => v.venue === "hyperliquid")!;
    expect(hl.funding8h).toBeCloseTo(0.0001, 10);
    expect(hl.fundingApr).toBeCloseTo(0.0001 * 3 * 365, 10);
  });

  it("aggregates the DOM into rows but keeps the exact touch", () => {
    const e = new MarketEngine(BTC);
    e.onEvent({
      type: "book",
      venue: "binance",
      symbol: "BTCUSDT",
      ts: 1,
      kind: "snapshot",
      bids: [
        [100.3, 1],
        [100.1, 2],
        [94, 4],
      ],
      asks: [
        [100.7, 1],
        [101, 3],
      ],
    });
    const t = e.sample(1, 1)!;
    expect(Array.from(t.domBids)).toEqual([100.3, 3, 90, 4]);
    expect(Array.from(t.domAsks)).toEqual([100.7, 4]);
  });
});
