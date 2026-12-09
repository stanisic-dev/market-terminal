import { SideBook, type Level } from "./side.js";

/** An L2 order book: bids and asks keyed by price, with best-first access. */
export class L2Book {
  readonly bids = new SideBook("bid");
  readonly asks = new SideBook("ask");
  /** Venue update id (or time) of the last applied message. */
  lastUpdateId = 0;
  /** Exchange time of the last applied message, ms. */
  lastTime = 0;

  /** Replace the whole book. */
  applySnapshot(bids: Iterable<Level>, asks: Iterable<Level>, updateId = 0, time = 0): void {
    this.bids.clear();
    this.asks.clear();
    for (const [p, q] of bids) this.bids.set(p, q);
    for (const [p, q] of asks) this.asks.set(p, q);
    this.lastUpdateId = updateId;
    this.lastTime = time;
  }

  /** Apply absolute sizes per price; size 0 removes the level (every venue here uses that convention). */
  applyDelta(bids: Iterable<Level>, asks: Iterable<Level>, updateId = this.lastUpdateId, time = this.lastTime): void {
    for (const [p, q] of bids) this.bids.set(p, q);
    for (const [p, q] of asks) this.asks.set(p, q);
    this.lastUpdateId = updateId;
    this.lastTime = time;
  }

  clear(): void {
    this.bids.clear();
    this.asks.clear();
    this.lastUpdateId = 0;
    this.lastTime = 0;
  }

  bestBid(): number | undefined {
    return this.bids.best();
  }

  bestAsk(): number | undefined {
    return this.asks.best();
  }

  mid(): number | undefined {
    const b = this.bids.best();
    const a = this.asks.best();
    return b === undefined || a === undefined ? undefined : (a + b) / 2;
  }

  spread(): number | undefined {
    const b = this.bids.best();
    const a = this.asks.best();
    return b === undefined || a === undefined ? undefined : a - b;
  }

  /** Spread in basis points of the mid. */
  spreadBps(): number | undefined {
    const s = this.spread();
    const m = this.mid();
    return s === undefined || m === undefined || m === 0 ? undefined : (s / m) * 1e4;
  }

  isCrossed(): boolean {
    const b = this.bids.best();
    const a = this.asks.best();
    return b !== undefined && a !== undefined && b >= a;
  }

  /** Both sides present and not crossed. */
  isValid(): boolean {
    return this.bids.depth > 0 && this.asks.depth > 0 && !this.isCrossed();
  }

  /** Keep at most `n` levels per side. */
  truncate(n: number): void {
    this.bids.truncate(n);
    this.asks.truncate(n);
  }

  /**
   * Resting size per price row, for a heatmap column. Row `i` covers prices
   * [origin + i·rowSize, origin + (i+1)·rowSize). Bids and asks go into separate arrays so the
   * renderer can colour them; levels outside the window are ignored. `out*` are zeroed first.
   */
  depthGrid(origin: number, rowSize: number, outBids: Float32Array, outAsks: Float32Array): void {
    outBids.fill(0);
    outAsks.fill(0);
    const rows = outBids.length;
    const put = (out: Float32Array) => (p: number, q: number) => {
      const r = Math.floor((p - origin) / rowSize + 1e-9);
      if (r >= 0 && r < rows) out[r]! += q;
    };
    this.bids.forEach(put(outBids));
    this.asks.forEach(put(outAsks));
  }

  /** The best `n` levels of each side. */
  top(n: number): { bids: Level[]; asks: Level[] } {
    return { bids: this.bids.levels(n), asks: this.asks.levels(n) };
  }
}
