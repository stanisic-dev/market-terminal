import { rowKey, rowPrice } from "./footprint.js";
import type { FootprintCandle, Level } from "./types.js";

export interface VolumeProfile {
  levels: Level[];
  total: number;
  /** Point of control: the row with the most volume. */
  poc: number;
  /** Value area: the smallest block of rows around the POC holding `valueArea` of the volume. */
  vah: number;
  val: number;
}

/**
 * Volume profile across candles. `rowSize` may be coarser than the candles' row size (a whole
 * multiple), which is how a session profile is usually drawn.
 */
export function volumeProfile(candles: FootprintCandle[], rowSize: number, valueArea = 0.7): VolumeProfile {
  if (!(valueArea > 0 && valueArea <= 1)) throw new RangeError("valueArea must be in (0, 1]");
  const rows = new Map<number, Level>();
  let total = 0;
  for (const c of candles) {
    for (const l of c.levels) {
      const key = rowKey(l.price, rowSize);
      const r = rows.get(key) ?? { price: rowPrice(key, rowSize), bid: 0, ask: 0 };
      r.bid += l.bid;
      r.ask += l.ask;
      total += l.bid + l.ask;
      rows.set(key, r);
    }
  }
  const levels = [...rows.values()].sort((a, b) => a.price - b.price);
  if (levels.length === 0) return { levels, total: 0, poc: Number.NaN, vah: Number.NaN, val: Number.NaN };

  let pocIdx = 0;
  levels.forEach((l, i) => {
    if (l.bid + l.ask > levels[pocIdx]!.bid + levels[pocIdx]!.ask) pocIdx = i;
  });

  // Classic expansion: from the POC, add whichever neighbouring row has more volume until the
  // area holds the target share. Ties go up, a common convention.
  const vol = (i: number) => (i >= 0 && i < levels.length ? levels[i]!.bid + levels[i]!.ask : -1);
  let lo = pocIdx;
  let hi = pocIdx;
  let acc = vol(pocIdx);
  const target = total * valueArea;
  while (acc < target - 1e-12 && (lo > 0 || hi < levels.length - 1)) {
    const up = vol(hi + 1);
    const down = vol(lo - 1);
    if (up >= down) {
      hi += 1;
      acc += up;
    } else {
      lo -= 1;
      acc += down;
    }
  }
  return { levels, total, poc: levels[pocIdx]!.price, vah: levels[hi]!.price, val: levels[lo]!.price };
}
