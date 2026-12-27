/**
 * The print of a file's noise: what a recording sounds like where nobody speaks.
 *
 * Clear voice (see `clean.ts`) has to know the noise before it can tell a voice from it, and nobody
 * is asked to point at it. It is listened to in the pauses, whose places come from the same listening
 * that tells where somebody speaks. A print is good for a whole file and for everybody who plays it:
 * it hangs on the sound of the file and on nothing that was done with it.
 *
 * - Noise is what is there nearly all of the time. Of every pitch the quiet moments of a pause count
 *   and not the mean, so that a breath, a knock or a chair in it is not taken for noise.
 * - A noise that changes along the file has several prints, a few seconds apart, and between two of
 *   them the one goes over into the other.
 * - What comes and goes in the pauses is no steady noise: other people talking, music, cars. No gate
 *   can take those out of a voice, and one that tries makes them gurgle. The print says how steady
 *   each pitch is (`holds`), and what is not is left as it is.
 * - The tones in it, those of mains hum and of most machines, are written down one by one with
 *   their exact pitch. A tone that holds can be taken out from under the voice as well, which no
 *   gate can do (see `Tones`).
 */
import type { Spans } from '@tandem/core';
import { Fourier } from './fourier';

/** Seconds of sound in one look at its pitches, roughly: a power of two in samples. */
const LOOK = 0.043;
/** Looks from the beginning of one to the beginning of the one after the next but two: each begins a quarter later. */
export const LAPS = 4;

/** Samples in one look at a sound of `rate`, and from one look to the next. */
export function looks(rate: number): { size: number; hop: number } {
  const size = 2 ** Math.max(6, Math.round(Math.log2(LOOK * rate)));
  return { size, hop: size / LAPS };
}

/**
 * The window that a look is taken through, and that what is made of it is given back through: the
 * root of a Hann window, so that both together are one, and those of a sound add up to `LAPS / 2`.
 */
export const windowOf = (size: number): Float64Array =>
  Float64Array.from({ length: size }, (_, i) => Math.sin((Math.PI * i) / size));

/** The pitches of one moment of a sound, per channel. `at` is the sample in the middle of the look. */
export interface Look {
  at: number;
  re: Float64Array[];
  im: Float64Array[];
}

/** One tone that holds, and how strong it is in each channel, in the measure of a look's bins. */
export interface Tone {
  hz: number;
  amps: number[];
}

/** The noise around one moment of a file. */
export interface NoisePlace {
  /** Seconds of the file. */
  at: number;
  /** The power of the noise in each bin of a look, per channel, without the tones. */
  levels: Float32Array[];
  /** How steady each bin is: 1 for noise that is there all the time, 0 for what comes and goes. */
  holds: Float32Array;
  tones: Tone[];
}

export interface NoisePrint {
  /** The sound it was taken from: a print is good for sound with the same rate and channels. */
  rate: number;
  channels: number;
  /** In order of time; at least one. */
  places: NoisePlace[];
  /** Nobody is ever quiet in the file: the noise was guessed from the gaps between the words. */
  guessed: boolean;
}

// ─────────────────────────────────────────────────────── where to listen ──

/** Seconds kept from the first word after a pause and from the last one before it, where the room still rings. */
const BEFORE_WORD = 0.08;
const AFTER_WORD = 0.2;
/** The shortest stretch without speech (seconds) worth a look. */
const SHORTEST = 0.12;
/** Seconds of quiet that make a good print, and the least that make one of their own. */
const ENOUGH = 2;
const LEAST = 0.5;
/** Seconds from one print to the next, at the least, and the most prints of one file. */
const APART = 5;
const MOST_PLACES = 240;
/** Where nobody is ever quiet: seconds listened to for one print, and the most prints. */
const GUESSED_FROM = 10;
const MOST_GUESSES = 60;

/** What is listened to for one print: seconds of the file, in order. */
export type Quiet = [from: number, to: number][];

/**
 * Where the noise of a file is listened to, whose sound lies in the seconds `[from, to)` and in
 * which somebody speaks in `spans`: the stretches for each print. `guessed` where the pauses are
 * not enough for a single one, and all of the sound has to do.
 */
