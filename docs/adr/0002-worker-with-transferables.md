# 2. Feeds live in a Web Worker; ticks cross with transferable buffers

- Status: accepted
- Date: 2026-12-09

## Context

At busy moments the three venues together send several hundred messages a second. Parsing JSON, keeping three
order books sorted and checking sequence numbers is real CPU work. On the main thread it competes with rendering and
shows up as dropped frames exactly when the market is most interesting.

## Decision

A module worker (`feed.worker.ts`) owns the sockets (or the replay player), the venue adapters and `MarketEngine`.
Every 100 ms it posts one `Tick`:

- the heatmap column as two `Float32Array`s (bids and asks per row) and the DOM levels as `Float64Array`s;
- the trades, liquidations and venue summaries collected since the previous tick, as small plain arrays.

The typed arrays' buffers go in the transfer list, so `postMessage` moves them instead of copying.

## Consequences

- The main thread only renders. Socket bursts, reconnects and REST snapshots do not block a frame.
- The message rate between threads is fixed at 10 Hz whatever the venue rate, which bounds structured-clone work.
- A transferred buffer is detached on the sending side, so the engine allocates fresh arrays per tick. At 400 rows
  that is 3.2 KB per column, which the GC handles without visible pauses.
- Everything inside the worker is plain TypeScript without DOM access, so it is unit-tested in Node.
