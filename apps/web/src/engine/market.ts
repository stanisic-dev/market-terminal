import { L2Book, type Level } from "@market-terminal/book";
import {
  VENUES,
  funding8h,
  type ConnectionState,
  type FeedEvent,
  type Instrument,
  type TickerEvent,
  type Venue,
} from "@market-terminal/feeds";
import type { HeatSource, LiqRow, Tick, TradeRow, VenueSummary, WorkerStats } from "./protocol.js";

interface VenueState {
  book: L2Book;
  ticker: Partial<TickerEvent>;
  state: ConnectionState;
  detail: string;
  last: number;
  msgs: number;
  lagSum: number;
  lagN: number;
  gaps: number;
  rate: number;
  lag: number;
}

export interface EngineOptions {
  rows?: number;
  /** Levels per side kept in each book (far levels only cost memory). */
  maxLevels?: number;
  /** Rows above and below the mid sent for the DOM ladder. */
  domRows?: number;
}

/**
 * Everything the worker knows about the market, with no DOM and no sockets: feed events go in,
 * one `Tick` per column period comes out. Live adapters and the replay player drive the same
 * engine, which is why replay-mode end-to-end tests exercise the real pipeline.
 */
export class MarketEngine {
  readonly rows: number;
  private readonly maxLevels: number;
  private readonly domRows: number;
  private v: Record<Venue, VenueState>;
  private trades: TradeRow[] = [];
  private liqs: LiqRow[] = [];
  private origin = Number.NaN;
  private lastTrade = Number.NaN;
  private events = 0;
  private wireAt = { messages: 0, bytes: 0 };
  private workMs = 0;
  private ticks = 0;
  private windowStart = 0;
  private lastStats: WorkerStats = { msgs: 0, events: 0, kbps: 0, workMs: 0 };
  heat: HeatSource;

  constructor(
    public instrument: Instrument,
    heat: HeatSource = "binance",
    o: EngineOptions = {},
  ) {
    this.rows = o.rows ?? 400;
    this.maxLevels = o.maxLevels ?? 2000;
    this.domRows = o.domRows ?? 60;
    this.heat = heat;
    this.v = Object.fromEntries(VENUES.map((x) => [x, MarketEngine.fresh()])) as Record<Venue, VenueState>;
  }

  private static fresh(): VenueState {
    return {
      book: new L2Book(),
      ticker: {},
      state: "connecting",
      detail: "",
      last: Number.NaN,
      msgs: 0,
      lagSum: 0,
      lagN: 0,
      gaps: 0,
      rate: 0,
      lag: Number.NaN,
    };
  }

  reset(instrument = this.instrument): void {
    this.instrument = instrument;
    for (const x of VENUES) this.v[x] = MarketEngine.fresh();
    this.trades = [];
    this.liqs = [];
    this.origin = Number.NaN;
    this.lastTrade = Number.NaN;
  }

  book(venue: Venue): L2Book {
    return this.v[venue].book;
  }

  /** Feed one event. `arrival` is the local receive time (for the lag column); NaN in replay. */
  onEvent(e: FeedEvent, arrival = Number.NaN): void {
    const s = this.v[e.venue];
    this.events++;
    switch (e.type) {
      case "status":
        s.state = e.state;
        s.detail = e.detail ?? "";
        if (e.state === "reconnecting" || e.state === "syncing") s.book.clear();
        return;
      case "gap":
        s.gaps++;
        s.detail = e.detail;
        return;
      case "book":
        if (e.kind === "snapshot") s.book.applySnapshot(e.bids, e.asks, 0, e.ts);
        else s.book.applyDelta(e.bids, e.asks, 0, e.ts);
        if (s.book.bids.depth > this.maxLevels || s.book.asks.depth > this.maxLevels) s.book.truncate(this.maxLevels);
        break;
      case "trade":
        s.last = e.price;
        this.lastTrade = e.price;
        this.trades.push({ t: e.ts, p: e.price, q: e.qty, s: e.side === "buy" ? 1 : -1, v: e.venue });
        break;
      case "liquidation":
        this.liqs.push({ t: e.ts, p: e.price, q: e.qty, side: e.liquidated, v: e.venue });
        break;
      case "ticker":
        Object.assign(s.ticker, e);
        break;
    }
    s.msgs++;
    if (Number.isFinite(arrival)) {
      s.lagSum += arrival - e.ts;
      s.lagN++;
    }
  }

