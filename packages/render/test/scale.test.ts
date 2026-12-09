import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  HEAT_DARK,
  HEAT_LIGHT,
  Normaliser,
  buildLut,
  fitColumnWidth,
  follow,
  niceStep,
  priceOfY,
  unpack,
  yOfPrice,
  zoomPrice,
} from "../src/index.js";

describe("price mapping", () => {
  it("y and price are inverses", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 1e5, noNaN: true }),
        fc.double({ min: 0.01, max: 1e3, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (top, span, k) => {
          const v = { top, bottom: top - span };
          const y = k * 800;
          expect(yOfPrice(v, priceOfY(v, y, 800), 800)).toBeCloseTo(y, 6);
        },
      ),
    );
  });

  it("follow keeps the same object while the price is in the middle band", () => {
    const v = { top: 110, bottom: 90 };
    expect(follow(v, 100)).toBe(v);
    expect(follow(v, Number.NaN)).toBe(v);
    expect(follow(v, 108.5)).toEqual({ top: 118.5, bottom: 98.5 });
  });

  it("zooms around an anchor and respects the minimum span", () => {
    const z = zoomPrice({ top: 110, bottom: 90 }, 0.5, 100, 1);
    expect(z).toEqual({ top: 105, bottom: 95 });
    expect(zoomPrice({ top: 110, bottom: 90 }, 0.001, 100, 4)).toEqual({ top: 102, bottom: 98 });
  });

  it("picks nice tick steps", () => {
    expect(niceStep(100, 10)).toBe(10);
    expect(niceStep(23, 10)).toBe(2.5);
    expect(niceStep(0.07, 7)).toBeCloseTo(0.01);
    expect(niceStep(0)).toBe(1);
    expect(niceStep(9.9, 1)).toBe(10);
  });
});

describe("Normaliser", () => {
  it("tracks a high percentile slowly and maps sizes to 0..1 on a power curve", () => {
    const n = new Normaliser(0.5, 0.5, 1);
    expect(n.intensity(5)).toBe(0);
    expect(n.update([0, 0])).toBe(0);
    n.update([1, 2, 3, 4]);
    expect(n.value).toBe(3);
    n.update([7, 7, 7, 7]);
    expect(n.value).toBe(5);
    expect(n.intensity(0)).toBe(0);
    expect(n.intensity(5)).toBe(1);
    expect(n.intensity(500)).toBe(1);
    expect(n.intensity(2)).toBeCloseTo(0.4);
    expect(new Normaliser().gamma).toBe(0.8);
    n.reset();
    expect(n.value).toBe(0);
  });
});

describe("palette", () => {
  it("builds opaque 256-entry LUTs that start and end on the stop colours", () => {
    for (const stops of [HEAT_DARK, HEAT_LIGHT]) {
      const lut = buildLut(stops);
      expect(lut.length).toBe(256);
      expect(unpack(lut[0]!)).toEqual([stops[0]![1], stops[0]![2], stops[0]![3], 255]);
      const e = stops[stops.length - 1]!;
      expect(unpack(lut[255]!)).toEqual([e[1], e[2], e[3], 255]);
    }
    expect(
      unpack(
        buildLut([
          [0, 0, 0, 0],
          [0, 10, 10, 10],
        ])[128]!,
      ),
    ).toEqual([0, 0, 0, 255]);
  });
});

describe("fitColumnWidth", () => {
  it("stretches a short history over the whole plot and leaves a long one alone", () => {
    expect(fitColumnWidth(100, 1000, 2)).toBe(10);
    expect(fitColumnWidth(500, 1000, 2)).toBe(2);
    expect(fitColumnWidth(5000, 1000, 2)).toBe(2);
    expect(fitColumnWidth(1, 1000, 2)).toBe(125); // never one giant stripe
    expect(fitColumnWidth(0, 0, 2)).toBe(2);
  });

  it("always fills at least the plot once there are minColumns columns", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 8, max: 5000 }),
        fc.integer({ min: 50, max: 4000 }),
        fc.integer({ min: 1, max: 8 }),
        (n, w, cw) => {
          const k = fitColumnWidth(n, w, cw);
          expect(k).toBeGreaterThanOrEqual(cw);
          expect(n * k).toBeGreaterThanOrEqual(w - 1e-6);
        },
      ),
    );
  });
});
