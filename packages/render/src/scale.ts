/** Price ↔ pixel mapping for a vertical axis. `top` is the price at y = 0. */
export interface PriceView {
  top: number;
  bottom: number;
}

export function yOfPrice(v: PriceView, price: number, height: number): number {
  return ((v.top - price) / (v.top - v.bottom)) * height;
}

export function priceOfY(v: PriceView, y: number, height: number): number {
  return v.top - (y / height) * (v.top - v.bottom);
}

/**
 * Keep the price inside the middle part of the view. When it leaves [margin, 1 - margin] the view
 * re-centres on it; otherwise the same object is returned, so callers can compare by reference
 * and skip a full heatmap repaint.
 */
export function follow(v: PriceView, price: number, margin = 0.2): PriceView {
  if (!Number.isFinite(price)) return v;
  const span = v.top - v.bottom;
  const pos = (v.top - price) / span;
  if (pos >= margin && pos <= 1 - margin) return v;
  return { top: price + span / 2, bottom: price - span / 2 };
}

/** Zoom the price span around an anchor price (factor < 1 zooms in). */
export function zoomPrice(v: PriceView, factor: number, anchor: number, minSpan: number): PriceView {
  const span = Math.max(minSpan, (v.top - v.bottom) * factor);
  const k = (v.top - anchor) / (v.top - v.bottom);
  return { top: anchor + span * k, bottom: anchor - span * (1 - k) };
}

/**
 * Running reference level for colour scaling: a slow exponential moving average of a high
 * percentile of the latest column, so one whale order does not wash out the whole map.
 */
export class Normaliser {
  private ref = 0;

  constructor(
    private readonly alpha = 0.02,
    private readonly quantile = 0.995,
    /** Contrast curve: < 1 lifts thin liquidity, > 1 keeps only walls bright. */
    readonly gamma = 0.8,
  ) {}

  get value(): number {
    return this.ref;
  }

  update(values: ArrayLike<number>): number {
    const xs: number[] = [];
    for (let i = 0; i < values.length; i++) if (values[i]! > 0) xs.push(values[i]!);
    if (xs.length === 0) return this.ref;
    xs.sort((a, b) => a - b);
    const q = xs[Math.min(xs.length - 1, Math.floor(this.quantile * xs.length))]!;
    this.ref = this.ref === 0 ? q : this.ref + this.alpha * (q - this.ref);
    return this.ref;
  }

  /** 0..1 on a power curve, saturating at the reference level. */
  intensity(size: number): number {
    if (!(size > 0) || !(this.ref > 0)) return 0;
    return Math.min(1, Math.pow(size / this.ref, this.gamma));
  }

  reset(): void {
    this.ref = 0;
  }
}

/** A "nice" tick step (1, 2, 2.5 or 5 × 10^k) giving about `target` ticks over `range`. */
export function niceStep(range: number, target = 8): number {
  if (!(range > 0)) return 1;
  const raw = range / target;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * p) return m * p;
  return 10 * p;
}

/**
 * Column width that makes the heatmap use the whole plot while the history is still short.
 * With `columns` columns of `colWidth` px filling less than `plotW`, they are stretched to fit;
 * at least `minColumns` are assumed so the first second does not paint one giant stripe. Once
 * the history is wide enough the configured width is returned unchanged.
 */
export function fitColumnWidth(columns: number, plotW: number, colWidth: number, minColumns = 8): number {
  if (!(plotW > 0) || !(colWidth > 0)) return colWidth;
  if (columns * colWidth >= plotW) return colWidth;
  return plotW / Math.max(columns, minColumns, 1);
}
