import { describe, expect, it } from "vitest";
import { BinanceDiffSync, L2Book, SnapshotSync, UpdateIdSync, type BinanceDiff } from "../src/index.js";

const diff = (
  U: number,
  u: number,
  pu: number,
  bids: [number, number][] = [],
  asks: [number, number][] = [],
): BinanceDiff => ({
  U,
  u,
  pu,
  time: u,
  bids,
  asks,
});

describe("BinanceDiffSync", () => {
  it("buffers until the snapshot, drops stale diffs, then applies the bridging one", () => {
    const s = new BinanceDiffSync(new L2Book());
    expect(s.onDiff(diff(1, 5, 0, [[99, 1]]))).toBe("buffered");
    expect(s.onDiff(diff(6, 12, 5, [[98, 1]]))).toBe("buffered");
    expect(s.onDiff(diff(13, 20, 12, [[97, 1]]))).toBe("buffered");
    expect(s.buffered).toBe(3);
    expect(s.onSnapshot({ lastUpdateId: 10, time: 0, bids: [[100, 1]], asks: [[101, 1]] })).toBe("applied");
    expect(s.isSynced).toBe(true);
    expect(s.book.lastUpdateId).toBe(20);
    // diff 1..5 was older than the snapshot: its level must not be there
    expect(s.book.bids.get(99)).toBe(0);
    expect(s.book.bids.get(98)).toBe(1);
    expect(s.onDiff(diff(21, 25, 20, [[96, 1]]))).toBe("applied");
  });

  it("reports a gap when the snapshot is older than every buffered diff", () => {
    const s = new BinanceDiffSync(new L2Book());
    s.onDiff(diff(50, 60, 49));
    expect(s.onSnapshot({ lastUpdateId: 10, time: 0, bids: [], asks: [] })).toBe("gap");
    expect(s.isSynced).toBe(false);
  });

  it("reports a gap when pu does not chain, and drops duplicates", () => {
    const s = new BinanceDiffSync(new L2Book());
    s.onSnapshot({ lastUpdateId: 10, time: 0, bids: [], asks: [] });
    expect(s.onDiff(diff(8, 9, 7))).toBe("dropped");
    expect(s.onDiff(diff(9, 15, 8))).toBe("applied");
    expect(s.onDiff(diff(9, 15, 8))).toBe("dropped");
    expect(s.onDiff(diff(17, 20, 16))).toBe("gap");
    expect(s.isSynced).toBe(false);
  });

  it("first diff after a snapshot must bridge lastUpdateId", () => {
    const s = new BinanceDiffSync(new L2Book());
    s.onSnapshot({ lastUpdateId: 10, time: 0, bids: [], asks: [] });
    expect(s.onDiff(diff(12, 15, 11))).toBe("gap");
  });

  it("gives up buffering when the snapshot never comes", () => {
    const s = new BinanceDiffSync(new L2Book(), 2);
    s.onDiff(diff(1, 1, 0));
    s.onDiff(diff(2, 2, 1));
    expect(s.onDiff(diff(3, 3, 2))).toBe("gap");
    expect(s.buffered).toBe(0);
    s.reset();
    expect(s.isSynced).toBe(false);
  });
});

describe("UpdateIdSync", () => {
  it("needs a snapshot, then consecutive ids", () => {
    const s = new UpdateIdSync(new L2Book());
    expect(s.onMessage({ type: "delta", u: 4, time: 1, bids: [], asks: [] })).toBe("dropped");
    expect(s.onMessage({ type: "snapshot", u: 5, time: 1, bids: [[1, 1]], asks: [[2, 1]] })).toBe("applied");
    expect(s.onMessage({ type: "delta", u: 6, time: 2, bids: [[1, 0]], asks: [] })).toBe("applied");
    expect(s.book.bids.depth).toBe(0);
    expect(s.onMessage({ type: "delta", u: 6, time: 2, bids: [], asks: [] })).toBe("dropped");
    expect(s.onMessage({ type: "delta", u: 8, time: 3, bids: [], asks: [] })).toBe("gap");
    expect(s.isSynced).toBe(false);
  });

  it("treats u = 1 as a fresh snapshot (Bybit service restart)", () => {
    const s = new UpdateIdSync(new L2Book());
    s.onMessage({ type: "snapshot", u: 100, time: 1, bids: [[1, 1]], asks: [] });
    expect(s.onMessage({ type: "delta", u: 1, time: 2, bids: [[5, 1]], asks: [[6, 1]] })).toBe("applied");
    expect(s.book.bids.levels()).toEqual([[5, 1]]);
    s.reset();
    expect(s.isSynced).toBe(false);
  });
});

describe("SnapshotSync", () => {
  it("replaces the book and ignores frames from the past", () => {
    const s = new SnapshotSync(new L2Book());
    expect(s.isSynced).toBe(false);
    expect(s.onSnapshot(10, [[1, 1]], [[2, 1]])).toBe("applied");
    expect(s.onSnapshot(5, [[0.5, 1]], [[2, 1]])).toBe("dropped");
    expect(s.book.bestBid()).toBe(1);
    expect(s.isSynced).toBe(true);
    s.reset();
    expect(s.book.bestBid()).toBeUndefined();
  });
});
