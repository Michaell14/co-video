/**
 * Finding one recording in another: two devices have heard the same event, and what they heard says
 * which second of the one is which second of the other. Everything here is arithmetic on what has been
 * read of the files; who reads them, and when, is in `ears.ts`.
 *
 * It goes in two steps, since neither would do alone.
 *
 * - The first goes over all of both files and looks at how sounds begin in fifteen bands of pitch, 64
 *   times a second (`PrintMeter`). That stays the same through another microphone, another level, the echo
 *   of a room and a good deal of noise. The shorter file is cut into pieces, each is looked for in all of
 *   the longer one, and what counts is where many pieces agree (`placesOf`). It is right to a fiftieth of
 *   a second, and a song that repeats itself bar by bar gives several places.
 * - The second takes a few seconds of the sound itself at such a place and lays the waves over one another
 *   (`laidOver`). That is right to a thousandth of a second, and waves do not agree by chance.
 *
 * Two clocks never run alike: one recorder is 10 to 100 millionths faster than the other, a tenth of a
 * second or more in an hour. So the second step is taken all along the two (`matchOf`), and gives a line.
 *
 * What it says is meant to be right or not to be said: strangers, a jingle that comes twice and one song at
 * two occasions are told apart from two recordings of one event (`Doubt`).
 */
import type { ClockRun } from '@tandem/core';
import { Fourier } from './fourier';
import { Resampler } from './resample';

// ────────────────────────────────────────────────────────────── the print ──

/** Looks at a sound in a second. */
export const LOOKS = 64;
/** The bands of pitch in a look, a third of an octave each, and where the lowest begins (hertz). */
export const BANDS = 15;
const LOWEST = 200;
/** Seconds of sound in one look, roughly: a power of two in samples. */
const LOOK = 0.043;
/** Of a level in dB, how many steps there are in one, and which level is the first of 255. */
const STEPS = 2;
const FAINTEST = -120;

/** How loud each band of a sound is in each look: what a file is found by. 3.5 MB for an hour. */
export interface SoundPrint {
  /** One byte for each band of each look: `STEPS` to a dB, 0 for nothing at all. */
  levels: Uint8Array<ArrayBuffer>;
  /** Of the sound it was taken from. */
  seconds: number;
}

/** Takes the print of a sound that is given piece by piece, one channel at `rate`. */
export class PrintMeter {
  private readonly size: number;
  private readonly fourier: Fourier;
  private readonly window: Float64Array;
  private readonly held: Float64Array;
  private readonly seen: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  /** Of each band, the first bin and the one after the last. */
  private readonly bands: [number, number][];
  private levels = new Uint8Array(LOOKS * BANDS * 60);
  private looks = 0;
  /** Samples that have come. */
  private count = 0;

  constructor(readonly rate: number) {
    const size = (this.size = 2 ** Math.max(8, Math.round(Math.log2(LOOK * rate))));
    this.fourier = new Fourier(size);
    this.window = Float64Array.from({ length: size }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / size) ** 2);
    this.held = new Float64Array(size);
    this.seen = new Float64Array(size);
    this.re = new Float64Array(this.fourier.bins);
    this.im = new Float64Array(this.fourier.bins);
    const bin = (band: number): number => Math.round((LOWEST * 2 ** (band / 3) * size) / rate);
    this.bands = Array.from({ length: BANDS }, (_, b) => {
      const from = Math.max(1, bin(b));
      return [from, Math.max(from + 1, bin(b + 1))];
    });
  }

  push(samples: Float32Array): void {
    const { size, held } = this;
    let i = 0;
    while (i < samples.length) {
      // The middle of a look lies in the middle of its 64th of a second.
      const needs = Math.round(((this.looks + 0.5) / LOOKS) * this.rate) + size / 2;
      const to = Math.min(samples.length, i + needs - this.count);
      for (; i < to; i++) {
        const x = samples[i];
        // A sample that is no number would make every band of the look none.
        held[this.count++ % size] = x - x === 0 ? x : 0;
      }
      if (this.count === needs) this.look();
    }
  }

  private look(): void {
    const { size, held, seen, window, re, im, count } = this;
    // Before the sound begins there is silence, which is what `held` starts with.
    for (let k = 0; k < size; k++) seen[k] = held[(count + k) % size] * window[k];
    this.fourier.forward(seen, re, im);
    if ((this.looks + 1) * BANDS > this.levels.length) {
      const longer = new Uint8Array(this.levels.length * 2);
      longer.set(this.levels);
      this.levels = longer;
    }
    const at = this.looks++ * BANDS;
    this.bands.forEach(([from, to], b) => {
      // A device that records at a low rate has nothing in the upper bands.
      if (to > this.fourier.bins) return;
      let sum = 0;
      for (let k = from; k < to; k++) sum += re[k] * re[k] + im[k] * im[k];
      const level = 10 * Math.log10(sum / (to - from) / size + 1e-20);
      this.levels[at + b] = Math.max(0, Math.min(255, Math.round((level - FAINTEST) * STEPS)));
    });
  }

  /** What there is to be known, once the sound is at its end. */
  print(): SoundPrint {
    const seconds = this.count / this.rate;
    const looks = Math.ceil(seconds * LOOKS - 0.5);
    while (this.looks < looks) this.push(new Float32Array(this.size));
    return { levels: this.levels.slice(0, looks * BANDS), seconds };
  }
}

