/**
 * Pause / scrub / play state for the history buffer, independent of the DOM. Positions are column
 * sequence numbers; `head` and `tail` come from the ring buffer.
 */
export class HistoryCursor {
  live = true;
  playing = false;
  speed = 1;
  /** Fractional so slow playback still advances. */
  private pos = 0;

  constructor(private readonly columnMs: number) {}

  /** Column to draw for the given ring bounds. */
  end(head: number, tail: number): number {
    if (this.live) return head;
    this.pos = Math.min(head, Math.max(tail, this.pos));
    return Math.floor(this.pos);
  }

  pause(head: number): void {
    if (this.live) this.pos = head;
    this.live = false;
    this.playing = false;
  }

  goLive(): void {
    this.live = true;
    this.playing = false;
  }

  toggle(head: number): void {
    if (this.live || this.playing) this.pause(head);
    else this.play();
  }

  play(): void {
    if (!this.live) this.playing = true;
  }

  seek(seq: number, head: number, tail: number): void {
    this.live = false;
    this.pos = Math.min(head, Math.max(tail, seq));
  }

  /** Move by `ms` of history (negative = back). */
  step(ms: number, head: number, tail: number): void {
    if (this.live) this.pause(head);
    this.seek(this.pos + ms / this.columnMs, head, tail);
  }

  /** Advance playback by wall-clock `dtMs`; returns to live once it catches up. */
  advance(dtMs: number, head: number): void {
    if (this.live || !this.playing) return;
    this.pos += (dtMs / this.columnMs) * this.speed;
    if (this.pos >= head) this.goLive();
  }
}

/**
 * The scrub track spans the history recorded so far, oldest column on the left and the newest on
 * the right, like a video timeline. (Spanning the whole buffer capacity left a sliver of a few
 * pixels to aim at in the first minutes.) Returns the handle position 0…1 for column `end`.
 */
export function scrubFraction(end: number, head: number, tail: number): number {
  if (head < 0 || head <= tail) return 1;
  return Math.min(1, Math.max(0, (end - tail) / (head - tail)));
}

/** Column under fraction `k` (0…1) of the scrub track. */
export function seqAtFraction(k: number, head: number, tail: number): number {
  if (head < 0) return head;
  const f = Math.min(1, Math.max(0, k));
  return tail + Math.round(f * Math.max(0, head - tail));
}