export function quietOf(spans: Spans, from: number, to: number): { places: Quiet[]; guessed: boolean } {
  const pauses: Quiet = [];
  let at = from;
  const pause = (until: number): void => {
    if (until - at >= SHORTEST) pauses.push([at, until]);
  };
  for (const [a, b] of spans) {
    pause(Math.min(to, a - BEFORE_WORD));
    at = Math.max(at, b + AFTER_WORD);
  }
  pause(to);
  const apart = Math.max(APART, (to - from) / MOST_PLACES);
  const places: Quiet[] = [];
  let open: Quiet = [];
  let had = 0;
  /** The next print begins here at the earliest. */
  let next = from;
  for (const [a, b] of pauses) {
    // A long pause has more than one print to give, each from the beginning of its own part.
    for (let t = open.length ? a : Math.max(a, next); b - t >= SHORTEST;) {
      const until = Math.min(b, t + ENOUGH - had);
      open.push([t, until]);
      had += until - t;
      t = until;
      if (had < ENOUGH - 1e-6) continue;
      next = open[0][0] + apart;
      t = Math.max(t, next);
      places.push(open);
      open = [];
      had = 0;
    }
    if (had >= LEAST && b - open[0][0] >= 2 * apart) {
      next = open[0][0] + apart;
      places.push(open);
      open = [];
      had = 0;
    }
  }
  // What is left at the end is a print of its own if it is enough for one, and helps the last one if not.
  if (had >= LEAST) places.push(open);
  else if (places.length) places[places.length - 1].push(...open);
  if (places.length) return { places, guessed: false };
  const step = Math.max(GUESSED_FROM, (to - from) / MOST_GUESSES);
  for (let t = from; t === from || to - t >= step / 2; t += step)
    places.push([[t, Math.min(to, t + GUESSED_FROM)]]);
  return { places, guessed: true };
}

// ───────────────────────────────────────────────────────────────── tones ──

/** Bins to each side of a tone in which it is still there: the window spreads it over a few. */
const SKIRT = 6;
/** Of a look in which something else stands at the pitch of a tone, as much still counts (see `around`). */
const DOUBT = 0.05;

/** What the window makes of a tone in a bin `d` bins away from it: 1 at the tone itself. */
export function lobe(d: number): number {
  const x = 4 * d * d;
  return Math.abs(x - 1) < 1e-6 ? Math.PI / 4 : Math.cos(Math.PI * d) / (1 - x);
}

/** How far the tone at `hz` has turned at sample `at` of a sound that it began at sample 0. */
const turnAt = (hz: number, at: number, rate: number): number => 2 * Math.PI * (((hz * at) / rate) % 1);

/**
 * How the tone at `hz` stands in channel `c` of a look, turned back to sample 0: the same two
 * numbers in every look, for as long as it goes on. They go into `z` at `2 i`.
 */
export function standing(
  { at, re, im }: Look,
  c: number,
  hz: number,
  rate: number,
  size: number,
  z: Float64Array,
  i: number,
): void {
  const place = (hz * size) / rate;
  const mid = Math.round(place);
  let r = 0;
  let m = 0;
  let all = 0;
  for (let b = Math.max(1, mid - 1); b <= Math.min(size / 2 - 1, mid + 1); b++) {
    const w = lobe(place - b);
    // The bins count from the first sample of the look and `at` is its middle: every other one is turned round.
    const s = b % 2 ? -w : w;
    r += re[c][b] * s;
    m += im[c][b] * s;
    all += w * w;
  }
  const turn = turnAt(hz, at, rate);
  const cos = Math.cos(turn) / all;
  const sin = Math.sin(turn) / all;
  z[2 * i] = r * cos + m * sin;
  z[2 * i + 1] = m * cos - r * sin;
}

/**
 * How a tone of the strength `amp` stands in the middle one of a row of looks, whose standings lie in
 * `z` from `2 from` on and count as `weights` says (see `toneWeights`). A voice at the same pitch is many times stronger than the hum and
 * stands otherwise in every look, so such looks hardly count. Where there are no others the tone is
 * given smaller than it is, and less is taken out. A standing that is no number is a look there is not,
 * and does not count at all.
 */