// ───────────────────────────────────────────────────────── how sounds begin ──

/** Looks in which the level a band usually has is measured, and its softer moments. */
const USUAL = 256;
const FLOORS = 512;
/** What is louder than the quiet moments of a band by less than this (dB) is not listened to: every device has a noise of its own. */
const OVER = 8;
/** A sound begins where a band is louder than it was in this many looks before. */
const BEFORE = 4;
/** How much of what all bands do at once is left out: a drum is the same in every bar, the tune is not. */
const TOGETHER = 0.7;

/** The mean of `x` over `reach` looks on either side of each. */
function around(x: Float64Array, reach: number): Float64Array {
  const n = x.length;
  const out = new Float64Array(n);
  let sum = 0;
  let count = 0;
  for (let i = -reach; i < n; i++) {
    if (i + reach < n) {
      sum += x[i + reach];
      count++;
    }
    if (i - reach - 1 >= 0) {
      sum -= x[i - reach - 1];
      count--;
    }
    if (i >= 0) out[i] = sum / count;
  }
  return out;
}

/** How much louder each band of each look is than just before, on a scale on which the usual is 1: band after band. */
export function beginnings({ levels }: SoundPrint): Float32Array[] {
  const n = levels.length / BANDS;
  const out = Array.from({ length: BANDS }, () => new Float32Array(n));
  const level = new Float64Array(n);
  const rise = new Float64Array(n);
  for (let b = 0; b < BANDS; b++) {
    const floors: number[] = [];
    for (let from = 0; from < n; from += FLOORS) {
      const near: number[] = [];
      for (let i = Math.max(0, from - FLOORS); i < Math.min(n, from + 2 * FLOORS); i += 3)
        near.push(levels[i * BANDS + b]);
      near.sort((x, y) => x - y);
      floors.push(near[Math.floor(near.length / 5)] / STEPS + OVER);
    }
    for (let i = 0; i < n; i++) {
      const u = Math.max(0, Math.min(floors.length - 1, i / FLOORS - 0.5));
      const j = Math.floor(u);
      const floor = floors[j] + (u - j) * ((floors[j + 1] ?? floors[j]) - floors[j]);
      level[i] = 10 * Math.log10(10 ** (levels[i * BANDS + b] / STEPS / 10) + 10 ** (floor / 10));
    }
    let before = 0;
    for (let i = 0; i < n; i++) {
      rise[i] = i < BEFORE ? 0 : Math.max(0, level[i] - before / BEFORE);
      before += level[i] - (i < BEFORE ? 0 : level[i - BEFORE]);
    }
    const mean = around(rise, USUAL);
    const square = around(
      rise.map((x) => x * x),
      USUAL,
    );
    // In a band in which nothing happens the least flicker is not to count as much as a word does.
    for (let i = 0; i < n; i++)
      out[b][i] = (rise[i] - mean[i]) / Math.sqrt(Math.max(0, square[i] - mean[i] ** 2) + 1);
  }
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (const band of out) sum += band[i];
    for (const band of out) band[i] -= (TOGETHER * sum) / BANDS;
  }
  return out;
}

// ─────────────────────────────────────────────────────────── where it may lie ──

/** Seconds that two recordings have to have in common at the least to be told from chance. */
export const LEAST_COMMON = 4;
/** Looks in a piece, at the most and at the least, and how many pieces are looked for. */
const LONGEST_PIECE = 16 * LOOKS;
const SHORTEST_PIECE = 4 * LOOKS;
const MOST_PIECES = 72;
/** Places of a piece by which the drift of the clocks is found, and how far (looks) each has to be from the others. */
const PEAKS = 6;
const APART = 6;
/** By how much a place has to stand out of all the places of a piece, in the measure of their spread, to count. */
const STANDS_OUT = 4;
/** Looks by which a piece may be off the line on which the pieces of one recording lie. */
const OFF_LINE = 2;
/** How much faster one clock can run than another: twice what sound does that was slowed down for television. */
const FASTEST = 2e-3;
/** Seconds that pieces have to lie apart for them to say something about a clock. */
const TELLS = 60;
/** Places that are handed on for the waves to be laid over one another, and the looks by which two of them differ. */
const PLACES = 5;
const ELSEWHERE = 6;

