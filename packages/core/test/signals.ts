/** Sounds made for tests: the same numbers on every machine and in every run. */

/** Numbers from 0 up to 1, the same ones for the same seed. */
export function numbers(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Noise with all pitches in it, of the given level (root mean square). */
export function noise(length: number, seed: number, level = 0.1): Float32Array<ArrayBuffer> {
  const next = numbers(seed);
  return Float32Array.from(
    { length },
    () => level * Math.sqrt(-2 * Math.log(next() + 1e-12)) * Math.cos(2 * Math.PI * next()),
  );
}

/** A sine of `hz`, beginning at `degrees` of its round. */
export const sine = (
  length: number,
  hz: number,
  rate: number,
  amp = 1,
  degrees = 0,
): Float32Array<ArrayBuffer> =>
  Float32Array.from(
    { length },
    (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate + (degrees * Math.PI) / 180),
  );

/** One second-order filter over a sound: what is above `hz` of it, or what is below. */
export function filtered(
  x: Float32Array,
  type: 'high' | 'low',
  hz: number,
  rate: number,
): Float32Array<ArrayBuffer> {
  const w = (2 * Math.PI * hz) / rate;
  const c = Math.cos(w);
  const alpha = Math.sin(w) / Math.SQRT2;
  const [b0, b1] = type === 'high' ? [(1 + c) / 2, -(1 + c)] : [(1 - c) / 2, 1 - c];
  const out = new Float32Array(x.length);
  const [x1, y1] = [
    [0, 0],
    [0, 0],
  ];
  for (let i = 0; i < x.length; i++) {
    const y = (b0 * x[i] + b1 * x1[0] + b0 * x1[1] + 2 * c * y1[0] - (1 - alpha) * y1[1]) / (1 + alpha);
    [x1[1], x1[0]] = [x1[0], x[i]];
    [y1[1], y1[0]] = [y1[0], y];
    out[i] = y;
  }
  return out;
}

/**
 * Something like a voice: over each of the `spans` (seconds) a tone at 150 Hz with its overtones,
 * in syllables of about a fifth of a second, silence between them.
 */
export function voice(
  seconds: number,
  spans: readonly (readonly [number, number])[],
  rate: number,
  amp = 0.3,
  hz = 150,
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.round(seconds * rate));
  for (const [from, to] of spans) {
    const a = Math.round(from * rate);
    const b = Math.min(out.length, Math.round(to * rate));
    for (let i = a; i < b; i++) {
      const t = (i - a) / rate;
      // In and out within 10 ms, so that a span does not begin and end with a click.
      const edge = Math.min(1, t / 0.01, (b - i) / rate / 0.01);
      let sum = 0;
      for (let k = 1; k <= 12; k++) sum += Math.sin(2 * Math.PI * hz * k * t + k * k) / k;
      out[i] = amp * edge * (0.75 - 0.25 * Math.cos((2 * Math.PI * t) / 0.2)) * sum * 0.5;
    }
  }
  return out;
}

/** Drums: a thump and a hiss twice a second, without the highest pitches, as a recording has them. */
export function drums(length: number, seed: number, rate: number): Float32Array<ArrayBuffer> {
  const hiss = filtered(filtered(noise(length, seed, 1), 'low', 12000, rate), 'low', 12000, rate);
  return hiss.map((x, i) => {
    const t = (i % (rate / 2)) / rate;
    return x * 0.35 * Math.exp(-t * 30) + 0.5 * Math.sin(2 * Math.PI * 55 * t) * Math.exp(-t * 8);
  });
}

export const add = (...all: Float32Array[]): Float32Array<ArrayBuffer> =>
  Float32Array.from({ length: Math.max(...all.map((x) => x.length)) }, (_, i) =>
    all.reduce((sum, x) => sum + (x[i] ?? 0), 0),
  );

export const scaled = (x: Float32Array, by: number): Float32Array<ArrayBuffer> =>
  Float32Array.from(x, (v) => v * by);

export const db = (x: number): number => 20 * Math.log10(Math.max(1e-12, x));

/** The level (root mean square) of a sound over the samples `[from, to)`. */
export function level(x: Float32Array, from = 0, to = x.length): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / (to - from));
}

/** The largest difference of two sounds over the samples they both have. */
export function apart(a: Float32Array, b: Float32Array): number {
  let most = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) most = Math.max(most, Math.abs(a[i] - b[i]));
  return most;
}

/**
 * How high the wave between the samples goes, found with sixteen points a sample out of
 * sixty-four samples each: a check of its own for what the limiter works by, which is coarser.
 */
export function waveHeight(x: Float32Array): number {
  const taps = 64;
  const phases = 16;
  const reach = taps / 2;
  const weights = Array.from({ length: phases }, (_, k) =>
    Float64Array.from({ length: taps }, (_, i) => {
      const away = i - (reach - 1) - k / phases;
      const w = Math.cos((Math.PI * away) / taps) ** 2;
      return away === 0 ? 1 : (Math.sin(Math.PI * away) / (Math.PI * away)) * w;
    }),
  );
  let most = 0;
  let loudest = 0;
  for (const v of x) loudest = Math.max(loudest, Math.abs(v));
  for (let n = taps; n < x.length; n++) {
    // Only where it can matter: the wave is highest near high samples.
    if (Math.abs(x[n - reach]) < loudest * 0.4 && Math.abs(x[n - reach + 1]) < loudest * 0.4) continue;
    for (const w of weights) {
      let sum = 0;
      for (let i = 0; i < taps; i++) sum += w[i] * x[n - taps + 1 + i];
      if (Math.abs(sum) > most) most = Math.abs(sum);
    }
  }
  return most;
}
