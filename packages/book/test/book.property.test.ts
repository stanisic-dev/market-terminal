import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BinanceDiffSync, L2Book, SideBook, UpdateIdSync, type BinanceDiff, type Level } from "../src/index.js";

// Prices on a tick grid so equality is exact, like real venue prices.
const price = fc.integer({ min: 1, max: 400 }).map((t) => t / 4);
const size = fc.oneof(
  fc.constant(0),
  fc.integer({ min: 1, max: 1000 }).map((x) => x / 10),
);
const ops = fc.array(fc.tuple(price, size), { maxLength: 300 });

function model(updates: [number, number][]): Map<number, number> {
  const m = new Map<number, number>();
  for (const [p, q] of updates) {
    if (q > 0) m.set(p, q);
    else m.delete(p);
  }
  return m;
}

describe("SideBook properties", () => {
  it("equals a naive map model and stays strictly sorted best-first", () => {
    fc.assert(
      fc.property(ops, fc.boolean(), (updates, isBid) => {
        const s = new SideBook(isBid ? "bid" : "ask");
        for (const [p, q] of updates) s.set(p, q);
        const m = model(updates);
        const lv = s.levels();
        expect(lv.length).toBe(m.size);
        for (const [p, q] of lv) expect(m.get(p)).toBe(q);
        for (let i = 1; i < lv.length; i++) {
          if (isBid) expect(lv[i - 1]![0]).toBeGreaterThan(lv[i]![0]);
          else expect(lv[i - 1]![0]).toBeLessThan(lv[i]![0]);
        }
      }),
    );
  });

  it("truncate keeps exactly the best n", () => {
    fc.assert(
      fc.property(ops, fc.integer({ min: 0, max: 50 }), (updates, n) => {
        const s = new SideBook("ask");
        for (const [p, q] of updates) s.set(p, q);
        const before = s.levels(n);
        s.truncate(n);
        expect(s.levels()).toEqual(before);
      }),
    );
  });
});

/** A random book history, cut into Binance-style diff events with chained update ids. */
const history = fc
  .array(fc.array(fc.tuple(fc.boolean(), price, size), { minLength: 1, maxLength: 8 }), { minLength: 2, maxLength: 60 })
  .chain((events) => fc.tuple(fc.constant(events), fc.integer({ min: 0, max: events.length - 1 })));

function toDiffs(events: [boolean, number, number][][]): BinanceDiff[] {
  let id = 100;
  let prev = 99;
  return events.map((ev) => {
    const U = id;
    const u = id + ev.length - 1;
    id = u + 1;
    const d: BinanceDiff = {
      U,
      u,
      pu: prev,
      time: u,
      bids: ev.filter(([b]) => b).map(([, p, q]) => [p, q] as Level),
      asks: ev.filter(([b]) => !b).map(([, p, q]) => [p, q] as Level),
    };
    prev = u;
    return d;
  });
}

function replayTruth(diffs: BinanceDiff[], upto: number): L2Book {
  const b = new L2Book();
  for (let i = 0; i <= upto; i++) b.applyDelta(diffs[i]!.bids, diffs[i]!.asks, diffs[i]!.u);
  return b;
}

describe("BinanceDiffSync properties", () => {
  it("snapshot taken at any point + buffered diffs reproduces the true book", () => {
    fc.assert(
      fc.property(history, ([events, cut]) => {
        const diffs = toDiffs(events);
        const truthAtCut = replayTruth(diffs, cut);
        const s = new BinanceDiffSync(new L2Book());
        // the socket started before the snapshot: everything is buffered
        for (const d of diffs) s.onDiff(d);
        // snapshot lastUpdateId lands somewhere inside event `cut`
        const L = diffs[cut]!.u;
        expect(
          s.onSnapshot({ lastUpdateId: L, time: 0, bids: truthAtCut.bids.levels(), asks: truthAtCut.asks.levels() }),
        ).toBe("applied");
        const truth = replayTruth(diffs, diffs.length - 1);
        expect(s.book.bids.levels()).toEqual(truth.bids.levels());
        expect(s.book.asks.levels()).toEqual(truth.asks.levels());
      }),
    );
  });

  it("losing any single diff after sync is always detected as a gap", () => {
    fc.assert(
      fc.property(history, ([events, lost]) => {
        const diffs = toDiffs(events);
        fc.pre(lost > 0 && lost < diffs.length - 1);
        const s = new BinanceDiffSync(new L2Book());
        s.onSnapshot({ lastUpdateId: 99, time: 0, bids: [], asks: [] });
        const outcomes = diffs.filter((_, i) => i !== lost).map((d) => s.onDiff(d));
        expect(outcomes).toContain("gap");
      }),
    );
  });
});

describe("UpdateIdSync properties", () => {
  it("any skipped id is a gap; in-order deltas reproduce the model", () => {
    fc.assert(
      fc.property(
        fc.array(ops, { minLength: 1, maxLength: 30 }),
        fc.option(fc.nat(), { nil: undefined }),
        (batches, skipRaw) => {
          const s = new UpdateIdSync(new L2Book());
          s.onMessage({ type: "snapshot", u: 10, time: 0, bids: [], asks: [] });
          const skip = skipRaw === undefined ? -1 : skipRaw % batches.length;
          let u = 10;
          let sawGap = false;
          const applied: [number, number][] = [];
          batches.forEach((b, i) => {
            u += 1;
            if (i === skip) return;
            const r = s.onMessage({ type: "delta", u, time: u, bids: b, asks: [] });
            if (r === "gap") sawGap = true;
            if (r === "applied") applied.push(...b);
          });
          const gapExpected = skip >= 0 && skip < batches.length - 1;
          expect(sawGap).toBe(gapExpected);
          if (skip < 0) {
            const m = model(applied);
            expect(s.book.bids.depth).toBe(m.size);
          }
        },
      ),
    );
  });
});
