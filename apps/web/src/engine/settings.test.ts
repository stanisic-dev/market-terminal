import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYOUT,
  DEFAULT_SETTINGS,
  loadLayout,
  loadSettings,
  resetLayout,
  saveLayout,
  saveSettings,
  urlOptions,
  type StorageLike,
} from "./settings.js";

class Mem implements StorageLike {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}
const SYMS = ["BTC", "ETH", "SOL", "HYPE"];

describe("settings", () => {
  it("defaults when empty or corrupt", () => {
    const s = new Mem();
    expect(loadSettings(s, SYMS)).toEqual(DEFAULT_SETTINGS);
    s.setItem("mt.settings.v1", "{not json");
    expect(loadSettings(s, SYMS)).toEqual(DEFAULT_SETTINGS);
  });
  it("round-trips and repairs bad values", () => {
    const s = new Mem();
    saveSettings(s, {
      ...DEFAULT_SETTINGS,
      theme: "light",
      symbol: "ETH",
      heat: "all",
      hud: true,
      fpTf: 15_000,
      liqMin: 100_000,
      speed: 4,
    });
    expect(loadSettings(s, SYMS)).toMatchObject({
      theme: "light",
      symbol: "ETH",
      heat: "all",
      hud: true,
      fpTf: 15_000,
      liqMin: 100_000,
      speed: 4,
    });
    s.setItem(
      "mt.settings.v1",
      JSON.stringify({ theme: "neon", symbol: "DOGE", heat: "kraken", fpTf: 7, liqMin: 3, speed: 99 }),
    );
    expect(loadSettings(s, SYMS)).toEqual(DEFAULT_SETTINGS);
  });
  it("clamps layout fractions and resets", () => {
    const s = new Mem();
    saveLayout(s, { col: 0.99, left: 0.1, r1: 0.5, r2: 0.2 });
    expect(loadLayout(s)).toEqual({ col: 0.85, left: 0.25, r1: 0.5, r2: 0.2 });
    expect(resetLayout(s)).toEqual(DEFAULT_LAYOUT);
    expect(loadLayout(s)).toEqual(DEFAULT_LAYOUT);
  });
  it("reads URL switches", () => {
    expect(urlOptions("")).toEqual({ mode: "auto", fallbackMs: 8000 });
    expect(urlOptions("?mode=replay&speed=4")).toEqual({ mode: "replay", fallbackMs: 8000, speed: 4 });
    expect(urlOptions("?mode=live&fallback=1500")).toEqual({ mode: "live", fallbackMs: 1500 });
    expect(urlOptions("?mode=x&fallback=-1&speed=abc")).toEqual({ mode: "auto", fallbackMs: 8000 });
    expect(urlOptions("?venues=Bybit,kraken,bybit,hyperliquid").venues).toEqual(["bybit", "hyperliquid"]);
    expect(urlOptions("?venues=kraken").venues).toBeUndefined();
  });
});