export function around(z: Float64Array, from: number, amp: number, weights: Float64Array): [number, number] {
  const loud = 1 / (4 * amp * amp);
  let r = 0;
  let m = 0;
  let all = 0;
  for (let i = 0, at = 2 * from; i < weights.length; i++, at += 4) {
    const w = weights[i];
    const x = z[at];
    const y = z[at + 1];
    const e = (x * x + y * y) * loud;
    if (e !== e) continue;
    const own = w / (1 + e * e);
    r += own * x;
    m += own * y;
    all += own > DOUBT * w ? own : DOUBT * w;
  }
  return all ? [r / all, m / all] : [0, 0];
}

/** Take a tone that stands as `r`, `m` out of channel `c` of a look. */
export function takeOut(
  { at, re, im }: Look,
  c: number,
  hz: number,
  rate: number,
  size: number,
  r: number,
  m: number,
): void {
  const place = (hz * size) / rate;
  const mid = Math.round(place);
  const turn = turnAt(hz, at, rate);
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  const x = r * cos - m * sin;
  const y = m * cos + r * sin;
  for (let b = Math.max(1, mid - SKIRT); b <= Math.min(size / 2 - 1, mid + SKIRT); b++) {
    const w = b % 2 ? -lobe(place - b) : lobe(place - b);
    re[c][b] -= x * w;
    im[c][b] -= y * w;
  }
}

/** Looks to each side of one that say how a tone stands in it: not quite half a second, and an even number. */
export const toneReach = (rate: number): number => 2 * Math.round((0.215 * rate) / looks(rate).hop);

/** How much every other of the looks up to `reach` to each side counts: two that follow one another say the same. */
export const toneWeights = (reach: number): Float64Array =>
  Float64Array.from(
    { length: reach + 1 },
    (_, i) => 0.5 + 0.5 * Math.cos((Math.PI * (2 * i - reach)) / (reach + 1)),
  );

/** How truly a tone has to come round from one look to a later one, 1 being without fail. */
const TRUE = 0.8;
/** The looks between the two that a pitch is read off: ever further apart, and so ever finer. */
const STEPS = [1, 3, 8, 20];
/** The most tones of one print, and how often what is left without them is gone through for weaker ones. */
const MOST_TONES = 40;
const ROUNDS = 4;
/** Bins between two tones at the least, or they cannot be told apart. */
const TOLD_APART = 1.4;
/** What has to be gone of the power of a tone once it is taken out. If less is, it was no tone that holds. */
const GONE = 0.25;
/**
 * The share of its power that a tone still has in its weaker moments. The notes of a tune come back at
 * the very same pitch from pause to pause, but they are struck and die away.
 */
const LASTS = 0.35;

/** Of so many looks that follow one another one is asked: neighbours say the same. */
const EVERY = 3;

const powerOf = (look: Look, c: number, b: number): number => look.re[c][b] ** 2 + look.im[c][b] ** 2;

/** The value that the share `q` of a list is below. The list is put in order. */
const quantile = (list: Float64Array, q: number): number =>
  list.sort()[Math.min(list.length - 1, Math.floor(q * list.length))];

/** The power of bin `b` that the share `q` of the looks is below, half of them if not said, of channel `c` or of all together. */
function middleOf(all: readonly Look[], b: number, c?: number, q = 0.5): number {
  const powers = new Float64Array(Math.ceil(all.length / EVERY));
  for (let i = 0; i < powers.length; i++) {
    const look = all[i * EVERY];
    if (c !== undefined) powers[i] = powerOf(look, c, b);
    else for (let d = 0; d < look.re.length; d++) powers[i] += powerOf(look, d, b);
  }
  return quantile(powers, q);
}

