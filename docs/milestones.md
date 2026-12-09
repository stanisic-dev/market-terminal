# Milestones

| milestone | scope | state |
| --- | --- | --- |
| **v0.1 — Book core** | Sorted L2 book, sequence checkers for each venue, CRC-32 checksum, property tests | done |
| **v0.2 — Feeds** | Managed socket, Binance / Bybit / Hyperliquid adapters with fixtures, replay format | done |
| **v0.3 — Render core** | Column ring, scales, normaliser, colour LUTs, footprint and bubbles, canvas views | done |
| **v0.4 — Terminal** | Worker + engine, all panels, controls, layout, themes, recorder and replay sample | done |
| **v0.5 — Quality gates** | Engine tests on the recording, Playwright e2e, CI, Pages deploy | done |
| **v1.0 — Release** | Docs, ADRs, media, Docker, release workflow | done |
| **v1.1 — More replays** | ETH, SOL and HYPE recordings; recording picker; busier BTC session | planned |
| **v1.2 — More venues** | OKX and Coinbase International adapters with live checksum validation | planned |
| **v1.3 — Book behaviour** | Iceberg / refill and pulled-liquidity markers on the heatmap | planned |

Issues for the planned milestones are in [`tools/gh-bootstrap.json`](../tools/gh-bootstrap.json); running it against a
fresh repository creates the labels, milestones and issues.
