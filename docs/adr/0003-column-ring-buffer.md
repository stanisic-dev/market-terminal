# 3. Fixed-capacity column ring for heatmap history

- Status: accepted
- Date: 2026-12-09

## Context

History has to support three things: appending a column every 100 ms forever, random access by column for drawing and
scrubbing, and a hard memory ceiling. A growing array that is spliced at the front allocates and copies continuously.

## Decision

`ColumnRing` preallocates one `Float32Array` per side of `capacity × rows` (6000 × 400 by default, about 19 MB) and
writes column `seq` into slot `seq % capacity`. Each slot also stores its time, origin price, best bid/ask and last
trade. Columns are addressed by a monotonically increasing sequence number; `head` is the newest and `tail` the oldest
still in the ring.

The heatmap's offscreen strip cache uses the same modulo layout, so "column `seq` changed" maps to exactly one strip.

## Consequences

- No allocation in steady state, and memory is known up front.
- Pause and scrub are just "draw up to column `seq`" — the worker keeps streaming into the ring while you look back.
- When a paused cursor falls behind the tail it is clamped to the oldest column instead of reading overwritten data.
- Each column stores its own origin, so the price grid can move with the market without rewriting history.
