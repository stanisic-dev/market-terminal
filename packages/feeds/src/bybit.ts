import { UpdateIdSync, type UpdateIdMessage } from "@market-terminal/book";
import { VenueAdapter, dec, levels, type AdapterOptions, type AdapterStats } from "./adapter.js";
import { ManagedSocket } from "./socket.js";
import type { Instrument } from "./symbols.js";
import type { LiquidationEvent, TickerEvent, TradeEvent } from "./types.js";

export const BYBIT_LINEAR_WS = "wss://stream.bybit.com/v5/public/linear";

interface Raw {
  [k: string]: unknown;
}

export function parseBybitBook(m: Raw): UpdateIdMessage {
  const d = m.data as Raw;
  return {
    type: m.type === "snapshot" ? "snapshot" : "delta",
    u: dec(d.u, "u"),
    time: dec(m.cts ?? m.ts, "ts"),
    bids: levels(d.b),
    asks: levels(d.a),
  };
}

/** publicTrade: `S` is the taker side. */
export function parseBybitTrades(m: Raw): TradeEvent[] {
  return (m.data as Raw[]).map((t) => ({
    type: "trade",
    venue: "bybit",
    symbol: String(t.s),
    ts: dec(t.T, "T"),
    price: dec(t.p, "price"),
    qty: dec(t.v, "qty"),
    side: t.S === "Buy" ? "buy" : "sell",
  }));
}

/** allLiquidation: `S` is the side of the liquidated POSITION ("Buy" = a long was closed). */
export function parseBybitLiquidations(m: Raw): LiquidationEvent[] {
  const rows = Array.isArray(m.data) ? (m.data as Raw[]) : [m.data as Raw];
  return rows.map((l) => ({
    type: "liquidation",
    venue: "bybit",
    symbol: String(l.s ?? l.symbol),
    ts: dec(l.T ?? l.updatedTime ?? m.ts, "T"),
    price: dec(l.p ?? l.price, "price"),
    qty: dec(l.v ?? l.size, "qty"),
    liquidated: (l.S ?? l.side) === "Buy" ? "long" : "short",
  }));
}

/**
 * Bybit sends `tickers` as a snapshot followed by deltas that only carry changed fields, so the
 * parser merges into the previous state and returns the full picture.
 */
export function mergeBybitTicker(prev: Raw, m: Raw): { state: Raw; event: TickerEvent } {
  const state = m.type === "snapshot" ? { ...(m.data as Raw) } : { ...prev, ...(m.data as Raw) };
  const opt = (k: string): number | undefined => {
    const v = state[k];
    if (v === undefined || v === "") return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const event: TickerEvent = { type: "ticker", venue: "bybit", symbol: String(state.symbol), ts: dec(m.ts, "ts") };
  const set = <K extends keyof TickerEvent>(k: K, v: TickerEvent[K] | undefined) => {
    if (v !== undefined) event[k] = v;
  };
  set("mark", opt("markPrice"));
  set("index", opt("indexPrice"));
  set("funding", opt("fundingRate"));
  set("fundingIntervalHours", opt("fundingIntervalHour"));
  set("nextFundingTime", opt("nextFundingTime"));
  set("openInterest", opt("openInterest"));
  return { state, event };
}

export interface BybitOptions extends AdapterOptions {
  url?: string;
  /** orderbook depth topic: 50, 200 or 1000. Default 200 (100 ms pushes). */
  depth?: 50 | 200 | 1000;
}

/**
 * Bybit linear perpetuals over one public socket: order book (snapshot + deltas with consecutive
 * update ids), public trades, all liquidations and the ticker. A gap resubscribes the book topic,
 * which makes Bybit send a fresh snapshot without dropping the other streams.
 */
export class BybitAdapter extends VenueAdapter {
  readonly venue = "bybit" as const;
  private readonly sync = new UpdateIdSync(this.book);
  private sock: ManagedSocket | null = null;
  private ticker: Raw = {};

  constructor(private readonly yo: BybitOptions = {}) {
    super(yo);
  }

  private get bookTopic(): string {
    return `orderbook.${this.yo.depth ?? 200}.${this.symbol}`;
  }

  start(inst: Instrument): void {
    this.stop();
    this.symbol = inst.venues.bybit;
    this.ticker = {};
    this.status("connecting");
    const args = [
      this.bookTopic,
      `publicTrade.${this.symbol}`,
      `allLiquidation.${this.symbol}`,
      `tickers.${this.symbol}`,
    ];
    this.sock = new ManagedSocket({
      url: this.yo.url ?? BYBIT_LINEAR_WS,
      WebSocket: this.yo.WebSocket,
      timers: this.yo.timers,
      random: this.yo.random,
      ping: JSON.stringify({ op: "ping" }),
      pingIntervalMs: 20_000,
      staleMs: 30_000,
      onOpen: (send) => {
        this.sync.reset();
        this.status("syncing");
        send(JSON.stringify({ op: "subscribe", args }));
      },
      onMessage: (raw) => this.onMessage(raw),
      onState: (st, detail) => {
        if (st === "reconnecting") this.status("reconnecting", detail);
      },
    });
    this.sock.start();
  }

  stop(): void {
    this.sock?.stop();
    this.sock = null;
    this.sync.reset();
    if (this.symbol) this.status("stopped");
  }

  stats(): AdapterStats {
    return {
      messages: this.sock?.messages ?? 0,
      bytes: this.sock?.bytes ?? 0,
      reconnects: this.sock?.reconnects ?? 0,
      gaps: this.gaps,
    };
  }

  private onMessage(raw: string): void {
    const m = JSON.parse(raw) as Raw;
    const topic = typeof m.topic === "string" ? m.topic : "";
    if (!topic) {
      if (m.op === "subscribe" && m.success === false) this.status("down", String(m.ret_msg ?? "subscribe failed"));
      return;
    }
    if (topic.startsWith("orderbook.")) {
      const b = parseBybitBook(m);
      const r = this.sync.onMessage(b);
      if (r === "applied") {
        this.emit({
          type: "book",
          venue: "bybit",
          symbol: this.symbol,
          ts: b.time,
          kind: b.type === "snapshot" || b.u === 1 ? "snapshot" : "delta",
          bids: b.bids,
          asks: b.asks,
        });
        if (b.type === "snapshot") this.status("live");
      } else if (r === "gap") {
        this.gap(`update id jumped to ${b.u}`);
        this.status("syncing", "sequence gap, resubscribing book");
        this.sock?.send(JSON.stringify({ op: "unsubscribe", args: [this.bookTopic] }));
        this.sock?.send(JSON.stringify({ op: "subscribe", args: [this.bookTopic] }));
      }
    } else if (topic.startsWith("publicTrade.")) {
      for (const t of parseBybitTrades(m)) this.emit(t);
    } else if (topic.startsWith("allLiquidation.") || topic.startsWith("liquidation.")) {
      for (const l of parseBybitLiquidations(m)) this.emit(l);
    } else if (topic.startsWith("tickers.")) {
      const { state, event } = mergeBybitTicker(this.ticker, m);
      this.ticker = state;
      this.emit(event);
    }
  }
}
