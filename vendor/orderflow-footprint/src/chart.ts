import { findAbsorption, type Absorption } from "./absorption.js";
import { cumulativeDelta, type CvdPoint } from "./cvd.js";
import { findImbalances, findStackedImbalances, rowKey } from "./footprint.js";
import { volumeProfile, type VolumeProfile } from "./profile.js";
import type { FootprintCandle, Imbalance, StackedImbalance } from "./types.js";
import {
  cellMode,
  clampOffset,
  fitPrice,
  formatVolume,
  indexAt,
  niceStep,
  pan,
  priceAt,
  visibleRange,
  xOf,
  yOf,
  zoomX,
  zoomY,
  type View,
} from "./view.js";

export interface Theme {
  background: string;
  grid: string;
  text: string;
  muted: string;
  up: string;
  down: string;
  /** Cell text colours: aggressive buys / sells. */
  ask: string;
  bid: string;
  poc: string;
  imbalanceBuy: string;
  imbalanceSell: string;
  absorption: string;
  crosshair: string;
  font: string;
}

export const DARK: Theme = {
  background: "#0d1117",
  grid: "rgba(240,246,252,0.07)",
  text: "#e6edf3",
  muted: "#8b949e",
  up: "#3fb950",
  down: "#f85149",
  ask: "#7ee2a8",
  bid: "#ff9b94",
  poc: "#e3b341",
  imbalanceBuy: "#2ea043",
  imbalanceSell: "#da3633",
  absorption: "#58a6ff",
  crosshair: "rgba(240,246,252,0.35)",
  font: "11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
};

export const LIGHT: Theme = {
  background: "#ffffff",
  grid: "rgba(31,35,40,0.08)",
  text: "#1f2328",
  muted: "#59636e",
  up: "#1a7f37",
  down: "#cf222e",
  ask: "#116329",
  bid: "#a40e26",
  poc: "#9a6700",
  imbalanceBuy: "#1a7f37",
  imbalanceSell: "#cf222e",
  absorption: "#0969da",
  crosshair: "rgba(31,35,40,0.35)",
  font: "11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
};

export interface ChartOptions {
  rowSize: number;
  theme?: Theme;
  /** Decimals used on the price axis. Default: from rowSize. */
  priceDecimals?: number;
  imbalanceRatio?: number;
  imbalanceMinVolume?: number;
  stackedMin?: number;
  absorption?: { volumeMultiple?: number; minVolume?: number; confirmBars?: number };
  /** Called with the candle under the pointer (or null) for an external tooltip. */
  onHover?: (info: HoverInfo | null) => void;
}

export interface HoverInfo {
  candle: FootprintCandle;
  index: number;
  /** Row under the pointer, if any. */
  level: { price: number; bid: number; ask: number } | null;
  cvd: number;
  imbalances: Imbalance[];
  x: number;
  y: number;
}

interface Derived {
  imbalances: Imbalance[][];
  stacked: StackedImbalance[][];
  absorption: Absorption[];
  cvd: CvdPoint[];
  profile: VolumeProfile;
}

const TIME_H = 22;

/**
 * Canvas footprint chart. One canvas, three panes: footprint (with a session volume profile on the
 * right), delta / CVD below, axes. Mouse: wheel zooms time, Shift+wheel or wheel over the price axis
 * zooms price, drag pans, double-click refits. Touch: drag pans, two fingers zoom.
 */
export class FootprintChart {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private opts: Required<Omit<ChartOptions, "onHover" | "absorption" | "priceDecimals">> & ChartOptions;
  private candles: FootprintCandle[] = [];
  private d: Derived | null = null;
  private view: View = { offset: 0, candleWidth: 80, top: 1, bottom: 0 };
  private autoFit = true;
  private width = 0;
  private height = 0;
  private pointer: { x: number; y: number } | null = null;
  private drag: { x: number; y: number; view: View } | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  private pinchStart: { dist: number; view: View; mid: number } | null = null;
  private frame = 0;
  private pending = false;
  private ro: ResizeObserver | null = null;
  private decimals: number;

