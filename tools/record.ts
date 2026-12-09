// Record a live session into the replay format.
//   npm run record -- BTC 300 apps/web/public/replay/btc.ndjson.gz
// Public WebSockets only, plus one Binance REST depth snapshot per (re)sync.
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import {
  BookCoalescer,
  ReplayWriter,
  VENUES,
  createAdapter,
  instrument,
  type BookEvent,
  type FeedEvent,
  type Venue,
} from "@market-terminal/feeds";

const [id = "BTC", secs = "300", out = "apps/web/public/replay/btc.ndjson.gz"] = process.argv.slice(2);
const inst = instrument(id);
const BAND = 0.02; // keep book levels within ±2 % of the venue mid (the heatmap never shows more)
const FLUSH_MS = 100;

const w = new ReplayWriter({ instrument: inst.id, symbols: inst.venues, venues: [...VENUES] });
const coalescer = new BookCoalescer();
const mids = new Map<Venue, number>();
const lastTicker = new Map<Venue, number>();
const counts: Record<string, number> = {};
const adapters = VENUES.map((v) => createAdapter(v));

const inBand = (e: BookEvent): BookEvent => {
  const m = mids.get(e.venue);
  if (!m) return e;
  const ok = ([p]: readonly [number, number]) => Math.abs(p / m - 1) <= BAND;
  return { ...e, bids: e.bids.filter(ok), asks: e.asks.filter(ok) };
};

for (const a of adapters) {
  a.on((e: FeedEvent) => {
    counts[`${e.venue}:${e.type}`] = (counts[`${e.venue}:${e.type}`] ?? 0) + 1;
    if (e.type === "status" || e.type === "gap") {
      console.log(new Date().toISOString(), e.venue, e.type, e.type === "status" ? e.state : "", e.detail ?? "");
      return;
    }
    if (e.type === "book") {
      const m = a.book.mid();
      if (m) mids.set(e.venue, m);
      coalescer.add(e);
      return;
    }
    if (e.type === "ticker") {
      // one ticker per venue per second is plenty for the comparison table
      if (e.ts - (lastTicker.get(e.venue) ?? 0) < 1000) return;
      lastTicker.set(e.venue, e.ts);
    }
    w.push(e, Date.now());
  });
  a.start(inst);
}

const timer = setInterval(() => {
  const now = Date.now();
  for (const e of coalescer.flush()) w.push(inBand(e), now);
}, FLUSH_MS);

setTimeout(
  () => {
    clearInterval(timer);
    const stats = adapters.map((a) => [a.venue, a.stats()]);
    for (const a of adapters) a.stop();
    const text = w.finish(
      `${inst.id} perpetuals on Binance USD-M, Bybit linear and Hyperliquid, recorded live from public streams`,
    );
    const gz = gzipSync(text, { level: 9 });
    writeFileSync(out, gz);
    console.log(
      JSON.stringify(
        {
          records: w.records,
          rawMB: +(text.length / 1e6).toFixed(2),
          gzMB: +(gz.length / 1e6).toFixed(2),
          counts,
          stats,
        },
        null,
        1,
      ),
    );
    process.exit(0);
  },
  Number(secs) * 1000,
);
