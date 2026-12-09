import type { Venue } from "./types.js";

/** One instrument across venues, plus the grid the UI draws it on. */
export interface Instrument {
  /** Display id: "BTC", "ETH", … */
  id: string;
  name: string;
  venues: Record<Venue, string>;
  /** Price row for the heatmap and footprint, in quote currency. */
  rowSize: number;
  /** Decimals on price labels. */
  decimals: number;
  /** Trades below this notional (USD) are not drawn as bubbles. */
  minBubbleUsd: number;
}

export const INSTRUMENTS: readonly Instrument[] = [
  {
    id: "BTC",
    name: "Bitcoin",
    venues: { binance: "BTCUSDT", bybit: "BTCUSDT", hyperliquid: "BTC" },
    rowSize: 5,
    decimals: 1,
    minBubbleUsd: 2_000,
  },
  {
    id: "ETH",
    name: "Ether",
    venues: { binance: "ETHUSDT", bybit: "ETHUSDT", hyperliquid: "ETH" },
    rowSize: 0.5,
    decimals: 2,
    minBubbleUsd: 1_500,
  },
  {
    id: "SOL",
    name: "Solana",
    venues: { binance: "SOLUSDT", bybit: "SOLUSDT", hyperliquid: "SOL" },
    rowSize: 0.02,
    decimals: 3,
    minBubbleUsd: 800,
  },
  {
    id: "HYPE",
    name: "Hyperliquid",
    venues: { binance: "HYPEUSDT", bybit: "HYPEUSDT", hyperliquid: "HYPE" },
    rowSize: 0.01,
    decimals: 3,
    minBubbleUsd: 500,
  },
];

export function instrument(id: string): Instrument {
  const i = INSTRUMENTS.find((x) => x.id === id.toUpperCase());
  if (!i) throw new RangeError(`unknown instrument ${id}`);
  return i;
}
