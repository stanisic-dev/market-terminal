import { buildFootprint, type Trade } from "orderflow-footprint";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BubbleAggregator,
  LIQ_BUCKETS,
  LiveFootprint,
  bubbleRadius,
  compactUsd,
  liqBucket,
  type Bubble,
} from "../src/index.js";

const tr = (time: number, price: number, qty = 1, isBuyerMaker = false): Trade => ({ time, price, qty, isBuyerMaker });

describe("LiveFootprint", () => {
  it("matches the batch builder on in-order trades", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 600_000 }), fc.integer({ min: 100, max: 120 }), fc.boolean()), {
          maxLength: 300,
        }),
        (raw) => {
          const trades = raw.map(([t, p, m]) => tr(t, p, 1, m)).sort((a, b) => a.time - b.time);
          const live = new LiveFootprint(60_000, 1, 1000);
          for (const t of trades) live.push(t);
          expect(live.candles()).toEqual(buildFootprint(trades, { timeframe: 60_000, rowSize: 1 }));
        },
      ),
    );
  });

  it("places a slightly late trade in the previous candle and drops very late ones", () => {
    const f = new LiveFootprint(1000, 1);
    f.push(tr(100, 10));
    f.push(tr(1500, 11));
    f.push(tr(900, 12)); // late but its bucket is still live
    expect(f.candles()[0]!.high).toBe(12);
    f.push(tr(3200, 13)); // bucket 0 is now final
    f.push(tr(50, 9));
    expect(f.late).toBe(1);
    expect(f.candles().map((c) => c.openTime)).toEqual([0, 1000, 3000]);
    expect(f.tradeCount).toBe(1);
    f.reset(2, 500);
    expect(f.candles()).toEqual([]);
    expect(f.rowSize).toBe(2);
  });

  it("caps the number of closed candles", () => {
    const f = new LiveFootprint(1000, 1, 3);
    for (let i = 0; i < 10; i++) f.push(tr(i * 1000, 10));
    expect(f.candles().length).toBe(5); // 3 closed + 2 live buckets
  });
});

describe("BubbleAggregator", () => {
  it("merges same-side bursts at the volume-weighted price", () => {
    const out: Bubble[] = [];
    const a = new BubbleAggregator(250, (b) => out.push(b));
    a.push({ time: 0, price: 100, qty: 1, side: "buy", venue: "binance" });
    a.push({ time: 100, price: 102, qty: 3, side: "buy", venue: "binance" });
    a.push({ time: 120, price: 99, qty: 1, side: "sell", venue: "binance" });
    a.push({ time: 500, price: 98, qty: 1, side: "sell", venue: "binance" });
    a.push({ time: 510, price: 98, qty: 1, side: "sell", venue: "bybit" });
    a.flush();
    a.flush();
    expect(out.map((b) => [b.side, b.qty, +b.price.toFixed(2), b.venue])).toEqual([
      ["buy", 4, 101.5, "binance"],
      ["sell", 1, 99, "binance"],
      ["sell", 1, 98, "binance"],
      ["sell", 1, 98, "bybit"],
    ]);
    expect(out[0]!.notional).toBe(406);
  });

  it("sizes bubbles by area and buckets liquidations", () => {
    expect(bubbleRadius(0)).toBe(0);
    expect(bubbleRadius(10)).toBe(2);
    expect(bubbleRadius(50_000)).toBe(6);
    expect(bubbleRadius(1e12)).toBe(26);
    expect(LIQ_BUCKETS.map((b) => liqBucket(b.min))).toEqual(["s", "m", "l", "xl"]);
    expect(compactUsd(1_234_567)).toBe("1.23M");
    expect(compactUsd(12_345)).toBe("12.3k");
    expect(compactUsd(123_456)).toBe("123k");
    expect(compactUsd(2.5e9)).toBe("2.50B");
    expect(compactUsd(950)).toBe("950");
  });
});

describe("LiveFootprint.backfill", () => {
  const hist = (from: number, to: number, step: number) =>
    Array.from({ length: Math.floor((to - from) / step) }, (_, i) =>
      tr(from + i * step, 100 + (i % 5), 1, i % 2 === 0),
    );

  it("seeds the candles before any live trade and skips live duplicates", () => {
    const f = new LiveFootprint(60_000, 1);
    const h = hist(0, 600_000, 1000);
    expect(f.backfill([...h].reverse())).toBe(10);
    expect(f.candles()).toEqual(buildFootprint(h, { timeframe: 60_000, rowSize: 1 }));
    f.push(h.at(-1)!); // the same trade again from the WebSocket
    expect(f.late).toBe(1);
    f.push(tr(600_500, 101));
    expect(f.candles()).toHaveLength(11);
  });

  it("only adds whole buckets before the first live one, so nothing is counted twice", () => {
    const f = new LiveFootprint(60_000, 1);
    f.push(tr(330_000, 100, 2)); // live starts mid-bucket 5
    f.push(tr(400_000, 101, 2));
    const before = f.candles();
    const h = hist(0, 400_000, 1000); // overlaps the live buckets
    expect(f.backfill(h)).toBe(5);
    const c = f.candles();
    expect(c).toHaveLength(7);
    expect(c.slice(0, 5)).toEqual(
      buildFootprint(
        h.filter((t) => t.time < 300_000),
        { timeframe: 60_000, rowSize: 1 },
      ),
    );
    expect(c.slice(5)).toEqual(before);
  });

  it("keeps at most maxCandles, dropping the oldest", () => {
    const f = new LiveFootprint(60_000, 1, 4);
    f.push(tr(600_000, 100));
    f.backfill(hist(0, 600_000, 1000));
    const c = f.candles();
    expect(c).toHaveLength(5); // 4 closed + the live one
    expect(c[0]!.openTime).toBe(360_000);
    expect(f.backfill([])).toBe(0);
    expect(f.backfill([tr(700_000, 1)])).toBe(0);
  });

  it("rebuilds cleanly when older batches arrive later, even across a batch boundary mid-candle", () => {
    const h = hist(0, 900_000, 700); // batch boundaries below are not on a candle edge
    const live = new LiveFootprint(300_000, 1);
    live.push(tr(905_000, 100, 3)); // live starts in bucket 3 (900 000)
    live.backfill(h.filter((t) => t.time >= 610_000));
    live.backfill(h.filter((t) => t.time >= 250_000 && t.time < 610_000));
    live.backfill(h.filter((t) => t.time < 250_000));
    const want = [
      ...buildFootprint(h, { timeframe: 300_000, rowSize: 1 }),
      ...buildFootprint([tr(905_000, 100, 3)], { timeframe: 300_000, rowSize: 1 }),
    ];
    expect(live.candles()).toEqual(want);

    const seeded = new LiveFootprint(300_000, 1); // no live trade yet
    seeded.backfill(h.filter((t) => t.time >= 610_000));
    seeded.backfill(h.filter((t) => t.time < 610_000));
    expect(seeded.candles()).toEqual(buildFootprint(h, { timeframe: 300_000, rowSize: 1 }));
  });
});
