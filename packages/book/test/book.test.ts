import { describe, expect, it } from "vitest";
import { L2Book, SideBook, bookChecksum, crc32 } from "../src/index.js";

describe("SideBook", () => {
  it("keeps bids best-first (descending) and asks best-first (ascending)", () => {
    const b = new SideBook("bid");
    const a = new SideBook("ask");
    for (const p of [100, 102, 101, 99]) {
      b.set(p, 1);
      a.set(p, 1);
    }
    expect(b.levels().map(([p]) => p)).toEqual([102, 101, 100, 99]);
    expect(a.levels().map(([p]) => p)).toEqual([99, 100, 101, 102]);
    expect(b.best()).toBe(102);
    expect(a.priceAt(1)).toBe(100);
  });

  it("treats size 0, negative and NaN as delete and ignores non-finite prices", () => {
    const s = new SideBook("bid");
    s.set(10, 1);
    s.set(11, 2);
    s.set(10, 0);
    s.set(11, Number.NaN);
    s.set(12, -1);
    s.set(Number.POSITIVE_INFINITY, 3);
    expect(s.depth).toBe(0);
    expect(s.get(10)).toBe(0);
  });

  it("updates the size of an existing level without duplicating it", () => {
    const s = new SideBook("ask");
    s.set(5, 1);
    s.set(5, 3);
    expect(s.levels()).toEqual([[5, 3]]);
  });

  it("truncates to the best n levels and sums a price band", () => {
    const s = new SideBook("ask");
    for (let p = 1; p <= 10; p++) s.set(p, p);
    expect(s.sumBetween(2, 4)).toBe(9);
    s.truncate(3);
    expect(s.levels()).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    s.truncate(10);
    expect(s.depth).toBe(3);
  });

  it("removes levels at or through a limit", () => {
    const s = new SideBook("bid");
    for (const p of [10, 9, 8]) s.set(p, 1);
    expect(s.removeThrough(9)).toBe(2);
    expect(s.levels()).toEqual([[8, 1]]);
  });
});

describe("L2Book", () => {
  it("reports best prices, mid, spread and spread in bps", () => {
    const b = new L2Book();
    expect(b.mid()).toBeUndefined();
    expect(b.spreadBps()).toBeUndefined();
    b.applySnapshot(
      [
        [99, 1],
        [98, 2],
      ],
      [
        [101, 1],
        [102, 2],
      ],
      7,
      1000,
    );
    expect(b.bestBid()).toBe(99);
    expect(b.bestAsk()).toBe(101);
    expect(b.mid()).toBe(100);
    expect(b.spread()).toBe(2);
    expect(b.spreadBps()).toBeCloseTo(200);
    expect(b.isValid()).toBe(true);
    expect(b.lastUpdateId).toBe(7);
  });

  it("applies deltas with absolute sizes and detects a crossed book", () => {
    const b = new L2Book();
    b.applySnapshot([[99, 1]], [[101, 1]]);
    b.applyDelta(
      [
        [99, 0],
        [101.5, 2],
      ],
      [],
      8,
      5,
    );
    expect(b.bestBid()).toBe(101.5);
    expect(b.isCrossed()).toBe(true);
    expect(b.isValid()).toBe(false);
    b.clear();
    expect(b.bids.depth + b.asks.depth).toBe(0);
  });

  it("bins resting size into heatmap rows", () => {
    const b = new L2Book();
    b.applySnapshot(
      [
        [100.4, 1],
        [100.1, 2],
        [90, 9],
      ],
      [
        [101.2, 3],
        [101.9, 1],
        [200, 9],
      ],
    );
    const bids = new Float32Array(4);
    const asks = new Float32Array(4);
    b.depthGrid(100, 0.5, bids, asks);
    expect([...bids]).toEqual([3, 0, 0, 0]);
    expect([...asks]).toEqual([0, 0, 3, 1]);
  });

  it("returns the top n of each side", () => {
    const b = new L2Book();
    b.applySnapshot(
      [
        [3, 1],
        [2, 1],
      ],
      [
        [4, 1],
        [5, 1],
      ],
    );
    expect(b.top(1)).toEqual({ bids: [[3, 1]], asks: [[4, 1]] });
    b.truncate(1);
    expect(b.bids.depth).toBe(1);
  });
});

describe("checksum", () => {
  it("matches the IEEE CRC-32 test vector", () => {
    expect(crc32("123456789") >>> 0).toBe(0xcbf43926);
    expect(crc32("")).toBe(0);
  });

  it("matches the OKX documentation example layout (bid:size:ask:size)", () => {
    const b = new L2Book();
    b.applySnapshot(
      [
        [3366.8, 9],
        [3366.4, 18],
      ],
      [[3366.9, 9]],
    );
    expect(bookChecksum(b, 25)).toBe(crc32("3366.8:9:3366.9:9:3366.4:18"));
  });
});
