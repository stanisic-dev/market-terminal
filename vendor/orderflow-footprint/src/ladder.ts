import { rowKey, rowPrice } from "./footprint.js";

/** [price, quantity] pairs, as exchange depth endpoints return them. */
export type BookSide = ReadonlyArray<readonly [number, number]>;

export interface OrderBook {
  bids: BookSide;
  asks: BookSide;
}

export interface LadderRow {
  price: number;
  bid: number;
  ask: number;
  /** Volume that traded at this row (optional, from trades). */
  traded?: { bid: number; ask: number };
}

export interface Ladder {
  rows: LadderRow[];
  bestBid: number;
  bestAsk: number;
  mid: number;
  spread: number;
  /** Largest resting size on either side, handy for bar scaling. */
  maxSize: number;
  /** (sum bids - sum asks) / (sum bids + sum asks) over the rows shown, from -1 to 1. */
  imbalance: number;
}

export interface LadderOptions {
  rowSize: number;
  /** Rows shown above and below the mid. Default 15. */
  depth?: number;
}

/**
 * Group an order book into fixed price rows around the mid, highest price first, ready to draw as
 * a DOM ladder. Crossed or empty books throw: drawing them would only hide the bug upstream.
 */
export function buildLadder(book: OrderBook, opts: LadderOptions): Ladder {
  const depth = opts.depth ?? 15;
  const bestBid = Math.max(...book.bids.filter(([, q]) => q > 0).map(([p]) => p));
  const bestAsk = Math.min(...book.asks.filter(([, q]) => q > 0).map(([p]) => p));
  if (!Number.isFinite(bestBid) || !Number.isFinite(bestAsk)) throw new RangeError("book needs both sides");
  if (bestBid >= bestAsk) throw new RangeError("crossed book");
  const mid = (bestBid + bestAsk) / 2;
  const center = rowKey(mid, opts.rowSize);
  const rows = new Map<number, LadderRow>();
  for (let k = center + depth; k >= center - depth; k--) rows.set(k, { price: rowPrice(k, opts.rowSize), bid: 0, ask: 0 });
  for (const [p, q] of book.bids) {
    const r = rows.get(rowKey(p, opts.rowSize));
    if (r) r.bid += q;
  }
  for (const [p, q] of book.asks) {
    const r = rows.get(rowKey(p, opts.rowSize));
    if (r) r.ask += q;
  }
  const list = [...rows.values()];
  let sb = 0;
  let sa = 0;
  let maxSize = 0;
  for (const r of list) {
    sb += r.bid;
    sa += r.ask;
    maxSize = Math.max(maxSize, r.bid, r.ask);
  }
  return {
    rows: list,
    bestBid,
    bestAsk,
    mid,
    spread: bestAsk - bestBid,
    maxSize,
    imbalance: sb + sa > 0 ? (sb - sa) / (sb + sa) : 0,
  };
}

/** Attach the volume traded at each ladder row (e.g. from the current footprint candle). */
export function withTraded(ladder: Ladder, levels: ReadonlyArray<{ price: number; bid: number; ask: number }>, rowSize: number): Ladder {
  const byKey = new Map(ladder.rows.map((r) => [rowKey(r.price, rowSize), { ...r, traded: { bid: 0, ask: 0 } }]));
  for (const l of levels) {
    const r = byKey.get(rowKey(l.price, rowSize));
    if (r) {
      r.traded.bid += l.bid;
      r.traded.ask += l.ask;
    }
  }
  return { ...ladder, rows: [...byKey.values()] };
}
