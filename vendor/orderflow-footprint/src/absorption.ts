import type { FootprintCandle } from "./types.js";

export interface AbsorptionOptions {
  rowSize: number;
  /** How many rows at the candle's extreme are checked. Default 3. */
  edgeRows?: number;
  /**
   * Aggressive volume per edge row must be at least this many times the average one-sided volume
   * ((bid + ask) / 2) of the other rows of the candle. Default 2.
   */
  volumeMultiple?: number;
  /** Ignore edges thinner than this (base asset). Default 0. */
  minVolume?: number;
  /** Candles after the event that must not trade through the extreme. Default 3. */
  confirmBars?: number;
  /** Rows of slack allowed when checking "no progress". Default 0. */
  toleranceRows?: number;
}

export interface Absorption {
  index: number;
  time: number;
  /** The extreme that held. */
  price: number;
  /**
   * "bid": heavy selling into the low was absorbed by resting buyers.
   * "ask": heavy buying into the high was absorbed by resting sellers.
   */
  side: "bid" | "ask";
  /** Aggressive volume traded into the edge rows. */
  volume: number;
  /** (volume / edgeRows) / average one-sided volume of the non-edge rows. */
  multiple: number;
  /** True when the next `confirmBars` candles exist and did not trade through the extreme. */
  confirmed: boolean;
}

/**
 * Absorption heuristic: a lot of aggressive volume hits one extreme of a candle and price does not
 * continue through it afterwards. Heavy selling at the low that fails to push lower means someone
 * passive soaked it up. Events without enough later candles are returned with `confirmed: false`.
 */
export function findAbsorption(candles: FootprintCandle[], opts: AbsorptionOptions): Absorption[] {
  const edge = opts.edgeRows ?? 3;
  const mult = opts.volumeMultiple ?? 2;
  const minVolume = opts.minVolume ?? 0;
  const confirmBars = opts.confirmBars ?? 3;
  const tol = (opts.toleranceRows ?? 0) * opts.rowSize;
  const out: Absorption[] = [];

  candles.forEach((c, i) => {
    const n = c.levels.length;
    if (n < edge + 1) return; // a candle that is all edge has no "rest" to compare with
    const restRows = n - edge;
    const later = candles.slice(i + 1, i + 1 + confirmBars);
    const complete = later.length === confirmBars;

    const total = (ls: typeof c.levels) => ls.reduce((s, l) => s + l.bid + l.ask, 0);
    const ratio = (edgeVol: number, rest: number) => (rest > 0 ? edgeVol / edge / (rest / 2 / restRows) : Infinity);

    const lowSold = c.levels.slice(0, edge).reduce((s, l) => s + l.bid, 0);
    const lowMultiple = ratio(lowSold, total(c.levels.slice(edge)));
    if (lowSold > 0 && lowSold >= minVolume && lowMultiple >= mult) {
      const held = later.every((x) => x.low >= c.low - tol);
      if (held) {
        out.push({ index: i, time: c.openTime, price: c.low, side: "bid", volume: lowSold, multiple: lowMultiple, confirmed: complete });
      }
    }

    const highBought = c.levels.slice(n - edge).reduce((s, l) => s + l.ask, 0);
    const highMultiple = ratio(highBought, total(c.levels.slice(0, n - edge)));
    if (highBought > 0 && highBought >= minVolume && highMultiple >= mult) {
      const held = later.every((x) => x.high <= c.high + tol);
      if (held) {
        out.push({ index: i, time: c.openTime, price: c.high, side: "ask", volume: highBought, multiple: highMultiple, confirmed: complete });
      }
    }
  });
  return out;
}