/** A place at which `b` may lie in `a`: its second `t` is the second `at + rate * t` of `a`. */
export interface Place {
  at: number;
  rate: number;
  /** How well the pieces agree on it, on a scale of its own. */
  score: number;
  /** Seconds of `b` at which pieces agree, in order, and which of the pieces these are. */
  heard: number[];
  which: number[];
  /** The same for all pieces that would lie in `a`, whether they agree or not. */
  asked: number[];
  /**
   * How clearly the pieces prefer the likeliest place to this one, in the measure of how much they differ
   * in that. Below 3 it is as good as a toss of the coin, and for the likeliest itself it is 0.
   */
  behind: number;
}

/** One of the places at which a piece stands out most. */
interface Peak {
  /** The look of the longer sound at which the look 0 of the shorter one would lie. */
  lies: number;
  height: number;
}

interface Piece {
  /** Its first look, and the one in the middle of it. */
  at: number;
  middle: number;
  /**
   * By how much it stands out at each place in the longer sound, in eighths, or at one of `OFF_LINE`
   * beside it. The first is where half of it lies before the beginning.
   */
  heights: Uint8Array;
  peaks: Peak[];
}

/** What a height in `Piece.heights` adds to the score of a place. */
const counts = (height: number): number => (height < 8 * STANDS_OUT ? 0 : height / 8 - STANDS_OUT + 1);

/** Every piece of `short`, with how well it fits everywhere in `long`. */
function piecesIn(long: Float32Array[], short: Float32Array[]): Piece[] {
  const [n, m] = [long[0].length, short[0].length];
  const length = Math.min(LONGEST_PIECE, Math.max(SHORTEST_PIECE, Math.floor(m / 6)));
  if (m < length) return [];
  // Half of each lies over the next, unless they are many anyway.
  const count = Math.max(1, Math.min(MOST_PIECES, Math.floor((2 * m) / length) - 1));
  const size = Math.max(8192, 4 * length);
  const step = size - length;
  const fourier = new Fourier(size);
  const { bins } = fourier;
  const part = new Float64Array(size);
  const [re, im] = [new Float64Array(bins), new Float64Array(bins)];
  // A piece may hang over an end of the longer sound by half.
  const lead = length >> 1;
  const places = n + 1;
  /** Of each stretch of the longer sound the bins of all bands. */
  const stretches: { re: Float32Array[]; im: Float32Array[] }[] = [];
  /** How much there is in the longer sound from its beginning to each look. */
  const energy = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (const band of long) sum += band[i] * band[i];
    energy[i + 1] = energy[i] + sum;
  }
  for (let from = -lead; from < n - lead; from += step) {
    const stretch: (typeof stretches)[number] = { re: [], im: [] };
    for (const band of long) {
      part.fill(0);
      const a = Math.max(0, from);
      part.set(band.subarray(a, Math.min(n, from + size)), a - from);
      fourier.forward(part, re, im);
      stretch.re.push(Float32Array.from(re));
      stretch.im.push(Float32Array.from(im));
    }
    stretches.push(stretch);
  }
  const pieces: Piece[] = [];
  const both = [new Float64Array(bins), new Float64Array(bins)];
  const alike = new Float32Array(places);
  for (let k = 0; k < count; k++) {
    const at = count === 1 ? (m - length) >> 1 : Math.round((k * (m - length)) / (count - 1));
    const own: { re: Float64Array; im: Float64Array }[] = [];
    let mine = 0;
    for (const band of short) {
      part.fill(0);
      const piece = band.subarray(at, at + length);
      for (const x of piece) mine += x * x;
      part.set(piece);
      const [r, i] = [new Float64Array(bins), new Float64Array(bins)];
      fourier.forward(part, r, i);
      own.push({ re: r, im: i });
    }
    // Next to nothing happens in it, so it is alike to every other place where nothing does.
    if (mine < 0.1 * length * BANDS) continue;
    alike.fill(0);
    stretches.forEach((stretch, s) => {
      const [sr, si] = both;
      sr.fill(0);
      si.fill(0);
      for (let b = 0; b < BANDS; b++) {
        const [ar, ai] = [stretch.re[b], stretch.im[b]];
        const { re: br, im: bi } = own[b];
        for (let i = 0; i < bins; i++) {
          sr[i] += ar[i] * br[i] + ai[i] * bi[i];
          si[i] += ai[i] * br[i] - ar[i] * bi[i];
        }
      }
      fourier.inverse(sr, si, part);
      const from = s * step;
      for (let i = 0; i < step && from + i < places; i++) {
        const [first, end] = [from + i - lead, from + i - lead + length];
        const there = energy[Math.min(n, Math.max(0, end))] - energy[Math.min(n, Math.max(0, first))];
        alike[from + i] = part[i] / Math.sqrt(mine * Math.max(there, 0.25 * length * BANDS));
      }
    });
    let square = 0;
    for (const x of alike) square += x * x;
    // Where there are few places to compare with, what stands out is told by what would be usual.
    const spread = Math.max(Math.sqrt(square / places), 0.7 / Math.sqrt(length * 5));
    const heights = new Uint8Array(places);
    const peaks: Peak[] = [];
    for (let i = 0; i < places; i++) {
      let most = 0;
      for (let j = Math.max(0, i - OFF_LINE); j <= Math.min(places - 1, i + OFF_LINE); j++)
        most = Math.max(most, alike[j]);
      heights[i] = Math.min(255, Math.round((8 * most) / spread));
      const height = alike[i] / spread;
      if (height < STANDS_OUT || alike[i] < most) continue;
      const peak = { lies: i - lead - at, height };
      const near = peaks.findIndex((other) => Math.abs(other.lies - peak.lies) < APART);
      if (near < 0) peaks.push(peak);
      else if (peaks[near].height < height) peaks[near] = peak;
      if (peaks.length > 4 * PEAKS) {
        peaks.sort((x, y) => y.height - x.height);
        peaks.length = PEAKS;
      }
    }
    peaks.sort((x, y) => y.height - x.height);
    pieces.push({ at, middle: at + length / 2, heights, peaks: peaks.slice(0, PEAKS) });
  }
  return pieces;
}

