import { esc, icon } from "./dom.js";

export interface HudSample {
  fps: number;
  frameMs: number;
  msgs: number;
  events: number;
  kbps: number;
  workMs: number;
  heapMb: number;
  columns: number;
  capacity: number;
  stripsPerSec: number;
  fullRepaints: number;
  columnMs: number;
}

/** Performance HUD: numbers plus a small fps sparkline. */
export class Hud {
  private fpsHistory: number[] = [];
  private canvas: HTMLCanvasElement | null = null;

  constructor(private readonly root: HTMLElement) {}

  show(on: boolean): void {
    this.root.hidden = !on;
  }

  update(s: HudSample): void {
    if (this.root.hidden) return;
    this.fpsHistory.push(s.fps);
    if (this.fpsHistory.length > 60) this.fpsHistory.shift();
    const rows: [string, string][] = [
      ["fps", s.fps.toFixed(0)],
      ["frame (heatmap)", `${s.frameMs.toFixed(2)} ms`],
      ["venue msgs/s", s.msgs.toFixed(0)],
      ["events/s", s.events.toFixed(0)],
      ["wire", Number.isFinite(s.kbps) ? `${s.kbps.toFixed(1)} KB/s` : "replay"],
      ["worker / tick", `${s.workMs.toFixed(2)} ms`],
      ["JS heap", Number.isFinite(s.heapMb) ? `${s.heapMb.toFixed(1)} MB` : "n/a"],
      [
        "history",
        `${((s.columns * s.columnMs) / 60000).toFixed(1)} / ${((s.capacity * s.columnMs) / 60000).toFixed(0)} min`,
      ],
      ["strips/s", s.stripsPerSec.toFixed(0)],
      ["full repaints", String(s.fullRepaints)],
    ];
    if (!this.canvas) {
      this.root.innerHTML = `<h3>${icon("gauge")}Performance</h3><dl></dl><canvas width="460" height="68" aria-hidden="true"></canvas>`;
      this.canvas = this.root.querySelector("canvas");
    }
    this.root.querySelector("dl")!.innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");
    const c = this.canvas!;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, c.width, c.height);
    const max = 75;
    ctx.strokeStyle = getComputedStyle(this.root).getPropertyValue("--teal") || "#2dd4bf";
    ctx.lineWidth = 3;
    ctx.beginPath();
    this.fpsHistory.forEach((v, i) => {
      const x = (i / 59) * c.width;
      const y = c.height - (Math.min(v, max) / max) * (c.height - 4) - 2;
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.stroke();
  }
}
