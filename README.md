<!-- market-terminal · README styled per stanisic-dev README-STYLE.md -->
<p align="center">
  <a href="https://stanisic-dev.github.io/market-terminal/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/media/banner-dark.png">
      <source media="(prefers-color-scheme: light)" srcset="docs/media/banner-light.png">
      <img alt="market-terminal — Live market microstructure terminal" src="docs/media/banner-dark.png" width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/stanisic-dev/market-terminal/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/stanisic-dev/market-terminal/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2ea44f?style=flat-square"></a>
  <a href="https://github.com/stanisic-dev/market-terminal/releases"><img alt="Release" src="https://img.shields.io/github/v/release/stanisic-dev/market-terminal?style=flat-square&color=ff8a3d"></a>
  <a href="https://github.com/stanisic-dev/market-terminal"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white"></a>
  <a href="https://stanisic-dev.github.io/market-terminal/"><img alt="Live demo" src="https://img.shields.io/badge/demo-live-ff5a1f?style=flat-square&logo=googlechrome&logoColor=white"></a>
</p>

# market-terminal

**Live market microstructure terminal**

A live market-microstructure terminal that runs entirely in your browser. It connects to the public WebSocket streams of
**Binance USD-M**, **Bybit** and **Hyperliquid**, keeps a full order book for each, and draws a Bookmap-style
liquidity heatmap with trade bubbles, a footprint chart with CVD and a volume profile, a DOM ladder, a liquidation
tape and a side-by-side venue comparison. No account, no API key, no backend: open the page and the market starts
moving within a couple of seconds.

<p align="center">
  <a href="https://stanisic-dev.github.io/market-terminal/"><img alt="Open the live demo" src="https://img.shields.io/badge/%E2%96%B6%20%20Live%20demo-stanisic--dev.github.io%2Fmarket--terminal-ff5a1f?style=for-the-badge"></a>
</p>

If your network blocks the exchanges' sockets, the
page switches to a recorded five-minute session by itself.

![market-terminal — live heatmap, pause and scrub, all venues](docs/media/hero.gif)

[Full 29-second clip (MP4)](docs/media/hero.mp4)

## Background

