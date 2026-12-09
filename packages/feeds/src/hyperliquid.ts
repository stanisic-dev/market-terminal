import { SnapshotSync } from "@market-terminal/book";
import { HlSocket, MAINNET_WS, parseTrade, type HlSocketOptions, type L2Book, type Trade } from "hyperliquid-read";
import { VenueAdapter, dec, type AdapterOptions, type AdapterStats } from "./adapter.js";
import type { Instrument } from "./symbols.js";
import type { TickerEvent, TradeEvent } from "./types.js";

interface Raw {
  [k: string]: unknown;
}

export function parseHlBook(b: L2Book): { time: number; bids: [number, number][]; asks: [number, number][] } {
  const side = (ls: L2Book["levels"][0]) => ls.map((l) => [dec(l.px, "px"), dec(l.sz, "sz")] as [number, number]);
  return { time: b.time, bids: side(b.levels[0]), asks: side(b.levels[1]) };
}

export function parseHlTrade(t: Trade): TradeEvent {
  const p = parseTrade(t);
  return { type: "trade", venue: "hyperliquid", symbol: p.coin, ts: p.time, price: p.px, qty: p.sz, side: p.side };
}

/** activeAssetCtx: funding is per hour on Hyperliquid; oracle price is the index. */
export function parseHlCtx(d: { coin: string; ctx: Raw }, ts: number): TickerEvent {
  const c = d.ctx;
  const n = (k: string): number | undefined => {
    const v = Number(c[k]);
    return c[k] === undefined || !Number.isFinite(v) ? undefined : v;
  };
  const e: TickerEvent = { type: "ticker", venue: "hyperliquid", symbol: d.coin, ts, fundingIntervalHours: 1 };
  const mark = n("markPx");
  const index = n("oraclePx");
  const funding = n("funding");
  const oi = n("openInterest");
  if (mark !== undefined) e.mark = mark;
  if (index !== undefined) e.index = index;
  if (funding !== undefined) e.funding = funding;
  if (oi !== undefined) e.openInterest = oi;
  return e;
}

export interface HyperliquidOptions extends AdapterOptions {
  url?: string;
}

/**
 * Hyperliquid through hyperliquid-read's HlSocket (reconnect, resubscribe, keepalive). `l2Book`
 * is a full top-20 snapshot on every change, so there is nothing to merge; trades carry the
 * aggressor side. Hyperliquid has no public liquidation stream, so this venue emits none.
 */
export class HyperliquidAdapter extends VenueAdapter {
  readonly venue = "hyperliquid" as const;
  private readonly sync = new SnapshotSync(this.book);
  private sock: HlSocket | null = null;
  private messages = 0;
  private bytes = 0;
  private reconnects = 0;

  constructor(private readonly ho: HyperliquidOptions = {}) {
    super(ho);
  }

  start(inst: Instrument): void {
    this.stop();
    this.symbol = inst.venues.hyperliquid;
    const coin = this.symbol;
    const o: HlSocketOptions = { url: this.ho.url ?? MAINNET_WS };
    if (this.ho.WebSocket) o.WebSocket = this.ho.WebSocket;
    if (this.ho.timers) o.timers = this.ho.timers;
    if (this.ho.random) o.random = this.ho.random;
    const sock = new HlSocket(o);
    this.sock = sock;
    this.status("connecting");
    sock.on("state", (s) => {
      if (s === "open") this.status("syncing");
      else if (s === "reconnecting") {
        this.reconnects++;
        this.sync.reset();
        this.status("reconnecting");
      }
    });
    sock.on("message", (m) => {
      this.messages++;
      this.bytes += JSON.stringify(m.data ?? "").length;
    });
    // `fast: true` pushes roughly every 0.5 s; the default l2Book feed updates only every few seconds.
    sock.subscribe<L2Book>({ type: "l2Book", coin, fast: true }, (data) => {
      const b = parseHlBook(data);
      if (this.sync.onSnapshot(b.time, b.bids, b.asks) === "applied") {
        this.emit({
          type: "book",
          venue: "hyperliquid",
          symbol: coin,
          ts: b.time,
          kind: "snapshot",
          bids: b.bids,
          asks: b.asks,
        });
        this.status("live");
      }
    });
    sock.subscribe<Trade[]>({ type: "trades", coin }, (data) => {
      for (const t of data) this.emit(parseHlTrade(t));
    });
    sock.subscribe<{ coin: string; ctx: Raw }>({ type: "activeAssetCtx", coin }, (data) => {
      this.emit(parseHlCtx(data, this.now()));
    });
  }

  stop(): void {
    this.sock?.close();
    this.sock = null;
    this.sync.reset();
    if (this.symbol) this.status("stopped");
  }

  stats(): AdapterStats {
    return { messages: this.messages, bytes: this.bytes, reconnects: this.reconnects, gaps: this.gaps };
  }
}
