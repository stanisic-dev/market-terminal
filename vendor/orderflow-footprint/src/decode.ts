import type { Trade } from "./types.js";

/**
 * Parsers for trade data.
 *
 * - `parseBinanceAggTrades`: the CSV published on data.binance.vision
 *   (agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker).
 * - `decodeCompact`: the delta-encoded format used by the demo (see tools/encode_aggtrades.py).
 */

export function parseBinanceAggTrades(csv: string): Trade[] {
  const out: Trade[] = [];
  for (const line of csv.split(/\r?\n/)) {
    if (!line || line.startsWith("agg_trade_id")) continue;
    const f = line.split(",");
    if (f.length < 7) continue;
    const price = Number(f[1]);
    const qty = Number(f[2]);
    const time = Number(f[5]);
    if (!Number.isFinite(price) || !Number.isFinite(qty) || !Number.isFinite(time)) continue;
    out.push({ time, price, qty, isBuyerMaker: f[6]!.trim().toLowerCase() === "true" });
  }
  return out;
}

export function decodeCompact(text: string): Trade[] {
  const lines = text.split("\n");
  const head = lines[0] ?? "";
  if (!head.startsWith("#v1")) throw new Error("not a compact trade file");
  const meta: Record<string, number> = {};
  for (const kv of head.slice(3).trim().split(/\s+/)) {
    const [k, v] = kv.split("=");
    if (k && v) meta[k] = Number(v);
  }
  const tick = meta.tick ?? Number.NaN;
  const lot = meta.lot ?? Number.NaN;
  if (!(tick > 0 && lot > 0) || !Number.isFinite(meta.base) || !Number.isFinite(meta.p0)) {
    throw new Error("bad compact header");
  }
  const tickDec = Math.max(0, Math.round(-Math.log10(tick)));
  const lotDec = Math.max(0, Math.round(-Math.log10(lot)));
  let t = meta.base!;
  let p = meta.p0!;
  const out: Trade[] = new Array(Math.max(0, lines.length - 1));
  let n = 0;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line) continue;
    const a = line.indexOf(",");
    const b = line.indexOf(",", a + 1);
    t += Number(line.slice(0, a));
    p += Number(line.slice(a + 1, b));
    const q = Number(line.slice(b + 1));
    out[n++] = {
      time: t,
      price: Number((p * tick).toFixed(tickDec)),
      qty: Number((Math.abs(q) * lot).toFixed(lotDec)),
      isBuyerMaker: q < 0,
    };
  }
  out.length = n;
  return out;
}
