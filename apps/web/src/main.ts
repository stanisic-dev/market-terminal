import "./styles.css";
import { INSTRUMENTS, instrument, type Instrument } from "@market-terminal/feeds";
import {
  BubbleAggregator,
  ColumnRing,
  DomLadderView,
  HEATMAP_DARK,
  HEATMAP_LIGHT,
  HeatmapView,
  LIQ_BUCKETS,
  LiveFootprint,
  type Bubble,
} from "@market-terminal/render";
import { DARK, FootprintChart, LIGHT, type Theme } from "orderflow-footprint";
import * as fmt from "./engine/format.js";
import { fetchHistory, type BackfillResult, type HistTrade } from "./engine/backfill.js";
import { HistoryCursor, scrubFraction, seqAtFraction } from "./engine/history.js";
import type { FromWorker, HeatSource, Mode, Tick, ToWorker, VenueSummary } from "./engine/protocol.js";
import {
  loadLayout,
  loadSettings,
  resetLayout,
  saveLayout,
  saveSettings,
  urlOptions,
  type Layout,
  type Settings,
} from "./engine/settings.js";
import { $, VENUE_LABEL, icon, modal, segmented, toast } from "./ui/dom.js";
import { Hud } from "./ui/hud.js";
import { applyLayout, wireSplitters } from "./ui/layout.js";
import { filterLiquidations, pushLiquidations, renderPills, renderVenues } from "./ui/panels.js";
import { SymbolPicker } from "./ui/picker.js";

const COLUMN_MS = 100;
const HISTORY_MIN = 10;
const ROWS = 400;

const FP_DARK: Theme = {
  ...DARK,
  background: "#060c18",
  grid: "rgba(120,160,220,0.08)",
  up: "#34d399",
  down: "#f87171",
  ask: "#5eead4",
  bid: "#fda4af",
  poc: "#fbbf24",
  imbalanceBuy: "#14b8a6",
  imbalanceSell: "#e11d48",
  absorption: "#a78bfa",
};
const FP_LIGHT: Theme = { ...LIGHT, background: "#ffffff", absorption: "#6d28d9" };

const store = window.localStorage;
const url = urlOptions(location.search);
const settings: Settings = loadSettings(
  store,
  INSTRUMENTS.map((i) => i.id),
);
if (url.speed) settings.speed = url.speed;
let layout: Layout = loadLayout(store);
let inst: Instrument = instrument(settings.symbol);
let mode: Mode = url.mode === "replay" ? "replay" : "live";
let everLive = false;
let lastTick: Tick | null = null;
let lastVenues: VenueSummary[] = [];
let replayInfo: Tick["replay"];

const ring = new ColumnRing((HISTORY_MIN * 60_000) / COLUMN_MS, ROWS);
const cursor = new HistoryCursor(COLUMN_MS);
let bubbles: Bubble[] = [];
const aggregator = new BubbleAggregator(250, (b) => bubbles.push(b));
const footprint = new LiveFootprint(settings.fpTf, fpRow(), 240);
let fpDirty = false;

function fpRow(): number {
  const k = settings.fpTf <= 15_000 ? 1 : settings.fpTf <= 60_000 ? 2 : 4;
  return inst.rowSize * k;
}

// ---------- theme ----------
function applyTheme(): void {
  document.documentElement.dataset.theme = settings.theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", settings.theme === "dark" ? "#02050b" : "#eef2f8");
  $("btn-theme").innerHTML = icon(settings.theme === "dark" ? "sun" : "moon");
  heat?.setTheme(settings.theme === "dark" ? HEATMAP_DARK : HEATMAP_LIGHT);
  fp?.setTheme(fpTheme());
  domDirty = true;
}
const fpTheme = () => (settings.theme === "dark" ? FP_DARK : FP_LIGHT);
const persist = () => saveSettings(store, settings);

