import type { FootprintCandle, Imbalance, Level, StackedImbalance, Trade } from "./types.js";

export interface FootprintOptions {
  /** Candle length in ms, e.g. 60_000 for one minute. */
  timeframe: number;
  /** Height of one price row, e.g. 10 for $10 rows on BTC. Use the tick size for raw rows. */
  rowSize: number;
}

/** Row index of a price. Integer keys avoid floating-point drift (0.1 + 0.2 problems). */
export function rowKey(price: number, rowSize: number): number {
  // The small epsilon keeps exact row edges (e.g. 100.0 with rowSize 0.1) in their own row.
  return Math.floor(price / rowSize + 1e-9);
}

/** Lower edge of a row, rounded to the precision of the row size. */
export function rowPrice(key: number, rowSize: number): number {
  const decimals = decimalsOf(rowSize);
  return Number((key * rowSize).toFixed(decimals));
}

export function decimalsOf(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const s = x.toString();
  if (s.includes("e-")) return Number(s.split("e-")[1]);
  const dot = s.indexOf(".");
  return dot < 0 ? 0 : s.length - dot - 1;
}

interface Working {
  candle: FootprintCandle;
  rows: Map<number, Level>;
  running: number;
}

function open(t: Trade, start: number, timeframe: number): Working {
  return {
    candle: {
      openTime: start,
      closeTime: start + timeframe,
      open: t.price,
      high: t.price,
      low: t.price,
      close: t.price,
      levels: [],
      volume: 0,
      buyVolume: 0,
      sellVolume: 0,
      delta: 0,
      minDelta: 0,
      maxDelta: 0,
      trades: 0,
      poc: t.price,
    },
    rows: new Map(),
    running: 0,
  };
}

function finish(w: Working): FootprintCandle {
  const c = w.candle;
  c.levels = [...w.rows.values()].sort((a, b) => a.price - b.price);
  let best = -1;
  for (const l of c.levels) {
    const v = l.bid + l.ask;
    if (v > best) {
      best = v;
      c.poc = l.price;
    }
  }
  return c;
}

/**
 * Group trades into footprint candles. Trades must be sorted by time (ties keep input order).
 * Empty time buckets produce no candle.
 */
export function buildFootprint(trades: Iterable<Trade>, opts: FootprintOptions): FootprintCandle[] {
  const { timeframe, rowSize } = opts;
  if (!(timeframe > 0)) throw new RangeError("timeframe must be > 0");
  if (!(rowSize > 0)) throw new RangeError("rowSize must be > 0");
  const out: FootprintCandle[] = [];
  let w: Working | null = null;
  let lastTime = -Infinity;
  for (const t of trades) {
    if (t.time < lastTime) throw new RangeError("trades must be sorted by time");
    lastTime = t.time;
    if (!(t.qty > 0) || !Number.isFinite(t.price)) continue;
    const start = Math.floor(t.time / timeframe) * timeframe;
    if (!w || start !== w.candle.openTime) {
      if (w) out.push(finish(w));
      w = open(t, start, timeframe);
    }
    const c = w.candle;
    if (t.price > c.high) c.high = t.price;
    if (t.price < c.low) c.low = t.price;
    c.close = t.price;
    c.trades += 1;
    c.volume += t.qty;
    const key = rowKey(t.price, rowSize);
    let row = w.rows.get(key);
    if (!row) {
      row = { price: rowPrice(key, rowSize), bid: 0, ask: 0 };
      w.rows.set(key, row);
    }
    if (t.isBuyerMaker) {
      row.bid += t.qty;
      c.sellVolume += t.qty;
      w.running -= t.qty;
    } else {
      row.ask += t.qty;
      c.buyVolume += t.qty;
      w.running += t.qty;
    }
    if (w.running < c.minDelta) c.minDelta = w.running;
    if (w.running > c.maxDelta) c.maxDelta = w.running;
  }
  if (w) out.push(finish(w));
  for (const c of out) c.delta = c.buyVolume - c.sellVolume;
  return out;
}

