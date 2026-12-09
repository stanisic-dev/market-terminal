import type { LiqRow, VenueSummary } from "../engine/protocol.js";
import * as f from "../engine/format.js";
import { VENUE_LABEL, esc, icon } from "./dom.js";
import { liqBucket } from "@market-terminal/render";

const STATE_LABEL: Record<string, string> = {
  connecting: "connecting",
  syncing: "syncing book",
  live: "live",
  reconnecting: "reconnecting",
  down: "unavailable",
  stopped: "stopped",
};

export function renderPills(root: HTMLElement, venues: VenueSummary[], replay: boolean): void {
  root.innerHTML = venues
    .map((v) => {
      const label = replay ? "replay" : (STATE_LABEL[v.state] ?? v.state);
      const title = `${VENUE_LABEL[v.venue]}: ${label}${v.detail ? ` — ${v.detail}` : ""}`;
      return `<span class="pill v-${v.venue}" data-state="${v.state}" data-venue="${v.venue}" title="${esc(title)}"><span class="st"></span><span class="dot"></span><span class="pl">${esc(VENUE_LABEL[v.venue]!)}</span></span>`;
    })
    .join("");
}

export function renderVenues(table: HTMLElement, venues: VenueSummary[], decimals: number): void {
  const dev = f.midDeviation(venues.map((v) => v.mid));
  const head = `<thead><tr>
    <th><span>${icon("layers")}Venue</span></th><th>Bid</th><th>Ask</th><th title="Spread in basis points of the mid">Spread</th>
    <th class="c-mid" title="Mid minus the average mid of all venues">Mid Δ</th><th title="Funding normalised to 8 hours">Fund 8h</th>
    <th class="c-apr" title="Funding annualised">APR</th><th class="c-oi" title="Open interest, base units">OI</th><th class="c-rate" title="Messages per second">msg/s</th>
    <th class="c-lag" title="Arrival time minus exchange time">Lag</th></tr></thead>`;
  const rows = venues
    .map((v, i) => {
      const fund = v.funding8h;
      const cls = (x: number) => (x > 0 ? "pos" : x < 0 ? "neg" : "");
      return `<tr data-venue="${v.venue}">
        <td><span class="vn v-${v.venue}"><span class="dot"></span>${esc(VENUE_LABEL[v.venue]!)}</span></td>
        <td class="pos">${f.price(v.bid, decimals)}</td><td class="neg">${f.price(v.ask, decimals)}</td>
        <td>${f.bps(v.spreadBps)}</td><td class="c-mid ${cls(dev[i]!)}">${f.signedBps(dev[i]!)}</td>
        <td class="${cls(fund)}">${f.pct(fund)}</td><td class="c-apr ${cls(fund)}">${f.pct(v.fundingApr, 1)}</td>
        <td class="c-oi">${f.qty(v.openInterest)}</td><td class="c-rate">${f.rate(v.rate)}</td>
        <td class="c-lag muted">${Number.isFinite(v.lagMs) ? `${Math.round(v.lagMs)} ms` : f.dash}</td></tr>`;
    })
    .join("");
  table.innerHTML = head + `<tbody>${rows}</tbody>`;
}

/** Prepend new liquidations, keep at most `max` rows. Returns how many rows are visible. */
export function pushLiquidations(list: HTMLElement, liqs: LiqRow[], minUsd: number, decimals: number, max = 120): void {
  for (const l of liqs) {
    const usd = l.p * l.q;
    const li = document.createElement("li");
    li.className = `${l.side} b-${liqBucket(usd)}`;
    li.dataset.usd = String(usd);
    li.hidden = usd < minUsd;
    li.innerHTML = `<span class="muted">${f.clock(l.t)}</span><span class="dot v-${l.v}" title="${esc(VENUE_LABEL[l.v]!)}"></span>
      <span class="side">${icon(l.side === "long" ? "down" : "up")}${l.side === "long" ? "Long liq" : "Short liq"}</span>
      <span class="usd">${f.usd(usd)}</span><span class="muted">${f.price(l.p, decimals)}</span>`;
    list.prepend(li);
  }
  while (list.children.length > max) list.lastElementChild!.remove();
}

export function filterLiquidations(list: HTMLElement, minUsd: number): number {
  let n = 0;
  for (const li of list.children as HTMLCollectionOf<HTMLElement>) {
    li.hidden = Number(li.dataset.usd) < minUsd;
    if (!li.hidden) n++;
  }
  return n;
}
