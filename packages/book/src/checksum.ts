import type { L2Book } from "./book.js";

const TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

/** CRC-32 (IEEE) of an ASCII string, as a signed 32-bit integer (the form OKX and Kraken publish). */
export function crc32(s: string): number {
  let c = -1;
  for (let i = 0; i < s.length; i++) c = TABLE[(c ^ s.charCodeAt(i)) & 0xff]! ^ (c >>> 8);
  return c ^ -1;
}

/**
 * Checksum of the top `depth` levels in the interleaved form "bid:size:ask:size:…" used by OKX.
 * None of Binance USD-M, Bybit linear or Hyperliquid publish a book checksum on their public
 * streams, so in this project the function has two jobs: it pins the exact book state in replay
 * tests (same input → same checksum), and it is ready for a venue that does publish one.
 * `fmt` turns a number back into the venue's string form (default: shortest JS representation).
 */
export function bookChecksum(book: L2Book, depth = 25, fmt: (x: number) => string = String): number {
  const b = book.bids.levels(depth);
  const a = book.asks.levels(depth);
  const parts: string[] = [];
  for (let i = 0; i < depth; i++) {
    const bi = b[i];
    const ai = a[i];
    if (bi) parts.push(fmt(bi[0]), fmt(bi[1]));
    if (ai) parts.push(fmt(ai[0]), fmt(ai[1]));
  }
  return crc32(parts.join(":"));
}
