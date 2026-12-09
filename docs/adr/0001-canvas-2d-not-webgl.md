# 1. Canvas 2D with a strip cache instead of WebGL

- Status: accepted
- Date: 2026-12-09

## Context

The heatmap shows 10 minutes of order-book history at 100 ms resolution: up to 6000 columns × 400 price rows, plus a few
hundred trade bubbles, redrawn at the display's frame rate while new columns arrive ten times a second. WebGL is the
obvious tool for a large textured grid. It also brings context loss handling, shader code, a second text pipeline for
the axis and labels, and a harder test story (headless WebGL is software-rendered and slow in CI).

## Decision

Use Canvas 2D with one offscreen canvas that holds the whole visible history as pixel strips:

- a new column is converted to RGBA once (`putImageData` of one strip, using a 256-entry colour LUT) — the dirty region;
- each frame copies the offscreen canvas onto the screen with at most two `drawImage` calls (the ring wraps);
- bubbles, lines, the price axis and the crosshair are drawn on a separate overlay canvas;
- a full repaint happens only when the view changes: price zoom or pan, column width, theme, resize, or when the
  intensity normaliser moves by more than a threshold.

## Consequences

- A frame costs well under a millisecond in steady state (measured in the HUD as `frame (heatmap)`), because the
  per-pixel work happens once per column, not once per frame.
- Text, hit-testing and theming stay in plain Canvas 2D, and Playwright can read pixels back in tests.
- Zoom and pan are a repaint of every visible column (tens of milliseconds at full history). That is acceptable for an
  interaction that happens on a wheel event, not every frame.
- If the grid ever needs per-pixel smoothing or millions of cells, the strip cache can move into a WebGL texture with
  the same ring layout. The ring and the normaliser do not depend on the renderer.