// ---------- views ----------
const heat = new HeatmapView($("heat-base") as HTMLCanvasElement, $("heat-over") as HTMLCanvasElement, ring, {
  rowSize: inst.rowSize,
  decimals: inst.decimals,
  colWidth: 2,
  columnMs: COLUMN_MS,
  onHover: (h) => {
    $("heat-readout").textContent = h
      ? `${fmt.price(h.price, inst.decimals)} · ${fmt.qty(h.size)} resting · ${fmt.clock(h.time)}`
      : "";
  },
});
const fp = new FootprintChart($("fp") as HTMLCanvasElement, {
  rowSize: fpRow(),
  theme: FP_DARK,
  priceDecimals: inst.decimals,
});
const dom = new DomLadderView($("dom") as HTMLCanvasElement);
let domDirty = true;
const hud = new Hud($("hud"));
applyTheme();
applyLayout(layout);
wireSplitters(
  () => layout,
  (l) => {
    layout = l;
    applyLayout(l);
    saveLayout(store, l);
  },
);

// ---------- worker ----------
const worker = new Worker(new URL("./worker/feed.worker.ts", import.meta.url), { type: "module" });
const replayUrl = new URL("replay/btc.ndjson.gz", document.baseURI).href;
const send = (m: ToWorker) => worker.postMessage(m);

function start(m: Mode): void {
  mode = m;
  if (m === "replay") inst = instrument("BTC");
  resetData();
  loadHistory();
  send({
    type: "start",
    mode: m,
    instrument: inst.id,
    heat: settings.heat,
    replayUrl,
    speed: settings.speed,
    ...(url.venues ? { venues: url.venues } : {}),
  });
  renderChrome();
}

// ---------- footprint history ----------
// On open (live mode) the browser fetches the last ~30 min of trades over REST so the footprint
// starts full. Binance first; Bybit or Hyperliquid recent trades when Binance is blocked.
let hist: { key: string; venue: BackfillResult["venue"]; trades: HistTrade[]; from: number; until: number } | null =
  null;
let histNote = "";
let histAbort: AbortController | null = null;
const histKey = () => `${inst.id}:${settings.heat}`;

function loadHistory(): void {
  histAbort?.abort();
  histAbort = null;
  hist = null;
  histNote = "";
  if (mode !== "live") return;
  const key = histKey();
  const ac = new AbortController();
  histAbort = ac;
  histNote = "loading history…";
  const source = url.venues?.length === 1 ? url.venues[0]! : settings.heat;
  const onChunk = (c: BackfillResult) => {
    if (ac.signal.aborted || key !== histKey() || mode !== "live") return;
    hist ??= { key, venue: c.venue, trades: [], from: c.from, until: c.until };
    hist.trades.push(...c.trades);
    hist.from = Math.min(hist.from, c.from);
    footprint.backfill(c.trades);
    noteHistory();
  };
  fetchHistory(inst, source, { signal: ac.signal, onChunk })
    .then(() => undefined)
    .catch(() => {
      if (ac.signal.aborted) return;
      histNote = "live only";
      renderChrome();
    });
}

/** After a footprint reset (timeframe change) put the history fetched so far back in. */
function applyHistory(): void {
  if (!hist || hist.key !== histKey()) return;
  footprint.backfill(hist.trades);
  noteHistory();
}

function noteHistory(): void {
  if (!hist) return;
  const min = Math.round((hist.until - hist.from) / 60_000);
  const own = settings.heat === "all" || settings.heat === hist.venue;
  histNote = `${own ? "" : `${VENUE_LABEL[hist.venue]} `}history ${min >= 1 ? `${min} min` : "< 1 min"}`;
  fpDirty = true;
  renderChrome();
}

function resetData(): void {
  ring.clear();
  bubbles = [];
  footprint.reset(fpRow(), settings.fpTf);
  fp.setData([], fpRow());
  heat.setInstrument(inst.rowSize, inst.decimals);
  cursor.goLive();
  lastTick = null;
  $("liq-tape").innerHTML = "";
  $("heat-empty").hidden = false;
  updateLiqEmpty();
}