I build [Formion](https://formion.ai), a trading terminal. Its Chart Pro, Order Flow view and Liquidation Map are where
this work started: I wanted to see resting liquidity, aggression and forced closes in one place, across venues, with
no lag between what the exchange sends and what is on screen.

Most of the effort is not in drawing. It is in keeping three order books correct while their sockets drop, buffer and
skip sequence numbers, and in rendering ten updates a second for ten minutes of history without stalling the page.
This repository is that core, rewritten as a standalone, browser-only project with its own tests. It has none of
Formion's servers, data or trading logic.

## What it shows

| panel | what you see |
| --- | --- |
| **Order-book heatmap** | Resting size per $-row over the last 10 minutes, one column every 100 ms. Trade bubbles sized by notional (green = buy aggressor, red = sell), best bid / ask lines, last-price tag, crosshair readout. Wheel zooms price, Shift + wheel zooms time, drag pans. |
| **Footprint · CVD · profile** | Bid × ask volume at every price inside 15 s / 1 m / 5 m candles, point of control, delta and cumulative delta, session volume profile — built with my [orderflow-footprint](https://github.com/stanisic-dev/orderflow-footprint) library. |
| **DOM ladder** | Bid and ask size per row around the touch, plus the volume traded at each price in the current candle. |
| **Venues** | Bid, ask, spread in bps, each mid against the venue average, funding normalised to 8 h and annualised, open interest, message rate and feed lag. |
| **Liquidations** | Forced closes from Binance and Bybit with size buckets ($10k+, $100k+, $1M+). Hyperliquid has no public liquidation stream; the panel says so. |
| **Performance HUD** | FPS, heatmap frame time, venue messages per second, wire throughput, worker time per tick, JS heap, history depth. |

Heatmap and footprint can follow one venue or **all venues combined**. Symbols: BTC, ETH, SOL and HYPE perpetuals.

### Controls

`Space` pause / resume · `←` `→` step 5 s through history · `L` back to live · `1`–`4` symbol · `V` cycle venue ·
`+` `−` price zoom · `[` `]` time zoom · `C` re-centre · `T` theme · `H` HUD · `R` reset layout · `?` help.
Panels are resizable by dragging (or arrow keys on) the splitters; layout, theme and choices are kept in
`localStorage`. Pausing never stops the feed: history keeps filling while you scrub back.
In live mode the footprint opens with the last 30 minutes of trades, fetched by your browser from Binance's public
REST API (Bybit or Hyperliquid recent trades if Binance is blocked where you are).

URL switches: `?mode=live|replay|auto` (default auto), `?fallback=<ms>` (how long auto waits for live data, default
8000), `?speed=1|4|16` (replay speed), `?venues=binance,bybit` (connect to a subset).

## Quick start

```sh
npm ci
npm run dev       # http://localhost:5173 — live data
npm run verify    # lint, types, unit + property tests with coverage, build, Playwright e2e
```

Or with Docker: `docker compose up --build` and open http://localhost:8080.

## How it works

```mermaid
flowchart LR
  V["Binance · Bybit · Hyperliquid<br/>public WebSockets"] --> A["Adapters + sequence checks<br/>(Web Worker)"]
  R["Recorded session<br/>gzip NDJSON"] --> E
  A --> E["MarketEngine<br/>books · trades · liquidations"]
  E -- "Tick every 100 ms<br/>transferable buffers" --> M["Main thread<br/>ring buffer → canvas views"]
```

- **Feeds in a worker.** Sockets, JSON parsing, three order books and sequence checks run in a Web Worker. Once per
  100 ms it posts one column with its typed arrays in the transfer list, so the main thread only renders.
- **Correct books.** Binance: buffered diffs, REST snapshot, `U`/`u`/`pu` chaining. Bybit: snapshot + deltas with `u`
  incrementing by one. Hyperliquid: monotonic snapshots. Any break emits a `gap`, clears the book and resyncs.
- **Cheap frames.** History is a fixed ring of 6000 × 400 cells. Each new column is painted once into an offscreen
  canvas; a frame is two `drawImage` calls plus the overlay, well under a millisecond in steady state.
- **Same pipeline for replay.** The recorded session feeds the same engine the live adapters use, which is what the
  end-to-end tests run against.

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and the [ADRs](docs/adr/): canvas vs WebGL, worker with
transferables, the ring buffer, venue normalisation, the replay format, vendored libraries.

### Repository layout

```text
packages/book     L2 book, sequence checkers, CRC-32 checksum           24 tests (incl. property tests)
packages/feeds    sockets, venue adapters, event model, replay format   27 tests on captured real frames
packages/render   ring buffer, scales, colours, footprint, canvas views 16 tests
apps/web          worker, engine, UI                                    25 unit tests + 11 Playwright e2e
vendor/           orderflow-footprint, hyperliquid-read (see ADR 6)
tools/            replay recorder, fixture capture, vendor sync
```

Coverage of the tested packages is about 98 % of lines; CI enforces 85 %.

## Screenshots

| Dark, live | Light, live |
| --- | --- |
| ![dark](docs/media/terminal-dark-1440.png) | ![light](docs/media/terminal-light-1440.png) |

| Performance HUD (replay) | Tablet | Phone |
| --- | --- | --- |
| ![hud](docs/media/terminal-hud-1440.png) | ![768](docs/media/terminal-768.png) | ![390](docs/media/terminal-390.png) |

## Tech stack

- TypeScript (strict), Vite, Web Workers with transferable buffers
- Canvas 2D views (ADR explains canvas vs WebGL)
- Public WebSockets + REST of Binance USD-M, Bybit and Hyperliquid
- Vitest with property tests, Playwright e2e, Docker + nginx, GitHub Actions releases

## Limits

- Read-only. There is no order entry and nothing that needs a key.
- The heatmap shows what venues publish: Binance and Bybit send deep books (a 1000-level snapshot plus diffs, and
  200 levels), Hyperliquid only the top few levels a side on its fast feed. Hidden and iceberg liquidity is invisible by definition.
- Hyperliquid has no public liquidation stream, so the tape covers Binance and Bybit only.
- Liquidation feeds are not complete records: Binance sends at most one forced order per symbol per second, so bursts
  are under-counted.
- History lives in memory for 10 minutes and is lost on reload. The replay sample is BTC only.
- Exchange availability depends on your network and region. When sockets fail, auto mode falls back to the recording
  and tells you so.

## Roadmap

What is planned next is in [ROADMAP.md](ROADMAP.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Issues and pull requests are welcome. Please keep changes small and run the tests before opening a PR; a bug report with a failing input is the most useful thing you can send me.

## License

MIT © Stanišić ([stanisic-dev](https://github.com/stanisic-dev)) · stanisic.dev@gmail.com

---

<p align="center">
  <a href="https://github.com/stanisic-dev"><img alt="stanisic-dev" src="docs/media/banner-mark.svg" width="28" height="28"></a><br>
  <sub>Part of the <a href="https://github.com/stanisic-dev"><b>stanisic-dev</b></a> portfolio · built by Stanišić in Belgrade · <a href="mailto:stanisic.dev@gmail.com">stanisic.dev@gmail.com</a></sub>
</p>
