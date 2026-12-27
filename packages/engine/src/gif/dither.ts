/**
 * Pictures in the few colours of a GIF. A colour that is not among them is made of the two that make
 * it best, one pixel this and one that, by a pattern that stands still. A sky keeps its gradient,
 * and what does not move in the film does not move in the file, where it then takes no room.
 */
import { EYE, nearest, type Palette } from './palette';

/** The number of a pixel that stays as it was. */
export const SAME = 255;

/** Colours are looked up by six bits of each part, and then made exactly. */
const CELLS = 1 << 18;

/**
 * What it costs to mix two colours that lie apart, beside missing the colour. Without it a grey is
 * made of black and white.
 */
const SPECKLE = 0.3;

/** The pattern: side of the square that is repeated. */
const SIDE = 64;

/** How far one part of a colour may be from what was drawn before the pixel is drawn anew. */
const STILL = 5;

/**
 * The order in which the pixels of the pattern turn to the second colour, as shares from 0 to 1. Every
 * share of them lies as evenly as it can (void and cluster, after Ulichney), so that no net of lines
 * is seen in a plain ground.
 */
export function pattern(side = SIDE): Float32Array {
  const many = side * side;
  const rank = new Float32Array(many);
  const set = new Uint8Array(many);
  const crowd = new Float32Array(many);
  const reach = Math.min(6, side >> 1);
  const pull: number[] = [];
  for (let y = -reach; y <= reach; y++)
    for (let x = -reach; x <= reach; x++) pull.push(Math.exp(-(x * x + y * y) / (2 * 1.9 * 1.9)));
  const change = (at: number, by: 1 | -1): void => {
    set[at] = by === 1 ? 1 : 0;
    const [cx, cy] = [at % side, Math.floor(at / side)];
    let k = 0;
    for (let y = -reach; y <= reach; y++)
      for (let x = -reach; x <= reach; x++, k++)
        crowd[((cy + y + side) % side) * side + ((cx + x + side) % side)] += by * pull[k];
  };
  /** Among the pixels that are set: the one in the thickest crowd. Among the others: the loneliest. */
  const pick = (among: 0 | 1): number => {
    let best = -1;
    for (let i = 0; i < many; i++)
      if (set[i] === among && (best < 0 || (among ? crowd[i] > crowd[best] : crowd[i] < crowd[best])))
        best = i;
    return best;
  };
  // A tenth of them, thrown down anyhow and then spread until none would lie better elsewhere.
  let seed = 1;
  const first = Math.max(1, Math.round(many / 10));
  for (let left = first; left > 0;) {
    seed = (seed * 48271) % 2147483647;
    const at = seed % many;
    if (set[at]) continue;
    change(at, 1);
    left--;
  }
  for (let tries = 0; tries < many; tries++) {
    const from = pick(1);
    change(from, -1);
    const to = pick(0);
    change(to, 1);
    if (to === from) break;
  }
  const kept = Array.from(set);
  for (let n = first - 1; n >= 0; n--) {
    const at = pick(1);
    change(at, -1);
    rank[at] = n;
  }
  kept.forEach((on, i) => on && change(i, 1));
  for (let n = first; n < many; n++) {
    const at = pick(0);
    change(at, 1);
    rank[at] = n;
  }
  return rank.map((n) => (n + 0.5) / many);
}

export class Drawer {
  /** For each cell the two colours it is made of, or -1 while nobody has asked. */
  private readonly pairs = new Int32Array(CELLS).fill(-1);
  private readonly order = pattern();
  /** What was drawn of each pixel, and the colour it was drawn for. -1 before the first picture. */
  private readonly drawn: Int16Array;
  private readonly meant: Uint8Array;

  constructor(
    private readonly palette: Palette,
    private readonly width: number,
    private readonly height: number,
  ) {
    this.drawn = new Int16Array(width * height).fill(-1);
    this.meant = new Uint8Array(width * height * 3);
  }

