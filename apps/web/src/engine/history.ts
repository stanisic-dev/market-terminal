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
