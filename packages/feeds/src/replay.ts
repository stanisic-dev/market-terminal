import { VENUES, type FeedEvent, type MarketEvent, type Venue } from "./types.js";

/**
 * Replay format, version 1 (see docs/adr/0005-replay-format.md): newline-delimited JSON, gzip on
 * disk. Line 1 is a header object; every other line is a compact array:
 *
 *   ["b", dt, v, kind, [p,q,p,q,…bids], [p,q,…asks], lag]   kind 0 = snapshot, 1 = delta
 *   ["t", dt, v, price, qty, side, lag]                       side 1 = buy aggressor, -1 = sell
 *   ["l", dt, v, price, qty, liq, lag]                        liq 1 = long liquidated, -1 = short
 *   ["k", dt, v, mark, index, funding, intervalH, nextFunding, oi, lag]   null = not sent
 *
 * `dt` is ms since the previous record's arrival (delta-coded), `v` the venue index in the header,
 * `lag` = arrival time − exchange time, so the replay reproduces both cadence and timestamps.
 */
export interface ReplayHeader {
  format: "market-terminal/replay";
  version: 1;
  instrument: string;
  symbols: Record<Venue, string>;
  venues: Venue[];
  /** Arrival time of the first record, ms since epoch. */
  start: number;
  durationMs: number;
  note?: string;
}

/** An event plus its arrival time relative to the start of the recording. */
export interface TimedEvent {
  at: number;
  event: MarketEvent;
}

type Rec = (string | number | null | number[])[];

const flat = (ls: readonly (readonly [number, number])[]): number[] => {
  const out: number[] = new Array(ls.length * 2);
  ls.forEach(([p, q], i) => {
    out[2 * i] = p;
    out[2 * i + 1] = q;
  });
  return out;
};

const pairs = (a: unknown): [number, number][] => {
  const xs = a as number[];
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i]!, xs[i + 1]!]);
  return out;
};

export class ReplayWriter {
  private lines: string[] = [];
  private last = 0;
  private first = -1;
  private readonly venueIdx: Map<Venue, number>;

  constructor(private readonly header: Omit<ReplayHeader, "start" | "durationMs" | "format" | "version">) {
    this.venueIdx = new Map(header.venues.map((v, i) => [v, i]));
  }

  /** Append an event that arrived at `arrival` (ms since epoch). Arrivals must not go backwards. */
  push(e: MarketEvent, arrival: number): void {
    if (this.first < 0) this.first = this.last = arrival;
    const dt = Math.max(0, Math.round(arrival - this.last));
    this.last += dt;
    const v = this.venueIdx.get(e.venue);
    if (v === undefined) return;
    const lag = Math.round(this.last - e.ts);
    let r: Rec;
    switch (e.type) {
      case "book":
        r = ["b", dt, v, e.kind === "snapshot" ? 0 : 1, flat(e.bids), flat(e.asks), lag];
        break;
      case "trade":
        r = ["t", dt, v, e.price, e.qty, e.side === "buy" ? 1 : -1, lag];
        break;
      case "liquidation":
        r = ["l", dt, v, e.price, e.qty, e.liquidated === "long" ? 1 : -1, lag];
        break;
      case "ticker":
        r = [
          "k",
          dt,
          v,
          e.mark ?? null,
          e.index ?? null,
          e.funding ?? null,
          e.fundingIntervalHours ?? null,
          e.nextFundingTime ?? null,
          e.openInterest ?? null,
          lag,
        ];
        break;
    }
    this.lines.push(JSON.stringify(r));
  }

  get records(): number {
    return this.lines.length;
  }

  /** The whole file as text (compress it with gzip before shipping). */
  finish(note?: string): string {
    const h: ReplayHeader = {
      format: "market-terminal/replay",
      version: 1,
      ...this.header,
      start: this.first < 0 ? 0 : this.first,
      durationMs: this.first < 0 ? 0 : this.last - this.first,
      ...(note ? { note } : {}),
    };
    return [JSON.stringify(h), ...this.lines].join("\n") + "\n";
  }
}