  /** The two colours that make a colour best: the nearer one, and the one that is mixed into it. */
  private pair(r: number, g: number, b: number): number {
    const { palette } = this;
    const one = nearest(palette, r, g, b);
    const [r1, g1, b1] = [palette[one * 3], palette[one * 3 + 1], palette[one * 3 + 2]];
    const [er, eg, eb] = [r - r1, g - g1, b - b1];
    let other = one;
    let least = EYE[0] * er * er + EYE[1] * eg * eg + EYE[2] * eb * eb;
    for (let k = 0; k * 3 < palette.length; k++) {
      const dr = palette[k * 3] - r1;
      const dg = palette[k * 3 + 1] - g1;
      const db = palette[k * 3 + 2] - b1;
      const apart = EYE[0] * dr * dr + EYE[1] * dg * dg + EYE[2] * db * db;
      if (!apart) continue;
      const along = EYE[0] * er * dr + EYE[1] * eg * dg + EYE[2] * eb * db;
      if (along <= 0) continue;
      const share = Math.min(1, along / apart);
      const [mr, mg, mb] = [er - share * dr, eg - share * dg, eb - share * db];
      const cost =
        EYE[0] * mr * mr + EYE[1] * mg * mg + EYE[2] * mb * mb + SPECKLE * share * (1 - share) * apart;
      if (cost < least) [least, other] = [cost, k];
    }
    return one | (other << 8);
  }

  /**
   * The numbers of the colours of the next picture, with `SAME` for what stays, and the rectangle in
   * which something changes: null when nothing does.
   */
  draw(pixels: Uint8Array): { numbers: Uint8Array; x: number; y: number; w: number; h: number } | null {
    const { palette, width, height, pairs, order, drawn, meant } = this;
    const numbers = new Uint8Array(width * height).fill(SAME);
    let [left, top, right, bottom] = [width, height, -1, -1];
    for (let y = 0, i = 0; y < height; y++) {
      const row = (y % SIDE) * SIDE;
      for (let x = 0; x < width; x++, i++) {
        const r = pixels[i * 4];
        const g = pixels[i * 4 + 1];
        const b = pixels[i * 4 + 2];
        const m = i * 3;
        const before = drawn[i];
        if (
          before >= 0 &&
          Math.abs(r - meant[m]) <= STILL &&
          Math.abs(g - meant[m + 1]) <= STILL &&
          Math.abs(b - meant[m + 2]) <= STILL
        )
          continue;
        const cell = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
        let two = pairs[cell];
        if (two < 0) {
          // The middle of the cell, but the ends as they are: white is white.
          const middle = (v: number) => (v >> 2) * 4 + (v >> 2) / 21;
          two = pairs[cell] = this.pair(middle(r), middle(g), middle(b));
        }
        let number = two & 255;
        const other = two >> 8;
        if (other !== number) {
          const [p, q] = [number * 3, other * 3];
          const dr = palette[q] - palette[p];
          const dg = palette[q + 1] - palette[p + 1];
          const db = palette[q + 2] - palette[p + 2];
          const along =
            EYE[0] * dr * (r - palette[p]) +
            EYE[1] * dg * (g - palette[p + 1]) +
            EYE[2] * db * (b - palette[p + 2]);
          const apart = EYE[0] * dr * dr + EYE[1] * dg * dg + EYE[2] * db * db;
          if (along > order[row + (x % SIDE)] * apart) number = other;
        }
        meant[m] = r;
        meant[m + 1] = g;
        meant[m + 2] = b;
        if (number === before) continue;
        drawn[i] = number;
        numbers[i] = number;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    if (right < 0) return null;
    const [w, h] = [right - left + 1, bottom - top + 1];
    if (w === width && h === height) return { numbers, x: 0, y: 0, w, h };
    const part = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const at = (top + y) * width + left;
      part.set(numbers.subarray(at, at + w), y * w);
    }
    return { numbers: part, x: left, y: top, w, h };
  }
}