worker.onmessage = (ev: MessageEvent<FromWorker>) => {
  const m = ev.data;
  if (m.type === "error") {
    toast(m.message, "warn", 10_000);
    return;
  }
  if (m.type === "mode") {
    renderChrome();
    return;
  }
  onTick(m);
};

function onTick(t: Tick): void {
  if (t.mode !== mode) return;
  lastTick = t;
  replayInfo = t.replay;
  if (t.venues.some((v) => v.state === "live" && Number.isFinite(v.mid))) everLive = true;
  const seq = ring.push({
    time: t.time,
    origin: t.origin,
    bids: t.bids,
    asks: t.asks,
    bestBid: t.bestBid,
    bestAsk: t.bestAsk,
    last: t.last,
  });
  heat.observe(seq);
  const src = settings.heat;
  for (const tr of t.trades) {
    aggregator.push({ time: tr.t, price: tr.p, qty: tr.q, side: tr.s === 1 ? "buy" : "sell", venue: tr.v });
    if (src === "all" || tr.v === src) {
      footprint.push({ time: tr.t, price: tr.p, qty: tr.q, isBuyerMaker: tr.s === -1 });
      fpDirty = true;
    }
  }
  aggregator.flush();
  // drop bubbles older than the history buffer
  const oldest = ring.time(ring.tail);
  if (bubbles.length > 6000 || (bubbles[0] && bubbles[0].time < oldest))
    bubbles = bubbles.filter((b) => b.time >= oldest);
  if (t.liqs.length) {
    pushLiquidations($("liq-tape"), t.liqs, settings.liqMin, inst.decimals);
    updateLiqEmpty();
  }
  if (cursor.live) {
    domDirty = true;
  }
  lastVenues = t.venues;
  $("heat-empty").hidden = true;
}

function updateLiqEmpty(): void {
  const n = filterLiquidations($("liq-tape"), settings.liqMin);
  $("liq-empty").hidden = n > 0;
}

// ---------- chrome ----------
const picker = new SymbolPicker($("symbol-picker"), (id) => setSymbol(id));
function setSymbol(id: string): void {
  if (mode === "replay") {
    toast("The recorded session is BTC only. Switch to live to watch other markets.", "info");
    return;
  }
  settings.symbol = id;
  inst = instrument(id);
  persist();
  start("live");
}

const setHeatSeg = segmented<HeatSource>(
  $("heat-source"),
  [
    { value: "binance", label: "Binance", dot: "binance", title: "Binance USD-M" },
    { value: "bybit", label: "Bybit", dot: "bybit", title: "Bybit linear" },
    { value: "hyperliquid", label: "Hyperliquid", dot: "hyperliquid", title: "Hyperliquid perps (top 20 levels)" },
    { value: "all", label: "All", dot: "all", title: "All three venues summed" },
  ],
  settings.heat,
  (v) => setHeat(v),
);
function setHeat(v: HeatSource): void {
  settings.heat = v;
  persist();
  setHeatSeg(v);
  send({ type: "heat", heat: v });
  footprint.reset(fpRow(), settings.fpTf);
  fp.setData([], fpRow());
  loadHistory();
  domDirty = true;
  renderChrome();
}

segmented<number>(
  $("fp-tf"),
  [
    { value: 15_000, label: "15s" },
    { value: 60_000, label: "1m" },
    { value: 300_000, label: "5m" },
  ],
  settings.fpTf,
  (v) => {
    settings.fpTf = v;
    persist();
    footprint.reset(fpRow(), v);
    fp.setData([], fpRow());
    applyHistory();
    renderChrome();
  },
);

segmented<number>(
  $("liq-filter"),
  LIQ_BUCKETS.map((b) => ({ value: b.min, label: b.min === 0 ? "All" : b.label })),
  settings.liqMin,
  (v) => {
    settings.liqMin = v;
    persist();
    updateLiqEmpty();
  },
);

