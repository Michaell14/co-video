/**
 * Made-up recordings of somebody talking, for the tests of what listens to a voice and cleans it:
 * more of what a voice does than `voice` of the signals has, and what a room adds to it. Each comes
 * with what is where in it. And what is read off them: nobody can listen in a test.
 */
import { Fourier } from '../src/audio/fourier';
import { add, noise, numbers, scaled } from '../../core/test/signals';

export { add, noise, scaled } from '../../core/test/signals';

/** Seconds of a sound. */
export type Stretch = [from: number, to: number];

export interface Talk {
  sound: Float32Array<ArrayBuffer>;
  /** From the first sound of a sentence to the last. */
  spans: Stretch[];
  /** The s and the sh in them, as wide as noise, and the breath before a sentence. */
  hisses: Stretch[];
  breaths: Stretch[];
}

/** Formants (hertz) of a few vowels, two of each. */
const VOWELS = [
  [730, 1090],
  [270, 2290],
  [300, 870],
  [530, 1840],
  [570, 840],
];

/**
 * Sentences of a voice at about `hz`: vowels whose pitch moves, some with a hiss in front, words of a
 * few of them, and from 0.6 to 1.2 seconds (or `pause` times that) between two sentences, at the end
 * of which a breath is drawn. The loud places are at about -12 dB, a hiss 12 dB below them.
 */
export function talk(seconds: number, seed: number, rate: number, hz = 120, pause = 1): Talk {
  const next = numbers(seed);
  const air = noise(Math.round(seconds * rate), seed + 1, 1);
  const sound = new Float32Array(Math.round(seconds * rate));
  const spans: Stretch[] = [];
  const hisses: Stretch[] = [];
  const breaths: Stretch[] = [];
  /** Air between two edges, without its low pitches: more of them gone, the sharper. */
  const blow = (from: number, to: number, level: number, sharp: number): void => {
    let low = 0;
    const c = 1 - Math.exp((-2 * Math.PI * Math.min(sharp, rate / 3)) / rate);
    for (let i = Math.round(from * rate); i < Math.min(sound.length, to * rate); i++) {
      low += c * (air[i] - low);
      const edge = Math.max(0, Math.sin((Math.PI * (i / rate - from)) / (to - from))) ** 0.5;
      sound[i] += level * edge * (air[i] - low);
    }
  };
  let t = 0.8;
  while (t < seconds - 2.2) {
    const begins = t;
    const words = 2 + Math.floor(next() * 4);
    for (let w = 0; w < words && t < seconds - 1; w++) {
      const syllables = 1 + Math.floor(next() * 3);
      for (let s = 0; s < syllables; s++) {
        if (next() < 0.35) {
          const lasts = 0.08 + next() * 0.06;
          hisses.push([t, t + lasts]);
          blow(t, t + lasts, 0.05, 5000);
          t += lasts;
        }
        const lasts = 0.12 + next() * 0.14;
        const [one, two] = VOWELS[Math.floor(next() * VOWELS.length)];
        const pitch = hz * (0.9 + 0.3 * next());
        const loud = 0.2 + 0.2 * next();
        const most = Math.floor(Math.min(4500, rate * 0.45) / pitch);
        for (let i = 0; i < lasts * rate && t + i / rate < seconds; i++) {
          const u = i / rate;
          // The pitch falls by a tenth on the way.
          const turns = pitch * (u - (0.05 * u * u) / lasts);
          const edge = Math.min(1, u / 0.012, (lasts - u) / 0.03);
          let sum = 0;
          for (let k = 1; k <= most; k++) {
            const f = pitch * k;
            const shape = 1 / (1 + ((f - one) / 90) ** 2) + 0.5 / (1 + ((f - two) / 130) ** 2) + 0.01;
            sum += shape * Math.sin(2 * Math.PI * k * turns + k * k);
          }
          sound[Math.round(t * rate) + i] += loud * edge * sum * 0.4;
        }
        t += lasts;
      }
      t += next() < 0.6 ? 0.02 : 0.08;
    }
    spans.push([begins, t]);
    const rests = (0.6 + next() * 0.6) * pause;
    if (rests > 0.5) {
      breaths.push([t + rests - 0.35, t + rests - 0.05]);
      blow(t + rests - 0.35, t + rests - 0.05, 0.004, 300);
    }
    t += rests;
  }
  return { sound, spans, hisses, breaths };
}