export function parseReplay(text: string): { header: ReplayHeader; events: TimedEvent[] } {
  const lines = text.split("\n");
  const header = JSON.parse(lines[0] ?? "") as ReplayHeader;
  if (header.format !== "market-terminal/replay" || header.version !== 1)
    throw new TypeError("not a market-terminal replay v1 file");
  const events: TimedEvent[] = [];
  let at = 0;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line) continue;
    const r = JSON.parse(line) as Rec;
    at += r[1] as number;
    const venue = header.venues[r[2] as number];
    if (!venue) throw new TypeError(`line ${i + 1}: bad venue index`);
    const symbol = header.symbols[venue];
    const lagAt = (k: number) => (r[k] as number) ?? 0;
    const abs = header.start + at;
    switch (r[0]) {
      case "b":
        events.push({
          at,
          event: {
            type: "book",
            venue,
            symbol,
            ts: abs - lagAt(6),
            kind: r[3] === 0 ? "snapshot" : "delta",
            bids: pairs(r[4]),
            asks: pairs(r[5]),
          },
        });
        break;
      case "t":
        events.push({
          at,
          event: {
            type: "trade",
            venue,
            symbol,
            ts: abs - lagAt(6),
            price: r[3] as number,
            qty: r[4] as number,
            side: r[5] === 1 ? "buy" : "sell",
          },
        });
        break;
      case "l":
        events.push({
          at,
          event: {
            type: "liquidation",
            venue,
            symbol,
            ts: abs - lagAt(6),
            price: r[3] as number,
            qty: r[4] as number,
            liquidated: r[5] === 1 ? "long" : "short",
          },
        });
        break;
      case "k": {
        const e: MarketEvent = { type: "ticker", venue, symbol, ts: abs - lagAt(9) };
        const keys = ["mark", "index", "funding", "fundingIntervalHours", "nextFundingTime", "openInterest"] as const;
        keys.forEach((k, j) => {
          const val = r[3 + j];
          if (typeof val === "number") (e as unknown as Record<string, unknown>)[k] = val;
        });
        events.push({ at, event: e });
        break;
      }
      default:
        throw new TypeError(`line ${i + 1}: unknown record ${String(r[0])}`);
    }
  }
  return { header, events };
}

export interface PlayerClock {
  now(): number;
}

/**
 * Plays a parsed recording in real time (or faster). Call `tick()` from any loop; it emits every
 * event that is due. At the end it loops, shifting timestamps by the recording length so time
 * never runs backwards downstream.
 */
export class ReplayPlayer {
  private i = 0;
  private loop = 0;
  private startedAt = 0;
  private offset = 0;
  speed = 1;

  constructor(
    private readonly events: TimedEvent[],
    private readonly durationMs: number,
    private readonly emit: (e: FeedEvent) => void,
    private readonly clock: PlayerClock = { now: () => Date.now() },
  ) {}

  get position(): number {
    return this.offset;
  }

  get loops(): number {
    return this.loop;
  }

  start(): void {
    this.startedAt = this.clock.now();
    this.offset = 0;
    this.i = 0;
    this.loop = 0;
    for (const v of VENUES)
      this.emit({ type: "status", venue: v, ts: this.startedAt, state: "live", detail: "replay" });
  }

  /** Emit everything due by now; returns how many events went out. */
  tick(): number {
    const span = Math.max(1, this.durationMs);
    this.offset = (this.clock.now() - this.startedAt) * this.speed - this.loop * span;
    let n = 0;
    while (true) {
      if (this.i >= this.events.length) {
        if (this.offset < span) break;
        this.loop++;
        this.offset -= span;
        this.i = 0;
        continue;
      }
      const ev = this.events[this.i]!;
      if (ev.at > this.offset) break;
      const shift = this.loop * span;
      this.emit(shift ? ({ ...ev.event, ts: ev.event.ts + shift } as MarketEvent) : ev.event);
      this.i++;
      n++;
    }
    return n;
  }
}
