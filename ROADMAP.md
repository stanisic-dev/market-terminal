# Roadmap

What is done is in the [changelog](CHANGELOG.md). This is what I want to build next, roughly in order.

## Next

- **More symbols in replay.** Record ETH, SOL and HYPE sessions and let the picker switch between recordings.
- **Busier sample.** Re-record during a volatile hour so the liquidation tape has more than a handful of prints.
- **Volume-weighted bubbles across venues.** Merge prints from the same aggressor burst on different venues.
- **Heatmap colour by venue** in the "All venues" view, so you can see whose liquidity a wall is.

## Later

- **OKX and Coinbase International** adapters (both publish checksummed books, which would let the CRC-32 checker run
  live, not only in tests).
- **Iceberg and spoof markers:** levels that refill after trades, or that disappear just before price reaches them.
- **WebGL strip cache** behind the same `HeatmapView` interface for 4K screens with long histories.
- **Shareable snapshots:** export the current ring window as a replay file and open it from a URL.

## Not planned

- Order entry, accounts or anything that needs an API key. The terminal is read-only on purpose.
- A server component. Everything stays in the browser.
