/**
 * The colours of a GIF. A file has 256 at most, and one set of them serves the whole film: with a set
 * for every picture a wall that stands still would change its colour from one picture to the next.
 *
 * What the film looks like is told by a number of its pictures. Their colours are counted in cells,
 * the cells are parted where they differ most until there are as many parts as colours, and each
 * colour is then moved to the middle of what is nearest to it, a few times over.
 */

/** The colours a file has for the film. One number is left over, for a pixel that stays as it was. */
export const MOST = 255;

/** Cells for each of the three parts of a colour: 32 of them. */
const BITS = 5;
const SIDE = 1 << BITS;
const CELLS = SIDE ** 3;

/** How much a difference counts in red, green and blue: the eye sees green best. */
export const EYE = [2, 4, 3] as const;

/**
 * How little the colours of a part may differ, squared and as the eye counts it, before it is not parted
 * any more. Two reds that are one step apart are one red: a plain ground made of both is only noise.
 */
const ALIKE = 6;

/** Rounds of moving the colours. They have settled by then as far as anybody could see. */
const ROUNDS = 6;

/** A palette: three bytes for each colour. */
export type Palette = Uint8Array<ArrayBuffer>;

interface Part {
  /** The cells in it, from `from` to before `to` in the order they are kept in. */
  from: number;
  to: number;
  /** How far its colours lie apart, and along which of the three. */
  spread: number;
  axis: 0 | 1 | 2;
}

export class Colours {
  private readonly count = new Float64Array(CELLS);
  private readonly sum = new Float64Array(CELLS * 3);

  /** Count the colours of a picture: four bytes for each pixel, of which the fourth says nothing. */
  look(pixels: Uint8Array): void {
    const { count, sum } = this;
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
      const cell = ((r >> 3) << (2 * BITS)) | ((g >> 3) << BITS) | (b >> 3);
      count[cell]++;
      sum[cell * 3] += r;
      sum[cell * 3 + 1] += g;
      sum[cell * 3 + 2] += b;
    }
  }

  /** The colours to draw all of it with, `most` of them or as many as there are. */
  palette(most = MOST): Palette {
    const cells: number[] = [];
    for (let i = 0; i < CELLS; i++) if (this.count[i]) cells.push(i);
    if (!cells.length) return new Uint8Array(3);
    const mean = new Float32Array(cells.length * 3);
    /** Less for each further pixel: a red dress in a green field gets its reds. */
    const weight = new Float32Array(cells.length);
    cells.forEach((cell, i) => {
      weight[i] = Math.sqrt(this.count[cell]);
      for (let c = 0; c < 3; c++) mean[i * 3 + c] = this.sum[cell * 3 + c] / this.count[cell];
    });
    const colours = settle(mean, weight, begin(mean, weight, Math.min(most, cells.length)));
    keepEnds(colours, this.count);
    return colours;
  }
}

/** The first colours: the middle of each part, after the part that is widest has been cut again and again. */
function begin(mean: Float32Array, weight: Float32Array, most: number): Float32Array {
  const order = Array.from(weight, (_, i) => i);
  const measure = (from: number, to: number): Part => {
    const total = [0, 0, 0];
    const squares = [0, 0, 0];
    let all = 0;
    for (let k = from; k < to; k++) {
      const i = order[k];
      all += weight[i];
      for (let c = 0; c < 3; c++) {
        const v = mean[i * 3 + c];
        total[c] += weight[i] * v;
        squares[c] += weight[i] * v * v;
      }
    }
    const wide = squares.map((s, c) => EYE[c] * Math.max(0, s - total[c] ** 2 / all));
    const axis = wide.indexOf(Math.max(...wide)) as Part['axis'];
    return { from, to, spread: to - from > 1 && wide[axis] > ALIKE * all ? wide[axis] : 0, axis };
  };
  const parts = [measure(0, order.length)];
  while (parts.length < most) {
    const at = parts.reduce((best, part, i) => (part.spread > parts[best].spread ? i : best), 0);
    const { from, to, spread, axis } = parts[at];
    if (!spread) break;
    const inside = order.slice(from, to).sort((a, b) => mean[a * 3 + axis] - mean[b * 3 + axis]);
    inside.forEach((i, k) => (order[from + k] = i));
    // Cut where the two sides together lie closest around their middles.
    let [w1, s1, w2, s2] = [0, 0, 0, 0];
    for (const i of inside) {
      w2 += weight[i];
      s2 += weight[i] * mean[i * 3 + axis];
    }
    let [cut, best] = [from + 1, -1];
    for (let k = 0; k < inside.length - 1; k++) {
      const i = inside[k];
      const v = weight[i] * mean[i * 3 + axis];
      w1 += weight[i];
      s1 += v;
      w2 -= weight[i];
      s2 -= v;
      const apart = (s1 * s1) / w1 + (s2 * s2) / w2;
      if (apart > best) [best, cut] = [apart, from + k + 1];
    }
    parts.splice(at, 1, measure(from, cut), measure(cut, to));
  }
  const out = new Float32Array(parts.length * 3);
  parts.forEach(({ from, to }, p) => {
    let all = 0;
    for (let k = from; k < to; k++) {
      const i = order[k];
      all += weight[i];
      for (let c = 0; c < 3; c++) out[p * 3 + c] += weight[i] * mean[i * 3 + c];
    }
    for (let c = 0; c < 3; c++) out[p * 3 + c] /= all;
  });
  return out;
}

/** Move each colour to the middle of the cells that are nearest to it, until they rest. */
function settle(mean: Float32Array, weight: Float32Array, colours: Float32Array): Palette {
  const many = colours.length / 3;
  for (let round = 0; round < ROUNDS; round++) {
    const total = new Float64Array(many * 3);
    const all = new Float64Array(many);
    for (let i = 0; i < weight.length; i++) {
      const near = nearest(colours, mean[i * 3], mean[i * 3 + 1], mean[i * 3 + 2]);
      all[near] += weight[i];
      for (let c = 0; c < 3; c++) total[near * 3 + c] += weight[i] * mean[i * 3 + c];
    }
    for (let k = 0; k < many; k++)
      if (all[k]) for (let c = 0; c < 3; c++) colours[k * 3 + c] = total[k * 3 + c] / all[k];
  }
  return Uint8Array.from(colours, Math.round);
}

/** The number of the colour that looks most like this one. */
export function nearest(colours: ArrayLike<number>, r: number, g: number, b: number): number {
  let best = 0;
  let least = Infinity;
  for (let k = 0; k * 3 < colours.length; k++) {
    const dr = colours[k * 3] - r;
    const dg = colours[k * 3 + 1] - g;
    const db = colours[k * 3 + 2] - b;
    const far = EYE[0] * dr * dr + EYE[1] * dg * dg + EYE[2] * db * db;
    if (far < least) [least, best] = [far, k];
  }
  return best;
}

/**
 * White letters and black bars stay white and black. The middle of what is nearly white is not white,
 * and beside the white page of a chat one would see it.
 */
function keepEnds(colours: Palette, count: Float64Array): void {
  for (const [cell, value] of [
    [0, 0],
    [CELLS - 1, 255],
  ]) {
    if (!count[cell]) continue;
    const near = nearest(colours, value, value, value);
    const far = Math.max(...[0, 1, 2].map((c) => Math.abs(colours[near * 3 + c] - value)));
    if (far <= 8) colours.fill(value, near * 3, near * 3 + 3);
  }
}
