import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { HistoryCursor } from "./history.js";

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
