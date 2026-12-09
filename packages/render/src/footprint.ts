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
  late = 0;

  constructor(
    public timeframe: number,
    public rowSize: number,
    private readonly maxCandles = 240,
  ) {}

  push(t: Trade): void {
    const start = Math.floor(t.time / this.timeframe) * this.timeframe;
    if (start < this.openStart) {
      this.late++;
      return;
    }
    if (start >= this.openStart + 2 * this.timeframe) {
      // a new bucket: the oldest live bucket becomes final
      const keepFrom = start - this.timeframe;
      const done = this.open.filter((x) => x.time < keepFrom);
      if (done.length) this.closed.push(...this.build(done));
      this.open = this.open.filter((x) => x.time >= keepFrom);
      this.openStart = Number.isFinite(this.openStart) ? keepFrom : start;
      if (this.closed.length > this.maxCandles) this.closed.splice(0, this.closed.length - this.maxCandles);
    }
    this.open.push(t);
  }

  private build(trades: Trade[]): FootprintCandle[] {
    const sorted = trades.slice().sort((a, b) => a.time - b.time);
    return buildFootprint(sorted, { timeframe: this.timeframe, rowSize: this.rowSize });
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
