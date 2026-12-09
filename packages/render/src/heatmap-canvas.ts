// Canvas renderer for the order-book heatmap. Covered by the Playwright suite (it needs a real
// canvas); the maths it relies on lives in ring.ts / scale.ts / palette.ts and is unit-tested.
import { type Bubble, bubbleRadius } from "./footprint.js";
import { HEAT_DARK, HEAT_LIGHT, buildLut } from "./palette.js";
import type { ColumnRing } from "./ring.js";
import {
  Normaliser,
  type PriceView,
  fitColumnWidth,
  follow,
  niceStep,
  priceOfY,
  yOfPrice,
  zoomPrice,
} from "./scale.js";

export interface HeatmapTheme {
  mode: "dark" | "light";
  background: string;
  grid: string;
  text: string;
  muted: string;
  bid: string;
  ask: string;
  last: string;
  buy: string;
  sell: string;
  font: string;
}

export const HEATMAP_DARK: HeatmapTheme = {
  mode: "dark",
  background: "#040914",
  grid: "rgba(160,190,230,0.08)",
  text: "#dce6f5",
  muted: "#7d8ba3",
  bid: "#2dd4bf",
  ask: "#f472b6",
  last: "#fbbf24",
  buy: "rgba(45,212,191,0.55)",
  sell: "rgba(248,113,113,0.55)",
  font: "11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
};

export const HEATMAP_LIGHT: HeatmapTheme = {
  mode: "light",
  background: "#fafbfd",
  grid: "rgba(20,30,60,0.08)",
  text: "#121a2b",
  muted: "#5b6578",
  bid: "#0d9488",
  ask: "#be185d",
  last: "#b45309",
  buy: "rgba(13,148,136,0.5)",
  sell: "rgba(220,38,38,0.5)",
  font: "11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
};

export interface HeatmapOptions {
  rowSize: number;
  decimals: number;
  /** Width of one column in CSS px. */
  colWidth?: number;
  /** Milliseconds between columns (the worker's sampling period). */
  columnMs?: number;
  theme?: HeatmapTheme;
  onHover?: (h: { price: number; size: number; time: number } | null) => void;
}

export interface HeatmapStats {
  strips: number;
  fullRepaints: number;
  frameMs: number;
}

const AXIS_W = 70;

/**
 * Bookmap-style heatmap on two stacked canvases.
 *
 * The heat layer lives in an offscreen canvas used as a ring: column `seq` is painted once, into
 * slot `seq % slots`, with `putImageData` on a strip one column wide (the dirty region). Each frame
 * the ring is unwrapped onto the visible canvas with two `drawImage` blits. A full repaint only
 * happens when the price view, colour scale, size or theme changes. The overlay canvas (bubbles,
 * best bid/ask, last price, axis, crosshair) is cheap vector work and is redrawn every frame.
 */
export class HeatmapView {
  readonly stats: HeatmapStats = { strips: 0, fullRepaints: 0, frameMs: 0 };
  view: PriceView = { top: 1, bottom: 0 };
  /** Re-centre on the last price automatically (off after a manual pan, on after double-click). */
  followPrice = true;

  private o: Required<Omit<HeatmapOptions, "onHover">> & Pick<HeatmapOptions, "onHover">;
  private readonly base: CanvasRenderingContext2D;
  private readonly over: CanvasRenderingContext2D;
  private readonly off: HTMLCanvasElement | OffscreenCanvas;
  private readonly offCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  private lut: Uint32Array;
  private readonly norm = new Normaliser();
  private paintedNorm = 0;
  private paintedView: PriceView | null = null;
  private paintedEnd = -1;
  private slots = 0;
  /** Column width actually drawn this frame (CSS px): wider than `colWidth` while history is short. */
  private ecw = 2;
  /** First column that had any book in it (-1 = none yet); empty start-up columns are not stretched. */
  private firstInk = -1;
  /** Oldest column drawn when stretching. */
  private fitFirst = 0;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private dirtyAll = true;
  private needInit = true;
  private pointer: { x: number; y: number } | null = null;
  private drag: { y: number; view: PriceView } | null = null;
  private ro: ResizeObserver | null = null;

