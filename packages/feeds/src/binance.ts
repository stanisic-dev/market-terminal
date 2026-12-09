import { BinanceDiffSync, type BinanceDiff, type BinanceSnapshot } from "@market-terminal/book";
import { backoffDelay, realTimers } from "hyperliquid-read";
import { VenueAdapter, dec, levels, type AdapterOptions, type AdapterStats } from "./adapter.js";
import { ManagedSocket } from "./socket.js";
import type { Instrument } from "./symbols.js";
import type { LiquidationEvent, TickerEvent, TradeEvent } from "./types.js";

// Since 2026 Binance USD-M serves order-book streams on /public and trade/ticker streams on /market.
export const BINANCE_PUBLIC_WS = "wss://fstream.binance.com/public/stream";
export const BINANCE_MARKET_WS = "wss://fstream.binance.com/market/stream";
export const BINANCE_REST = "https://fapi.binance.com";

interface Raw {
  [k: string]: unknown;
}

export function parseBinanceDepth(d: Raw): BinanceDiff {
  return {
    U: dec(d.U, "U"),
    u: dec(d.u, "u"),
    pu: dec(d.pu, "pu"),
    time: dec(d.T ?? d.E, "time"),
    bids: levels(d.b),
    asks: levels(d.a),
  };
}

export function parseBinanceSnapshot(d: Raw): BinanceSnapshot {
  return {
    lastUpdateId: dec(d.lastUpdateId, "lastUpdateId"),
    time: dec(d.T ?? d.E ?? 0),
    bids: levels(d.bids),
    asks: levels(d.asks),
  };
}

/** aggTrade: `m` = buyer is maker, i.e. the seller was the aggressor. */
export function parseBinanceAggTrade(d: Raw): TradeEvent {
  return {
    type: "trade",
    venue: "binance",
    symbol: String(d.s),
    ts: dec(d.T, "T"),
    price: dec(d.p, "price"),
    qty: dec(d.q, "qty"),
    side: d.m ? "sell" : "buy",
  };
}

/** forceOrder: the liquidation order. A SELL closes a long. Uses the average fill price when filled. */
export function parseBinanceForceOrder(d: Raw): LiquidationEvent {
  const o = d.o as Raw;
  const avg = Number(o.ap);
  return {
    type: "liquidation",
    venue: "binance",
    symbol: String(o.s),
    ts: dec(o.T, "T"),
    price: avg > 0 ? avg : dec(o.p, "price"),
    qty: dec(o.z ?? o.q, "qty") || dec(o.q, "qty"),
    liquidated: o.S === "SELL" ? "long" : "short",
  };
}

export function parseBinanceMarkPrice(d: Raw, fundingIntervalHours = 8): TickerEvent {
  return {
    type: "ticker",
    venue: "binance",
    symbol: String(d.s),
    ts: dec(d.E, "E"),
    mark: dec(d.p, "mark"),
    index: dec(d.i, "index"),
    funding: dec(d.r, "funding"),
    fundingIntervalHours,
    nextFundingTime: dec(d.T, "next funding"),
  };
}

export interface BinanceOptions extends AdapterOptions {
  publicUrl?: string;
  marketUrl?: string;
  restUrl?: string;
  /** Wait this long after the depth socket opens before asking for the snapshot (diffs buffer meanwhile). */
  snapshotDelayMs?: number;
  /** Funding interval for this instrument; most USD-M perps settle every 8 h. */
  fundingIntervalHours?: number;
}

/**
 * Binance USD-M: diff-depth stream merged onto a REST snapshot (the venue's documented procedure),
 * aggTrades, liquidation orders and the 1 s mark-price/funding stream. The REST snapshot is the
 * only HTTP call; it is repeated only after a sequence gap, with backoff.
 */
export class BinanceAdapter extends VenueAdapter {
  readonly venue = "binance" as const;
  private readonly sync = new BinanceDiffSync(this.book);
  private depth: ManagedSocket | null = null;
  private market: ManagedSocket | null = null;
  private snapTimer: unknown = null;
  private snapAttempt = 0;
  private snapInFlight = false;
  private readonly t;

  constructor(private readonly bo: BinanceOptions = {}) {
    super(bo);
    this.t = bo.timers ?? realTimers;
  }

