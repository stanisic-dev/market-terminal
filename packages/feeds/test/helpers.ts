import type { Timers, WebSocketLike } from "hyperliquid-read";

/** Manual clock: timers fire only when the test advances time. */
export class FakeTimers implements Timers {
  t = 1_000_000;
  private q: { at: number; fn: () => void; id: number }[] = [];
  private id = 0;
  setTimeout(fn: () => void, ms: number): unknown {
    const h = { at: this.t + ms, fn, id: ++this.id };
    this.q.push(h);
    return h.id;
  }
  clearTimeout(handle: unknown): void {
    this.q = this.q.filter((x) => x.id !== handle);
  }
  now(): number {
    return this.t;
  }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      this.q.sort((a, b) => a.at - b.at);
      const next = this.q[0];
      if (!next || next.at > end) break;
      this.q.shift();
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }
  get pending(): number {
    return this.q.length;
  }
}

export class FakeSocket implements WebSocketLike {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closed = { code, reason };
    this.onclose?.({ code, reason });
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  msg(data: unknown): void {
    this.onmessage?.({ data: typeof data === "string" ? data : JSON.stringify(data) });
  }
  /** Server-side drop. */
  drop(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason: "" });
  }
  static reset(): void {
    FakeSocket.all = [];
  }
  static last(match = ""): FakeSocket {
    const s = [...FakeSocket.all].reverse().find((x) => x.url.includes(match));
    if (!s) throw new Error(`no socket ${match}`);
    return s;
  }
}

export const flush = () => new Promise((r) => setTimeout(r, 0));
