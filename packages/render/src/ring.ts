/** One heatmap column: resting size per price row at one moment, plus the top of book. */
export interface Column {
  /** Exchange time of the column, ms. */
  time: number;
  /** Price of row 0's lower edge. */
  origin: number;
  bids: Float32Array;
  asks: Float32Array;
  bestBid: number;
  bestAsk: number;
  /** Last traded price at the column time (NaN when none yet). */
  last: number;
}

/**
 * Fixed-capacity ring of heatmap columns stored in two flat Float32Arrays. Pushing never
 * allocates: the oldest column's slot is overwritten in place. Every column gets a monotonically
 * increasing sequence number, which is how renderers know what they already painted.
 */
export class ColumnRing {
  readonly capacity: number;
  readonly rows: number;
  private readonly bids: Float32Array;
  private readonly asks: Float32Array;
  private readonly meta: Float64Array; // time, origin, bestBid, bestAsk, last
  private next = 0; // sequence number of the next push

  constructor(capacity: number, rows: number) {
    if (!(capacity > 0 && rows > 0)) throw new RangeError("capacity and rows must be > 0");
    this.capacity = capacity;
    this.rows = rows;
    this.bids = new Float32Array(capacity * rows);
    this.asks = new Float32Array(capacity * rows);
    this.meta = new Float64Array(capacity * 5);
  }

  /** Sequence number of the newest column, or -1 when empty. */
  get head(): number {
    return this.next - 1;
  }

  /** Sequence number of the oldest column still held. */
  get tail(): number {
    return Math.max(0, this.next - this.capacity);
  }

  get length(): number {
    return Math.min(this.next, this.capacity);
  }

  has(seq: number): boolean {
    return seq >= this.tail && seq <= this.head;
  }

  push(c: Column): number {
    if (c.bids.length !== this.rows || c.asks.length !== this.rows) throw new RangeError("column row count mismatch");
    const slot = this.next % this.capacity;
    this.bids.set(c.bids, slot * this.rows);
    this.asks.set(c.asks, slot * this.rows);
    const m = slot * 5;
    this.meta[m] = c.time;
    this.meta[m + 1] = c.origin;
    this.meta[m + 2] = c.bestBid;
    this.meta[m + 3] = c.bestAsk;
    this.meta[m + 4] = c.last;
    return this.next++;
  }

  /** Zero-copy views of a held column. Valid until the slot is overwritten. */
  get(seq: number): Column | undefined {
    if (!this.has(seq)) return undefined;
    const slot = seq % this.capacity;
    const m = slot * 5;
    return {
      time: this.meta[m]!,
      origin: this.meta[m + 1]!,
      bestBid: this.meta[m + 2]!,
      bestAsk: this.meta[m + 3]!,
      last: this.meta[m + 4]!,
      bids: this.bids.subarray(slot * this.rows, (slot + 1) * this.rows),
      asks: this.asks.subarray(slot * this.rows, (slot + 1) * this.rows),
    };
  }

  time(seq: number): number {
    return this.has(seq) ? this.meta[(seq % this.capacity) * 5]! : Number.NaN;
  }

  /** Newest sequence whose time is ≤ t (binary search), or -1. */
  seqAt(t: number): number {
    let lo = this.tail;
    let hi = this.head;
    if (hi < lo || this.time(lo) > t) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (this.time(mid) <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  clear(): void {
    this.next = 0;
  }
}

/** Generic fixed-size ring for small records (trades, liquidations). */
export class Ring<T> {
  private buf: (T | undefined)[];
  private start = 0;
  private n = 0;

  constructor(readonly capacity: number) {
    if (!(capacity > 0)) throw new RangeError("capacity must be > 0");
    this.buf = new Array(capacity);
  }

  get length(): number {
    return this.n;
  }

  push(x: T): void {
    const i = (this.start + this.n) % this.capacity;
    this.buf[i] = x;
    if (this.n < this.capacity) this.n++;
    else this.start = (this.start + 1) % this.capacity;
  }

  /** i = 0 is the oldest. */
  at(i: number): T | undefined {
    if (i < 0 || i >= this.n) return undefined;
    return this.buf[(this.start + i) % this.capacity];
  }

  last(): T | undefined {
    return this.at(this.n - 1);
  }

  /** Newest first, up to `max`, optionally filtered. */
  latest(max: number, keep: (x: T) => boolean = () => true): T[] {
    const out: T[] = [];
    for (let i = this.n - 1; i >= 0 && out.length < max; i--) {
      const x = this.at(i)!;
      if (keep(x)) out.push(x);
    }
    return out;
  }

  /** Oldest first. */
  toArray(): T[] {
    const out: T[] = [];
    for (let i = 0; i < this.n; i++) out.push(this.at(i)!);
    return out;
  }

  clear(): void {
    this.start = 0;
    this.n = 0;
    this.buf = new Array(this.capacity);
  }
}