  addWork(ms: number): void {
    this.workMs += ms;
  }

  /** Books that feed the heatmap and DOM for the current source. */
  private sources(): L2Book[] {
    if (this.heat !== "all") return [this.v[this.heat].book];
    return VENUES.map((x) => this.v[x].book).filter((b) => b.isValid());
  }

  /** Mid of the heat source, used to anchor the row grid. */
  private anchorMid(): number {
    const mids = this.sources()
      .map((b) => b.mid())
      .filter((m): m is number => m !== undefined && Number.isFinite(m));
    if (mids.length) return mids.reduce((a, b) => a + b, 0) / mids.length;
    return this.lastTrade;
  }

  /**
   * The row grid only moves when the mid drifts more than a quarter of the window from its
   * centre, so consecutive columns usually share an origin (cheaper to compare, easier to read).
   */
  private updateOrigin(mid: number): number {
    const rs = this.instrument.rowSize;
    const centre = this.origin + (this.rows / 2) * rs;
    if (!Number.isFinite(this.origin) || Math.abs(mid - centre) > (this.rows / 4) * rs) {
      this.origin = (Math.floor(mid / rs) - this.rows / 2) * rs;
    }
    return this.origin;
  }

  /**
   * DOM rows for the ladder: resting size summed into `rowSize` rows within `domRows` rows of the
   * mid (best first). Pre-aggregating here keeps the transfer small whatever the venue's tick size.
   * With "all", bids above the lowest ask (and asks below the highest bid) are left out so the
   * composite never crosses.
   */
  private domBook(): { bids: Level[]; asks: Level[] } {
    const books = this.sources();
    if (!books.length) return { bids: [], asks: [] };
    const rs = this.instrument.rowSize;
    const minAsk = Math.min(...books.map((b) => b.bestAsk() ?? Infinity));
    const maxBid = Math.max(...books.map((b) => b.bestBid() ?? -Infinity));
    const mid = (minAsk + maxBid) / 2;
    const lo = mid - this.domRows * rs;
    const hi = mid + this.domRows * rs;
    const bids = new Map<number, number>();
    const asks = new Map<number, number>();
    let topBid = -Infinity;
    let topAsk = Infinity;
    for (const b of books) {
      b.bids.forEach((p, q) => {
        if (p >= lo && (books.length === 1 || p < minAsk)) {
          const k = Math.floor(p / rs + 1e-9);
          bids.set(k, (bids.get(k) ?? 0) + q);
          if (p > topBid) topBid = p;
        }
      });
      b.asks.forEach((p, q) => {
        if (p <= hi && (books.length === 1 || p > maxBid)) {
          const k = Math.floor(p / rs + 1e-9);
          asks.set(k, (asks.get(k) ?? 0) + q);
          if (p < topAsk) topAsk = p;
        }
      });
    }
    const toLevels = (m: Map<number, number>, desc: boolean): Level[] =>
      [...m]
        .sort((a, b) => (desc ? b[0] - a[0] : a[0] - b[0]))
        .map(([k, q]) => [Number((k * rs).toFixed(10)), q] as Level);
    // Keep the exact best prices on top so the ladder knows where the spread is.
    const out = { bids: toLevels(bids, true), asks: toLevels(asks, false) };
    if (out.bids[0]) out.bids[0] = [topBid, out.bids[0][1]];
    if (out.asks[0]) out.asks[0] = [topAsk, out.asks[0][1]];
    return out;
  }

