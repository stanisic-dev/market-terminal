import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ColumnRing, Ring, type Column } from "../src/index.js";

const col = (time: number, rows: number, v = time): Column => ({
  time,
  origin: 100,
  bids: new Float32Array(rows).fill(v),
  asks: new Float32Array(rows).fill(-v),
  bestBid: 99,
  bestAsk: 101,
  last: Number.NaN,
});

describe("ColumnRing", () => {
  it("assigns increasing sequence numbers and overwrites the oldest slot", () => {
    const r = new ColumnRing(3, 2);
    expect(r.head).toBe(-1);
    expect(r.get(0)).toBeUndefined();
    for (let i = 0; i < 5; i++) expect(r.push(col(i * 100, 2))).toBe(i);
    expect(r.length).toBe(3);
    expect(r.tail).toBe(2);
    expect(r.head).toBe(4);
    expect(r.has(1)).toBe(false);
    const c = r.get(3)!;
    expect(c.time).toBe(300);
    expect([...c.bids]).toEqual([300, 300]);
    expect(Number.isNaN(c.last)).toBe(true);
    expect(r.time(1)).toBeNaN();
    r.clear();
    expect(r.length).toBe(0);
  });

  it("finds the newest column at or before a time", () => {
    const r = new ColumnRing(10, 1);
    expect(r.seqAt(5)).toBe(-1);
    for (let i = 0; i < 15; i++) r.push(col(i * 10, 1));
    expect(r.seqAt(9)).toBe(-1); // seq 0 already gone, tail is 5 (t = 50)
    expect(r.seqAt(55)).toBe(5);
    expect(r.seqAt(60)).toBe(6);
    expect(r.seqAt(10_000)).toBe(14);
  });

  it("rejects bad shapes", () => {
    expect(() => new ColumnRing(0, 1)).toThrow();
    expect(() => new ColumnRing(2, 2).push(col(0, 3))).toThrow(/row count/);
  });

  it("property: after any number of pushes it holds exactly the newest `capacity` columns", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 0, max: 80 }), (cap, n) => {
        const r = new ColumnRing(cap, 1);
        for (let i = 0; i < n; i++) r.push(col(i, 1));
        expect(r.length).toBe(Math.min(n, cap));
        for (let s = 0; s < n; s++) {
          const c = r.get(s);
          if (s >= n - cap) expect(c?.time).toBe(s);
          else expect(c).toBeUndefined();
        }
      }),
    );
  });
});

describe("Ring", () => {
  it("keeps the newest items in order", () => {
    const r = new Ring<number>(3);
    expect(r.last()).toBeUndefined();
    for (let i = 1; i <= 5; i++) r.push(i);
    expect(r.toArray()).toEqual([3, 4, 5]);
    expect(r.latest(2)).toEqual([5, 4]);
    expect(r.latest(5, (x) => x % 2 === 1)).toEqual([5, 3]);
    expect(r.at(-1)).toBeUndefined();
    expect(r.last()).toBe(5);
    r.clear();
    expect(r.length).toBe(0);
    expect(() => new Ring(0)).toThrow();
  });
});
