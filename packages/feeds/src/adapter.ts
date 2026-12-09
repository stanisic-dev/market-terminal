import { L2Book } from "@market-terminal/book";
import type { Timers, WebSocketCtor } from "hyperliquid-read";
import type { Instrument } from "./symbols.js";
import type { ConnectionState, FeedEvent, FeedListener, Venue } from "./types.js";

export type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface AdapterOptions {
  WebSocket?: WebSocketCtor;
  timers?: Timers;
  random?: () => number;
  fetch?: FetchLike;
}

export interface AdapterStats {
  messages: number;
  bytes: number;
  reconnects: number;
  gaps: number;
}

/**
 * One venue, one instrument. Subclasses parse the venue's wire format and enforce its sequencing
 * rules; everything they emit is already normalised, so the rest of the app never sees venue JSON.
 * The adapter also keeps its own book so a gap can be repaired without the consumer's help.
 */
export abstract class VenueAdapter {
  abstract readonly venue: Venue;
  readonly book = new L2Book();
  protected readonly listeners = new Set<FeedListener>();
  protected gaps = 0;
  protected symbol = "";
  private lastState: ConnectionState | null = null;

  constructor(protected readonly opts: AdapterOptions = {}) {}

  on(fn: FeedListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  protected emit(e: FeedEvent): void {
    for (const fn of this.listeners) fn(e);
  }

  protected now(): number {
    return this.opts.timers?.now() ?? Date.now();
  }

  protected status(state: ConnectionState, detail?: string): void {
    if (state === this.lastState && detail === undefined) return;
    this.lastState = state;
    this.emit({ type: "status", venue: this.venue, ts: this.now(), state, ...(detail ? { detail } : {}) });
  }

  protected gap(detail: string): void {
    this.gaps++;
    this.emit({ type: "gap", venue: this.venue, ts: this.now(), detail });
  }

  /** Emit the adapter's whole book as one snapshot event (after a resync). */
  protected emitBookSnapshot(ts: number): void {
    this.emit({
      type: "book",
      venue: this.venue,
      symbol: this.symbol,
      ts,
      kind: "snapshot",
      bids: this.book.bids.levels(),
      asks: this.book.asks.levels(),
    });
  }

  abstract start(inst: Instrument): void;
  abstract stop(): void;
  abstract stats(): AdapterStats;
}

/** Parse a venue's decimal string. Throws on garbage so a malformed frame never becomes a zero. */
export function dec(v: unknown, what = "number"): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : Number.NaN;
  if (!Number.isFinite(n)) throw new TypeError(`bad ${what}: ${String(v)}`);
  return n;
}

/** [["price","size"], …] → [[price, size], …] */
export function levels(rows: unknown): [number, number][] {
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => {
    const a = r as [unknown, unknown];
    return [dec(a[0], "price"), dec(a[1], "size")];
  });
}
