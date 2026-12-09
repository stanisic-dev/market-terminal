/** Colour stops as [position 0..1, r, g, b]. */
export type Stops = readonly (readonly [number, number, number, number])[];

/** Resting liquidity on a dark background: deep navy → teal → amber → white for the walls. */
export const HEAT_DARK: Stops = [
  [0, 4, 9, 20],
  [0.25, 14, 48, 92],
  [0.5, 20, 150, 160],
  [0.75, 236, 190, 70],
  [1, 255, 252, 240],
];

/** Same ramp for a light background: white → pale teal → teal → violet → near black. */
export const HEAT_LIGHT: Stops = [
  [0, 250, 251, 253],
  [0.25, 190, 228, 232],
  [0.5, 52, 168, 176],
  [0.75, 110, 74, 196],
  [1, 22, 18, 48],
];

/**
 * 256-entry lookup table of packed little-endian RGBA (as Uint32, ready to write into an
 * ImageData buffer viewed as Uint32Array). Looking colours up is the inner loop of the heatmap.
 */
export function buildLut(stops: Stops): Uint32Array {
  const lut = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let j = 0;
    while (j < stops.length - 2 && t > stops[j + 1]![0]) j++;
    const a = stops[j]!;
    const b = stops[j + 1]!;
    const k = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
    const c = (x: number, y: number) => Math.round(x + (y - x) * Math.min(1, Math.max(0, k)));
    lut[i] = (255 << 24) | (c(a[3], b[3]) << 16) | (c(a[2], b[2]) << 8) | c(a[1], b[1]);
  }
  return lut;
}

export function unpack(rgba: number): [number, number, number, number] {
  return [rgba & 0xff, (rgba >>> 8) & 0xff, (rgba >>> 16) & 0xff, rgba >>> 24];
}
