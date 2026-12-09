import type { BookEvent, Venue } from "./types.js";

interface Pending {
  kind: "snapshot" | "delta";
  symbol: string;
  ts: number;
  bids: Map<number, number>;
  asks: Map<number, number>;
}

/**
 * Merge a burst of book events per venue into one event per flush. Deltas carry absolute sizes, so
 * "last write wins" per price is lossless for the book state at flush time; a snapshot in the
 * window turns the whole window into a snapshot. Used by the recorder (smaller files) and by the
 * worker when the UI cannot keep up with a venue that pushes every 10 ms.
 */
export class BookCoalescer {
  private pending = new Map<Venue, Pending>();

  add(e: BookEvent): void {
    let p = this.pending.get(e.venue);
    if (!p || e.kind === "snapshot") {
      p = { kind: e.kind, symbol: e.symbol, ts: e.ts, bids: new Map(), asks: new Map() };
      this.pending.set(e.venue, p);
    }
    p.ts = e.ts;
    for (const [px, q] of e.bids) p.bids.set(px, q);
    for (const [px, q] of e.asks) p.asks.set(px, q);
  }

  get size(): number {
    return this.pending.size;
  }

  /** One event per venue that had updates, then clear. Snapshots drop zero-size levels. */
  flush(): BookEvent[] {
    const out: BookEvent[] = [];
    for (const [venue, p] of this.pending) {
      const keep = (m: Map<number, number>) => [...m].filter(([, q]) => p.kind === "delta" || q > 0);
      out.push({
        type: "book",
        venue,
        symbol: p.symbol,
        ts: p.ts,
        kind: p.kind,
        bids: keep(p.bids),
        asks: keep(p.asks),
      });
    }
    this.pending.clear();
    return out;
  }
}
