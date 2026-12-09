// Footprint history on open: the visitor's browser asks the exchange REST APIs for the trades of
// the last minutes, so the footprint starts full instead of empty. Binance USD-M aggTrades go back
// as far as we ask; Bybit and Hyperliquid only serve their most recent trades, so they are the
// fallback when Binance is blocked (CORS, region, rate limit). Everything here is read-only.
import type { Instrument, Venue } from "@market-terminal/feeds";

export interface HistTrade {
  time: number;
  price: number;
  qty: number;
  isBuyerMaker: boolean;
}

export interface BackfillResult {
  venue: Venue;
  trades: HistTrade[];
  /** Oldest trade time actually covered (contiguous back from `until`). */
  from: number;
  until: number;
  requests: number;
}

export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface BackfillOptions {
  /** How far back to go, ms (default 30 min). */
  lookbackMs?: number;
  /** Request budget for Binance (each aggTrades call weighs 20 of the 2400/min IP limit). */
  maxRequests?: number;
  /** Parallel requests (default 3). */
  concurrency?: number;
  fetch?: FetchLike;
  now?: () => number;
  signal?: AbortSignal;
  /**
   * Keep going back in batches of `maxRequests`, one batch per `pauseMs`, until the whole lookback
   * is covered (Binance only; a busy market can need more than one batch). Default true.
   */
  paced?: boolean;
  /** Pause between Binance batches, ms (default 60 s, so the visitor stays far below the IP limit). */
  pauseMs?: number;
  /** Called with every batch as it arrives, newest batch first. */
  onChunk?: (chunk: BackfillResult) => void;
}

export const BINANCE_REST = "https://fapi.binance.com";
export const BYBIT_REST = "https://api.bybit.com";
export const HL_INFO = "https://api.hyperliquid.xyz/info";

interface BinanceAgg {
  a: number;
  p: string;
  q: string;
  T: number;
  m: boolean;
}

export function parseBinanceAgg(rows: unknown): HistTrade[] {
  if (!Array.isArray(rows)) throw new Error("aggTrades: not an array");
  return (rows as BinanceAgg[]).map((r) => ({ time: r.T, price: +r.p, qty: +r.q, isBuyerMaker: r.m === true }));
}

export function parseBybitRecent(body: unknown): HistTrade[] {
  const b = body as {
    retCode?: number;
    result?: { list?: { price: string; size: string; side: string; time: string }[] };
  };
  if (b?.retCode !== 0 || !Array.isArray(b.result?.list)) throw new Error("bybit recent-trade: bad response");
  return b.result!.list!.map((r) => ({
    time: +r.time,
    price: +r.price,
    qty: +r.size,
    isBuyerMaker: r.side === "Sell",
  }));
}

export function parseHlRecent(rows: unknown): HistTrade[] {
  if (!Array.isArray(rows)) throw new Error("hyperliquid recentTrades: not an array");
  // Hyperliquid reports the taker side: "B" = buyer crossed, "A" = seller crossed.
  return (rows as { px: string; sz: string; side: string; time: number }[]).map((r) => ({
    time: r.time,
    price: +r.px,
    qty: +r.sz,
    isBuyerMaker: r.side === "A",
  }));
}

/** One-minute windows newest first, covering [now - lookback, now). */
export function windows(now: number, lookbackMs: number, stepMs = 60_000): [number, number][] {
  const out: [number, number][] = [];
  for (let end = now; end > now - lookbackMs; end -= stepMs)
    out.push([Math.max(now - lookbackMs, end - stepMs), end - 1]);
  return out;
}

const defaultFetch = (): FetchLike => {
  if (!globalThis.fetch) throw new Error("fetch is not available");
  return globalThis.fetch.bind(globalThis) as unknown as FetchLike;
};