  start(inst: Instrument): void {
    this.stop();
    this.symbol = inst.venues.binance;
    const s = this.symbol.toLowerCase();
    const common = { WebSocket: this.bo.WebSocket, timers: this.bo.timers, random: this.bo.random, staleMs: 30_000 };
    this.status("connecting");
    this.depth = new ManagedSocket({
      ...common,
      url: `${this.bo.publicUrl ?? BINANCE_PUBLIC_WS}?streams=${s}@depth@100ms`,
      onOpen: () => {
        this.sync.reset();
        this.status("syncing");
        this.scheduleSnapshot(this.bo.snapshotDelayMs ?? 600);
      },
      onMessage: (raw) => this.onDepth(raw),
      onState: (st, detail) => {
        if (st === "reconnecting") this.status("reconnecting", detail);
      },
    });
    this.market = new ManagedSocket({
      ...common,
      url: `${this.bo.marketUrl ?? BINANCE_MARKET_WS}?streams=${s}@aggTrade/${s}@forceOrder/${s}@markPrice@1s`,
      onMessage: (raw) => this.onMarket(raw),
    });
    this.depth.start();
    this.market.start();
  }

  stop(): void {
    this.depth?.stop();
    this.market?.stop();
    this.depth = this.market = null;
    if (this.snapTimer) this.t.clearTimeout(this.snapTimer);
    this.snapTimer = null;
    this.sync.reset();
    if (this.symbol) this.status("stopped");
  }

  stats(): AdapterStats {
    const a = this.depth;
    const b = this.market;
    return {
      messages: (a?.messages ?? 0) + (b?.messages ?? 0),
      bytes: (a?.bytes ?? 0) + (b?.bytes ?? 0),
      reconnects: (a?.reconnects ?? 0) + (b?.reconnects ?? 0),
      gaps: this.gaps,
    };
  }

  private scheduleSnapshot(delay: number): void {
    if (this.snapTimer) this.t.clearTimeout(this.snapTimer);
    this.snapTimer = this.t.setTimeout(() => {
      this.snapTimer = null;
      void this.fetchSnapshot();
    }, delay);
  }

  private async fetchSnapshot(): Promise<void> {
    if (this.snapInFlight || !this.depth) return;
    this.snapInFlight = true;
    const f = this.bo.fetch ?? (globalThis.fetch as unknown as BinanceOptions["fetch"]);
    try {
      if (!f) throw new Error("no fetch");
      const res = await f(`${this.bo.restUrl ?? BINANCE_REST}/fapi/v1/depth?symbol=${this.symbol}&limit=1000`);
      if (!res.ok) throw new Error(`snapshot HTTP ${res.status}`);
      const snap = parseBinanceSnapshot((await res.json()) as Raw);
      if (!this.depth) return;
      const r = this.sync.onSnapshot(snap);
      if (r === "gap") {
        this.gap("snapshot older than buffered diffs");
        this.retrySnapshot();
        return;
      }
      this.snapAttempt = 0;
      this.emitBookSnapshot(this.book.lastTime || snap.time);
      this.status("live");
    } catch (e) {
      this.status("down", e instanceof Error ? e.message : String(e));
      this.retrySnapshot();
    } finally {
      this.snapInFlight = false;
    }
  }

  private retrySnapshot(): void {
    // At least 2 s between snapshots: the endpoint costs request weight.
    this.scheduleSnapshot(
      Math.max(2000, backoffDelay(this.snapAttempt++, { initialMs: 2000, maxMs: 60_000 }, this.bo.random)),
    );
  }

  private onDepth(raw: string): void {
    const msg = JSON.parse(raw) as { data?: Raw };
    if (!msg.data || msg.data.e !== "depthUpdate") return;
    const d = parseBinanceDepth(msg.data);
    const r = this.sync.onDiff(d);
    if (r === "applied") {
      this.emit({
        type: "book",
        venue: "binance",
        symbol: this.symbol,
        ts: d.time,
        kind: "delta",
        bids: d.bids,
        asks: d.asks,
      });
    } else if (r === "gap") {
      this.gap(`pu ${d.pu} did not chain`);
      this.status("syncing", "sequence gap, refetching snapshot");
      this.sync.reset();
      this.sync.onDiff(d);
      this.retrySnapshot();
    }
  }

  private onMarket(raw: string): void {
    const msg = JSON.parse(raw) as { stream?: string; data?: Raw };
    const d = msg.data;
    if (!d) return;
    switch (d.e) {
      case "aggTrade":
        this.emit(parseBinanceAggTrade(d));
        break;
      case "forceOrder":
        this.emit(parseBinanceForceOrder(d));
        break;
      case "markPriceUpdate":
        this.emit(parseBinanceMarkPrice(d, this.bo.fundingIntervalHours));
        break;
    }
  }
}
