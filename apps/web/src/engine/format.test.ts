import { describe, expect, it } from "vitest";
import * as f from "./format.js";

describe("format", () => {
  it("prints a dash for missing numbers", () => {
    for (const fn of [f.bps, f.signedBps, f.pct, f.qty, f.usd, f.rate, f.clock]) expect(fn(Number.NaN)).toBe(f.dash);
    expect(f.price(Number.NaN, 2)).toBe(f.dash);
  });
  it("formats prices with grouping and fixed decimals", () => {
    expect(f.price(48703.4, 1)).toBe("48,703.4");
    expect(f.price(1.5, 3)).toBe("1.500");
  });
  it("signs basis points and percents", () => {
    expect(f.signedBps(0.71)).toBe("+0.7");
    expect(f.signedBps(-2.04)).toBe("-2.0");
    expect(f.signedBps(0)).toBe("0.0");
    expect(f.pct(0.0001)).toBe("+0.0100%");
    expect(f.pct(-0.12, 1)).toBe("-12.0%");
  });
  it("compacts quantities and dollars", () => {
    expect(f.qty(0.01234)).toBe("0.0123");
    expect(f.qty(12.345)).toBe("12.35");
    expect(f.qty(250)).toBe("250");
    expect(f.qty(12_500)).toBe("12.5k");
    expect(f.qty(3_400_000)).toBe("3.40M");
    expect(f.usd(950)).toBe("$950");
    expect(f.usd(12_500)).toBe("$12.5k");
    expect(f.usd(2_500_000)).toBe("$2.50M");
    expect(f.usd(1.2e9)).toBe("$1.20B");
  });
  it("prints rates, clocks and offsets", () => {
    expect(f.rate(12.34)).toBe("12.3");
    expect(f.rate(345.6)).toBe("346");
    expect(f.clock(Date.UTC(2026, 0, 1, 9, 5, 7))).toBe("09:05:07");
    expect(f.ago(65_000)).toBe("-1:05");
    expect(f.ago(-10)).toBe("-0:00");
  });
  it("measures each mid against the venue average", () => {
    const d = f.midDeviation([100, 100.02, Number.NaN, 99.98]);
    expect(d[0]).toBeCloseTo(0, 6);
    expect(d[1]).toBeCloseTo(2, 6);
    expect(d[2]).toBeNaN();
    expect(d[3]).toBeCloseTo(-2, 6);
    expect(f.midDeviation([Number.NaN])).toEqual([Number.NaN]);
  });
});