async function getJson(f: FetchLike, url: string, init?: Parameters<FetchLike>[1]): Promise<unknown> {
  const res = await f(url, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Binance aggTrades for the last `lookbackMs`, fetched as one-minute windows (newest first, a few
 * in parallel). A minute with more than 1000 trades is followed with `fromId`. If the budget runs
 * out, only the contiguous part back from now is kept, so the footprint never has a hole.
 */
export async function binanceHistory(symbol: string, o: BackfillOptions = {}): Promise<BackfillResult> {
  const f = o.fetch ?? defaultFetch();
  const now = (o.now ?? Date.now)();
  const lookback = o.lookbackMs ?? 30 * 60_000;
  const budget = { left: o.maxRequests ?? 40, used: 0 };
  const wins = windows(now, lookback);
  const got: (HistTrade[] | null)[] = wins.map(() => null);
  const base = `${BINANCE_REST}/fapi/v1/aggTrades?symbol=${encodeURIComponent(symbol)}&limit=1000`;
  const one = async (i: number) => {
    const [s, e] = wins[i]!;
    const acc: HistTrade[] = [];
    let url = `${base}&startTime=${s}&endTime=${e}`;
    for (;;) {
      if (budget.left <= 0 || o.signal?.aborted) return;
      budget.left--;
      budget.used++;
      const rows = (await getJson(f, url, o.signal ? { signal: o.signal } : undefined)) as BinanceAgg[];
      acc.push(...parseBinanceAgg(rows));
      if (rows.length < 1000) break;
      const last = rows[rows.length - 1]!;
      if (last.T >= e) break;
      url = `${base}&fromId=${last.a + 1}`;
    }
    got[i] = acc.filter((t) => t.time >= s && t.time <= e);
  };
  let next = 0;
  let firstError: unknown = null;
  const worker = async () => {
    while (next < wins.length) {
      const i = next++;
      try {
        await one(i);
      } catch (err) {
        firstError ??= err;
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.concurrency ?? 3) }, worker));
  // keep the contiguous part from the newest window back
  const trades: HistTrade[] = [];
  let from = now;
  for (let i = 0; i < wins.length && got[i]; i++) {
    trades.push(...got[i]!);
    from = wins[i]![0];
  }
  if (!trades.length) throw firstError instanceof Error ? firstError : new Error("no Binance history");
  trades.sort((a, b) => a.time - b.time);
  return { venue: "binance", trades, from, until: now, requests: budget.used };
}

export async function bybitHistory(symbol: string, o: BackfillOptions = {}): Promise<BackfillResult> {
  const f = o.fetch ?? defaultFetch();
  const now = (o.now ?? Date.now)();
  const body = await getJson(
    f,
    `${BYBIT_REST}/v5/market/recent-trade?category=linear&symbol=${encodeURIComponent(symbol)}&limit=1000`,
    o.signal ? { signal: o.signal } : undefined,
  );
  const trades = parseBybitRecent(body).sort((a, b) => a.time - b.time);
  if (!trades.length) throw new Error("no Bybit trades");
  return { venue: "bybit", trades, from: trades[0]!.time, until: now, requests: 1 };
}

export async function hyperliquidHistory(coin: string, o: BackfillOptions = {}): Promise<BackfillResult> {
  const f = o.fetch ?? defaultFetch();
  const now = (o.now ?? Date.now)();
  const rows = await getJson(f, HL_INFO, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "recentTrades", coin }),
    ...(o.signal ? { signal: o.signal } : {}),
  });
  const trades = parseHlRecent(rows).sort((a, b) => a.time - b.time);
  if (!trades.length) throw new Error("no Hyperliquid trades");
  return { venue: "hyperliquid", trades, from: trades[0]!.time, until: now, requests: 1 };
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

/**
 * Binance history in batches: the first batch right away, older ones after a pause each, until the
 * lookback is covered. A failing later batch just ends the backfill with what is already there.
 */
export async function binanceHistoryPaced(symbol: string, o: BackfillOptions = {}): Promise<BackfillResult> {
  const now = (o.now ?? Date.now)();
  const target = now - (o.lookbackMs ?? 30 * 60_000);
  const trades: HistTrade[] = [];
  let end = now;
  let requests = 0;
  for (let batch = 0; end > target; batch++) {
    if (batch > 0) {
      if (o.paced === false) break;
      await sleep(o.pauseMs ?? 60_000, o.signal);
      if (o.signal?.aborted) break;
    }
    let r: BackfillResult;
    try {
      r = await binanceHistory(symbol, { ...o, now: () => end, lookbackMs: end - target });
    } catch (err) {
      if (batch === 0) throw err;
      break;
    }
    requests += r.requests;
    trades.unshift(...r.trades);
    o.onChunk?.({ ...r, until: now });
    if (r.from >= end) break;
    end = r.from;
  }
  return { venue: "binance", trades, from: end, until: now, requests };
}

/** Venues to try, in order: the footprint's own venue first, then the others. */
export function backfillOrder(source: Venue | "all"): Venue[] {
  const all: Venue[] = ["binance", "bybit", "hyperliquid"];
  const first: Venue = source === "all" ? "binance" : source;
  return [first, ...all.filter((v) => v !== first)];
}

/**
 * Footprint history for `inst`, trying each venue until one answers. Throws only when all fail
 * (the caller then keeps the live-only footprint, or the replay).
 */
export async function fetchHistory(
  inst: Instrument,
  source: Venue | "all",
  o: BackfillOptions = {},
): Promise<BackfillResult> {
  const errors: string[] = [];
  for (const v of backfillOrder(source)) {
    if (o.signal?.aborted) break;
    try {
      if (v === "binance") return await binanceHistoryPaced(inst.venues.binance, o);
      const r =
        v === "bybit" ? await bybitHistory(inst.venues.bybit, o) : await hyperliquidHistory(inst.venues.hyperliquid, o);
      o.onChunk?.(r);
      return r;
    } catch (err) {
      errors.push(`${v}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(`no trade history (${errors.join("; ") || "aborted"})`);
}
