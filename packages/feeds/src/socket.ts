import {
  backoffDelay,
  realTimers,
  type BackoffOptions,
  type Timers,
  type WebSocketCtor,
  type WebSocketLike,
} from "hyperliquid-read";

export type SocketState = "idle" | "connecting" | "open" | "reconnecting" | "closed";

export interface ManagedSocketOptions {
  url: string;
  WebSocket?: WebSocketCtor;
  timers?: Timers;
  random?: () => number;
  backoff?: BackoffOptions;
  /** Payload sent every `pingIntervalMs` while open (null = no keepalive). */
  ping?: string | null;
  pingIntervalMs?: number;
  /** No message for this long = dead connection; reconnect. */
  staleMs?: number;
  /** Called on every (re)open; send subscriptions here. */
  onOpen?: (send: (data: string) => void, reconnect: boolean) => void;
  onMessage: (data: string) => void;
  onState?: (s: SocketState, detail?: string) => void;
}

/**
 * A WebSocket that stays up: exponential backoff with jitter between attempts (shared with
 * hyperliquid-read so every venue backs off the same way), keepalive pings, and a stale timer
 * that treats a silent socket as dead. Constructor and timers are injectable for tests.
 */
export class ManagedSocket {
  private ws: WebSocketLike | null = null;
  private attempt = 0;
  private retryTimer: unknown = null;
  private pingTimer: unknown = null;
  private staleTimer: unknown = null;
  private stopped = true;
  private opened = false;
  private _state: SocketState = "idle";
  /** Messages and bytes received since start, for the performance HUD. */
  messages = 0;
  bytes = 0;
  reconnects = 0;

  private readonly t: Timers;
  private readonly Ctor: WebSocketCtor;

  constructor(private readonly o: ManagedSocketOptions) {
    this.t = o.timers ?? realTimers;
    const g = (globalThis as { WebSocket?: WebSocketCtor }).WebSocket;
    const ctor = o.WebSocket ?? g;
    if (!ctor) throw new Error("no WebSocket implementation available");
    this.Ctor = ctor;
  }

  get state(): SocketState {
    return this._state;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    if (this.retryTimer) this.t.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = ws.onerror = ws.onmessage = ws.onopen = null;
      try {
        ws.close(1000, "stop");
      } catch {
        /* already closed */
      }
    }
    this.setState("closed");
  }

  send(data: string): void {
    if (this.ws && this.ws.readyState === 1) this.ws.send(data);
  }

  /** Drop the connection and reconnect right away (used after a sequence gap). */
  restart(reason: string): void {
    if (this.stopped) return;
    this.ws?.close(4000, reason);
  }

  private setState(s: SocketState, detail?: string): void {
    this._state = s;
    this.o.onState?.(s, detail);
  }

  private connect(): void {
    this.setState(this.opened ? "reconnecting" : "connecting");
    let ws: WebSocketLike;
    try {
      ws = new this.Ctor(this.o.url);
    } catch (e) {
      this.scheduleRetry(String(e));
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      const reconnect = this.opened;
      this.opened = true;
      this.attempt = 0;
      this.setState("open");
      this.armStale();
      if (this.o.ping && this.o.pingIntervalMs) this.armPing();
      this.o.onOpen?.((d) => this.send(d), reconnect);
    };
    ws.onmessage = (ev) => {
      const data = typeof ev.data === "string" ? ev.data : String(ev.data);
      this.messages++;
      this.bytes += data.length;
      this.armStale();
      this.o.onMessage(data);
    };
    ws.onerror = () => {
      /* the close event follows; reconnect happens there */
    };
    ws.onclose = (ev) => {
      this.clearTimers();
      this.ws = null;
      if (this.stopped) return;
      this.scheduleRetry(ev.reason || `closed ${ev.code ?? ""}`.trim());
    };
  }

  private scheduleRetry(detail: string): void {
    const delay = backoffDelay(this.attempt++, this.o.backoff, this.o.random);
    this.reconnects++;
    this.setState("reconnecting", `${detail}; retry in ${Math.round(delay / 100) / 10}s`);
    this.retryTimer = this.t.setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopped) this.connect();
    }, delay);
  }

  private armPing(): void {
    this.pingTimer = this.t.setTimeout(() => {
      if (this.o.ping) this.send(this.o.ping);
      this.armPing();
    }, this.o.pingIntervalMs!);
  }

  private armStale(): void {
    if (!this.o.staleMs) return;
    if (this.staleTimer) this.t.clearTimeout(this.staleTimer);
    this.staleTimer = this.t.setTimeout(() => this.restart("stale"), this.o.staleMs);
  }

  private clearTimers(): void {
    if (this.pingTimer) this.t.clearTimeout(this.pingTimer);
    if (this.staleTimer) this.t.clearTimeout(this.staleTimer);
    this.pingTimer = this.staleTimer = null;
  }
}
