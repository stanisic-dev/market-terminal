# Contributing

Thanks for looking. Issues and pull requests are welcome.

## Setup

```sh
npm ci
npm run dev        # http://localhost:5173, live data
npm run verify     # lint, typecheck, unit + property tests with coverage, build, e2e
```

Node 22 or newer. The e2e suite needs a Chromium: `npx playwright install chromium`, or point `PW_CHROMIUM_PATH` at an
existing binary.

## Layout

- `packages/book` — order book and sequence checkers. Pure, no I/O.
- `packages/feeds` — venue adapters, socket management, replay format.
- `packages/render` — ring buffer, scales, colours, footprint, canvas views.
- `apps/web` — the terminal: worker, engine, UI.
- `vendor/*` — copies of my `orderflow-footprint` and `hyperliquid-read`; change those upstream (see ADR 6).

## Rules of thumb

- **Every parser change comes with a fixture.** Capture a real frame with `node tools/capture-fixtures.mjs`, add it to
  `packages/feeds/test/fixtures`, and test against it.
- **Book logic gets a property test** when a unit test cannot cover the space (see `book.property.test.ts`).
- **No new runtime dependencies** without a good reason. The whole app is a few tens of kilobytes gzipped.
- **Keep the main thread for rendering.** Anything per-message belongs in the worker.
- **UI:** SVG icons from the sprite in `index.html`, both themes, no native `alert`/`confirm`/`prompt`, works at 390 px.
- Coverage thresholds are enforced in CI (85 % lines/functions, 75 % branches for the covered packages).

## Commits

Conventional commits (`feat(feeds): …`, `fix(render): …`, `docs: …`). Small, one idea per commit.

## Recording a new replay

```sh
npm run record -- BTC 300 apps/web/public/replay/btc.ndjson.gz   # instrument, seconds, output
```

The recorder connects to the three public streams for the given time and writes the gzip file.
Keep the file under 3 MB.
