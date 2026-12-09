# 5. Replay format: gzip NDJSON of normalised events

- Status: accepted
- Date: 2026-12-09

## Context

The demo must work where the exchanges' sockets are blocked, and the end-to-end tests must not depend on the network.
That needs a recorded session that is small (the brief allows 3 MB), easy to inspect, and plays through the same code
as live data.

## Decision

Record **normalised events**, not raw venue frames, as newline-delimited JSON:

- line 1 is a header: format, version, instrument, per-venue symbols, the venue index table, start time, duration;
- every other line is a compact array: `[kind, dtMs, venueIndex, …fields, lagMs]` where kind is `b` (book), `t`
  (trade), `l` (liquidation) or `k` (ticker), `dtMs` is the delay since the previous line and `lagMs` the original
  arrival-minus-exchange lag;
- the recorder keeps only book levels within ±2 % of the mid and coalesces book updates to 100 ms;
- the file is gzip-compressed. The browser checks the gzip magic bytes and inflates with `DecompressionStream`, so no
  library is needed.

`ReplayPlayer` emits the events against a clock, loops at the end and shifts timestamps so a looped session keeps
moving forward.

## Consequences

- The bundled 5-minute BTC session from all three venues is 1.9 MB gzipped (about 21 000 lines).
- Parsers are not exercised by replay. They have their own fixture tests; the replay covers engine, worker and UI.
- Delta-time encoding keeps lines short and makes the file diff-friendly when re-recorded.
- `npm run record` produces a new file from live streams in five minutes.
