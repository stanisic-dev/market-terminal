import { describe, expect, it } from "vitest";
import { instrument } from "@market-terminal/feeds";
import {
  backfillOrder,
  binanceHistory,
  binanceHistoryPaced,
  fetchHistory,
  parseBinanceAgg,
  parseBybitRecent,
  parseHlRecent,
  windows,
  type FetchLike,
} from "./backfill.js";

const BTC = instrument("BTC");
const NOW = 1_800_000_000_000;

const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

/** A fake Binance with `perMinute` aggTrades in every minute of the last hour. */
function fakeBinance(perMinute: number, log: string[] = []): FetchLike {
  const all = Array.from({ length: 60 * perMinute }, (_, i) => ({
    a: 1000 + i,
    p: (50_000 + (i % 7)).toFixed(1),
    q: "0.01",
    T: NOW - 3_600_000 + Math.floor((i * 60_000) / perMinute),
    m: i % 2 === 0,
  }));
  return async (url) => {
    log.push(url);
    const u = new URL(url);
    const lim = Number(u.searchParams.get("limit"));
    const from = u.searchParams.get("fromId");
    let rows = from
      ? all.filter((r) => r.a >= Number(from))
      : all.filter(
          (r) => r.T >= Number(u.searchParams.get("startTime")) && r.T <= Number(u.searchParams.get("endTime")),
        );
    rows = rows.slice(0, lim);
    return json(rows);
  };
}

describe("parsers", () => {
  it("maps Binance m=true to a seller crossing the spread", () => {
    expect(parseBinanceAgg([{ a: 1, p: "10.5", q: "2", T: 5, m: true }])).toEqual([
      { time: 5, price: 10.5, qty: 2, isBuyerMaker: true },
    ]);
    expect(() => parseBinanceAgg({ code: -1 })).toThrow();
  });

  it("maps Bybit taker side and Hyperliquid B/A", () => {
    expect(
      parseBybitRecent({ retCode: 0, result: { list: [{ price: "1", size: "2", side: "Sell", time: "3" }] } }),
    ).toEqual([{ time: 3, price: 1, qty: 2, isBuyerMaker: true }]);
    expect(() => parseBybitRecent({ retCode: 10001 })).toThrow();
    expect(parseHlRecent([{ px: "1", sz: "2", side: "B", time: 3 }])[0]!.isBuyerMaker).toBe(false);
    expect(parseHlRecent([{ px: "1", sz: "2", side: "A", time: 3 }])[0]!.isBuyerMaker).toBe(true);
    expect(() => parseHlRecent(null)).toThrow();
  });
});

describe("windows", () => {
  it("covers the lookback newest first without overlap", () => {
    const w = windows(NOW, 150_000);
    expect(w).toEqual([
      [NOW - 60_000, NOW - 1],
      [NOW - 120_000, NOW - 60_001],
      [NOW - 150_000, NOW - 120_001],
    ]);
  });
});

describe("binanceHistory", () => {
  it("fetches every trade of the lookback, following fromId in busy minutes", async () => {
    const log: string[] = [];
    const r = await binanceHistory("BTCUSDT", {
      fetch: fakeBinance(2500, log),
      now: () => NOW,
      lookbackMs: 5 * 60_000,
    });
    expect(r.venue).toBe("binance");
    expect(r.from).toBe(NOW - 5 * 60_000);
    expect(r.trades.length).toBe(5 * 2500);
    expect(new Set(r.trades.map((t) => t.time + ":" + t.price)).size).toBeGreaterThan(1);
    for (let i = 1; i < r.trades.length; i++) expect(r.trades[i]!.time).toBeGreaterThanOrEqual(r.trades[i - 1]!.time);
    expect(log.some((u) => u.includes("fromId="))).toBe(true);
    expect(r.requests).toBe(log.length);
  });

  it("keeps only the contiguous part back from now when the budget runs out", async () => {
    const r = await binanceHistory("BTCUSDT", {
      fetch: fakeBinance(100),
      now: () => NOW,
      lookbackMs: 10 * 60_000,
      maxRequests: 4,
      concurrency: 1,
    });
    expect(r.from).toBe(NOW - 4 * 60_000);
    expect(Math.min(...r.trades.map((t) => t.time))).toBeGreaterThanOrEqual(NOW - 4 * 60_000);
  });

  it("throws when Binance answers with an error", async () => {
    await expect(binanceHistory("BTCUSDT", { fetch: async () => json({}, 451), now: () => NOW })).rejects.toThrow(
      /451/,
    );
  });
});