/** How much faster the clock of the longer sound runs than that of the shorter: what the most pieces say who agree. */
function driftOf(pieces: readonly Piece[]): number {
  let best: { score: number; on: { x: number; y: number; w: number }[] } = { score: 0, on: [] };
  const attempt = (lies: number, drift: number): void => {
    let score = 0;
    const on: typeof best.on = [];
    for (const { middle, peaks } of pieces) {
      let nearest: Peak | null = null;
      for (const peak of peaks)
        if (Math.abs(peak.lies - lies - drift * middle) <= OFF_LINE + 0.5)
          if (!nearest || peak.height > nearest.height) nearest = peak;
      if (!nearest) continue;
      score += nearest.height - STANDS_OUT + 1;
      on.push({ x: middle, y: nearest.lies, w: nearest.height });
    }
    if (score > best.score) best = { score, on };
  };
  pieces.forEach((one, i) => {
    for (const peak of one.peaks) {
      attempt(peak.lies, 0);
      for (const other of pieces.slice(i + 1)) {
        if (other.middle - one.middle < TELLS * LOOKS) continue;
        for (const later of other.peaks) {
          const drift = (later.lies - peak.lies) / (other.middle - one.middle);
          if (drift !== 0 && Math.abs(drift) <= FASTEST) attempt(peak.lies - drift * one.middle, drift);
        }
      }
    }
  });
  const slope = slopeOf(best.on, TELLS * LOOKS);
  // A look or two over all of it can as well be the pieces: how fast the clocks run is seen in the waves.
  const lasts = pieces[pieces.length - 1].middle - pieces[0].middle;
  return Math.abs(slope) * lasts > OFF_LINE ? slope : 0;
}

/** How `y` goes with `x`, by points that each weigh `w`; 0 where they lie less than `least` apart. */
function slopeOf(points: readonly { x: number; y: number; w: number }[], least: number): number {
  const xs = points.map(({ x }) => x);
  if (!(Math.max(...xs) - Math.min(...xs) >= least)) return 0;
  const all = points.reduce((sum, { w }) => sum + w, 0);
  const x0 = points.reduce((sum, { x, w }) => sum + w * x, 0) / all;
  const y0 = points.reduce((sum, { y, w }) => sum + w * y, 0) / all;
  const both = points.reduce((sum, { x, y, w }) => sum + w * (x - x0) * (y - y0), 0);
  return both / points.reduce((sum, { x, w }) => sum + w * (x - x0) ** 2, 0);
}

