# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.1.0] - 2026-12-09

### Added

- Footprint history on open: in live mode the browser fetches the last 30 minutes of trades over REST (Binance
  USD-M `aggTrades`, in batches of at most 40 requests a minute so a visitor stays far below the IP limit), and
  falls back to Bybit or Hyperliquid recent trades when Binance is blocked. The subtitle shows how much history is
  loaded. Live trades are never counted twice, and older batches rebuild their candles so a batch boundary never
  leaves a half candle.

### Changed

- While the history is still short, the heatmap stretches it over the whole width instead of leaving the left part
  empty; empty start-up columns (before the first book arrives) are skipped.
- The scrub track spans the history recorded so far, like a video timeline. It used to span the whole buffer
  capacity, so in the first minutes there was only a sliver to click and most clicks jumped back to live.
- Panel headers wrap their controls to a second row instead of cutting the title (Liquidations at 1024 px, the
  footprint title on narrow phones).
- The Docker image's Content-Security-Policy allows the Bybit and Hyperliquid REST hosts used by the history
  fallback.

## [1.0.0] - 2026-12-09

### Added

- Dockerfile and compose file serving the static build from unprivileged nginx with a strict Content-Security-Policy.
- README with hero clip and screenshots, live verification notes.

### Changed

- Venue pills shrink to status dots on mid-size screens so the header stays on one row.
- The footprint subtitle is hidden on phones so the timeframe switch fits.

## [0.5.0] - 2026-12-09

### Added

- Playwright end-to-end suite on replay mode: rendering, pause and scrub, theme and layout persistence, help dialog,
  HUD, liquidation filter, symbol picker, phone layout and the automatic fallback to the recording.
- `?venues=` URL option to connect to a subset of venues.
- CI workflow (lint, typecheck, coverage, build and e2e on Node 22 and 24, GitHub Pages deploy) and a tag-driven
  release workflow.
- Architecture overview, six ADRs, roadmap, contributing guide, security policy, milestones, issue templates.

### Fixed

- Pausing on the newest column did not show the paused state until the cursor moved.
- The help dialog's focus trap counted SVG `<use href>` elements as focusable and let Tab escape.
- The composite ("All venues") DOM could show a crossed touch when venues traded a few dollars apart.

## [0.4.0] - 2026-12-09

### Added

- The terminal: feed worker, market engine, heatmap, footprint with CVD and volume profile, DOM ladder, venue
  comparison, liquidation tape with size buckets, performance HUD.
- Symbol picker (BTC, ETH, SOL, HYPE), heat source switch, resizable panels saved in `localStorage`, dark and light
  themes, keyboard shortcuts, pause/scrub/replay of the last 10 minutes.
- Five-minute recorder and a bundled BTC replay sample (1.9 MB gzip); automatic fallback to it when live data does
  not arrive.

## [0.3.0] - 2026-12-09

### Added

- `@market-terminal/render`: column ring buffer, price scales, streaming intensity normaliser (quantile + gamma),
  colour LUTs, live footprint and trade-bubble aggregation, heatmap and DOM canvas views.

### Fixed

- Hyperliquid `l2Book` is subscribed with `fast: true`; the default feed only updates every few seconds.

## [0.2.0] - 2026-12-09

### Added

- `@market-terminal/feeds`: managed WebSocket with backoff and stale detection; Binance USD-M, Bybit linear and
  Hyperliquid adapters with sequence checks; book coalescer; replay writer, parser and player.

## [0.1.0] - 2026-12-09

### Added

- Monorepo scaffold (npm workspaces, TypeScript, Vite, Vitest, ESLint, Prettier).
- `@market-terminal/book`: sorted L2 book, Binance/Bybit/snapshot sequence checkers, CRC-32 book checksum, property tests.
- Vendored `orderflow-footprint` and `hyperliquid-read`.

[Unreleased]: https://github.com/stanisic-dev/market-terminal/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/stanisic-dev/market-terminal/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/stanisic-dev/market-terminal/compare/v0.5.0...v1.0.0
[0.5.0]: https://github.com/stanisic-dev/market-terminal/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/stanisic-dev/market-terminal/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/stanisic-dev/market-terminal/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/stanisic-dev/market-terminal/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/stanisic-dev/market-terminal/releases/tag/v0.1.0