/** The exact pitch of what stands in bin `b` of the looks of `runs`, or null when it is no tone that holds. */
function pitchIn(
  runs: readonly Look[][],
  b: number,
  channels: number,
  rate: number,
  size: number,
): number | null {
  const wide = rate / size;
  let hz = b * wide;
  let sure = 0;
  for (const step of STEPS) {
    let r = 0;
    let m = 0;
    let all = 0;
    for (const run of runs) {
      for (let k = 0; k + step < run.length; k++) {
        for (let c = 0; c < channels; c++) {
          const x = run[k].re[c][b];
          const y = run[k].im[c][b];
          const u = run[k + step].re[c][b];
          const v = run[k + step].im[c][b];
          r += u * x + v * y;
          m += v * x - u * y;
          all += Math.sqrt((x * x + y * y) * (u * u + v * v));
        }
      }
    }
    if (!all) break;
    // It has turned by so much and by some whole turns, and how many is known from the step before.
    const part = Math.atan2(m, r) / (2 * Math.PI);
    const seconds = (step * size) / LAPS / rate;
    const next = (Math.round(hz * seconds - part) + part) / seconds;
    sure = Math.hypot(r, m) / all;
    if (sure < TRUE || Math.abs(next - b * wide) > wide) return null;
    hz = next;
  }
  return sure ? hz : null;
}

/** Take tones out of all looks of `runs`, `left`, by how they stand in the looks as they were. */
function without(
  left: readonly Look[][],
  runs: readonly Look[][],
  tones: readonly Tone[],
  rate: number,
  size: number,
): void {
  const reach = toneReach(rate);
  const weights = toneWeights(reach);
  runs.forEach((run, n) => {
    const z = new Float64Array(2 * (run.length + 2 * reach)).fill(NaN);
    for (const { hz, amps } of tones) {
      amps.forEach((amp, c) => {
        if (!amp) return;
        run.forEach((look, k) => standing(look, c, hz, rate, size, z, reach + k));
        left[n].forEach((look, k) => takeOut(look, c, hz, rate, size, ...around(z, k, amp, weights)));
      });
    }
  });
}

const copyOf = (runs: readonly Look[][]): Look[][] =>
  runs.map((run) =>
    run.map(({ at, re, im }) => ({ at, re: re.map((x) => x.slice()), im: im.map((x) => x.slice()) })),
  );

/** The tones that hold through the looks of `runs`, and the looks without them. */
function tonesIn(
  runs: readonly Look[][],
  channels: number,
  rate: number,
  size: number,
): { tones: Tone[]; left: Look[][] } {
  const all = runs.flat();
  let tones: Tone[] = [];
  let left = copyOf(runs);
  const wide = rate / size;
  for (let round = 0; round < ROUNDS && tones.length < MOST_TONES; round++) {
    const flat = left.flat();
    const middle = Float64Array.from({ length: size / 2 + 1 }, (_, b) => middleOf(flat, b));
    const found: { hz: number; power: number }[] = [];
    for (let b = 2; b < size / 2 - 1; b++) {
      if (!(middle[b] >= middle[b - 1] && middle[b] > middle[b + 1]) || middle[b] < SILENT * size) continue;
      const hz = pitchIn(left, b, channels, rate, size);
      if (hz === null || tones.some((t) => Math.abs(t.hz - hz) < TOLD_APART * wide)) continue;
      found.push({ hz, power: middle[b] });
    }
    // The strong ones first: beside them a weaker one may only have been the foot of theirs.
    found.sort((a, b) => b.power - a.power);
    const more: Tone[] = [];
    for (const { hz } of found) {
      if (tones.length + more.length >= MOST_TONES) break;
      if (more.some((t) => Math.abs(t.hz - hz) < TOLD_APART * wide)) continue;
      const b = Math.round(hz / wide);
      const foot = Math.abs(lobe(hz / wide - b));
      const amps = Array.from({ length: channels }, (_, c) => {
        const power = middleOf(all, b, c);
        return power < SILENT * size ? 0 : Math.sqrt(power) / foot;
      });
      more.push({ hz, amps });
    }
    if (!more.length) break;
    without(left, runs, more, rate, size);
    tones.push(...more);
  }
  const rest = left.flat();
  const holds = tones.filter(({ hz }) => {
    const b = Math.round(hz / wide);
    const power = middleOf(all, b);
    return middleOf(rest, b) < GONE * power && middleOf(all, b, undefined, 0.2) > LASTS * power;
  });
  if (holds.length < tones.length) {
    tones = holds;
    left = copyOf(runs);
    without(left, runs, tones, rate, size);
  }
  return { tones: tones.sort((a, b) => a.hz - b.hz), left };
}