/** The hum of the mains at `hz` with its overtones, loud ones and soft ones by turns. */
export function hum(length: number, rate: number, hz: number, level: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(length);
  const most = Math.min(20, Math.floor((rate * 0.45) / hz));
  for (let i = 0; i < length; i++)
    for (let k = 1; k <= most; k++)
      out[i] += ((k % 2 ? 1 : 0.35) / k) * Math.sin((2 * Math.PI * hz * k * i) / rate + k * k);
  return scaled(out, level);
}

/** Two notes at a time out of a small scale, each for half a second or so, and then others. */
export function tune(length: number, rate: number, seed: number, level: number): Float32Array<ArrayBuffer> {
  const next = numbers(seed);
  const scale = [220, 247, 262, 294, 330, 392, 440, 523];
  const out = new Float32Array(length);
  for (let from = 0; from < length; from += rate / 2) {
    for (const by of [1, 0.5]) {
      const hz = scale[Math.floor(next() * scale.length)] * by;
      for (let i = 0; i < Math.min(0.8 * rate, length - from); i++) {
        const u = i / rate;
        const edge = Math.min(1, u / 0.02, (0.8 - u) / 0.05) * Math.exp(-2 * u);
        for (let k = 1; k <= 6; k++) out[from + i] += (level * edge * Math.sin(2 * Math.PI * hz * k * u)) / k;
      }
    }
  }
  return out;
}

/** Many people at once and none of them near: sentences on top of one another. */
export const crowd = (
  seconds: number,
  seed: number,
  rate: number,
  level: number,
): Float32Array<ArrayBuffer> =>
  add(...[95, 130, 170, 215].map((hz, i) => scaled(talk(seconds, seed + 7 * i, rate, hz, 0.4).sound, level)));

/** The stretches of `[0, seconds)` that are in none of `spans`, and so far away from each of them. */
export function apartFrom(spans: readonly Stretch[], seconds: number, away: number): Stretch[] {
  const out: Stretch[] = [];
  let at = 0;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (a - away > at) out.push([at, a - away]);
    at = Math.max(at, b + away);
  }
  if (at < seconds) out.push([at, seconds]);
  return out;
}

const SIZE = 1024;

/** The looks at a sound that lie in one of `within`, and in them the bins from `low` to `high` hertz. */
function* cells(
  sounds: readonly Float32Array[],
  rate: number,
  within: readonly Stretch[],
  [low, high]: [number, number],
): Generator<{ bin: number; re: number[]; im: number[] }> {
  const fourier = new Fourier(SIZE);
  const parts = sounds.map(() => [new Float64Array(fourier.bins), new Float64Array(fourier.bins)]);
  const from = Math.max(1, Math.ceil((low * SIZE) / rate));
  const to = Math.min(SIZE / 2 - 1, (high * SIZE) / rate);
  for (const [a, b] of within) {
    for (let at = Math.ceil(a * rate); at + SIZE <= b * rate; at += SIZE / 2) {
      sounds.forEach((x, n) => {
        const look = Float64Array.from(
          { length: SIZE },
          (_, i) => x[at + i] * Math.sin((Math.PI * i) / SIZE) ** 2,
        );
        fourier.forward(look, parts[n][0], parts[n][1]);
      });
      for (let bin = from; bin <= to; bin++)
        yield { bin, re: parts.map(([re]) => re[bin]), im: parts.map(([, im]) => im[bin]) };
    }
  }
}

/** The power of a sound in a band and some stretches of time, in dB against `other` there. */
export function against(
  x: Float32Array,
  other: Float32Array,
  rate: number,
  within: readonly Stretch[],
  band: [number, number] = [40, 20000],
): number {
  let own = 0;
  let there = 0;
  for (const { re, im } of cells([x, other], rate, within, band)) {
    own += re[0] ** 2 + im[0] ** 2;
    there += re[1] ** 2 + im[1] ** 2;
  }
  return 10 * Math.log10(own / there);
}