  constructor(
    private readonly baseCanvas: HTMLCanvasElement,
    private readonly overlayCanvas: HTMLCanvasElement,
    private readonly ring: ColumnRing,
    opts: HeatmapOptions,
  ) {
    this.o = { colWidth: 2, columnMs: 100, theme: HEATMAP_DARK, ...opts };
    const b = baseCanvas.getContext("2d", { alpha: false });
    const v = overlayCanvas.getContext("2d");
    if (!b || !v) throw new Error("2D canvas not available");
    this.base = b;
    this.over = v;
    this.off = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
    this.offCtx = this.off.getContext("2d") as CanvasRenderingContext2D;
    this.lut = buildLut(this.o.theme.mode === "dark" ? HEAT_DARK : HEAT_LIGHT);
    overlayCanvas.style.touchAction = "none";
    overlayCanvas.addEventListener("wheel", this.onWheel, { passive: false });
    overlayCanvas.addEventListener("pointerdown", this.onDown);
    overlayCanvas.addEventListener("pointermove", this.onMove);
    overlayCanvas.addEventListener("pointerup", this.onUp);
    overlayCanvas.addEventListener("pointerleave", this.onLeave);
    overlayCanvas.addEventListener("dblclick", this.onDouble);
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(overlayCanvas);
    }
    this.resize();
  }

  destroy(): void {
    this.ro?.disconnect();
    this.overlayCanvas.removeEventListener("wheel", this.onWheel);
    this.overlayCanvas.removeEventListener("pointerdown", this.onDown);
    this.overlayCanvas.removeEventListener("pointermove", this.onMove);
    this.overlayCanvas.removeEventListener("pointerup", this.onUp);
    this.overlayCanvas.removeEventListener("pointerleave", this.onLeave);
    this.overlayCanvas.removeEventListener("dblclick", this.onDouble);
  }

  setTheme(t: HeatmapTheme): void {
    this.o.theme = t;
    this.lut = buildLut(t.mode === "dark" ? HEAT_DARK : HEAT_LIGHT);
    this.dirtyAll = true;
  }

  setInstrument(rowSize: number, decimals: number): void {
    this.o.rowSize = rowSize;
    this.o.decimals = decimals;
    this.norm.reset();
    this.firstInk = -1;
    this.followPrice = true;
    this.needInit = true;
    this.dirtyAll = true;
  }

  /** Columns per CSS px are fixed; this changes how many seconds fit on screen. */
  setColumnWidth(px: number): void {
    this.o.colWidth = Math.max(1, Math.min(8, Math.round(px)));
    this.resize();
  }

  get columnWidth(): number {
    return this.o.colWidth;
  }

  /** Column width used for the last frame, CSS px (stretched while the history is short). */
  get drawnColumnWidth(): number {
    return this.ecw;
  }

  /** Seconds of history visible at the current width and zoom. */
  get visibleSeconds(): number {
    return ((this.w - AXIS_W) / this.o.colWidth) * (this.o.columnMs / 1000);
  }

  resize(): void {
    const r = this.overlayCanvas.getBoundingClientRect();
    this.dpr = Math.min(2, (typeof devicePixelRatio === "number" ? devicePixelRatio : 1) || 1);
    this.w = Math.max(1, Math.round(r.width));
    this.h = Math.max(1, Math.round(r.height));
    for (const c of [this.baseCanvas, this.overlayCanvas]) {
      c.width = Math.round(this.w * this.dpr);
      c.height = Math.round(this.h * this.dpr);
    }
    this.slots = Math.ceil((this.w - AXIS_W) / this.o.colWidth) + 2;
    this.off.width = Math.max(1, Math.round(this.slots * this.o.colWidth * this.dpr));
    this.off.height = Math.max(1, Math.round(this.h * this.dpr));
    this.dirtyAll = true;
  }

  /** Called by the app whenever a column was pushed, before `frame`. */
  observe(seq: number): void {
    const c = this.ring.get(seq);
    if (!c) return;
    this.norm.update(c.bids);
    this.norm.update(c.asks);
    if (this.firstInk < 0 || seq < this.firstInk) {
      if (c.bids.some((x) => x > 0) || c.asks.some((x) => x > 0)) this.firstInk = seq;
    }
  }

  /**
   * Draw one frame ending at column `end` (the newest one when live, an older one when paused).
   * `bubbles` are drawn when they fall inside the visible time range.
   */
  frame(end: number, bubbles: readonly Bubble[], minBubbleUsd: number): void {
    const t0 = performance.now();
    const endCol = this.ring.get(end);
    if (endCol) {
      const mid = (endCol.bestBid + endCol.bestAsk) / 2;
      const mark = Number.isFinite(endCol.last) ? endCol.last : mid;
      if (Number.isFinite(mark)) {
        if (!(this.view.top > this.view.bottom) || this.needInit) {
          const span = this.o.rowSize * Math.max(40, this.h / 4);
          this.view = { top: mark + span / 2, bottom: mark - span / 2 };
          this.needInit = false;
        } else if (this.followPrice) {
          this.view = follow(this.view, mark);
        }
      }
    }
    if (this.needInit) {
      this.composite(-1);
      this.drawOverlay(-1, bubbles, minBubbleUsd);
      return;
    }
    if (this.firstInk > this.ring.head) this.firstInk = -1; // the ring was cleared
    const first = Math.max(this.ring.tail, this.firstInk, end - this.slots + 1);
    this.fitFirst = first;
    this.ecw =
      this.firstInk < 0 || first > end
        ? this.o.colWidth
        : fitColumnWidth(end - first + 1, this.w - AXIS_W, this.o.colWidth);
    this.paintHeat(end);
    this.composite(end);
    this.drawOverlay(end, bubbles, minBubbleUsd);
    this.stats.frameMs = performance.now() - t0;
  }

  private paintHeat(end: number): void {
    const normDrift = this.paintedNorm > 0 ? Math.abs(this.norm.value / this.paintedNorm - 1) : 1;
    const full =
      this.dirtyAll ||
      this.paintedView !== this.view ||
      normDrift > 0.25 ||
      end < this.paintedEnd ||
      end - this.paintedEnd >= this.slots;
    if (full) {
      this.offCtx.fillStyle = this.o.theme.background;
      this.offCtx.fillRect(0, 0, this.off.width, this.off.height);
      for (let s = Math.max(this.ring.tail, end - this.slots + 1); s <= end; s++) this.paintStrip(s);
      this.dirtyAll = false;
      this.paintedView = this.view;
      this.paintedNorm = this.norm.value;
      this.stats.fullRepaints++;
    } else {
      for (let s = this.paintedEnd + 1; s <= end; s++) this.paintStrip(s);
    }
    this.paintedEnd = end;
  }

  private paintStrip(seq: number): void {
    const c = this.ring.get(seq);
    const cw = Math.max(1, Math.round(this.o.colWidth * this.dpr));
    const x = (seq % this.slots) * cw;
    const H = this.off.height;
    if (!c) return;
    const img = this.offCtx.createImageData(cw, H);
    const px = new Uint32Array(img.data.buffer);
    const v = this.view;
    const rs = this.o.rowSize;
    const rows = this.ring.rows;
    const bg = this.lut[0]!;
    // Precompute: index = 255 · min(1, (size/ref)^γ). Done per pixel row, so keep it cheap.
    const inv = this.norm.value > 0 ? 1 / this.norm.value : 0;
    const g = this.norm.gamma;
    for (let y = 0; y < H; y++) {
      const price = v.top - ((y + 0.5) / H) * (v.top - v.bottom);
      const r = Math.floor((price - c.origin) / rs);
      let color = bg;
      if (r >= 0 && r < rows) {
        const size = c.bids[r]! + c.asks[r]!;
        if (size > 0) color = this.lut[Math.min(255, Math.round(255 * Math.pow(size * inv, g)))]!;
      }
      const o = y * cw;
      for (let k = 0; k < cw; k++) px[o + k] = color;
    }
    this.offCtx.putImageData(img, x, 0);
    this.stats.strips++;
  }

  private composite(end: number): void {
    const ctx = this.base;
    const cw = Math.max(1, Math.round(this.o.colWidth * this.dpr));
    const plotW = Math.round((this.w - AXIS_W) * this.dpr);
    ctx.fillStyle = this.o.theme.background;
    ctx.fillRect(0, 0, this.baseCanvas.width, this.baseCanvas.height);
    if (end < 0) return;
    const H = this.off.height;
    const right = plotW;
    if (this.ecw > this.o.colWidth) {
      // short history: stretch the n valid columns over the whole plot (n < slots, so at most
      // two ring segments: [first, wrap) then [0, end])
      const first = this.fitFirst;
      const n = end - first + 1;
      const k = right / (n * cw);
      const s0 = first % this.slots;
      const s1 = (end % this.slots) + 1;
      if (s0 < s1) {
        ctx.drawImage(this.off as CanvasImageSource, s0 * cw, 0, (s1 - s0) * cw, H, 0, 0, right, H);
      } else {
        const w1 = (this.slots - s0) * cw;
        ctx.drawImage(this.off as CanvasImageSource, s0 * cw, 0, w1, H, 0, 0, w1 * k, H);
        ctx.drawImage(this.off as CanvasImageSource, 0, 0, s1 * cw, H, w1 * k, 0, right - w1 * k, H);
      }
      return;
    }
    // ring position just after the end column; everything left of it in the ring is newer-to-older
    const p = ((end % this.slots) + 1) * cw;
    // [0, p) of the ring ends at the right edge
    const a = Math.min(p, right);
    ctx.drawImage(this.off as CanvasImageSource, p - a, 0, a, H, right - a, 0, a, H);
    // [p, offW) continues to the left
    const rest = right - a;
    if (rest > 0) {
      const b = Math.min(this.off.width - p, rest);
      if (b > 0) ctx.drawImage(this.off as CanvasImageSource, this.off.width - b, 0, b, H, right - a - b, 0, b, H);
    }
  }

  private xOfSeq(seq: number, end: number): number {
    return this.w - AXIS_W - (end - seq + 0.5) * this.ecw;
  }

  private drawOverlay(end: number, bubbles: readonly Bubble[], minBubbleUsd: number): void {
    const ctx = this.over;
    const th = this.o.theme;
    const W = this.w;
    const H = this.h;
    const plotW = W - AXIS_W;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.font = th.font;
    const v = this.view;
    // price grid + axis
    const step = niceStep(v.top - v.bottom, Math.max(4, Math.round(H / 60)));
    ctx.fillStyle = th.background;
    ctx.fillRect(plotW, 0, AXIS_W, H);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (let p = Math.ceil(v.bottom / step) * step; p <= v.top; p += step) {
      const y = Math.round(yOfPrice(v, p, H)) + 0.5;
      ctx.fillStyle = th.grid;
      ctx.fillRect(0, y, plotW, 1);
      ctx.fillStyle = th.muted;
      ctx.fillText(p.toFixed(this.o.decimals), plotW + 8, y);
    }
    if (end < 0) return;
    const first = Math.max(this.ring.tail, end - Math.ceil(plotW / this.ecw));
    // best bid / ask as stepped lines, last price as a thicker line
    const line = (pick: (s: number) => number, color: string, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      let started = false;
      let prevY = 0;
      for (let s = first; s <= end; s++) {
        const val = pick(s);
        if (!Number.isFinite(val)) continue;
        const x = this.xOfSeq(s, end);
        const y = yOfPrice(v, val, H);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, prevY);
          ctx.lineTo(x, y);
        }
        prevY = y;
      }
      ctx.stroke();
    };
    const col = (s: number) => this.ring.get(s);
    line((s) => col(s)?.bestBid ?? Number.NaN, th.bid, 1);
    line((s) => col(s)?.bestAsk ?? Number.NaN, th.ask, 1);
    line((s) => col(s)?.last ?? Number.NaN, th.last, 1.6);
    // trade bubbles
    const endT = this.ring.time(end);
    const msPerPx = this.o.columnMs / this.ecw;
    const tMin = endT - plotW * msPerPx;
    for (const b of bubbles) {
      if (b.time < tMin || b.time > endT || b.notional < minBubbleUsd) continue;
      const x = plotW - (endT - b.time) / msPerPx;
      const y = yOfPrice(v, b.price, H);
      if (y < -30 || y > H + 30) continue;
      const r = bubbleRadius(b.notional);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = b.side === "buy" ? th.buy : th.sell;
      ctx.fill();
      ctx.strokeStyle = b.side === "buy" ? th.bid : th.ask;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    // last price tag on the axis
    const last = col(end);
    if (last) {
      const lp = Number.isFinite(last.last) ? last.last : (last.bestBid + last.bestAsk) / 2;
      const y = yOfPrice(v, lp, H);
      ctx.fillStyle = th.last;
      ctx.fillRect(plotW, y - 9, AXIS_W, 18);
      ctx.fillStyle = th.mode === "dark" ? "#0b0f19" : "#ffffff";
      ctx.fillText(lp.toFixed(this.o.decimals), plotW + 8, y);
    }
    // crosshair
    const p = this.pointer;
    if (p && p.x < plotW) {
      ctx.strokeStyle = th.muted;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(0, p.y + 0.5);
      ctx.lineTo(plotW, p.y + 0.5);
      ctx.moveTo(p.x + 0.5, 0);
      ctx.lineTo(p.x + 0.5, H);
      ctx.stroke();
      ctx.setLineDash([]);
      const price = priceOfY(v, p.y, H);
      ctx.fillStyle = th.text;
      ctx.fillRect(plotW, p.y - 9, AXIS_W, 18);
      ctx.fillStyle = th.background;
      ctx.fillText(price.toFixed(this.o.decimals), plotW + 8, p.y);
      if (this.o.onHover) {
        const seq = end - Math.round((plotW - p.x) / this.ecw);
        const c = col(seq);
        const r = c ? Math.floor((price - c.origin) / this.o.rowSize) : -1;
        const size = c && r >= 0 && r < this.ring.rows ? c.bids[r]! + c.asks[r]! : 0;
        this.o.onHover({ price, size, time: c?.time ?? Number.NaN });
      }
    }
  }

  private local(e: { clientX: number; clientY: number }) {
    const r = this.overlayCanvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const p = this.local(e);
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      this.setColumnWidth(this.o.colWidth + (e.deltaY + e.deltaX > 0 ? -1 : 1));
      return;
    }
    const anchor = priceOfY(this.view, p.y, this.h);
    this.view = zoomPrice(this.view, e.deltaY > 0 ? 1.12 : 1 / 1.12, anchor, this.o.rowSize * 10);
  };

  private onDown = (e: PointerEvent) => {
    this.overlayCanvas.setPointerCapture?.(e.pointerId);
    this.drag = { y: this.local(e).y, view: this.view };
  };

  private onMove = (e: PointerEvent) => {
    const p = this.local(e);
    this.pointer = p;
    if (this.drag) {
      const dy = p.y - this.drag.y;
      if (Math.abs(dy) > 2) this.followPrice = false;
      const per = (this.drag.view.top - this.drag.view.bottom) / this.h;
      this.view = { top: this.drag.view.top + dy * per, bottom: this.drag.view.bottom + dy * per };
    }
  };

  private onUp = () => {
    this.drag = null;
  };

  private onLeave = () => {
    this.pointer = null;
    this.drag = null;
    this.o.onHover?.(null);
  };

  private onDouble = () => {
    this.followPrice = true;
    this.needInit = true;
  };

  /** Programmatic zoom (keyboard +/-). */
  zoom(factor: number): void {
    const mid = (this.view.top + this.view.bottom) / 2;
    this.view = zoomPrice(this.view, factor, mid, this.o.rowSize * 10);
  }

  recenter(): void {
    this.onDouble();
  }
}
