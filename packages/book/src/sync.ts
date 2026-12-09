import type { L2Book } from "./book.js";
import type { Level } from "./side.js";

/**
 * What happened to one incoming message.
 * - `applied`  the book changed
 * - `buffered` kept until a snapshot arrives
 * - `dropped`  older than the book, ignored (normal right after a snapshot)
 * - `gap`      an update is missing; the book is no longer trustworthy and must be resynced
 */
export type SyncOutcome = "applied" | "buffered" | "dropped" | "gap";

export interface BinanceDiff {
  /** First update id in the event. */
  U: number;
  /** Final update id in the event. */
  u: number;
  /** Final update id of the previous event (USD-M futures only). */
  pu: number;
  time: number;
  bids: Level[];
  asks: Level[];
}

export interface BinanceSnapshot {
  lastUpdateId: number;
  time: number;
  bids: Level[];
  asks: Level[];
}

/**
 * Binance USD-M "how to manage a local order book":
 * buffer diffs → fetch a REST snapshot → drop diffs with u < lastUpdateId → the first applied diff
 * must have U ≤ lastUpdateId ≤ u → afterwards every diff's `pu` must equal the previous `u`.
 * Anything else is a gap: the caller resubscribes and fetches a new snapshot.
 */
export class BinanceDiffSync {
  private buffer: BinanceDiff[] = [];
  private synced = false;
  private first = true;
  private prevU = 0;

  constructor(
    readonly book: L2Book,
    private readonly maxBuffer = 5000,
  ) {}

  get isSynced(): boolean {
    return this.synced;
  }

  get buffered(): number {
    return this.buffer.length;
  }

  reset(): void {
    this.buffer = [];
    this.synced = false;
    this.first = true;
    this.prevU = 0;
    this.book.clear();
  }

  onDiff(d: BinanceDiff): SyncOutcome {
    if (!this.synced) {
      if (this.buffer.length >= this.maxBuffer) {
        this.buffer = [];
        return "gap";
      }
      this.buffer.push(d);
      return "buffered";
    }
    return this.apply(d);
  }

  private apply(d: BinanceDiff): SyncOutcome {
    if (this.first) {
      if (d.u < this.prevU) return "dropped";
      if (d.U > this.prevU) return this.fail();
      this.first = false;
    } else if (d.pu !== this.prevU) {
      if (d.u <= this.prevU) return "dropped";
      return this.fail();
    }
    this.book.applyDelta(d.bids, d.asks, d.u, d.time);
    this.prevU = d.u;
    return "applied";
  }

  private fail(): SyncOutcome {
    this.synced = false;
    this.buffer = [];
    return "gap";
  }

  /** Apply a REST snapshot, then replay the buffered diffs on top of it. */
  onSnapshot(s: BinanceSnapshot): SyncOutcome {
    this.book.applySnapshot(s.bids, s.asks, s.lastUpdateId, s.time);
    this.synced = true;
    this.first = true;
    this.prevU = s.lastUpdateId;
    const pending = this.buffer;
    this.buffer = [];
    for (const d of pending) {
      if (this.apply(d) === "gap") return "gap";
    }
    return "applied";
  }
}

export interface UpdateIdMessage {
  type: "snapshot" | "delta";
  /** Update id: consecutive (+1) between deltas. */
  u: number;
  time: number;
  bids: Level[];
  asks: Level[];
}

/**
 * Bybit v5 order book: a `snapshot` (also any message with u = 1, sent when their service restarts)
 * replaces the book; every `delta` must carry u = previous u + 1. Deltas before the first snapshot
 * are dropped.
 */
export class UpdateIdSync {
  private prevU = -1;

  constructor(readonly book: L2Book) {}

  get isSynced(): boolean {
    return this.prevU >= 0;
  }

  reset(): void {
    this.prevU = -1;
    this.book.clear();
  }

  onMessage(m: UpdateIdMessage): SyncOutcome {
    if (m.type === "snapshot" || m.u === 1) {
      this.book.applySnapshot(m.bids, m.asks, m.u, m.time);
      this.prevU = m.u;
      return "applied";
    }
    if (this.prevU < 0) return "dropped";
    if (m.u <= this.prevU) return "dropped";
    if (m.u !== this.prevU + 1) {
      this.prevU = -1;
      return "gap";
    }
    this.book.applyDelta(m.bids, m.asks, m.u, m.time);
    this.prevU = m.u;
    return "applied";
  }
}

/**
 * Venues that send the full (top-N) book every time, like Hyperliquid's `l2Book`. There is nothing
 * to merge; the only check is that time never goes backwards (a late frame after a reconnect).
 */
export class SnapshotSync {
  constructor(readonly book: L2Book) {}

  get isSynced(): boolean {
    return this.book.lastTime > 0;
  }

  reset(): void {
    this.book.clear();
  }

  onSnapshot(time: number, bids: Level[], asks: Level[]): SyncOutcome {
    if (time < this.book.lastTime) return "dropped";
    this.book.applySnapshot(bids, asks, time, time);
    return "applied";
  }
}
