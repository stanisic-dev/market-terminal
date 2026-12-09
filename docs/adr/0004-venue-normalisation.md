# 4. One event model for three venues, with sequence checks per venue

- Status: accepted
- Date: 2026-12-09

## Context

Binance, Bybit and Hyperliquid describe the same things differently:

| | Binance USD-M | Bybit linear | Hyperliquid |
| --- | --- | --- | --- |
| book | REST snapshot + diff stream with `U`/`u`/`pu` | WS snapshot then deltas, `u` increments by 1 | full `l2Book` snapshots |
| trade side | `m` = buyer is maker | `S` = taker side | `side` B/A = taker side |
| liquidations | `forceOrder` (side of the closing order) | `allLiquidation` (side of the position) | not public |
| funding | every 8 h, rate per interval | interval varies, in `tickers` | every hour |

## Decision

Adapters emit one model: `book` (snapshot or delta with absolute sizes, size 0 removes a level), `trade` with the
**aggressor** side, `liquidation` with the **liquidated position** side, `ticker` with funding plus its interval in
hours, and `status`/`gap` for connection health. Funding is compared as a per-8-hour rate (`funding8h`).

Every book message passes a venue-specific checker before it touches the book:

- Binance: buffer diffs, fetch a snapshot, drop diffs with `u ≤ lastUpdateId`, the first applied diff must straddle
  the snapshot id, then each diff's `pu` must equal the previous `u`. A break → `gap` → new snapshot.
- Bybit: a snapshot (or `u = 1`) resets the book; then `u` must be previous + 1. A break → `gap` → resubscribe.
- Hyperliquid: snapshots only; each must be newer than the last.

Live, the engine applies every delta and samples the books once per 100 ms. The recorder additionally runs
`BookCoalescer`, which merges the deltas of each 100 ms window into one change set, to keep the replay file small.

## Consequences

- The engine, renderers and replay never branch on the venue. Adding a venue is one adapter and its fixtures.
- Captured real frames (`packages/feeds/test/fixtures`) pin the parsers; the checkers have unit and property tests.
- Hyperliquid's fast book feed is shallow (five levels a side when I measured it), and Hyperliquid has no public
  liquidation stream. The UI says so instead of inventing data.
