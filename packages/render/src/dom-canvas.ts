// DOM ladder view: orderflow-footprint's buildLadder + drawLadder on a DPR-aware canvas.
import { buildLadder, drawLadder, withTraded, type Theme } from "orderflow-footprint";

export class DomLadderView {
  private readonly ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private ro: ResizeObserver | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const c = canvas.getContext("2d");
    if (!c) throw new Error("2D canvas not available");
    this.ctx = c;
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(canvas);
    }
    this.resize();
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(2, devicePixelRatio || 1);
    this.w = Math.max(1, Math.round(r.width));
    this.h = Math.max(1, Math.round(r.height));
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
  }

  /** Rows that fit at ~18 px each, centred on the mid. */
  get depth(): number {
    return Math.max(4, Math.floor(this.h / 18 / 2));
  }

  draw(
    book: { bids: readonly (readonly [number, number])[]; asks: readonly (readonly [number, number])[] },
    rowSize: number,
    theme: Theme,
    decimals: number,
    traded: ReadonlyArray<{ price: number; bid: number; ask: number }> = [],
  ): boolean {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, this.w, this.h);
    if (!book.bids.length || !book.asks.length || book.bids[0]![0] >= book.asks[0]![0]) return false;
    const ladder = withTraded(buildLadder(book, { rowSize, depth: this.depth }), traded, rowSize);
    drawLadder(ctx, ladder, { x: 0, y: 0, w: this.w, h: this.h }, theme, decimals);
    return true;
  }

  destroy(): void {
    this.ro?.disconnect();
  }
}
