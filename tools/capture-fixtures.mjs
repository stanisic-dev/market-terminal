// Capture a few seconds of raw public frames per venue as test fixtures (run once; output is committed).
// node tools/capture-fixtures.mjs  → packages/feeds/test/fixtures/*.json
import { writeFileSync, mkdirSync } from "node:fs";

const OUT = "packages/feeds/test/fixtures";
const MS = Number(process.env.MS ?? 6000);
mkdirSync(OUT, { recursive: true });

function capture(url, subs, max) {
  return new Promise((resolve) => {
    const frames = [];
    const ws = new WebSocket(url);
    ws.onopen = () => subs.forEach((s) => ws.send(JSON.stringify(s)));
    ws.onmessage = (e) => frames.length < max && frames.push(String(e.data));
    setTimeout(() => {
      ws.close();
      resolve(frames);
    }, MS);
  });
}

const depth = capture("wss://fstream.binance.com/public/stream?streams=btcusdt@depth@100ms", [], 80);
const snapshot = new Promise((r) => setTimeout(r, 1500)).then(() =>
  fetch("https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=100").then((r) => r.text()),
);
const market = capture(
  "wss://fstream.binance.com/market/stream?streams=btcusdt@aggTrade/btcusdt@markPrice@1s/!forceOrder@arr",
  [],
  60,
);
const bybit = capture(
  "wss://stream.bybit.com/v5/public/linear",
  [
    {
      op: "subscribe",
      args: ["orderbook.50.BTCUSDT", "publicTrade.BTCUSDT", "allLiquidation.BTCUSDT", "tickers.BTCUSDT"],
    },
  ],
  120,
);
const hl = capture(
  "wss://api.hyperliquid.xyz/ws",
  ["l2Book", "trades", "activeAssetCtx"].map((type) => ({ method: "subscribe", subscription: { type, coin: "BTC" } })),
  40,
);
const [d, s, m, b, h] = await Promise.all([depth, snapshot, market, bybit, hl]);
writeFileSync(`${OUT}/binance-depth.json`, JSON.stringify(d.map((x) => JSON.parse(x))));
writeFileSync(`${OUT}/binance-snapshot.json`, s);
writeFileSync(`${OUT}/binance-market.json`, JSON.stringify(m.map((x) => JSON.parse(x))));
writeFileSync(`${OUT}/bybit.json`, JSON.stringify(b.map((x) => JSON.parse(x))));
writeFileSync(`${OUT}/hyperliquid.json`, JSON.stringify(h.map((x) => JSON.parse(x))));
console.log({ depth: d.length, market: m.length, bybit: b.length, hl: h.length });
