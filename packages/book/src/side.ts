/** A price level: [price, size]. Sizes are in base units (BTC, ETH, …). */
export type Level = readonly [price: number, size: number];

export type Side = "bid" | "ask";

/**
 * One side of an L2 book: a sorted price array (best first) plus a price → size map.
 *
 * Insert and delete are O(log n) to find + O(n) to splice. Books here hold at most a few thousand
 * levels and change a few hundred times per update, so a flat array beats a tree on every
 * benchmark that matters (it is cache-friendly and `levels(n)` is a slice, not a walk).
 */
export class SideBook {
  readonly side: Side;
  private readonly prices: number[] = [];
  private readonly sizes = new Map<number, number>();

  constructor(side: Side) {
    this.side = side;
  }

  get depth(): number {
    return this.prices.length;
  }

  /** True when `a` is a better price than `b` on this side. */
  better(a: number, b: number): boolean {
    return this.side === "bid" ? a > b : a < b;
  }

  /** Index where `price` is or would be inserted (best-first order). */
  private search(price: number): number {
    let lo = 0;
    let hi = this.prices.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.better(this.prices[mid]!, price)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Set the size at a price. A size of 0 (or less, or NaN) removes the level. */
  set(price: number, size: number): void {
    if (!Number.isFinite(price)) return;
    const exists = this.sizes.has(price);
    if (!(size > 0)) {
      if (!exists) return;
      this.sizes.delete(price);
      const i = this.search(price);
      if (this.prices[i] === price) this.prices.splice(i, 1);
      return;
    }
    this.sizes.set(price, size);
    if (!exists) this.prices.splice(this.search(price), 0, price);
  }

  get(price: number): number {
    return this.sizes.get(price) ?? 0;
  }

  best(): number | undefined {
    return this.prices[0];
  }

  /** Price at depth index `i` (0 = best). */
  priceAt(i: number): number | undefined {
    return this.prices[i];
  }

  clear(): void {
    this.prices.length = 0;
    this.sizes.clear();
  }

  /** The best `n` levels, best first. */
  levels(n = Infinity): Level[] {
    const k = Math.min(n, this.prices.length);
    const out: Level[] = new Array(k);
    for (let i = 0; i < k; i++) {
      const p = this.prices[i]!;
      out[i] = [p, this.sizes.get(p)!];
    }
    return out;
  }

  /** Remove every level worse than the `keep` best ones. */
  truncate(keep: number): void {
    if (this.prices.length <= keep) return;
    for (let i = keep; i < this.prices.length; i++) this.sizes.delete(this.prices[i]!);
    this.prices.length = keep;
  }

  /** Remove levels that are at or through `limit` (used to repair a crossed book). */
  removeThrough(limit: number): number {
    let n = 0;
    while (this.prices.length > 0 && !this.better(limit, this.prices[0]!)) {
      this.sizes.delete(this.prices.shift()!);
      n++;
    }
    return n;
  }

  /** Total size of all levels with price in [lo, hi]. */
  sumBetween(lo: number, hi: number): number {
    let s = 0;
    for (const p of this.prices) if (p >= lo && p <= hi) s += this.sizes.get(p)!;
    return s;
  }

  /** Visit every level, best first. */
  forEach(fn: (price: number, size: number) => void): void {
    for (const p of this.prices) fn(p, this.sizes.get(p)!);
  }
}
