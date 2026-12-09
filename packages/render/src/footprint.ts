import { buildFootprint, type FootprintCandle, type Trade } from "orderflow-footprint";

/**
 * Streaming wrapper around orderflow-footprint's batch `buildFootprint`. Closed candles are kept;
 * only the newest two buckets are rebuilt from their trades, so a trade that arrives late from a
 * slower venue still lands in the right candle. Cost per update is O(trades in two candles).
 */
export class LiveFootprint {
  private closed: FootprintCandle[] = [];
  private open: Trade[] = []; // trades of the last two buckets, unsorted
  private openStart = -Infinity; // start of the older of the two live buckets
  /** Trades fetched over REST (sorted), kept so later, older batches rebuild their candles cleanly. */
  private hist: Trade[] = [];
  /** Newest backfilled trade time; live trades at or before it are duplicates. */
  private histEnd = -Infinity;
  /** Start of the bucket of the first live trade (Infinity until one arrives). */
  private liveStart = Infinity;
  private seeding = false;
  late = 0;

  constructor(
    public timeframe: number,
    public rowSize: number,
    private readonly maxCandles = 240,
  ) {}

  push(t: Trade): void {
    if (t.time <= this.histEnd) {
      this.late++;
      return;
    }
    const start = Math.floor(t.time / this.timeframe) * this.timeframe;
    if (start < this.openStart) {
      this.late++;
      return;
    }
    if (!this.seeding && start < this.liveStart) this.liveStart = start;
    if (start >= this.openStart + 2 * this.timeframe) {
      // a new bucket: the oldest live bucket becomes final
      const keepFrom = start - this.timeframe;
      const done = this.open.filter((x) => x.time < keepFrom);
      if (done.length) this.closed.push(...this.build(done));
      this.open = this.open.filter((x) => x.time >= keepFrom);
      this.openStart = Number.isFinite(this.openStart) ? keepFrom : start;
      this.trim();
    }
    this.open.push(t);
  }

  private build(trades: Trade[]): FootprintCandle[] {
    const sorted = trades.slice().sort((a, b) => a.time - b.time);
    return buildFootprint(sorted, { timeframe: this.timeframe, rowSize: this.rowSize });
  }

  private trim(): void {
    if (this.closed.length > this.maxCandles) this.closed.splice(0, this.closed.length - this.maxCandles);
  }

  /**
   * Adds trades fetched over REST (any order, batches may arrive newest first). Before the first
   * live trade they seed the candles, and live trades at or before the newest backfilled one are
   * then skipped. Once live trades exist, the history is rebuilt only for buckets before the first
   * live bucket, so no trade is counted twice and a batch boundary never leaves a half candle.
   * Returns the number of candles added.
   */
  backfill(trades: readonly Trade[]): number {
    if (!trades.length) return 0;
    const before = this.candles().length;
    this.hist = this.hist.concat(trades).sort((a, b) => a.time - b.time);
    if (this.liveStart === Infinity) {
      this.closed = [];
      this.open = [];
      this.openStart = -Infinity;
      this.histEnd = -Infinity;
      this.seeding = true;
      for (const t of this.hist) this.push(t);
      this.seeding = false;
      this.histEnd = this.hist[this.hist.length - 1]!.time;
    } else {
      const cut = this.liveStart;
      const older = this.hist.filter((t) => t.time < cut);
      this.closed = [...this.build(older), ...this.closed.filter((c) => c.openTime >= cut)];
      this.open = this.open.filter((t) => t.time >= cut);
      if (this.openStart < cut) this.openStart = cut;
      this.trim();
    }
    return this.candles().length - before;
  }

  candles(): FootprintCandle[] {
    return this.open.length ? [...this.closed, ...this.build(this.open)] : this.closed.slice();
  }

  get tradeCount(): number {
    return this.open.length;
  }

  reset(rowSize = this.rowSize, timeframe = this.timeframe): void {
    this.closed = [];
    this.open = [];
    this.openStart = -Infinity;
    this.hist = [];
    this.histEnd = -Infinity;
    this.liveStart = Infinity;
    this.late = 0;
    this.rowSize = rowSize;
    this.timeframe = timeframe;
  }
}

export interface Bubble {
  time: number;
  /** Volume-weighted price of the merged trades. */
  price: number;
  qty: number;
  notional: number;
  side: "buy" | "sell";
  venue: string;
}

/**
 * Merges bursts of same-side trades into one bubble (a sweep of 40 fills is one event to a
 * reader, and 40 circles on top of each other are noise). A bubble closes when the side or venue
 * changes or `windowMs` passes.
 */
export class BubbleAggregator {
  private cur: (Bubble & { pq: number }) | null = null;

  constructor(
    private readonly windowMs = 250,
    private readonly emit: (b: Bubble) => void,
  ) {}

  push(t: { time: number; price: number; qty: number; side: "buy" | "sell"; venue: string }): void {
    const c = this.cur;
    if (c && c.side === t.side && c.venue === t.venue && t.time - c.time <= this.windowMs) {
      c.qty += t.qty;
      c.pq += t.price * t.qty;
      c.price = c.pq / c.qty;
      c.notional += t.price * t.qty;
      return;
    }
    this.flush();
    this.cur = { ...t, notional: t.price * t.qty, pq: t.price * t.qty };
  }

  flush(): void {
    if (!this.cur) return;
    const { pq: _pq, ...b } = this.cur;
    this.cur = null;
    this.emit(b);
  }
}

/** Radius in px for a bubble of `notional` dollars: area ∝ notional, clamped. */
export function bubbleRadius(notional: number, ref = 50_000, min = 2, max = 26): number {
  if (!(notional > 0)) return 0;
  return Math.max(min, Math.min(max, 6 * Math.sqrt(notional / ref)));
}

/** Size buckets for the liquidation tape. */
export const LIQ_BUCKETS = [
  { id: "s", label: "< $10k", min: 0 },
  { id: "m", label: "$10k+", min: 10_000 },
  { id: "l", label: "$100k+", min: 100_000 },
  { id: "xl", label: "$1M+", min: 1_000_000 },
] as const;

export type LiqBucket = (typeof LIQ_BUCKETS)[number]["id"];

export function liqBucket(notional: number): LiqBucket {
  let id: LiqBucket = "s";
  for (const b of LIQ_BUCKETS) if (notional >= b.min) id = b.id;
  return id;
}

/** 1234567 → "1.23M", 12345 → "12.3k". */
export function compactUsd(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(a >= 1e5 ? 0 : 1)}k`;
  return v.toFixed(0);
}