segmented<number>(
  $("speed"),
  [
    { value: 1, label: "1×" },
    { value: 4, label: "4×" },
    { value: 16, label: "16×" },
  ],
  [1, 4, 16].includes(settings.speed) ? settings.speed : 1,
  (v) => {
    cursor.speed = v;
  },
);

function renderChrome(): void {
  const modeEl = $("mode");
  modeEl.dataset.mode = mode;
  if (mode === "replay") {
    const when = replayInfo ? new Date(replayInfo.recordedAt).toISOString().slice(0, 16).replace("T", " ") : "";
    modeEl.innerHTML = `${icon("replay")}<span>Replay</span>`;
    modeEl.title = `Recorded session${when ? `, ${when} UTC` : ""}. Add ?mode=live to the URL to force live data.`;
  } else {
    modeEl.innerHTML = `${icon("live")}<span>Live</span>`;
    modeEl.title = "Live public WebSocket streams";
  }
  picker.set(
    INSTRUMENTS.map((i) => ({
      id: i.id,
      name: i.name,
      disabled: mode === "replay" && i.id !== "BTC",
      hint: mode === "replay" && i.id !== "BTC" ? "Live mode only" : "",
    })),
    inst.id,
  );
  $("heat-sub").textContent = `${VENUE_LABEL[settings.heat]} · $${+inst.rowSize.toFixed(6)} rows`;
  $("fp-sub").textContent =
    `${VENUE_LABEL[settings.heat]} trades · $${+fpRow().toFixed(6)} rows${histNote && mode === "live" ? ` · ${histNote}` : ""}`;
  $("dom-sub").textContent = settings.heat === "all" ? "composite of all venues" : VENUE_LABEL[settings.heat]!;
  $("btn-hud").setAttribute("aria-pressed", String(settings.hud));
  hud.show(settings.hud);
}

function renderTransport(): void {
  const head = ring.head;
  const tail = ring.tail;
  const end = cursor.end(head, tail);
  const live = cursor.live;
  $("paused-badge").hidden = live || cursor.playing;
  $("btn-live").classList.toggle("is-live", live);
  const pause = $("btn-pause");
  pause.innerHTML = icon(live || cursor.playing ? "pause" : "play");
  pause.setAttribute("aria-label", live || cursor.playing ? "Pause" : "Resume playback");
  $("btn-play").innerHTML = icon(cursor.playing ? "pause" : "play");
  const pos = scrubFraction(end, head, tail);
  ($("scrub-fill") as HTMLElement).style.width = `${(pos * 100).toFixed(2)}%`;
  ($("scrub-handle") as HTMLElement).style.left = `${(pos * 100).toFixed(2)}%`;
  const track = $("scrub-track");
  track.setAttribute("aria-valuenow", String(Math.round(pos * 100)));
  const t = ring.time(end);
  $("scrub-time").textContent = live ? `${fmt.clock(t)} UTC` : `${fmt.ago(ring.time(head) - t)}  ${fmt.clock(t)}`;
}

// scrub track interaction
{
  const track = $("scrub-track");
  const seekAt = (clientX: number) => {
    const r = track.getBoundingClientRect();
    const k = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    const seq = seqAtFraction(k, ring.head, ring.tail);
    if (seq >= ring.head) cursor.goLive();
    else cursor.seek(seq, ring.head, ring.tail);
  };
  track.addEventListener("pointerdown", (e) => {
    track.setPointerCapture(e.pointerId);
    seekAt(e.clientX);
    const move = (ev: PointerEvent) => seekAt(ev.clientX);
    const up = () => {
      track.removeEventListener("pointermove", move);
      track.removeEventListener("pointerup", up);
    };
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", up);
  });
  track.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      cursor.step(e.key === "ArrowLeft" ? -5000 : 5000, ring.head, ring.tail);
      e.preventDefault();
      e.stopPropagation();
    }
  });
}