  private summaries(dtSec: number): VenueSummary[] {
    return VENUES.map((venue) => {
      const s = this.v[venue];
      if (dtSec > 0) {
        s.rate = s.msgs / dtSec;
        s.lag = s.lagN ? s.lagSum / s.lagN : Number.NaN;
        s.msgs = s.lagSum = s.lagN = 0;
      }
      const b = s.book;
      const f8 = funding8h(s.ticker) ?? Number.NaN;
      return {
        venue,
        state: s.state,
        detail: s.detail,
        bid: b.bestBid() ?? Number.NaN,
        ask: b.bestAsk() ?? Number.NaN,
        mid: b.mid() ?? Number.NaN,
        spreadBps: b.spreadBps() ?? Number.NaN,
        mark: s.ticker.mark ?? Number.NaN,
        funding8h: f8,
        fundingApr: f8 * 3 * 365,
        openInterest: s.ticker.openInterest ?? Number.NaN,
        rate: s.rate,
        lagMs: s.lag,
        gaps: s.gaps,
        depth: b.bids.depth + b.asks.depth,
      };
    });
  }

  /**
   * Build one tick: a heatmap column for the current source, DOM levels, the trades and
   * liquidations since the last tick, and per-venue summaries. Returns null until the source has
   * a valid book.
   */
  sample(
    time: number,
    now: number,
    wire: { messages: number; bytes: number } = { messages: 0, bytes: 0 },
  ): Omit<Tick, "mode"> | null {
    const mid = this.anchorMid();
    if (!Number.isFinite(mid)) return null;
    const origin = this.updateOrigin(mid);
    const bids = new Float32Array(this.rows);
    const asks = new Float32Array(this.rows);
    const tb = new Float32Array(this.rows);
    const ta = new Float32Array(this.rows);
    let bestBid = -Infinity;
    let bestAsk = Infinity;
    for (const b of this.sources()) {
      b.depthGrid(origin, this.instrument.rowSize, tb, ta);
      for (let i = 0; i < this.rows; i++) {
        bids[i]! += tb[i]!;
        asks[i]! += ta[i]!;
      }
      bestBid = Math.max(bestBid, b.bestBid() ?? -Infinity);
      bestAsk = Math.min(bestAsk, b.bestAsk() ?? Infinity);
    }
    const dom = this.domBook();
    const flat = (ls: Level[]) => {
      const a = new Float64Array(ls.length * 2);
      ls.forEach(([p, q], i) => {
        a[2 * i] = p;
        a[2 * i + 1] = q;
      });
      return a;
    };
    const heatLast = this.heat === "all" ? this.lastTrade : this.v[this.heat].last;
    this.ticks++;
    const dt = (now - this.windowStart) / 1000;
    let venues: VenueSummary[];
    if (dt >= 1 || this.windowStart === 0) {
      const sec = this.windowStart === 0 ? 0 : dt;
      venues = this.summaries(sec);
      if (sec > 0) {
        this.lastStats = {
          msgs: (wire.messages - this.wireAt.messages) / sec,
          events: this.events / sec,
          kbps: (wire.bytes - this.wireAt.bytes) / 1024 / sec,
          workMs: this.workMs / this.ticks,
        };
      }
      this.wireAt = { ...wire };
      this.events = this.workMs = this.ticks = 0;
      this.windowStart = now;
    } else {
      venues = this.summaries(0);
    }
    const out = {
      type: "tick" as const,
      time,
      origin,
      rowSize: this.instrument.rowSize,
      bids,
      asks,
      bestBid: Number.isFinite(bestBid) ? bestBid : Number.NaN,
      bestAsk: Number.isFinite(bestAsk) ? bestAsk : Number.NaN,
      last: Number.isFinite(heatLast) ? heatLast : Number.NaN,
      domBids: flat(dom.bids),
      domAsks: flat(dom.asks),
      trades: this.trades,
      liqs: this.liqs,
      venues,
      stats: this.lastStats,
    };
    this.trades = [];
    this.liqs = [];
    return out;
  }

  /** True once at least one venue has a usable book. */
  get anyLive(): boolean {
    return VENUES.some((x) => this.v[x].state === "live" && this.v[x].book.isValid());
  }
}
