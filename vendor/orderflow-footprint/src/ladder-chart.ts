import type { Theme } from "./chart.js";
import type { Ladder } from "./ladder.js";
import { formatVolume } from "./view.js";

/**
 * Draw a DOM ladder: price in the middle column, resting bids on the left, resting asks on the
 * right, size bars behind the numbers, and (if present) traded volume as thin outer bars.
 * Draws into an existing 2D context at (x, y, w, h); the caller owns the canvas.
 */
export function drawLadder(
  ctx: CanvasRenderingContext2D,
  ladder: Ladder,
  box: { x: number; y: number; w: number; h: number },
  theme: Theme,
  decimals: number,
): void {
  const n = ladder.rows.length;
  if (n === 0) return;
  const rowH = box.h / n;
  const priceW = Math.min(90, box.w * 0.34);
  const sideW = (box.w - priceW) / 2;
  const xBid = box.x;
  const xPrice = box.x + sideW;
  const xAsk = xPrice + priceW;
  ctx.save();
  ctx.font = theme.font;
  ctx.textBaseline = "middle";
  ctx.fillStyle = theme.background;
  ctx.fillRect(box.x, box.y, box.w, box.h);
  let maxTraded = 0;
  for (const r of ladder.rows) if (r.traded) maxTraded = Math.max(maxTraded, r.traded.bid, r.traded.ask);

  ladder.rows.forEach((r, i) => {
    const y = box.y + i * rowH;
    const yc = y + rowH / 2;
    // grid line
    ctx.fillStyle = theme.grid;
    ctx.fillRect(box.x, Math.round(y + rowH) - 1, box.w, 1);
    // resting size bars
    if (r.bid > 0) {
      const bw = (r.bid / ladder.maxSize) * (sideW - 6);
      ctx.fillStyle = theme.imbalanceBuy;
      ctx.globalAlpha = 0.3;
      ctx.fillRect(xPrice - 3 - bw, y + 1, bw, rowH - 2);
      ctx.globalAlpha = 1;
      ctx.fillStyle = theme.text;
      ctx.textAlign = "right";
      if (rowH >= 11) ctx.fillText(formatVolume(r.bid), xPrice - 6, yc);
    }
    if (r.ask > 0) {
      const aw = (r.ask / ladder.maxSize) * (sideW - 6);
      ctx.fillStyle = theme.imbalanceSell;
      ctx.globalAlpha = 0.3;
      ctx.fillRect(xAsk + 3, y + 1, aw, rowH - 2);
      ctx.globalAlpha = 1;
      ctx.fillStyle = theme.text;
      ctx.textAlign = "left";
      if (rowH >= 11) ctx.fillText(formatVolume(r.ask), xAsk + 6, yc);
    }
    // traded volume: thin bars on the outer edges
    if (r.traded && maxTraded > 0) {
      ctx.fillStyle = theme.bid;
      ctx.fillRect(xBid, y + 2, (r.traded.bid / maxTraded) * (sideW * 0.35), Math.max(1, rowH * 0.18));
      ctx.fillStyle = theme.ask;
      const tw = (r.traded.ask / maxTraded) * (sideW * 0.35);
      ctx.fillRect(box.x + box.w - tw, y + 2, tw, Math.max(1, rowH * 0.18));
    }
    // price column
    const inSpread = r.price > ladder.bestBid && r.price < ladder.bestAsk;
    if (inSpread) {
      ctx.fillStyle = theme.grid;
      ctx.fillRect(xPrice, y, priceW, rowH);
    }
    ctx.fillStyle = r.bid > 0 && r.ask === 0 ? theme.up : r.ask > 0 && r.bid === 0 ? theme.down : theme.muted;
    ctx.textAlign = "center";
    if (rowH >= 10) ctx.fillText(r.price.toFixed(decimals), xPrice + priceW / 2, yc);
  });
  ctx.restore();
}
