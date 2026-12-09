import { expect, type Page } from "@playwright/test";

export interface MtState {
  mode: "live" | "replay";
  columns: number;
  live: boolean;
  end: number;
  head: number;
  candles: number;
  bubbles: number;
  venues: { venue: string; state: string; mid: number; spreadBps: number }[];
  stats: { fps: number; frameMs: number; strips: number };
}

export const state = (page: Page): Promise<MtState> =>
  page.evaluate(() => {
    const m = (window as unknown as { __mt: MtState }).__mt;
    return JSON.parse(
      JSON.stringify({
        mode: m.mode,
        columns: m.columns,
        live: m.live,
        end: m.end,
        head: m.head,
        candles: m.candles,
        bubbles: m.bubbles,
        venues: m.venues,
        stats: m.stats,
      }),
    );
  });

/** Open the terminal in replay mode and wait until the heatmap has history. */
export async function openReplay(page: Page, query = "", minColumns = 30): Promise<void> {
  await page.goto(`/?mode=replay${query}`);
  await expect.poll(async () => (await state(page)).columns, { timeout: 20_000 }).toBeGreaterThan(minColumns);
}

/** Count pixels that differ from the first one in a canvas region (a blank canvas returns 0). */
export const canvasInk = (page: Page, id: string): Promise<number> =>
  page.evaluate((cid) => {
    const c = document.getElementById(cid) as HTMLCanvasElement;
    const ctx = c.getContext("2d")!;
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 4; i < d.length; i += 16) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) n++;
    return n;
  }, id);
