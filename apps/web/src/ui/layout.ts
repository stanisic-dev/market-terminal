import type { Layout } from "../engine/settings.js";

/**
 * Drag (or arrow-key) splitters. Each splitter edits one fraction of the layout and writes it to a
 * CSS variable; panels react through flex-basis, canvases through their ResizeObservers.
 */
export function applyLayout(l: Layout): void {
  const s = document.documentElement.style;
  s.setProperty("--col", `${(l.col * 100).toFixed(2)}%`);
  s.setProperty("--left", `${(l.left * 100).toFixed(2)}%`);
  s.setProperty("--r1", `${(l.r1 * 100).toFixed(2)}%`);
  s.setProperty("--r2", `${(l.r2 * 100).toFixed(2)}%`);
}

export function wireSplitters(get: () => Layout, set: (l: Layout) => void): void {
  document.querySelectorAll<HTMLElement>(".split").forEach((el) => {
    const key = el.dataset.split as keyof Layout;
    const vertical = el.classList.contains("v");
    const container = el.parentElement!;
    const limits: Record<keyof Layout, [number, number]> = {
      col: [0.35, 0.85],
      left: [0.25, 0.85],
      r1: [0.15, 0.7],
      r2: [0.1, 0.6],
    };
    const frac = (clientX: number, clientY: number): number => {
      const r = container.getBoundingClientRect();
      if (vertical) return (clientX - r.left) / r.width;
      // r2 is the venues panel: measured from the bottom of the DOM panel
      if (key === "r2") {
        const dom = document.getElementById("p-dom")!.getBoundingClientRect();
        return (clientY - dom.bottom - 8) / r.height;
      }
      return (clientY - r.top) / r.height;
    };
    const put = (v: number) => {
      const [lo, hi] = limits[key];
      set({ ...get(), [key]: Math.min(hi, Math.max(lo, v)) });
    };
    el.addEventListener("pointerdown", (e) => {
      el.setPointerCapture(e.pointerId);
      el.classList.add("dragging");
      const move = (ev: PointerEvent) => put(frac(ev.clientX, ev.clientY));
      const up = () => {
        el.classList.remove("dragging");
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      e.preventDefault();
    });
    el.addEventListener("keydown", (e) => {
      const d = { ArrowLeft: -0.02, ArrowUp: -0.02, ArrowRight: 0.02, ArrowDown: 0.02 }[e.key];
      if (d === undefined) return;
      put(get()[key] + d);
      e.preventDefault();
      e.stopPropagation();
    });
  });
}
