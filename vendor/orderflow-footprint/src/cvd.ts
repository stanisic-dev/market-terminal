import type { FootprintCandle } from "./types.js";

export interface CvdPoint {
  time: number;
  delta: number;
  /** Cumulative delta at the close of the candle. */
  cvd: number;
  /** Cumulative delta range inside the candle (from minDelta / maxDelta). */
  low: number;
  high: number;
}

export interface CvdOptions {
  /**
   * Reset the running total at the start of each session. Pass the session length in ms
   * (86_400_000 for a UTC day) or leave it out for one running total.
   */
  sessionMs?: number;
}

/** Delta per candle and cumulative volume delta (CVD) across candles. */
export function cumulativeDelta(candles: FootprintCandle[], opts: CvdOptions = {}): CvdPoint[] {
  const out: CvdPoint[] = [];
  let total = 0;
  let session = Number.NaN;
  for (const c of candles) {
    if (opts.sessionMs) {
      const s = Math.floor(c.openTime / opts.sessionMs);
      if (s !== session) {
        session = s;
        total = 0;
      }
    }
    const start = total;
    total += c.delta;
    out.push({ time: c.openTime, delta: c.delta, cvd: total, low: start + c.minDelta, high: start + c.maxDelta });
  }
  return out;
}

export interface Divergence {
  index: number;
  time: number;
  kind: "bearish" | "bullish";
}

/**
 * Simple price / CVD divergence over a lookback window: price makes a new high but CVD does not
 * (bearish), or price makes a new low but CVD does not (bullish). It is a description of the
 * tape, not a trading signal.
 */
export function findDivergences(candles: FootprintCandle[], cvd: CvdPoint[], lookback = 20): Divergence[] {
  const out: Divergence[] = [];
  for (let i = lookback; i < candles.length; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    let cHi = -Infinity;
    let cLo = Infinity;
    for (let j = i - lookback; j < i; j++) {
      hi = Math.max(hi, candles[j]!.high);
      lo = Math.min(lo, candles[j]!.low);
      cHi = Math.max(cHi, cvd[j]!.cvd);
      cLo = Math.min(cLo, cvd[j]!.cvd);
    }
    const c = candles[i]!;
    const v = cvd[i]!.cvd;
    if (c.high > hi && v < cHi) out.push({ index: i, time: c.openTime, kind: "bearish" });
    else if (c.low < lo && v > cLo) out.push({ index: i, time: c.openTime, kind: "bullish" });
  }
  return out;
}