/**
 * How much there is of `voice` in `x`, in dB: 0 when all of it is there as it was. What else is in `x`
 * has nothing to do with the voice, and does not count.
 */
export function kept(
  x: Float32Array,
  voice: Float32Array,
  rate: number,
  within: readonly Stretch[],
  band: [number, number] = [40, 20000],
): number {
  let both = 0;
  let all = 0;
  for (const { re, im } of cells([x, voice], rate, within, band)) {
    both += re[0] * re[1] + im[0] * im[1];
    all += re[1] ** 2 + im[1] ** 2;
  }
  return 20 * Math.log10(Math.max(1e-9, both / all));
}

/**
 * How uneven a noise is, against `before` it was cleaned: 1 for a noise that is as it was, only
 * quieter. Where single pitches spring up for a moment and are gone, which is what a noise sounds
 * like that a careless gate has been at, the few loud cells weigh by their square and this goes up.
 */
export function chirps(
  x: Float32Array,
  before: Float32Array,
  rate: number,
  within: readonly Stretch[],
  band: [number, number] = [200, 12000],
): number {
  const sums = new Map<number, number[]>();
  for (const { bin, re, im } of cells([x, before], rate, within, band)) {
    let s = sums.get(bin);
    if (!s) sums.set(bin, (s = [0, 0, 0, 0]));
    const own = re[0] ** 2 + im[0] ** 2;
    const was = re[1] ** 2 + im[1] ** 2;
    s[0] += own;
    s[1] += own * own;
    s[2] += was;
    s[3] += was * was;
  }
  let sum = 0;
  for (const [own, squares, was, wasSquares] of sums.values())
    sum += squares / own ** 2 / (wasSquares / was ** 2);
  return sum / sums.size;
}

/**
 * The usual gate, to hold another one against: the mean of the noise over the stretches `quiet`, a
 * Wiener filter by the signal to noise ratio of the look before (Ephraim and Malah's "decision
 * directed" one), and a floor.
 */
export function usualGate(
  x: Float32Array,
  rate: number,
  quiet: readonly Stretch[],
  floorDb: number,
): Float32Array<ArrayBuffer> {
  const size = 2 ** Math.round(Math.log2(0.043 * rate));
  const hop = size / 4;
  const fourier = new Fourier(size);
  const window = Float64Array.from({ length: size }, (_, i) => Math.sin((Math.PI * i) / size));
  const [re, im] = [new Float64Array(fourier.bins), new Float64Array(fourier.bins)];
  const look = new Float64Array(size);
  const take = (at: number): void => {
    for (let i = 0; i < size; i++) look[i] = (x[at + i] ?? 0) * window[i];
    fourier.forward(look, re, im);
  };
  const mean = new Float64Array(fourier.bins);
  let count = 0;
  for (const [a, b] of quiet) {
    for (let at = Math.ceil(a * rate); at + size <= b * rate; at += hop, count++) {
      take(at);
      for (let k = 0; k < mean.length; k++) mean[k] += re[k] ** 2 + im[k] ** 2;
    }
  }
  const floor = 10 ** (floorDb / 20);
  const last = new Float64Array(fourier.bins);
  const out = new Float32Array(x.length);
  for (let at = -3 * hop; at < x.length; at += hop) {
    take(at);
    for (let k = 0; k < mean.length; k++) {
      const over = ((re[k] ** 2 + im[k] ** 2) / (mean[k] + 1e-12)) * count;
      const guess = 0.94 * last[k] + 0.06 * Math.max(0, over - 1);
      const gain = Math.max(floor, guess / (1 + guess));
      last[k] = gain * gain * over;
      re[k] *= gain;
      im[k] *= gain;
    }
    fourier.inverse(re, im, look);
    for (let i = Math.max(0, -at); i < size && at + i < x.length; i++)
      out[at + i] += look[i] * window[i] * 0.5;
  }
  return out;
}
