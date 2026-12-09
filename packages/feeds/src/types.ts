import type { Level } from "@market-terminal/book";

export type Venue = "binance" | "bybit" | "hyperliquid";
export const VENUES: readonly Venue[] = ["binance", "bybit", "hyperliquid"];

/** Aggressor side of a trade: "buy" lifted the ask, "sell" hit the bid. */
export type Aggressor = "buy" | "sell";

/** Order-book change after the venue's own sequencing rules were checked. */
export interface BookEvent {
  type: "book";
  venue: Venue;
  symbol: string;
  /** Exchange time, ms. */
  ts: number;
  /** `snapshot` replaces the book, `delta` sets absolute sizes (0 = remove). */
  kind: "snapshot" | "delta";
  bids: Level[];
  asks: Level[];
}

export interface TradeEvent {
  type: "trade";
  venue: Venue;
  symbol: string;
  ts: number;
  price: number;
  /** Base-asset quantity. */
  qty: number;
  side: Aggressor;
}

export interface LiquidationEvent {
  type: "liquidation";
  venue: Venue;
  symbol: string;
  ts: number;
  price: number;
  qty: number;
  /** Which position was closed by force. A liquidated long is a forced sell. */
  liquidated: "long" | "short";
}

export interface TickerEvent {
  type: "ticker";
  venue: Venue;
  symbol: string;
  ts: number;
  mark?: number;
  index?: number;
  /** Funding rate for one interval, as a fraction (0.0001 = 0.01 %). */
  funding?: number;
  fundingIntervalHours?: number;
  nextFundingTime?: number;
  openInterest?: number;
}

export type ConnectionState = "connecting" | "syncing" | "live" | "reconnecting" | "down" | "stopped";

export interface StatusEvent {
  type: "status";
  venue: Venue;
  ts: number;
  state: ConnectionState;
  detail?: string;
}

/** A sequence break: the book was dropped and is being rebuilt. */
export interface GapEvent {
  type: "gap";
  venue: Venue;
  ts: number;
  detail: string;
}

export type MarketEvent = BookEvent | TradeEvent | LiquidationEvent | TickerEvent;
export type FeedEvent = MarketEvent | StatusEvent | GapEvent;

export type FeedListener = (e: FeedEvent) => void;

/** Funding normalised to an 8-hour rate, the unit most traders compare in. */
export function funding8h(t: Pick<TickerEvent, "funding" | "fundingIntervalHours">): number | undefined {
  if (t.funding === undefined) return undefined;
  const h = t.fundingIntervalHours ?? 8;
  return (t.funding * 8) / h;
}