// ───────────────────────────────────────────────────────────── the print ──

/** The mean square of a sound so quiet that there is nothing in it: silence that somebody has put in. */
export const SILENT = 1e-11;
/** Looks to each side, and bins, over which the power of a bin is evened out before it is judged. */
const EVEN = 3;
/**
 * How the level of a bin is read off its evened powers in a pause, and off all of them where people
 * speak all the time and the gaps between two sounds are all there is.
 */
interface Reading {
  /** The share of the time in which the bin is quieter than what is read. */
  low: number;
  /** What that is of the mean, for steady noise. */
  ofMean: number;
  /**
   * The share of the time at which it is looked at once more, to see whether it is steady: high
   * enough to see a noise that comes and goes, too low to see a breath, or the next word.
   */
  high: number;
}
const PAUSES: Reading = { low: 0.2, ofMean: 0.676, high: 0.65 };
const GAPS: Reading = { low: 0.05, ofMean: 0.5, high: 0.15 };
/** dB between the two looks: up to so many a noise is steady, and from so many on it is not. */
const STEADY = 1;
const UNSTEADY = 5;

/** From 0 at `low` to 1 at `high`, without a corner at either end. */
export function rise(x: number, low: number, high: number): number {
  const t = Math.min(1, Math.max(0, (x - low) / (high - low)));
  return t * t * (3 - 2 * t);
}

/** Bins to each side of `b` that are taken together to see whether there is a voice at all around it. */
export const widthAt = (b: number, wide: number): number => Math.max(2, Math.round(150 / wide + 0.15 * b));

/** The looks of a stretch of sound, as far as they lie wholly in it. */
export function looksOf(channels: readonly Float32Array[], rate: number): Look[] {
  const { size, hop } = looks(rate);
  const fourier = new Fourier(size);
  const window = windowOf(size);
  const samples = new Float64Array(size);
  const out: Look[] = [];
  for (let from = 0; from + size <= channels[0].length; from += hop) {
    const look: Look = { at: from + size / 2, re: [], im: [] };
    for (const x of channels) {
      for (let i = 0; i < size; i++) samples[i] = x[from + i] * window[i];
      const re = new Float64Array(fourier.bins);
      const im = new Float64Array(fourier.bins);
      fourier.forward(samples, re, im);
      look.re.push(re);
      look.im.push(im);
    }
    out.push(look);
  }
  return out;
}

/** Whether there is anything in a look, or only silence that somebody has put there. */
function sounds({ re, im }: Look, size: number): boolean {
  let sum = 0;
  for (let c = 0; c < re.length; c++)
    for (let b = 1; b < re[c].length; b++) sum += re[c][b] ** 2 + im[c][b] ** 2;
  return sum > (SILENT * size * size * re.length) / 4;
}

/**
 * The noise in some stretches of a file's sound, one array for each channel of each, that lie around
 * second `at` of the file. Null when there is no sound in them: a pause that somebody has cut out
 * says nothing about the noise under the words.
 */
