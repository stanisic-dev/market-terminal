# Architecture

market-terminal is a static site. Everything runs in the visitor's browser: it opens public WebSocket streams of three
derivatives venues, keeps an order book per venue, and draws a heatmap, a footprint and a ladder from them. There is no
server of mine in the path, no account and no API key.

```mermaid
flowchart LR
  subgraph Venues["Public venue streams"]
    BN["Binance USD-M<br/>depth · aggTrade · forceOrder · markPrice"]
    BY["Bybit linear<br/>orderbook.200 · publicTrade · allLiquidation · tickers"]
    HL["Hyperliquid<br/>l2Book · trades · activeAssetCtx"]
  end

  subgraph Worker["Web Worker (feed.worker.ts)"]
    AD["Venue adapters<br/>packages/feeds"]
    RP["ReplayPlayer<br/>gzip NDJSON v1"]
    SY["Sequence sync<br/>packages/book"]
    EN["MarketEngine<br/>books · trades · liqs · summaries"]
  end

  subgraph Main["Main thread"]
    RING["ColumnRing<br/>6000 × 400 Float32"]
    HM["HeatmapView<br/>offscreen ring + overlay"]
    FP["Footprint + CVD + profile<br/>orderflow-footprint"]
    DOM["DOM ladder"]
    UI["Venues · liquidations · HUD<br/>controls, layout, themes"]
  end

  BN & BY & HL -- "WebSocket (+ one REST snapshot for Binance)" --> AD
  AD --> SY --> EN
  RP --> EN
  EN -- "Tick every 100 ms<br/>(transferable ArrayBuffers)" --> RING
  RING --> HM
  EN -- trades --> FP
  EN -- DOM levels --> DOM
  EN -- summaries, liqs, stats --> UI
```

## Packages

| package | what it owns | tests |
| --- | --- | --- |
| `packages/book` | `L2Book` (two sorted sides), sequence checkers for Binance (`U/u/pu`), Bybit (`u`) and snapshot venues, a CRC-32 book checksum | unit + property |
| `packages/feeds` | `ManagedSocket` (backoff, ping, stale detection), one adapter per venue, the normalised event model, the book coalescer, replay writer/parser/player | unit against captured frames |
| `packages/render` | `ColumnRing`, price scales and the streaming normaliser, colour LUTs, the live footprint, trade-bubble aggregation, canvas views | unit |
| `apps/web` | worker, `MarketEngine`, settings and history cursor, the UI shell | unit + Playwright e2e |
| `vendor/*` | snapshots of my `orderflow-footprint` and `hyperliquid-read` libraries | in their own repositories |

## Data path

1. **Adapters** turn venue messages into one event model: `book` (snapshot or delta, absolute sizes), `trade`
   (aggressor side), `liquidation` (which side was liquidated), `ticker` (mark, index, funding with its interval,
   open interest), plus `status` and `gap`.
2. **Sync.** Every book message passes a sequence check before it reaches the book. On a break the adapter emits `gap`,
   clears the book, and resubscribes (Bybit, Hyperliquid) or fetches a fresh REST snapshot (Binance).
3. **Engine.** `MarketEngine` keeps a book per venue and, once per 100 ms, samples a column: resting size per price
   row for the chosen heat source (one venue or the sum of all three), the touch, the last trade, a pre-aggregated DOM,
   and everything that happened since the previous column.
4. **Transfer.** The worker posts the column with its `Float32Array`/`Float64Array` buffers in the transfer list, so the
   main thread receives them without a copy.
5. **Render.** The heatmap keeps the last 10 minutes in a ring of columns. Each new column is painted once into an
   offscreen canvas strip; every frame blits that canvas in two pieces and draws the overlay (bubbles, lines, axis).

## Live and replay use the same pipeline

The replay player emits the recorded events into the same `MarketEngine` the live adapters use. That is why the
Playwright suite, which runs entirely on the recording, exercises the real worker, engine and renderers, and why the
public demo still works in a browser where the venues' sockets are blocked.

## Decisions

See [`docs/adr`](adr/) for the reasoning behind the bigger choices.
