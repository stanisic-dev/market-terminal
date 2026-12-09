/** Small, pure formatting helpers shared by the panels (unit-tested). */

export const dash = "—";

export function price(v: number, decimals: number): string {
  return Number.isFinite(v)
    ? v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    : dash;
}

export function bps(v: number, digits = 2): string {
  return Number.isFinite(v) ? `${v.toFixed(digits)}` : dash;
}

/** Signed basis points with an explicit +. */
export function signedBps(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return dash;
  const s = v.toFixed(digits);
  return v > 0 ? `+${s}` : s;
}

/** Fraction → percent with sign, e.g. 0.0001 → "+0.0100%". */
export function pct(v: number, digits = 4): string {
  if (!Number.isFinite(v)) return dash;
  const s = (v * 100).toFixed(digits);
  return `${v > 0 ? "+" : ""}${s}%`;
}

export function qty(v: number): string {
  if (!Number.isFinite(v)) return dash;
  const a = Math.abs(v);
  if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  if (a >= 100) return v.toFixed(0);
  if (a >= 1) return v.toFixed(2);
  return v.toFixed(4);
}

export function usd(v: number): string {
  if (!Number.isFinite(v)) return dash;
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(v / 1e3).toFixed(1)}k`;
  return `$${v.toFixed(0)}`;
}

export function rate(v: number): string {
  return Number.isFinite(v) ? (v >= 100 ? v.toFixed(0) : v.toFixed(1)) : dash;
}

/** HH:MM:SS in UTC. */
export function clock(ms: number): string {
  if (!Number.isFinite(ms)) return dash;
  return new Date(ms).toISOString().slice(11, 19);
}

/** "-1:05" style offset from live. */
export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `-${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Mid of each venue relative to the mean of all venue mids, in bps. */
export function midDeviation(mids: number[]): number[] {
  const ok = mids.filter(Number.isFinite);
  if (!ok.length) return mids.map(() => Number.NaN);
  const mean = ok.reduce((a, b) => a + b, 0) / ok.length;
  return mids.map((m) => (Number.isFinite(m) ? ((m - mean) / mean) * 1e4 : Number.NaN));
}