/** The places at which `b` may lie in `a`, the likeliest first; none where nothing agrees. */
export function placesOf(a: SoundPrint, b: SoundPrint): Place[] {
  if (Math.min(a.seconds, b.seconds) < LEAST_COMMON) return [];
  const turned = b.levels.length > a.levels.length;
  const [long, short] = (turned ? [b, a] : [a, b]).map(beginnings);
  const pieces = piecesIn(long, short);
  if (!pieces.length) return [];
  const drift = driftOf(pieces);
  const [n, m] = [long[0].length, short[0].length];
  /** Where in `heights` a piece is when the shorter sound lies at the look `lies`. */
  const lead = pieces[0].middle - pieces[0].at;
  const from = pieces.map(({ at, middle }) => Math.round(at + lead + drift * middle));
  // The clocks drift apart as they do wherever the one lies in the other, so every place is tried with
  // the same drift, and what all pieces say for it is added up.
  const scores = new Float32Array(n + m + 1);
  pieces.forEach(({ heights }, k) => {
    for (let i = 0; i < heights.length; i++) {
      const s = i - from[k] + m;
      if (s >= 0 && s < scores.length) scores[s] += counts(heights[i]);
    }
  });
  const found: { lies: number; score: number }[] = [];
  while (found.length < PLACES) {
    let best = -1;
    for (let s = 0; s < scores.length; s++)
      if (scores[s] > 0 && (best < 0 || scores[s] > scores[best])) best = s;
    if (best < 0) break;
    // Several looks beside one another can be as good: the middle one of them.
    let end = best;
    while (end + 1 < scores.length && scores[end + 1] === scores[best]) end++;
    const at = (best + end) >> 1;
    found.push({ lies: at - m, score: scores[at] });
    scores.fill(0, Math.max(0, best - ELSEWHERE), end + ELSEWHERE + 1);
  }
  const fits = (lies: number): number[] =>
    pieces.map(({ heights }, k) => counts(heights[lies + from[k]] ?? 0));
  const best = found.length ? fits(found[0].lies) : [];
  return found.map(({ lies, score }): Place => {
    const at = lies / LOOKS;
    const rate = 1 + drift;
    const fit = fits(lies);
    const which = [...pieces.keys()].filter((k) => fit[k] > 0);
    const on = which.map((k) => pieces[k]);
    const less = best.map((height, k) => height - fit[k]);
    const behind = (best.reduce((sum, x) => sum + x, 0) - score) / Math.max(1e-6, Math.hypot(...less));
    const inside = pieces.filter(({ middle }) => lies + rate * middle >= 0 && lies + rate * middle <= n);
    // Found in the longer one: `long = at + rate * short`. Asked the other way round it is the inverse.
    const second = ({ middle }: Piece): number => (turned ? at + (rate * middle) / LOOKS : middle / LOOKS);
    const [heard, asked] = [on.map(second), inside.map(second)];
    return turned
      ? { at: -at / rate, rate: 1 / rate, score, heard, which, asked, behind }
      : { at, rate, score, heard, which, asked, behind };
  });
}

// ───────────────────────────────────────────────────── one wave over another ──

/** Samples a second at which waves are laid over one another, and the pitches that count (hertz). */
const WAVES = 16000;
const FROM_HZ = 150;
const TO_HZ = 7000;
/**
 * How evenly pitches count: with 1 each as much as any other, which is right for a voice in a room. A few
 * notes over a noise have most of what there is in a few pitches, and are heard better with less. So both
 * are asked.
 */
const EVENLY = [1, 0.6];

/** Some sound of a file, one channel. */
export interface Sample {
  samples: Float32Array<ArrayBuffer>;
  rate: number;
}

/**
 * How well one sound lies on another, from `reach` seconds before where it was looked for to as much
 * after, `WAVES` to the second, in the measure of how much that differs from place to place.
 */
export type Laid = Float32Array<ArrayBuffer>;

/** `sample` at `WAVES` samples a second, or as many as a clock takes for them that runs at `clock` times the speed. */
function brought({ samples, rate }: Sample, clock: number): Float32Array {
  const step = (rate * clock) / WAVES;
  const out = new Float32Array(Math.floor(samples.length / step));
  const resampler = new Resampler(1, 0, step, 0, out.length);
  for (const got of [resampler.push([samples]), resampler.finish()])
    if (got) out.set(got.data[0].subarray(0, out.length - got.first), got.first);
  return out;
}

/**
 * Lay `b` over `a`, which begins `reach` seconds earlier and ends as much later, and see where the waves
 * agree. Every pitch counts alike, however loud it is, so that the echo of a room does not decide it.
 * `rate` is how many seconds of `a` go by in one of `b`.
 */
