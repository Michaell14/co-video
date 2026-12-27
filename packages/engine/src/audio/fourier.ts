/**
 * The Fourier transform of real sound, for what works on the pitches of a sound one by one.
 *
 * `size` samples, a power of two, become `size / 2 + 1` bins and back. The samples are taken two by
 * two as complex numbers, so that a transform of half the size does. One object is made for a size
 * and used over and over: it holds the tables, and works in the arrays it is given.
 */
export class Fourier {
  readonly bins: number;
  private readonly half: number;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  /** Where each complex sample goes before the butterflies: its index with the bits turned round. */
  private readonly turned: Uint32Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;

  constructor(readonly size: number) {
    if (size < 4 || size & (size - 1)) throw new Error(`No transform of ${size} samples`);
    const half = (this.half = size / 2);
    this.bins = half + 1;
    this.cos = Float64Array.from({ length: half }, (_, i) => Math.cos((2 * Math.PI * i) / size));
    this.sin = Float64Array.from({ length: half }, (_, i) => Math.sin((2 * Math.PI * i) / size));
    this.turned = new Uint32Array(half);
    for (let i = 1; i < half; i++) this.turned[i] = (this.turned[i >> 1] >> 1) | (i & 1 ? half >> 1 : 0);
    this.re = new Float64Array(half);
    this.im = new Float64Array(half);
  }

  /** The bins of `size` samples, into `re` and `im`. */
  forward(samples: ArrayLike<number>, re: Float64Array, im: Float64Array): void {
    const { half, turned, cos, sin, re: a, im: b } = this;
    for (let i = 0; i < half; i++) {
      const to = turned[i];
      a[to] = samples[2 * i];
      b[to] = samples[2 * i + 1];
    }
    this.butterflies(-1);
    re[0] = a[0] + b[0];
    im[0] = 0;
    re[half] = a[0] - b[0];
    im[half] = 0;
    for (let k = 1, n = half - 1; k <= n; k++, n--) {
      // The even samples and the odd ones, each a real sound of its own, come apart by symmetry.
      const er = (a[k] + a[n]) / 2;
      const ei = (b[k] - b[n]) / 2;
      const or = (b[k] + b[n]) / 2;
      const oi = (a[n] - a[k]) / 2;
      const c = cos[k];
      const s = sin[k];
      const tr = or * c + oi * s;
      const ti = oi * c - or * s;
      re[k] = er + tr;
      im[k] = ei + ti;
      re[n] = er - tr;
      im[n] = ti - ei;
    }
  }

  /** The `size` samples that have these bins, into `samples`. */
  inverse(re: Float64Array, im: Float64Array, samples: Float64Array): void {
    const { half, turned, cos, sin, re: a, im: b } = this;
    for (let k = 0; k < half; k++) {
      const n = half - k;
      const er = (re[k] + re[n]) / 2;
      const ei = (im[k] - im[n]) / 2;
      const tr = (re[k] - re[n]) / 2;
      const ti = (im[k] + im[n]) / 2;
      const c = cos[k];
      const s = sin[k];
      const or = tr * c - ti * s;
      const oi = ti * c + tr * s;
      const to = turned[k];
      a[to] = er - oi;
      b[to] = ei + or;
    }
    this.butterflies(1);
    for (let i = 0; i < half; i++) {
      samples[2 * i] = a[i] / half;
      samples[2 * i + 1] = b[i] / half;
    }
  }

  /** The transform of the complex samples, which lie turned round, in place: two halvings at a time. */
  private butterflies(sign: 1 | -1): void {
    const { half, size, cos, sin, re, im } = this;
    let span = 1;
    // An odd number of halvings leaves one to be done by itself, the one without any turning.
    if (Math.log2(half) % 2) {
      for (let i = 0; i < half; i += 2) {
        const r = re[i + 1];
        const m = im[i + 1];
        re[i + 1] = re[i] - r;
        im[i + 1] = im[i] - m;
        re[i] += r;
        im[i] += m;
      }
      span = 2;
    }
    for (; span < half; span *= 4) {
      const step = size / (4 * span);
      for (let k = 0; k < span; k++) {
        const c1 = cos[k * step];
        const s1 = sign * sin[k * step];
        const c2 = cos[2 * k * step];
        const s2 = sign * sin[2 * k * step];
        for (let a = k; a < half; a += 4 * span) {
          const b = a + span;
          const c = b + span;
          const d = c + span;
          const br = re[b] * c2 - im[b] * s2;
          const bi = re[b] * s2 + im[b] * c2;
          const dr = re[d] * c2 - im[d] * s2;
          const di = re[d] * s2 + im[d] * c2;
          const er = re[a] - br;
          const ei = im[a] - bi;
          const ar = re[a] + br;
          const ai = im[a] + bi;
          const fr = re[c] - dr;
          const fi = im[c] - di;
          const cr = re[c] + dr;
          const ci = im[c] + di;
          const ur = cr * c1 - ci * s1;
          const ui = cr * s1 + ci * c1;
          // The last quarter is turned by a right angle more.
          const vr = -sign * (fr * s1 + fi * c1);
          const vi = sign * (fr * c1 - fi * s1);
          re[a] = ar + ur;
          im[a] = ai + ui;
          re[c] = ar - ur;
          im[c] = ai - ui;
          re[b] = er + vr;
          im[b] = ei + vi;
          re[d] = er - vr;
          im[d] = ei - vi;
        }
      }
    }
  }
}