describe("fetchHistory", () => {
  it("tries the footprint venue first", () => {
    expect(backfillOrder("all")).toEqual(["binance", "bybit", "hyperliquid"]);
    expect(backfillOrder("hyperliquid")).toEqual(["hyperliquid", "binance", "bybit"]);
  });

  it("falls back to Bybit, then Hyperliquid, when Binance is blocked", async () => {
    const seen: string[] = [];
    const f: FetchLike = async (url, init) => {
      seen.push(new URL(url).host);
      if (url.includes("binance")) throw new TypeError("Failed to fetch"); // CORS / blocked
      if (url.includes("bybit")) return json({ retCode: 0, result: { list: [] } });
      expect(init?.method).toBe("POST");
      return json([{ px: "50000", sz: "0.1", side: "B", time: NOW - 1000 }]);
    };
    const r = await fetchHistory(BTC, "binance", { fetch: f, now: () => NOW });
    expect(r.venue).toBe("hyperliquid");
    expect(r.trades).toHaveLength(1);
    expect(seen[0]).toBe("fapi.binance.com");
    expect(seen).toContain("api.bybit.com");
  });

  it("reports every venue when all fail", async () => {
    await expect(fetchHistory(BTC, "all", { fetch: async () => json({}, 500), now: () => NOW })).rejects.toThrow(
      /binance.*bybit.*hyperliquid/,
    );
  });
});

describe("binanceHistoryPaced", () => {
  it("covers a busy lookback in several batches, newest first, without gaps or overlap", async () => {
    const chunks: { from: number; n: number }[] = [];
    const r = await binanceHistoryPaced("BTCUSDT", {
      fetch: fakeBinance(2500),
      now: () => NOW,
      lookbackMs: 6 * 60_000,
      maxRequests: 7,
      concurrency: 1, // two minutes (3 calls each) per batch
      pauseMs: 0,
      onChunk: (c) => chunks.push({ from: c.from, n: c.trades.length }),
    });
    expect(chunks.map((c) => c.from)).toEqual([NOW - 120_000, NOW - 240_000, NOW - 360_000]);
    expect(r.from).toBe(NOW - 360_000);
    expect(r.trades).toHaveLength(6 * 2500);
    expect(new Set(r.trades.map((t) => t.time)).size).toBe(6 * 2500);
    for (let i = 1; i < r.trades.length; i++) expect(r.trades[i]!.time).toBeGreaterThan(r.trades[i - 1]!.time);
  });

  it("stops after the first batch when not paced, and keeps earlier batches when a later one fails", async () => {
    const one = await binanceHistoryPaced("BTCUSDT", {
      fetch: fakeBinance(2500),
      now: () => NOW,
      lookbackMs: 6 * 60_000,
      maxRequests: 7,
      concurrency: 1,
      paced: false,
    });
    expect(one.from).toBe(NOW - 120_000);
    let calls = 0;
    const ok = fakeBinance(2500);
    const flaky: FetchLike = async (u, i) => (++calls > 7 ? json({}, 429) : ok(u, i));
    const r = await binanceHistoryPaced("BTCUSDT", {
      fetch: flaky,
      now: () => NOW,
      lookbackMs: 6 * 60_000,
      maxRequests: 7,
      concurrency: 1,
      pauseMs: 0,
    });
    expect(r.from).toBe(NOW - 120_000);
    expect(r.trades).toHaveLength(2 * 2500);
  });

  it("stops waiting when aborted", async () => {
    const ac = new AbortController();
    const p = binanceHistoryPaced("BTCUSDT", {
      fetch: fakeBinance(2500),
      now: () => NOW,
      lookbackMs: 6 * 60_000,
      maxRequests: 7,
      concurrency: 1,
      pauseMs: 60_000,
      signal: ac.signal,
      onChunk: () => ac.abort(),
    });
    const r = await p;
    expect(r.from).toBe(NOW - 120_000);
  });
});