  constructor(canvas: HTMLCanvasElement, options: ChartOptions) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas not available");
    this.canvas = canvas;
    this.ctx = ctx;
    this.opts = {
      theme: DARK,
      imbalanceRatio: 3,
      imbalanceMinVolume: 0,
      stackedMin: 3,
      ...options,
    };
    this.decimals = options.priceDecimals ?? Math.max(0, Math.round(-Math.log10(options.rowSize)));
    canvas.style.touchAction = "none";
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("pointerdown", this.onDown);
    canvas.addEventListener("pointermove", this.onMove);
    canvas.addEventListener("pointerup", this.onUp);
    canvas.addEventListener("pointercancel", this.onUp);
    canvas.addEventListener("pointerleave", this.onLeave);
    canvas.addEventListener("dblclick", this.onDouble);
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(canvas);
    }
    this.resize();
  }

  destroy(): void {
    this.ro?.disconnect();
    if (typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(this.frame);
    this.pending = false;
    this.canvas.removeEventListener("wheel", this.onWheel);
    this.canvas.removeEventListener("pointerdown", this.onDown);
    this.canvas.removeEventListener("pointermove", this.onMove);
    this.canvas.removeEventListener("pointerup", this.onUp);
    this.canvas.removeEventListener("pointercancel", this.onUp);
    this.canvas.removeEventListener("pointerleave", this.onLeave);
    this.canvas.removeEventListener("dblclick", this.onDouble);
  }

  setTheme(theme: Theme): void {
    this.opts.theme = theme;
    this.request();
  }

  /** Change detection settings; takes effect on the next `setData`. */
  configure(o: Pick<ChartOptions, "imbalanceRatio" | "imbalanceMinVolume" | "stackedMin" | "absorption">): void {
    Object.assign(this.opts, o);
  }

  /** Replace the data. `keepView` keeps zoom and scroll (useful while streaming). */
  setData(candles: FootprintCandle[], rowSize = this.opts.rowSize, keepView = false): void {
    this.candles = candles;
    this.opts.rowSize = rowSize;
    this.decimals = this.opts.priceDecimals ?? Math.max(0, Math.round(-Math.log10(rowSize)));
    const o = this.opts;
    this.d = {
      imbalances: candles.map((c) => findImbalances(c, { ratio: o.imbalanceRatio, minVolume: o.imbalanceMinVolume, rowSize })),
      stacked: [],
      absorption: findAbsorption(candles, { rowSize, ...(o.absorption ?? {}) }),
      cvd: cumulativeDelta(candles),
      profile: volumeProfile(candles, rowSize),
    };
    this.d.stacked = this.d.imbalances.map((im) => findStackedImbalances(im, rowSize, o.stackedMin));
    if (!keepView) {
      this.autoFit = true;
      const plotW = this.plotWidth();
      this.view = { ...this.view, candleWidth: 118, offset: Math.max(0, candles.length - plotW / 118 + 0.25) };
    }
    this.request();
  }

  /** Scroll so the last candle is visible. */
  scrollToEnd(): void {
    this.view = { ...this.view, offset: Math.max(0, this.candles.length - this.plotWidth() / this.view.candleWidth + 0.25) };
    this.request();
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, (typeof window !== "undefined" && window.devicePixelRatio) || 1);
    this.width = Math.max(1, Math.round(r.width));
    this.height = Math.max(1, Math.round(r.height));
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.request();
  }

  /** Narrow screens get a slimmer profile and axis so the footprint keeps most of the width. */
  private get profileW(): number {
    return this.width < 560 ? 48 : 90;
  }

  private get axisW(): number {
    return this.width < 560 ? 58 : 70;
  }

  private plotWidth(): number {
    return Math.max(50, this.width - this.axisW - this.profileW);
  }

  private panes() {
    const plotH = Math.round((this.height - TIME_H) * 0.76);
    const cvdTop = plotH + 6;
    const cvdH = this.height - TIME_H - cvdTop;
    return { plotW: this.plotWidth(), plotH, cvdTop, cvdH };
  }

  private request(): void {
    if (this.pending) return;
    this.pending = true;
    const raf = typeof requestAnimationFrame !== "undefined" ? requestAnimationFrame : (f: FrameRequestCallback) => setTimeout(() => f(0), 16) as unknown as number;
    this.frame = raf(() => {
      this.pending = false;
      this.draw();
    });
  }

  // ── interaction ────────────────────────────────────────────

  private local(e: { clientX: number; clientY: number }) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const p = this.local(e);
    const { plotW, plotH } = this.panes();
    const factor = Math.exp(-e.deltaY * 0.0015);
    if (e.shiftKey || p.x > plotW + this.profileW) {
      this.autoFit = false;
      this.view = zoomY(this.view, factor, Math.min(p.y, plotH), plotH);
    } else {
      this.view = clampOffset(zoomX(this.view, factor, Math.min(p.x, plotW)), this.candles.length, plotW);
    }
    this.request();
  };

  private onDown = (e: PointerEvent) => {
    this.canvas.setPointerCapture?.(e.pointerId);
    const p = this.local(e);
    this.touches.set(e.pointerId, p);
    if (this.touches.size === 2) {
      const [a, b] = [...this.touches.values()] as [{ x: number; y: number }, { x: number; y: number }];
      this.pinchStart = { dist: Math.abs(a.x - b.x) || 1, view: this.view, mid: (a.x + b.x) / 2 };
      this.drag = null;
    } else {
      this.drag = { ...p, view: this.view };
    }
  };

  private onMove = (e: PointerEvent) => {
    const p = this.local(e);
    if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, p);
    const { plotW, plotH } = this.panes();
    if (this.pinchStart && this.touches.size === 2) {
      const [a, b] = [...this.touches.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const f = (Math.abs(a.x - b.x) || 1) / this.pinchStart.dist;
      this.view = clampOffset(zoomX(this.pinchStart.view, f, this.pinchStart.mid), this.candles.length, plotW);
    } else if (this.drag) {
      const dx = p.x - this.drag.x;
      const dy = p.y - this.drag.y;
      if (Math.abs(dy) > 4) this.autoFit = false;
      this.view = clampOffset(pan(this.drag.view, dx, this.autoFit ? 0 : dy, plotH), this.candles.length, plotW);
    }
    this.pointer = p;
    this.request();
  };

  private onUp = (e: PointerEvent) => {
    this.touches.delete(e.pointerId);
    if (this.touches.size < 2) this.pinchStart = null;
    this.drag = null;
  };

  private onLeave = () => {
    this.pointer = null;
    this.opts.onHover?.(null);
    this.request();
  };

  private onDouble = () => {
    this.autoFit = true;
    this.request();
  };

  // ── drawing ────────────────────────────────────────────────

  draw(): void {
    const ctx = this.ctx;
    const t = this.opts.theme;
    const { plotW, plotH, cvdTop, cvdH } = this.panes();
    ctx.fillStyle = t.background;
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.font = t.font;
    ctx.textBaseline = "middle";
    if (!this.d || this.candles.length === 0) {
      ctx.fillStyle = t.muted;
      ctx.textAlign = "center";
      ctx.fillText("No data", this.width / 2, this.height / 2);
      return;
    }
    const n = this.candles.length;
    const { from, to } = visibleRange(this.view, n, plotW);
    if (this.autoFit && to >= from) {
      const vis = this.candles.slice(from, to + 1);
      const f = fitPrice(vis.map((c) => c.low), vis.map((c) => c.high + this.opts.rowSize));
      this.view = { ...this.view, ...f };
    }
    const v = this.view;
    const row = this.opts.rowSize;
    const rowPx = Math.abs(yOf(v, 0, plotH) - yOf(v, row, plotH));
    const mode = cellMode(rowPx, v.candleWidth);

    // grid + price axis
    const step = niceStep(v.top - v.bottom, Math.max(3, Math.floor(plotH / 48)));
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.fillStyle = t.muted;
    ctx.textAlign = "left";
    for (let p = Math.ceil(v.bottom / step) * step; p <= v.top; p += step) {
      const y = Math.round(yOf(v, p, plotH)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW + this.profileW, y);
      ctx.stroke();
      ctx.fillText(p.toFixed(this.decimals), plotW + this.profileW + 6, y);
    }

    // value area + POC of the whole session behind the candles
    const prof = this.d.profile;
    if (Number.isFinite(prof.poc)) {
      const yA = yOf(v, prof.vah + row, plotH);
      const yB = yOf(v, prof.val, plotH);
      ctx.fillStyle = t.grid;
      ctx.fillRect(plotW, yA, this.profileW, yB - yA);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, plotW, plotH);
    ctx.clip();
    let maxRow = 0;
    for (let i = from; i <= to; i++) for (const l of this.candles[i]!.levels) maxRow = Math.max(maxRow, l.bid, l.ask);
    for (let i = from; i <= to; i++) this.drawCandle(i, mode, rowPx, maxRow, plotH);
    ctx.restore();

    this.drawProfile(plotW, plotH);
    this.drawCvd(from, to, plotW, cvdTop, cvdH, mode);
    this.drawTimeAxis(from, to, plotW);
    this.drawCrosshair(plotW, plotH);
  }

  private drawCandle(i: number, mode: ReturnType<typeof cellMode>, rowPx: number, maxRow: number, plotH: number): void {
    const ctx = this.ctx;
    const t = this.opts.theme;
    const v = this.view;
    const c = this.candles[i]!;
    const row = this.opts.rowSize;
    const x0 = xOf(v, i);
    const w = v.candleWidth;
    const pad = Math.max(1, Math.min(6, w * 0.06));
    const dirColor = c.close >= c.open ? t.up : t.down;
    const imb = this.d!.imbalances[i]!;
    const imbKey = new Map<string, Imbalance>();
    for (const m of imb) imbKey.set(`${m.side}:${rowKey(m.price, row)}`, m);

    if (mode === "candle") {
      const cx = x0 + w / 2;
      ctx.strokeStyle = dirColor;
      ctx.beginPath();
      ctx.moveTo(cx, yOf(v, c.high, plotH));
      ctx.lineTo(cx, yOf(v, c.low, plotH));
      ctx.stroke();
      const yo = yOf(v, c.open, plotH);
      const yc = yOf(v, c.close, plotH);
      ctx.fillStyle = dirColor;
      ctx.fillRect(x0 + pad, Math.min(yo, yc), Math.max(1, w - 2 * pad), Math.max(1, Math.abs(yc - yo)));
      return;
    }

    // thin OHLC strip on the left edge of the column
    const strip = Math.max(2, Math.min(5, w * 0.05));
    ctx.fillStyle = dirColor;
    const yo = yOf(v, c.open, plotH);
    const yc = yOf(v, c.close, plotH);
    ctx.globalAlpha = 0.5;
    ctx.fillRect(x0 + pad, yOf(v, c.high + row, plotH), 1, yOf(v, c.low, plotH) - yOf(v, c.high + row, plotH));
    ctx.globalAlpha = 1;
    ctx.fillRect(x0 + pad - strip / 2 + 0.5, Math.min(yo, yc), strip, Math.max(1, Math.abs(yc - yo)));

    const left = x0 + pad + strip + 2;
    const right = x0 + w - pad;
    const mid = (left + right) / 2;
    const half = (right - left) / 2;
    for (const l of c.levels) {
      const yTop = yOf(v, l.price + row, plotH);
      const h = Math.max(1, rowPx - (rowPx > 6 ? 1 : 0));
      const key = rowKey(l.price, row);
      const buyImb = imbKey.get(`buy:${key}`);
      const sellImb = imbKey.get(`sell:${key}`);
      if (mode === "bars") {
        ctx.fillStyle = t.bid;
        ctx.globalAlpha = sellImb ? 0.95 : 0.55;
        const bw = (l.bid / maxRow) * half;
        ctx.fillRect(mid - bw, yTop, bw, h);
        ctx.fillStyle = t.ask;
        ctx.globalAlpha = buyImb ? 0.95 : 0.55;
        const aw = (l.ask / maxRow) * half;
        ctx.fillRect(mid, yTop, aw, h);
        ctx.globalAlpha = 1;
      } else {
        // background intensity by total volume, imbalances tinted on their side
        const share = (l.bid + l.ask) / (2 * maxRow);
        ctx.fillStyle = t.muted;
        ctx.globalAlpha = 0.06 + 0.22 * Math.min(1, share);
        ctx.fillRect(left, yTop, right - left, h);
        ctx.globalAlpha = 0.28;
        if (sellImb) {
          ctx.fillStyle = t.imbalanceSell;
          ctx.fillRect(left, yTop, half, h);
        }
        if (buyImb) {
          ctx.fillStyle = t.imbalanceBuy;
          ctx.fillRect(mid, yTop, half, h);
        }
        ctx.globalAlpha = 1;
        const yMid = yTop + h / 2;
        ctx.font = sellImb ? `bold ${t.font}` : t.font;
        ctx.fillStyle = sellImb ? t.text : t.bid;
        ctx.textAlign = "right";
        ctx.fillText(formatVolume(l.bid), mid - 4, yMid);
        ctx.font = buyImb ? `bold ${t.font}` : t.font;
        ctx.fillStyle = buyImb ? t.text : t.ask;
        ctx.textAlign = "left";
        ctx.fillText(formatVolume(l.ask), mid + 4, yMid);
        ctx.font = t.font;
        ctx.fillStyle = t.muted;
        ctx.globalAlpha = 0.5;
        ctx.fillRect(mid, yTop + 2, 1, h - 4);
        ctx.globalAlpha = 1;
      }
      if (l.price === c.poc) {
        ctx.strokeStyle = t.poc;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(left + 0.5, yTop + 0.5, right - left - 1, Math.max(1, h - 1));
        ctx.lineWidth = 1;
      }
    }

    // stacked imbalances: a bar on the right edge of the column
    for (const s of this.d!.stacked[i]!) {
      const yA = yOf(v, s.to + row, plotH);
      const yB = yOf(v, s.from, plotH);
      ctx.fillStyle = s.side === "buy" ? t.imbalanceBuy : t.imbalanceSell;
      ctx.fillRect(right + 1, yA, Math.max(2, pad - 1), yB - yA);
    }

    // absorption markers
    for (const a of this.d!.absorption) {
      if (a.index !== i) continue;
      const y = a.side === "bid" ? yOf(v, a.price, plotH) + 7 : yOf(v, a.price + row, plotH) - 7;
      const cx = x0 + w / 2;
      ctx.fillStyle = t.absorption;
      ctx.globalAlpha = a.confirmed ? 1 : 0.45;
      ctx.beginPath();
      ctx.moveTo(cx, y - 5);
      ctx.lineTo(cx + 5, y);
      ctx.lineTo(cx, y + 5);
      ctx.lineTo(cx - 5, y);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  private drawProfile(plotW: number, plotH: number): void {
    const ctx = this.ctx;
    const t = this.opts.theme;
    const v = this.view;
    const prof = this.d!.profile;
    const row = this.opts.rowSize;
    let max = 0;
    for (const l of prof.levels) max = Math.max(max, l.bid + l.ask);
    if (max <= 0) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotW, 0, this.profileW, plotH);
    ctx.clip();
    for (const l of prof.levels) {
      const yTop = yOf(v, l.price + row, plotH);
      const h = Math.max(1, yOf(v, l.price, plotH) - yTop - 0.5);
      const total = ((l.bid + l.ask) / max) * (this.profileW - 8);
      const sell = (l.bid / max) * (this.profileW - 8);
      ctx.fillStyle = l.price === prof.poc ? t.poc : t.bid;
      ctx.globalAlpha = l.price === prof.poc ? 0.9 : 0.45;
      ctx.fillRect(plotW + 4, yTop, sell, h);
      ctx.fillStyle = l.price === prof.poc ? t.poc : t.ask;
      ctx.fillRect(plotW + 4 + sell, yTop, total - sell, h);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
    ctx.fillStyle = t.muted;
    ctx.textAlign = "left";
    ctx.fillText("Profile", plotW + 6, 10);
  }

  private drawCvd(from: number, to: number, plotW: number, top: number, h: number, mode: ReturnType<typeof cellMode>): void {
    const ctx = this.ctx;
    const t = this.opts.theme;
    const v = this.view;
    const cvd = this.d!.cvd;
    ctx.strokeStyle = t.grid;
    ctx.beginPath();
    ctx.moveTo(0, top - 3.5);
    ctx.lineTo(this.width, top - 3.5);
    ctx.stroke();
    if (to < from || h < 20) return;
    const deltaRow = mode === "text" ? 16 : 0;
    const chartTop = top + deltaRow;
    const chartH = h - deltaRow - 4;
    let lo = Infinity;
    let hi = -Infinity;
    let maxAbs = 0;
    for (let i = from; i <= to; i++) {
      lo = Math.min(lo, cvd[i]!.low);
      hi = Math.max(hi, cvd[i]!.high);
      maxAbs = Math.max(maxAbs, Math.abs(cvd[i]!.delta));
    }
    if (hi === lo) hi = lo + 1;
    const y = (val: number) => chartTop + ((hi - val) / (hi - lo)) * chartH;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, top, plotW, h);
    ctx.clip();
    for (let i = from; i <= to; i++) {
      const p = cvd[i]!;
      const x0 = xOf(v, i);
      const w = v.candleWidth;
      const pad = Math.max(1, Math.min(6, w * 0.06));
      const prev = i > 0 ? cvd[i - 1]!.cvd : p.cvd - p.delta;
      ctx.fillStyle = p.delta >= 0 ? t.up : t.down;
      ctx.globalAlpha = 0.35;
      ctx.fillRect(x0 + w / 2 - 0.5, y(p.high), 1, Math.max(1, y(p.low) - y(p.high)));
      ctx.globalAlpha = 0.85;
      ctx.fillRect(x0 + pad, Math.min(y(prev), y(p.cvd)), Math.max(1, w - 2 * pad), Math.max(1, Math.abs(y(p.cvd) - y(prev))));
      ctx.globalAlpha = 1;
      if (deltaRow) {
        ctx.fillStyle = p.delta >= 0 ? t.up : t.down;
        ctx.textAlign = "center";
        ctx.fillText(`Δ ${p.delta >= 0 ? "+" : ""}${formatVolume(p.delta)}`, x0 + w / 2, top + 8);
      }
    }
    ctx.restore();
    ctx.fillStyle = t.muted;
    ctx.textAlign = "left";
    ctx.fillText(mode === "text" ? "Delta / CVD" : "CVD", plotW + 6, top + 8);
    ctx.fillText(formatVolume(hi), plotW + this.profileW + 6, chartTop + 6);
    ctx.fillText(formatVolume(lo), plotW + this.profileW + 6, chartTop + chartH - 4);
  }

  private drawTimeAxis(from: number, to: number, plotW: number): void {
    const ctx = this.ctx;
    const t = this.opts.theme;
    const v = this.view;
    const yy = this.height - TIME_H / 2;
    ctx.fillStyle = t.muted;
    ctx.textAlign = "center";
    const every = Math.max(1, Math.ceil(84 / v.candleWidth));
    for (let i = from; i <= to; i++) {
      if (i % every) continue;
      const x = xOf(v, i) + v.candleWidth / 2;
      if (x < 20 || x > plotW - 20) continue;
      ctx.fillText(hhmm(this.candles[i]!.openTime), x, yy);
    }
  }

  private drawCrosshair(plotW: number, plotH: number): void {
    const p = this.pointer;
    if (!p || p.x > plotW || p.y > plotH || this.drag || this.pinchStart) {
      if (!p) this.opts.onHover?.(null);
      return;
    }
    const ctx = this.ctx;
    const t = this.opts.theme;
    const v = this.view;
    ctx.strokeStyle = t.crosshair;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, Math.round(p.y) + 0.5);
    ctx.lineTo(plotW + this.profileW, Math.round(p.y) + 0.5);
    ctx.moveTo(Math.round(p.x) + 0.5, 0);
    ctx.lineTo(Math.round(p.x) + 0.5, plotH);
    ctx.stroke();
    ctx.setLineDash([]);
    const price = priceAt(v, p.y, plotH);
    const label = price.toFixed(this.decimals);
    ctx.fillStyle = t.text;
    ctx.fillRect(plotW + this.profileW, p.y - 9, this.axisW, 18);
    ctx.fillStyle = t.background;
    ctx.textAlign = "left";
    ctx.fillText(label, plotW + this.profileW + 6, p.y);

    const i = indexAt(v, p.x);
    const c = this.candles[i];
    if (!c) {
      this.opts.onHover?.(null);
      return;
    }
    const key = rowKey(price, this.opts.rowSize);
    const level = c.levels.find((l) => rowKey(l.price, this.opts.rowSize) === key) ?? null;
    this.opts.onHover?.({ candle: c, index: i, level, cvd: this.d!.cvd[i]!.cvd, imbalances: this.d!.imbalances[i]!, x: p.x, y: p.y });
  }
}

function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}