$("btn-pause").addEventListener("click", () => cursor.toggle(ring.head));
$("btn-play").addEventListener("click", () => {
  if (cursor.playing) cursor.pause(ring.head);
  else {
    if (cursor.live) cursor.step(-30_000, ring.head, ring.tail);
    cursor.play();
  }
});
$("btn-live").addEventListener("click", () => cursor.goLive());
$("btn-theme").addEventListener("click", () => toggleTheme());
$("btn-hud").addEventListener("click", () => toggleHud());
$("btn-layout").addEventListener("click", () => doResetLayout());
$("btn-help").addEventListener("click", () => showHelp());

function toggleTheme(): void {
  settings.theme = settings.theme === "dark" ? "light" : "dark";
  persist();
  applyTheme();
}
function toggleHud(): void {
  settings.hud = !settings.hud;
  persist();
  renderChrome();
}
function doResetLayout(): void {
  layout = resetLayout(store);
  applyLayout(layout);
  toast("Layout reset", "info", 2500);
}

function showHelp(): void {
  const rows: [string, string][] = [
    ["Space", "Pause / resume"],
    ["L", "Back to live"],
    ["← / →", "Step 5 s through history (paused)"],
    ["1 – 4", "BTC, ETH, SOL, HYPE"],
    ["V", "Next heatmap source"],
    ["+ / −", "Zoom price"],
    ["[ / ]", "Zoom time"],
    ["C", "Re-centre on price"],
    ["T", "Dark / light theme"],
    ["H", "Performance HUD"],
    ["R", "Reset layout"],
    ["?", "This help"],
  ];
  modal(
    "Keyboard shortcuts",
    "keyboard",
    `<table>${rows
      .map(
        ([k, d]) =>
          `<tr><td>${k
            .split(" ")
            .map((x) => (x.length <= 3 && x !== "/" && x !== "–" ? `<kbd>${x}</kbd>` : x))
            .join(" ")}</td><td>${d}</td></tr>`,
      )
      .join("")}</table>
     <p>Mouse on the heatmap: wheel zooms price, Shift + wheel zooms time, drag pans, double-click re-centres. On the footprint: wheel zooms time, drag pans, double-click refits.</p>
     <p>Data: public WebSocket streams of Binance USD-M, Bybit and Hyperliquid, straight to your browser. Nothing is sent anywhere else.</p>`,
  );
}

document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = (e.target as HTMLElement).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") return;
  const k = e.key;
  const order: HeatSource[] = ["binance", "bybit", "hyperliquid", "all"];
  let handled = true;
  if (k === " ") cursor.toggle(ring.head);
  else if (k === "l" || k === "L") cursor.goLive();
  else if (k === "ArrowLeft") cursor.step(-5000, ring.head, ring.tail);
  else if (k === "ArrowRight") cursor.step(5000, ring.head, ring.tail);
  else if (k >= "1" && k <= "4") setSymbol(INSTRUMENTS[Number(k) - 1]!.id);
  else if (k === "v" || k === "V") setHeat(order[(order.indexOf(settings.heat) + 1) % order.length]!);
  else if (k === "+" || k === "=") heat.zoom(1 / 1.25);
  else if (k === "-" || k === "_") heat.zoom(1.25);
  else if (k === "[") heat.setColumnWidth(heat.columnWidth - 1);
  else if (k === "]") heat.setColumnWidth(heat.columnWidth + 1);
  else if (k === "c" || k === "C") heat.recenter();
  else if (k === "t" || k === "T") toggleTheme();
  else if (k === "h" || k === "H") toggleHud();
  else if (k === "r" || k === "R") doResetLayout();
  else if (k === "?") showHelp();
  else handled = false;
  if (handled) e.preventDefault();
});

// ---------- render loop ----------
let frames = 0;
let fpsT = performance.now();
let fps = 0;
let lastFrame = performance.now();
let lastFp = 0;
let lastTable = 0;
let stripsAt = 0;
let frameMsAvg = 0;
let paintedTransport = "";

