/** One aggregated trade, as Binance publishes it (aggTrades). */
export interface Trade {
  /** Trade time, ms since epoch. */
  time: number;
  price: number;
  /** Base-asset quantity, always positive. */
  qty: number;
  /**
   * True when the buyer was the resting (maker) order, i.e. the SELLER crossed the spread.
   * That volume is "sold at the bid". False means "bought at the ask".
   */
  isBuyerMaker: boolean;
}

/** Volume traded at one price row of one candle. */
export interface Level {
  /** Lower edge of the row (row size = `rowSize` passed to the builder). */
  price: number;
  /** Volume sold into the bid (seller was the aggressor). */
  bid: number;
  /** Volume bought from the ask (buyer was the aggressor). */
  ask: number;
}

export interface FootprintCandle {
  openTime: number;
  /** Exclusive end of the candle bucket. */
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Rows sorted by price, low to high. Only rows with volume are present. */
  levels: Level[];
  volume: number;
  buyVolume: number;
  sellVolume: number;
  /** buyVolume - sellVolume. */
  delta: number;
  /** Lowest and highest running delta inside the candle. */
  minDelta: number;
  maxDelta: number;
  trades: number;
  /** Row with the most volume (lowest price wins a tie). */
  poc: number;
}

export interface Imbalance {
  price: number;
  side: "buy" | "sell";
  /** own volume / diagonal opposite volume; Infinity when the opposite row is empty. */
  ratio: number;
  volume: number;
}

export interface StackedImbalance {
  side: "buy" | "sell";
  /** Lowest and highest row price of the stack. */
  from: number;
  to: number;
  count: number;
}