export function laidOver(a: Sample, b: Sample, reach: number, rate = 1): Laid {
  const x = brought(a, rate);
  const y = brought(b, 1);
  // `b` lies within `a` wherever it is looked for, so nothing comes round from the end.
  const size = 2 ** Math.ceil(Math.log2(Math.max(x.length, y.length)));
  const fourier = new Fourier(size);
  const bins = (): Float64Array => new Float64Array(fourier.bins);
  const part = new Float64Array(size);
  const [ar, ai, br, bi, cr, ci] = [bins(), bins(), bins(), bins(), bins(), bins()];
  part.set(x);
  fourier.forward(part, ar, ai);
  part.fill(0);
  part.set(y);
  fourier.forward(part, br, bi);
  const from = Math.ceil((FROM_HZ * size) / WAVES);
  const to = Math.floor((Math.min(TO_HZ, 0.42 * a.rate, 0.42 * b.rate) * size) / WAVES);
  const alike = new Float32Array(Math.min(size, Math.round((2 * reach * WAVES) / rate) + 1));
  for (const evenly of EVENLY) {
    for (let k = 0; k < fourier.bins; k++) {
      const re = ar[k] * br[k] + ai[k] * bi[k];
      const im = ai[k] * br[k] - ar[k] * bi[k];
      const by = k < from || k > to ? 0 : (Math.hypot(re, im) + 1e-30) ** -evenly;
      [cr[k], ci[k]] = [re * by, im * by];
    }
    fourier.inverse(cr, ci, part);
    let square = 0;
    for (let i = 0; i < alike.length; i++) square += part[i] * part[i];
    if (!(square > 0)) continue;
    const by = 1 / Math.sqrt(square / alike.length) / EVENLY.length;
    // A microphone can have its wave the other way up.
    for (let i = 0; i < alike.length; i++) alike[i] += Math.abs(part[i]) * by;
  }
  return alike;
}

// ──────────────────────────────────────────────────────────────── the match ──

/** A file that has been listened to, and can be read again in places. */
export interface Ear {
  print: SoundPrint;
  /** Its sound from one second to another, just as long as that, with silence where it has none. Null when it cannot be read. */
  read(from: number, to: number): Promise<Sample | null>;
}

/** Who does the arithmetic: a worker, or whoever asks. */
export interface AlignWorks {
  places(a: SoundPrint, b: SoundPrint): Promise<Place[]>;
  laid(a: Sample, b: Sample, reach: number, rate: number): Promise<Laid>;
}

/** The arithmetic done at once, where it is asked for. */
export const HERE: AlignWorks = {
  places: async (a, b) => placesOf(a, b),
  laid: async (a, b, reach, rate) => laidOver(a, b, reach, rate),
};

/**
 * Why it is not sure that two recordings belong together the way it says.
 * - `strange`: they have nothing in common.
 * - `short`: one of them is too short to be told from chance.
 * - `twice`: the one fits into the other in more than one place, as a jingle does that comes twice.
 * - `partly`: most of what should be the same is not. That can be the same song on two occasions.
 */
export type Doubt = 'strange' | 'short' | 'twice' | 'partly';

/** Seconds of `b` over which the two clocks run alike: its second `t` is the second `at + rate * t` of `a`. */
export type Run = ClockRun;

/** Where one recording lies in another. */
export interface Match {
  /** In the order of `b`. One, or more where a part of `b` or of `a` is missing in the middle; none for strangers. */
  runs: Run[];
  /** Null when it is sure. With `twice` and `partly` the runs say what is likeliest. */
  doubt: Doubt | null;
  /** Seconds by which the two are apart somewhere all the same: no clock that runs evenly explains them. */
  uneven: number;
  /** Their waves have nothing in common, only what goes on in them: right to a frame or so, no better. */
  rough: boolean;
}

/** Seconds of sound that are laid over one another in one place, and how far around it is looked. */
const LAID = 6;
const REACH = 0.12;
/** Places along the two recordings in which that is done. */
const FOLLOWED = 16;
/** How far the best place of all that was laid over one another has to stand out for it to be no chance. */
const SURE = 6.5;
/** The same for a single one of them that says something else. */
const SURE_ALONE = 9;
/** Seconds within which places agree, and what is no clock any more. */
const AGREE = 0.004;
const EVEN = 0.012;
/** `Place.score` that chance does not reach: strangers have up to 4, and songs of one beat 12. */
const NO_CHANCE = 7;
/** The same where the waves say nothing, as in long notes in a room full of echo. */
const BEYOND_DOUBT = 40;
/** The share of the likeliest place's score, and how clearly behind it, from which another is as likely. */
const AS_LIKELY = 0.45;
const AS_GOOD = 0.9;
const CLEAR = 3;
/** The share of the pieces that has to agree. */
const MOST = 0.6;
/** Seconds between two places that say something about a clock, once their waves lie on one another. */
const FAR_APART = 10;