export function noiseIn(
  stretches: readonly (readonly Float32Array[])[],
  rate: number,
  at: number,
  guessed = false,
): NoisePlace | null {
  const channels = stretches[0]?.length ?? 0;
  const { size } = looks(rate);
  const bins = size / 2 + 1;
  // Silence in the middle parts a stretch in two.
  const runs: Look[][] = [];
  for (const stretch of stretches) {
    let run: Look[] = [];
    for (const look of looksOf(stretch, rate)) {
      if (sounds(look, size)) run.push(look);
      else if (run.length) {
        runs.push(run);
        run = [];
      }
    }
    if (run.length) runs.push(run);
  }
  if (!runs.length) return null;
  // Of a voice that never stops, every vowel would be a tone.
  const { tones, left } = guessed ? { tones: [], left: runs } : tonesIn(runs, channels, rate, size);
  const evened: Float64Array[][] = [];
  for (const run of left) {
    for (let k = 0; k < run.length; k += EVERY) {
      evened.push(
        Array.from({ length: channels }, (_, c) => {
          const sum = new Float64Array(bins);
          for (let d = -EVEN; d <= EVEN; d++) {
            const look = run[Math.min(run.length - 1, Math.max(0, k + d))];
            for (let b = 0; b < bins; b++) sum[b] += powerOf(look, c, b);
          }
          return sum.map(
            (_, b) =>
              (sum[Math.max(0, b - 1)] + sum[b] + sum[Math.min(bins - 1, b + 1)]) / 3 / (2 * EVEN + 1),
          );
        }),
      );
    }
  }
  const { low, ofMean, high } = guessed ? GAPS : PAUSES;
  const levels = Array.from({ length: channels }, (_, c) =>
    Float32Array.from({ length: bins }, (_, b) => {
      const list = Float64Array.from(evened, (one) => one[c][b]);
      return quantile(list, low) / ofMean;
    }),
  );
  return { at, levels, holds: steadiness(evened, levels, high, rate / size), tones };
}

/** The least of a print's quiet (seconds) that one half of it can do with. */
const LEAST_HALF = 0.25;
/** How much steadier (`steadyOf`) than the whole both halves are of a noise that has changed, and how steady at the least. */
const STEADIER = 0.25;
const EACH_HALF = 0.6;

/** How steady a noise is as an ear hears it, which hears as much in an octave low down as in one high up. */
export function steadyOf({ holds }: NoisePlace): number {
  let sum = 0;
  let all = 0;
  for (let b = 2; b < holds.length; b++) {
    sum += holds[b] / b;
    all += 1 / b;
  }
  return sum / all;
}

/**
 * The print that is taken from the stretches `quiet` of a file, one of the places of `quietOf`, whose
 * sound is `sound`, one array for each channel of each. It is two of them where the noise changes from
 * one of these pauses to another, a fan that is switched on, and none where there is no sound.
 */
export function noisesIn(
  quiet: Quiet,
  sound: readonly (readonly Float32Array[])[],
  rate: number,
  guessed = false,
): NoisePlace[] {
  const from = (lo: number, hi: number): NoisePlace | null =>
    noiseIn(sound.slice(lo, hi), rate, (quiet[lo][0] + quiet[hi - 1][1]) / 2, guessed);
  const n = quiet.length;
  const whole = from(0, n);
  if (!whole) return [];
  let least = Math.max(EACH_HALF, steadyOf(whole) + STEADIER);
  if (guessed || least > 1) return [whole];
  const lasts = (lo: number, hi: number): number =>
    quiet.slice(lo, hi).reduce((sum, [a, b]) => sum + b - a, 0);
  let best: NoisePlace[] = [whole];
  for (let i = 1; i < n; i++) {
    if (Math.min(lasts(0, i), lasts(i, n)) < LEAST_HALF) continue;
    const before = from(0, i);
    const after = from(i, n);
    if (!before || !after) continue;
    const steady = Math.min(steadyOf(before), steadyOf(after));
    if (steady <= least) continue;
    least = steady;
    best = [before, after];
  }
  return best;
}

/** How steady the noise is around each bin, by how much louder it is in its louder moments than in its quieter ones. */
function steadiness(
  evened: readonly Float64Array[][],
  levels: readonly Float32Array[],
  high: number,
  wide: number,
): Float32Array {
  const bins = levels[0].length;
  const over = evened.map((one) => {
    const sums = new Float64Array(bins + 1);
    for (let b = 0; b < bins; b++) {
      let sum = 0;
      for (let c = 0; c < one.length; c++) sum += one[c][b] / (levels[c][b] + 1e-30);
      sums[b + 1] = sums[b] + sum;
    }
    return sums;
  });
  return Float32Array.from({ length: bins }, (_, b) => {
    const from = Math.max(1, b - widthAt(b, wide));
    const to = Math.min(bins - 1, b + widthAt(b, wide));
    const list = Float64Array.from(over, (sums) => (sums[to] - sums[from]) / (to - from) / levels.length);
    return 1 - rise(10 * Math.log10(quantile(list, high) + 1e-30), STEADY, UNSTEADY);
  });
}