export interface ImbalanceOptions {
  /** Own volume must be at least ratio x the diagonal opposite volume. Default 3 (300 %). */
  ratio?: number;
  /** Ignore rows thinner than this. Default 0. */
  minVolume?: number;
  /** Row size used to build the candle; needed to find the diagonal neighbour. */
  rowSize: number;
}

/**
 * Diagonal imbalances inside one candle.
 *
 * Buyers lift the ask one row above where sellers hit the bid, so the honest comparison is diagonal:
 * ask at row p against bid at row p - 1 (buy imbalance), and bid at row p against ask at row p + 1
 * (sell imbalance). A missing diagonal row counts as zero volume, so the ratio is Infinity.
 */
export function findImbalances(candle: FootprintCandle, opts: ImbalanceOptions): Imbalance[] {
  const ratio = opts.ratio ?? 3;
  const minVolume = opts.minVolume ?? 0;
  const byKey = new Map<number, Level>();
  for (const l of candle.levels) byKey.set(rowKey(l.price, opts.rowSize), l);
  const out: Imbalance[] = [];
  for (const [key, l] of byKey) {
    const below = byKey.get(key - 1)?.bid ?? 0;
    if (l.ask > 0 && l.ask >= minVolume && l.ask >= ratio * below) {
      out.push({ price: l.price, side: "buy", ratio: below > 0 ? l.ask / below : Infinity, volume: l.ask });
    }
    const above = byKey.get(key + 1)?.ask ?? 0;
    if (l.bid > 0 && l.bid >= minVolume && l.bid >= ratio * above) {
      out.push({ price: l.price, side: "sell", ratio: above > 0 ? l.bid / above : Infinity, volume: l.bid });
    }
  }
  return out.sort((a, b) => a.price - b.price || (a.side < b.side ? -1 : 1));
}

/**
 * Runs of at least `minCount` imbalances of the same side on consecutive rows.
 * A stack of buy imbalances is a zone where buyers kept lifting offers on the way up.
 */
export function findStackedImbalances(
  imbalances: Imbalance[],
  rowSize: number,
  minCount = 3,
): StackedImbalance[] {
  const out: StackedImbalance[] = [];
  for (const side of ["buy", "sell"] as const) {
    const keys = [...new Set(imbalances.filter((i) => i.side === side).map((i) => rowKey(i.price, rowSize)))].sort(
      (a, b) => a - b,
    );
    let runStart = 0;
    for (let i = 1; i <= keys.length; i++) {
      const broken = i === keys.length || keys[i]! !== keys[i - 1]! + 1;
      if (broken) {
        const count = i - runStart;
        if (count >= minCount) {
          out.push({ side, from: rowPrice(keys[runStart]!, rowSize), to: rowPrice(keys[i - 1]!, rowSize), count });
        }
        runStart = i;
      }
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/** Re-bucket an existing candle to a coarser row size (must be a whole multiple of the old one). */
export function regroupRows(candle: FootprintCandle, fromRow: number, toRow: number): FootprintCandle {
  const m = toRow / fromRow;
  if (Math.abs(m - Math.round(m)) > 1e-9 || m < 1) throw new RangeError("toRow must be a whole multiple of fromRow");
  const rows = new Map<number, Level>();
  for (const l of candle.levels) {
    const key = rowKey(l.price + fromRow / 2, toRow);
    const r = rows.get(key) ?? { price: rowPrice(key, toRow), bid: 0, ask: 0 };
    r.bid += l.bid;
    r.ask += l.ask;
    rows.set(key, r);
  }
  const levels = [...rows.values()].sort((a, b) => a.price - b.price);
  let poc = levels[0]?.price ?? candle.poc;
  let best = -1;
  for (const l of levels) {
    if (l.bid + l.ask > best) {
      best = l.bid + l.ask;
      poc = l.price;
    }
  }
  return { ...candle, levels, poc };
}