/** What was laid over one another in one place, with the second of `b` in the middle of it. */
interface Trial {
  t: number;
  alike: Laid;
}

/** A line through trials: `by + slope * t` seconds later than looked for, and how far it stands out. */
interface Through {
  by: number;
  slope: number;
  sure: number;
}

const spread = (list: readonly number[], most: number): number[] =>
  list.length <= most
    ? [...list]
    : Array.from({ length: most }, (_, i) => list[Math.round((i * (list.length - 1)) / (most - 1))]);

/** Samples of `Laid` that are taken together where trials are added up: a little less than a millisecond. */
const ADDED = 12;

/**
 * The line on which all trials together agree most. One alone can be too full of echo and noise to say
 * anything; what they have in common still stands out when they are added up, for every clock there can be.
 */
function throughAll(trials: readonly Trial[]): Through {
  const [first, last] = [trials[0].t, trials[trials.length - 1].t];
  const places = Math.min(...trials.map(({ alike }) => Math.floor(alike.length / ADDED)));
  const coarse = trials.map(({ alike }) =>
    Float32Array.from({ length: places }, (_, i) => {
      let most = 0;
      for (let k = i * ADDED; k < (i + 1) * ADDED; k++) most = Math.max(most, alike[k]);
      return most;
    }),
  );
  // What the prints said of the clocks may be wrong by a look or two at each end.
  const turns = last - first >= FAR_APART ? places >> 1 : 0;
  let best = { at: 0, turn: 0, sum: 0, sure: 0 };
  for (let turn = -turns; turn <= turns; turn++) {
    const steps = trials.map(({ t }) =>
      turns ? Math.round(turn * ((t - first) / (last - first) - 0.5)) : 0,
    );
    let [top, at, all, square] = [0, 0, 0, 0];
    for (let i = 0; i < places; i++) {
      let sum = 0;
      for (let k = 0; k < trials.length; k++) sum += coarse[k][i + steps[k]] ?? 1;
      all += sum;
      square += sum * sum;
      if (sum > top) [top, at] = [sum, i];
    }
    const mean = all / places;
    const sure = (top - mean) / Math.sqrt(square / places - mean * mean + 1e-9);
    if (top > best.sum) best = { at, turn, sum: top, sure };
  }
  const slope = turns ? (best.turn * ADDED) / WAVES / (last - first) : 0;
  const reach = trials[0].alike.length / 2;
  const by = ((best.at + 0.5) * ADDED - reach) / WAVES - (slope * (first + last)) / 2;
  return { by, slope, sure: best.sure };
}

/** Where in `alike` the waves agree most from one second to another, between two samples, and how much. */
function highest(alike: Laid, from: number, to: number): { by: number; height: number } {
  const zero = (alike.length - 1) / 2;
  const [first, end] = [from, to].map((s) =>
    Math.max(0, Math.min(alike.length - 1, Math.round(zero + s * WAVES))),
  );
  let best = first;
  for (let i = first; i <= end; i++) if (alike[i] > alike[best]) best = i;
  const [left, top, right] = [alike[best - 1] ?? 0, alike[best], alike[best + 1] ?? 0];
  const bend = left - 2 * top + right;
  const between = bend < 0 ? Math.max(-0.5, Math.min(0.5, (left - right) / 2 / bend)) : 0;
  return { by: (best + between - zero) / WAVES, height: top };
}

/** The same line, by where each of the trials that lie near it says that it is. */
function throughEach(trials: readonly Trial[], line: Through): Through {
  const found = trials
    .map(({ t, alike }) => {
      const wanted = line.by + line.slope * t;
      return { x: t, ...highest(alike, wanted - AGREE, wanted + AGREE) };
    })
    .map(({ x, by, height }) => ({ x, y: by, w: height ** 2 }));
  const slope = slopeOf(found, FAR_APART);
  // The middle one of all, by their weight: a trial that heard an echo first does not move it.
  const rest = found.map(({ x, y, w }) => ({ by: y - slope * x, w })).sort((p, q) => p.by - q.by);
  let half = rest.reduce((sum, { w }) => sum + w, 0) / 2;
  const middle = rest.find(({ w }) => (half -= w) <= 0) ?? rest[0];
  return { by: middle.by, slope, sure: line.sure };
}

