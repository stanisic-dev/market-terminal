import { expect, test } from "@playwright/test";
import { canvasInk, openReplay, state } from "./fixtures";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", (e) => {
    throw e;
  });
});

test("replay renders every panel within a few seconds", async ({ page }) => {
  await openReplay(page);
  await expect(page.locator("#mode")).toContainText(/replay/i);
  expect(await canvasInk(page, "heat-base")).toBeGreaterThan(500);
  expect(await canvasInk(page, "heat-over")).toBeGreaterThan(50);
  await expect(page.locator("#heat-empty")).toBeHidden();
  const s = await state(page);
  expect(s.bubbles).toBeGreaterThan(0);
  expect(s.candles).toBeGreaterThan(0);
  expect(s.venues.map((v) => v.venue)).toEqual(["binance", "bybit", "hyperliquid"]);
  for (const v of s.venues) {
    expect(v.state).toBe("live");
    expect(v.mid).toBeGreaterThan(0);
  }
  await expect(page.locator("#venues tbody tr")).toHaveCount(3);
  await expect(page.locator("#venue-pills")).toContainText("Hyperliquid");
});

test("a short history is stretched over the whole heatmap width", async ({ page }) => {
  await openReplay(page, "", 30);
  // ink in the leftmost fifth of the plot: empty there means the history sits on the right only
  const leftInk = await page.evaluate(() => {
    const c = document.getElementById("heat-base") as HTMLCanvasElement;
    const ctx = c.getContext("2d")!;
    const w = Math.floor(c.width / 5);
    const d = ctx.getImageData(0, 0, w, c.height).data;
    let n = 0;
    for (let i = 4; i < d.length; i += 16) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) n++;
    return n;
  });
  expect(leftInk).toBeGreaterThan(100);
});

test("pause freezes the heatmap, scrubbing moves back and Live returns to the head", async ({ page }) => {
  await openReplay(page, "", 60);
  await page.keyboard.press("Space");
  await expect(page.locator("#paused-badge")).toBeVisible();
  const paused = await state(page);
  expect(paused.live).toBe(false);
  await page.waitForTimeout(800);
  expect((await state(page)).end).toBe(paused.end);
  await page.keyboard.press("ArrowLeft");
  expect((await state(page)).end).toBeLessThan(paused.end);
  await page.locator("#btn-live").click();
  await expect(page.locator("#paused-badge")).toBeHidden();
  const live = await state(page);
  expect(live.live).toBe(true);
  expect(live.end).toBe(live.head);
});

test("clicking the scrub track seeks within the recorded history", async ({ page }) => {
  await openReplay(page, "", 60);
  await page.keyboard.press("Space");
  const before = await state(page);
  const box = (await page.locator("#scrub-track").boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height / 2);
  const s = await state(page);
  expect(s.live).toBe(false);
  expect(s.end).toBeGreaterThan(before.head * 0.1);
  expect(s.end).toBeLessThan(before.head * 0.5);
});

test("theme toggle persists across reloads", async ({ page }) => {
  await openReplay(page);
  const html = page.locator("html");
  const before = await html.getAttribute("data-theme");
  await page.locator("#btn-theme").click();
  const after = before === "dark" ? "light" : "dark";
  await expect(html).toHaveAttribute("data-theme", after);
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", after);
});

test("heat source switch updates the panel titles", async ({ page }) => {
  await openReplay(page);
  await page.locator('#heat-source [data-value="bybit"]').click();
  await expect(page.locator("#heat-sub")).toContainText("Bybit");
  await expect(page.locator('#heat-source [data-value="bybit"]')).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("v");
  await expect(page.locator("#heat-sub")).toContainText("Hyperliquid");
});

test("splitters resize panels, the layout is saved and can be reset", async ({ page }) => {
  await openReplay(page);
  const panel = page.locator("#p-heat");
  const w0 = (await panel.boundingBox())!.width;
  const split = page.locator('[data-split="col"]');
  const b = (await split.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x - 200, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
  const w1 = (await panel.boundingBox())!.width;
  expect(w1).toBeLessThan(w0 - 100);
  await page.reload();
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeLessThan(w0 - 100);
  await page.locator("#btn-layout").click();
  await expect.poll(async () => Math.abs((await panel.boundingBox())!.width - w0)).toBeLessThan(4);
});

test("help modal traps focus and closes on Escape", async ({ page }) => {
  await openReplay(page);
  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Space");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("performance HUD toggles and reports frame stats", async ({ page }) => {
  await openReplay(page);
  await page.keyboard.press("h");
  await expect(page.locator("#hud")).toBeVisible();
  await expect(page.locator("#hud")).toContainText("fps");
  await expect(page.locator("#hud")).toContainText("replay");
  const s = await state(page);
  // headless CI throttles rAF, so only check that frames are being drawn and are cheap
  expect(s.stats.fps).toBeGreaterThan(1);
  expect(s.stats.frameMs).toBeLessThan(16);
  await page.keyboard.press("h");
  await expect(page.locator("#hud")).toBeHidden();
});

test("liquidation size filter is a radio group", async ({ page }) => {
  await openReplay(page);
  const chips = page.locator("#liq-filter [role=radio]");
  await expect(chips).toHaveCount(4);
  await chips.nth(3).click();
  await expect(chips.nth(3)).toHaveAttribute("aria-checked", "true");
  await expect(chips.nth(0)).toHaveAttribute("aria-checked", "false");
});

test("symbol picker lists every market and keeps BTC in replay", async ({ page }) => {
  await openReplay(page);
  await page.locator("#symbol-picker button").first().click();
  const options = page.getByRole("option");
  await expect(options).toHaveCount(4);
  await expect(options.filter({ hasText: "HYPE" })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("2");
  await expect(page.locator("#toasts")).toContainText(/BTC only/);
  await expect(page.locator("#symbol-picker button").first()).toContainText("BTC");
});

test("phone layout stacks the panels without horizontal scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openReplay(page);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  for (const id of ["#p-heat", "#p-fp", "#p-dom", "#p-venues", "#p-liq"]) {
    const box = (await page.locator(id).boundingBox())!;
    expect(box.width).toBeGreaterThan(340);
  }
});

test("falls back to the recording when no live book arrives", async ({ page, context }) => {
  // Only Binance, and its REST snapshot is blocked, so its book can never sync. (Sockets opened inside the
  // worker are not interceptable by Playwright, which is why the test blocks the snapshot instead.)
  await context.route(/fapi\.binance\.com/, (r) => r.abort());
  await page.goto("/?venues=binance&fallback=1500");
  await expect(page.locator("#toasts")).toContainText(/recorded/i, { timeout: 10_000 });
  await expect.poll(async () => (await state(page)).mode).toBe("replay");
  await expect.poll(async () => (await state(page)).columns, { timeout: 20_000 }).toBeGreaterThan(10);
});
