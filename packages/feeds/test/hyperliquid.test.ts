import { beforeEach, describe, expect, it } from "vitest";
import { HyperliquidAdapter, instrument, parseHlCtx, type FeedEvent } from "../src/index.js";
import frames from "./fixtures/hyperliquid.json";
import { FakeSocket, FakeTimers } from "./helpers.js";

type Frame = { channel: string; data: unknown };
const F = frames as Frame[];

describe("HyperliquidAdapter", () => {
  beforeEach(() => FakeSocket.reset());

  it("subscribes through HlSocket and turns l2Book, trades and asset context into events", () => {
    const timers = new FakeTimers();
    const events: FeedEvent[] = [];
    const a = new HyperliquidAdapter({ WebSocket: FakeSocket, timers, random: () => 0 });
    a.on((e) => events.push(e));
    a.start(instrument("BTC"));
    const s = FakeSocket.last();
    s.open();
    const subs = s.sent.map((x) => JSON.parse(x).subscription?.type);
    expect(subs).toEqual(["l2Book", "trades", "activeAssetCtx"]);
    for (const f of F) s.msg(f);
    expect(a.book.isValid()).toBe(true);
    const books = events.filter((e) => e.type === "book");
    expect(books.length).toBe(F.filter((f) => f.channel === "l2Book").length);
    expect(books.every((b) => b.type === "book" && b.kind === "snapshot")).toBe(true);
    expect(events.some((e) => e.type === "trade" && e.venue === "hyperliquid")).toBe(true);
    const k = events.find((e) => e.type === "ticker");
    expect(k).toMatchObject({ fundingIntervalHours: 1, symbol: "BTC" });
    expect(a.stats().messages).toBeGreaterThan(0);
    s.drop();
    expect(events.some((e) => e.type === "status" && e.state === "reconnecting")).toBe(true);
    a.stop();
    expect(events.at(-1)).toMatchObject({ type: "status", state: "stopped" });
  });

  it("skips missing context fields", () => {
    const e = parseHlCtx({ coin: "ETH", ctx: { markPx: "3000", funding: "bad" } }, 5);
    expect(e).toEqual({
      type: "ticker",
      venue: "hyperliquid",
      symbol: "ETH",
      ts: 5,
      fundingIntervalHours: 1,
      mark: 3000,
    });
  });
});