/** Where `b` lies in `a`, by their prints and by their sound. Aborting `signal` ends it with its reason. */
export async function matchOf(
  a: Ear,
  b: Ear,
  works: AlignWorks = HERE,
  signal?: AbortSignal,
  onProgress?: (part: number) => void,
): Promise<Match> {
  const no = (doubt: Doubt): Match => ({ runs: [], doubt, uneven: 0, rough: false });
  if (Math.min(a.print.seconds, b.print.seconds) < LEAST_COMMON) return no('short');
  const places = await works.places(a.print, b.print);
  signal?.throwIfAborted();
  let done = 0;
  const lay = async (place: { at: number; rate: number }, times: readonly number[]): Promise<Trial[]> => {
    const out: Trial[] = [];
    for (const time of times) {
      const from = Math.max(0, Math.min(b.print.seconds - LAID, time - LAID / 2));
      const there = place.at + place.rate * from;
      const [x, y] = await Promise.all([
        a.read(there - REACH, there + place.rate * LAID + REACH),
        b.read(from, from + LAID),
      ]);
      signal?.throwIfAborted();
      if (x && y) out.push({ t: from + LAID / 2, alike: await works.laid(x, y, REACH, place.rate) });
      signal?.throwIfAborted();
      onProgress?.(Math.min(0.99, ++done / FOLLOWED));
    }
    return out;
  };

  const [best] = places;
  if (!best || best.score < NO_CHANCE) return no('strange');
  /** The stretch of `b` on which the waves lie on one another at `place`; null when they do not. */
  const follow = async (place: Place): Promise<{ run: Run; uneven: number; waves: boolean } | null> => {
    const { heard } = place;
    const trials = await lay(place, spread(heard, FOLLOWED));
    const through = trials.length ? throughAll(trials) : null;
    const waves = !!through && through.sure >= SURE;
    if (!waves && (place.score < BEYOND_DOUBT || heard.length < 3)) return null;
    const line = waves ? throughEach(trials, through) : { by: 0, slope: 0 };
    let uneven = 0;
    for (const { t, alike } of waves ? trials : []) {
      const { by, height } = highest(alike, -REACH, REACH);
      if (height >= SURE_ALONE) uneven = Math.max(uneven, Math.abs(by - line.by - line.slope * t));
    }
    const run = {
      from: heard[0],
      to: heard[heard.length - 1],
      at: place.at + line.by,
      rate: place.rate + line.slope,
    };
    return { run, uneven, waves };
  };
  const first = await follow(best);
  if (!first) return no('strange');
  const others = places.slice(1);
  const twice = others.some(
    ({ score, behind, which }) =>
      which.filter((k) => best.which.includes(k)).length > which.length / 2 &&
      (score >= AS_GOOD * best.score || (score >= AS_LIKELY * best.score && behind < CLEAR)),
  );
  if (!first.waves && twice) return no('strange');
  // Where one of the two was stopped for a while, what follows lies elsewhere, and the pieces of it agree
  // on that place and not on the first.
  const runs = [first.run];
  const heard = [...best.heard];
  const agreed = new Set(best.which);
  let { uneven } = first;
  for (const other of others) {
    if (twice || !first.waves || other.score < 2 * NO_CHANCE) continue;
    // The piece in which it was stopped can agree on both.
    const mine = other.heard.filter((_, i) => !agreed.has(other.which[i]));
    if (!mine.length || runs.some((run) => mine[0] <= run.to && mine[mine.length - 1] >= run.from)) continue;
    const next = await follow({ ...other, heard: mine });
    if (!next?.waves) continue;
    runs.push(next.run);
    heard.push(...mine);
    for (const k of other.which) agreed.add(k);
    uneven = Math.max(uneven, next.uneven);
  }
  // A step too small to be a place of its own is heard in what the pieces do not agree on.
  const silent = first.waves ? best.asked.filter((t) => !heard.includes(t)) : [];
  for (const { t, alike } of await lay(first.run, spread(silent, FOLLOWED / 2))) {
    const { by, height } = highest(alike, -REACH, REACH);
    if (height < SURE_ALONE) continue;
    uneven = Math.max(uneven, Math.abs(by));
    heard.push(t);
  }
  runs.sort((x, y) => x.from - y.from);
  const partly = heard.length < MOST * best.asked.length;
  return {
    runs,
    doubt: twice ? 'twice' : partly ? 'partly' : null,
    uneven: uneven > EVEN ? uneven : 0,
    rough: !first.waves,
  };
}
