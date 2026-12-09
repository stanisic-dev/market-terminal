import type { ConnectionState, Venue } from "@market-terminal/feeds";

export type HeatSource = Venue | "all";
export type Mode = "live" | "replay";

/** main → worker */
export type ToWorker =
  | {
      type: "start";
      mode: Mode;
      instrument: string;
      heat: HeatSource;
      replayUrl: string;
      speed: number;
      venues?: Venue[];
    }
  | { type: "heat"; heat: HeatSource }
  | { type: "stop" };

export interface VenueSummary {
  venue: Venue;
  state: ConnectionState;
  detail: string;
  bid: number;
  ask: number;
  mid: number;
  spreadBps: number;
  mark: number;
  /** Funding per 8 h, fraction. */
  funding8h: number;
  /** Funding as an annualised rate, fraction. */
  fundingApr: number;
  openInterest: number;
  /** Messages per second over the last second. */
  rate: number;
  /** Mean arrival − exchange time over the last second, ms (NaN in replay). */
  lagMs: number;
  gaps: number;
  depth: number;
}

export interface TradeRow {
  t: number;
  p: number;
  q: number;
  /** 1 = buy aggressor, -1 = sell. */
  s: 1 | -1;
  v: Venue;
}

export interface LiqRow {
  t: number;
  p: number;
  q: number;
  /** "long" liquidated (forced sell) or "short". */
  side: "long" | "short";
  v: Venue;
}

export interface WorkerStats {
  /** Venue messages per second (all venues). */
  msgs: number;
  /** Normalised events per second. */
  events: number;
  /** Payload kilobytes per second received. */
  kbps: number;
  /** Mean worker time spent handling events + sampling, per tick, ms. */
  workMs: number;
}

/** worker → main, every column period. The two Float32Arrays and dom buffers are transferred. */
export interface Tick {
  type: "tick";
  time: number;
  origin: number;
  rowSize: number;
  bids: Float32Array;
  asks: Float32Array;
  bestBid: number;
  bestAsk: number;
  last: number;
  /** DOM levels flattened [p, q, p, q, …], best first. */
  domBids: Float64Array;
  domAsks: Float64Array;
  trades: TradeRow[];
  liqs: LiqRow[];
  venues: VenueSummary[];
  stats: WorkerStats;
  mode: Mode;
  /** Replay only: position in the recording and its length, ms. */
  replay?: { position: number; duration: number; recordedAt: number; loops: number };
}

export type FromWorker = Tick | { type: "mode"; mode: Mode; reason: string } | { type: "error"; message: string };
