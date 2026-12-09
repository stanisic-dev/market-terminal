export * from "./types.js";
export * from "./symbols.js";
export * from "./socket.js";
export * from "./adapter.js";
export * from "./binance.js";
export * from "./bybit.js";
export * from "./hyperliquid.js";
export * from "./coalesce.js";
export * from "./replay.js";

import { BinanceAdapter } from "./binance.js";
import { BybitAdapter } from "./bybit.js";
import { HyperliquidAdapter } from "./hyperliquid.js";
import type { AdapterOptions, VenueAdapter } from "./adapter.js";
import type { Venue } from "./types.js";

export function createAdapter(venue: Venue, opts: AdapterOptions = {}): VenueAdapter {
  switch (venue) {
    case "binance":
      return new BinanceAdapter(opts);
    case "bybit":
      return new BybitAdapter(opts);
    case "hyperliquid":
      return new HyperliquidAdapter(opts);
  }
}
