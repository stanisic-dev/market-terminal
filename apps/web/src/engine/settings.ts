import { VENUES, type Venue } from "@market-terminal/feeds";
import type { HeatSource } from "./protocol.js";

export interface Settings {
  theme: "dark" | "light";
  symbol: string;
  heat: HeatSource;
  hud: boolean;
  /** Footprint timeframe, ms. */
  fpTf: number;
  /** Minimum liquidation notional shown, USD. */
  liqMin: number;
  speed: number;
}

/** Splitter positions as fractions (0..1) of their container. */
export interface Layout {
  col: number;
  left: number;
  r1: number;
  r2: number;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "dark",
  symbol: "BTC",
  heat: "binance",
  hud: false,
  fpTf: 60_000,
  liqMin: 0,
  speed: 1,
};
export const DEFAULT_LAYOUT: Layout = { col: 0.68, left: 0.62, r1: 0.46, r2: 0.26 };

const S_KEY = "mt.settings.v1";
const L_KEY = "mt.layout.v1";

export interface StorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

function read<T extends object>(s: StorageLike, key: string, def: T, check: (v: T) => T): T {
  try {
    const raw = s.getItem(key);
    if (!raw) return { ...def };
    const v = { ...def, ...(JSON.parse(raw) as Partial<T>) };
    return check(v);
  } catch {
    return { ...def };
  }
}

/** Load settings, repairing anything out of range (old versions, hand edits). */
export function loadSettings(s: StorageLike, symbols: readonly string[]): Settings {
  return read(s, S_KEY, DEFAULT_SETTINGS, (v) => ({
    theme: v.theme === "light" ? "light" : "dark",
    symbol: symbols.includes(v.symbol) ? v.symbol : DEFAULT_SETTINGS.symbol,
    heat: (["binance", "bybit", "hyperliquid", "all"] as const).includes(v.heat) ? v.heat : DEFAULT_SETTINGS.heat,
    hud: Boolean(v.hud),
    fpTf: [15_000, 60_000, 300_000].includes(v.fpTf) ? v.fpTf : DEFAULT_SETTINGS.fpTf,
    liqMin: [0, 10_000, 100_000, 1_000_000].includes(v.liqMin) ? v.liqMin : 0,
    speed: [1, 4, 16].includes(v.speed) ? v.speed : 1,
  }));
}

export function saveSettings(s: StorageLike, v: Settings): void {
  s.setItem(S_KEY, JSON.stringify(v));
}

export function loadLayout(s: StorageLike): Layout {
  return read(s, L_KEY, DEFAULT_LAYOUT, (v) => ({
    col: clamp(Number(v.col) || DEFAULT_LAYOUT.col, 0.35, 0.85),
    left: clamp(Number(v.left) || DEFAULT_LAYOUT.left, 0.25, 0.85),
    r1: clamp(Number(v.r1) || DEFAULT_LAYOUT.r1, 0.15, 0.7),
    r2: clamp(Number(v.r2) || DEFAULT_LAYOUT.r2, 0.1, 0.6),
  }));
}

export function saveLayout(s: StorageLike, v: Layout): void {
  s.setItem(L_KEY, JSON.stringify(v));
}

export function resetLayout(s: StorageLike): Layout {
  s.removeItem(L_KEY);
  return { ...DEFAULT_LAYOUT };
}

export interface UrlOptions {
  mode: "live" | "replay" | "auto";
  fallbackMs: number;
  speed?: number;
  /** Only connect to these venues in live mode. */
  venues?: Venue[];
}

/** URL switches: ?mode=live|replay|auto, ?fallback=<ms>, ?speed=<n>, ?venues=binance,bybit. */
export function urlOptions(search: string): UrlOptions {
  const q = new URLSearchParams(search);
  const m = q.get("mode");
  const mode = m === "live" || m === "replay" ? m : "auto";
  const f = Number(q.get("fallback"));
  const sp = Number(q.get("speed"));
  const vs = (q.get("venues") ?? "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter((x): x is Venue => (VENUES as readonly string[]).includes(x));
  return {
    mode,
    fallbackMs: f > 0 ? f : 8000,
    ...(sp > 0 ? { speed: sp } : {}),
    ...(vs.length ? { venues: [...new Set(vs)] } : {}),
  };
}
