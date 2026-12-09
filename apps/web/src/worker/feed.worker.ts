/// <reference lib="webworker" />
// The feed worker: sockets, JSON parsing, book merging and column sampling all happen here, so
// the main thread only draws. Results go out once per column period with their typed arrays
// transferred (no copy).
import {
  VENUES,
  createAdapter,
  instrument,
  parseReplay,
  ReplayPlayer,
  type FeedEvent,
  type VenueAdapter,
} from "@market-terminal/feeds";
import { MarketEngine } from "../engine/market.js";
import type { FromWorker, Mode, ToWorker } from "../engine/protocol.js";

declare const self: DedicatedWorkerGlobalScope;

const COLUMN_MS = 100;
let engine: MarketEngine | null = null;
let adapters: VenueAdapter[] = [];
let player: ReplayPlayer | null = null;
let replayInfo = { start: 0, duration: 0 };
let replayEvents = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let mode: Mode = "live";
let generation = 0;

const post = (m: FromWorker, transfer: Transferable[] = []) => self.postMessage(m, transfer);

function feed(e: FeedEvent, arrival: number): void {
  if (!engine) return;
  const t0 = performance.now();
  engine.onEvent(e, arrival);
  engine.addWork(performance.now() - t0);
}

function stopAll(): void {
  generation++;
  if (timer) clearInterval(timer);
  timer = null;
  for (const a of adapters) a.stop();
  adapters = [];
  player = null;
}

function wire(): { messages: number; bytes: number } {
  if (mode === "replay") return { messages: replayEvents, bytes: 0 };
  let messages = 0;
  let bytes = 0;
  for (const a of adapters) {
    const s = a.stats();
    messages += s.messages;
    bytes += s.bytes;
  }
  return { messages, bytes };
}

function tick(): void {
  if (!engine) return;
  const t0 = performance.now();
  if (player) replayEvents += player.tick();
  const now = performance.now();
  const time =
    mode === "replay" && player ? replayInfo.start + player.loops * replayInfo.duration + player.position : Date.now();
  const s = engine.sample(time, now, wire());
  engine.addWork(performance.now() - t0);
  if (!s) return;
  const msg: FromWorker = {
    ...s,
    mode,
    ...(player
      ? {
          replay: {
            position: player.position,
            duration: replayInfo.duration,
            recordedAt: replayInfo.start,
            loops: player.loops,
          },
        }
      : {}),
  };
  post(msg, [s.bids.buffer, s.asks.buffer, s.domBids.buffer, s.domAsks.buffer]);
}

async function loadReplay(url: string): Promise<{ text: string }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`replay HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  // GitHub Pages serves the .gz as-is; some dev servers decode it on the way. Check the magic bytes.
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
    return { text: await new Response(stream).text() };
  }
  return { text: new TextDecoder().decode(buf) };
}

async function start(m: Extract<ToWorker, { type: "start" }>): Promise<void> {
  stopAll();
  const gen = generation;
  mode = m.mode;
  const inst = instrument(m.mode === "replay" ? "BTC" : m.instrument);
  engine = new MarketEngine(inst, m.heat);
  if (m.mode === "live") {
    adapters = (m.venues ?? VENUES).map((v) => createAdapter(v));
    for (const a of adapters) {
      a.on((e) => feed(e, Date.now()));
      a.start(inst);
    }
  } else {
    try {
      const { text } = await loadReplay(m.replayUrl);
      if (gen !== generation) return;
      const { header, events } = parseReplay(text);
      replayInfo = { start: header.start, duration: header.durationMs };
      replayEvents = 0;
      player = new ReplayPlayer(events, header.durationMs, (e) => feed(e, Number.NaN), {
        now: () => performance.now(),
      });
      player.speed = m.speed;
      player.start();
    } catch (err) {
      post({
        type: "error",
        message: `Could not load the recorded session: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
  }
  post({ type: "mode", mode, reason: m.mode === "replay" ? "replay" : "live" });
  timer = setInterval(tick, COLUMN_MS);
}

self.onmessage = (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  if (m.type === "start") void start(m);
  else if (m.type === "heat" && engine) engine.heat = m.heat;
  else if (m.type === "stop") stopAll();
};
