import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { HistoryCursor, scrubFraction, seqAtFraction } from "./history.js";

describe("HistoryCursor", () => {
  it("follows the head while live", () => {
    const c = new HistoryCursor(100);
    expect(c.end(50, 0)).toBe(50);
    expect(c.end(51, 0)).toBe(51);
  });
  it("freezes on pause, steps and plays back to live", () => {
    const c = new HistoryCursor(100);
    c.pause(100);
    expect(c.end(120, 0)).toBe(100);
    c.step(-1000, 120, 0);
    expect(c.end(120, 0)).toBe(90);
    c.play();
    c.speed = 4;
    c.advance(500, 120);
    expect(c.end(120, 0)).toBe(110);
    c.advance(1000, 120);
    expect(c.live).toBe(true);
  });
  it("toggle pauses then resumes playback", () => {
    const c = new HistoryCursor(100);
    c.toggle(10);
    expect(c.live).toBe(false);
    expect(c.playing).toBe(false);
    c.toggle(10);
    expect(c.playing).toBe(true);
    c.goLive();
    expect(c.live).toBe(true);
  });
  it("never leaves the ring bounds", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.constantFrom("seek", "step", "adv"), fc.integer({ min: -5000, max: 5000 }))),
        fc.integer({ min: 0, max: 1000 }),
        (ops, tail) => {
          const head = tail + 500;
          const c = new HistoryCursor(100);
          c.pause(head);
          c.play();
          for (const [op, n] of ops) {
            if (op === "seek") c.seek(n, head, tail);
            else if (op === "step") c.step(n * 10, head, tail);
            else c.advance(Math.abs(n), head);
            const e = c.end(head, tail);
            expect(e).toBeGreaterThanOrEqual(tail);
            expect(e).toBeLessThanOrEqual(head);
          }
        },
      ),
    );
  });
});

describe("scrub track mapping", () => {
  it("spans the recorded history, not the buffer capacity", () => {
    expect(scrubFraction(100, 100, 0)).toBe(1);
    expect(scrubFraction(0, 100, 0)).toBe(0);
    expect(scrubFraction(20, 100, 0)).toBeCloseTo(0.2);
    expect(scrubFraction(5000, 9000, 1000)).toBeCloseTo(0.5);
    expect(scrubFraction(-1, -1, 0)).toBe(1); // nothing recorded yet
    expect(seqAtFraction(0.2, 100, 0)).toBe(20);
    expect(seqAtFraction(1.5, 100, 0)).toBe(100);
    expect(seqAtFraction(-1, 9000, 1000)).toBe(1000);
  });

  it("round-trips a column through the track", () => {
    for (const [head, tail] of [
      [80, 0],
      [17999, 0],
      [30000, 12001],
    ] as const)
      for (let seq = tail; seq <= head; seq += Math.max(1, Math.floor((head - tail) / 13)))
        expect(seqAtFraction(scrubFraction(seq, head, tail), head, tail)).toBe(seq);
  });
});