function loop(now: number): void {
  const dt = now - lastFrame;
  lastFrame = now;
  frames++;
  cursor.advance(dt, ring.head);
  const end = cursor.end(ring.head, ring.tail);
  if (ring.head >= 0) {
    const src = settings.heat;
    const visible = src === "all" ? bubbles : bubbles.filter((b) => b.venue === src);
    heat.frame(end, visible, inst.minBubbleUsd);
    frameMsAvg = frameMsAvg * 0.9 + heat.stats.frameMs * 0.1;
  }
  const transportKey = `${end}|${cursor.live}|${cursor.playing}`;
  if (transportKey !== paintedTransport) {
    renderTransport();
    paintedTransport = transportKey;
  }
  if (cursor.live && domDirty && lastTick) {
    const flat = (a: Float64Array) => {
      const out: [number, number][] = [];
      for (let i = 0; i + 1 < a.length; i += 2) out.push([a[i]!, a[i + 1]!]);
      return out;
    };
    const cur = footprint.candles().at(-1);
    dom.draw(
      { bids: flat(lastTick.domBids), asks: flat(lastTick.domAsks) },
      inst.rowSize,
      fpTheme(),
      inst.decimals,
      cur?.levels ?? [],
    );
    domDirty = false;
  }
  if (cursor.live && fpDirty && now - lastFp > 500) {
    fp.setData(footprint.candles(), fpRow(), true);
    fpDirty = false;
    lastFp = now;
  }
  if (now - lastTable > 500 && lastVenues.length) {
    renderVenues($("venues"), lastVenues, inst.decimals);
    renderPills($("venue-pills"), lastVenues, mode === "replay");
    lastTable = now;
  }
  if (now - fpsT >= 500) {
    fps = (frames * 1000) / (now - fpsT);
    const stripsPerSec = ((heat.stats.strips - stripsAt) * 1000) / (now - fpsT);
    stripsAt = heat.stats.strips;
    frames = 0;
    fpsT = now;
    const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    const st = lastTick?.stats;
    hud.update({
      fps,
      frameMs: frameMsAvg,
      msgs: st?.msgs ?? 0,
      events: st?.events ?? 0,
      kbps: mode === "replay" ? Number.NaN : (st?.kbps ?? 0),
      workMs: st?.workMs ?? 0,
      heapMb: mem ? mem.usedJSHeapSize / 1048576 : Number.NaN,
      columns: ring.length,
      capacity: ring.capacity,
      stripsPerSec,
      fullRepaints: heat.stats.fullRepaints,
      columnMs: COLUMN_MS,
    });
  }
  requestAnimationFrame(loop);
}

// ---------- boot ----------
renderChrome();
start(mode);
requestAnimationFrame(loop);
if (url.mode === "auto") {
  setTimeout(() => {
    if (!everLive && mode === "live") {
      toast(
        "No live data reached this browser (WebSockets blocked or exchanges unavailable here). Playing a recorded 5-minute BTC session instead.",
        "warn",
        12_000,
      );
      start("replay");
    }
  }, url.fallbackMs);
}

// test hook for the Playwright suite (read-only snapshot of app state)
(window as unknown as { __mt: unknown }).__mt = {
  get mode() {
    return mode;
  },
  get columns() {
    return ring.length;
  },
  get live() {
    return cursor.live;
  },
  get end() {
    return cursor.end(ring.head, ring.tail);
  },
  get head() {
    return ring.head;
  },
  get venues() {
    return lastVenues;
  },
  get candles() {
    return footprint.candles().length;
  },
  get history() {
    return hist
      ? { venue: hist.venue, trades: hist.trades.length, from: hist.from, until: hist.until }
      : { note: histNote };
  },
  get bubbles() {
    return bubbles.length;
  },
  get stats() {
    return { ...heat.stats, fps };
  },
};
