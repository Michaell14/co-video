/**
 * The last stage of the sound: a limiter that keeps the mix under a ceiling, and the measuring of
 * what leaves it.
 *
 * It is one class for the preview, where it runs in an audio worklet, and for an export, which
 * passes its rendered sound through it, so that both are limited alike to the last bit. The
 * worklet's file is loaded into the browser's audio thread by itself: this file imports nothing
 * but the loudness measure, and nothing here looks at a clock, a random number or the page.
 *
 * What is limited is the wave between the samples ("true peak"), which is what a loudspeaker and
 * an encoder make of them. It can be up to 3 dB higher than any sample.
 */
import { WeightedEnergy } from './loudness';

/** Points looked at from one sample to the next. */
const PHASES = 4;
/** Samples each of them is worked out from. */
const TAPS = 24;
/** Seconds the limiter begins to turn down before a peak, in all. */
const AHEAD = 0.005;
/** Seconds in which it comes back up, to about two thirds, once nothing is too loud any more. */
const RELEASE = 0.1;

/** The modified Bessel function of order nought, which the Kaiser window is made of. */
function bessel(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 30; k++) {
    term *= (x / 2 / k) ** 2;
    sum += term;
  }
  return sum;
}

/** The weights by which the wave at `k / PHASES` after a sample is made of the samples around it. */
function pointsBetween(): Float64Array[] {
  const beta = 6;
  const reach = TAPS / 2;
  // The first point is the sample itself and needs no weights.
  return Array.from({ length: PHASES - 1 }, (_, phase) => {
    const weights = new Float64Array(TAPS);
    let sum = 0;
    for (let i = 0; i < TAPS; i++) {
      const away = i - (reach - 1) - (phase + 1) / PHASES;
      const window = Math.abs(away) >= reach ? 0 : bessel(beta * Math.sqrt(1 - (away / reach) ** 2));
      weights[i] = (Math.sin(Math.PI * away) / (Math.PI * away)) * window;
      sum += weights[i];
    }
    return weights.map((w) => w / sum);
  });
}

/**
 * How high the wave of one channel goes, sample by sample. It is worked out at four points from
 * each sample to the next, and where one of them is higher than those beside it, at the top of the
 * curve through the three. That lies within a tenth of a decibel for speech and music. Of what is
 * near half the sample rate it sees less: noise that goes all the way up there is up to 0.6 dB
 * higher, and samples that jump from one end to the other at random, which no recording does, 1.5.
 */
export class TruePeak {
  /** Samples by which the answer is late: `push` of sample `n` speaks of sample `n - late`. */
  static readonly late = TAPS / 2 + 1;
  private static weights: Float64Array[] | null = null;
  private readonly weights = (TruePeak.weights ??= pointsBetween());
  /** The last samples, written twice, so that they always lie in one piece. */
  private readonly past = new Float64Array(TAPS * 2);
  private at = 0;
  /** The last two points. */
  private before = 0;
  private last = 0;

  /** Take the next sample. Returns the highest the wave gets from one earlier sample to the next. */
  push(sample: number): number {
    const { past, weights } = this;
    past[this.at] = past[this.at + TAPS] = sample;
    this.at = (this.at + 1) % TAPS;
    const from = this.at;
    let { before, last } = this;
    let highest = 0;
    for (let phase = 0; phase < PHASES; phase++) {
      let next = 0;
      if (phase === 0) next = past[from + TAPS / 2 - 1];
      else {
        const w = weights[phase - 1];
        for (let i = 0; i < TAPS; i++) next += w[i] * past[from + i];
      }
      let height = last < 0 ? -last : last;
      if ((last > before && last >= next) || (last < before && last <= next)) {
        const bend = before - 2 * last + next;
        if (bend !== 0) {
          const top = last - ((before - next) * (before - next)) / (8 * bend);
          height = top < 0 ? -top : top;
        }
      }
      if (height > highest) highest = height;
      before = last;
      last = next;
    }
    this.before = before;
    this.last = last;
    const end = last < 0 ? -last : last;
    return end > highest ? end : highest;
  }
}

/** What went through a `MasterChain` since somebody last asked. */
export interface MasterReading {
  /** The weighted mean square of each full tenth of a second that has gone by (see `integratedOf`). */
  energies: number[];
  /** The largest sample on the left and on the right, 1 being full scale. */
  peaks: [number, number];
  /** The least the limiter let through: 1 when it had nothing to do, 0.5 when it took 6 dB. */
  least: number;
}

/**
 * The limiter of the master and its measuring, for two channels. Both get the same gain, so that
 * nothing moves to the left or the right when one of them is turned down.
 *
 * What comes out is `latency` samples late, whether the limiter is on or off, so that switching it
 * does not jump. Below the ceiling it is what came in, bit for bit.
 */
export class MasterChain {
  readonly latency: number;
  private on = true;
  private ceiling = 10 ** (-1 / 20);
  /** The limiter looks and smooths over twice so many samples. */
  private readonly half: number;
  private readonly detectors = [new TruePeak(), new TruePeak()];
  /** The sound on its way through, by channel. */
  private readonly delay: [Float32Array, Float32Array];
  private delayAt = 0;
  /** The gains wanted over the window that can still be the least one: a queue in rising order. */
  private readonly wanted: Float64Array;
  private readonly wantedAt: Float64Array;
  private head = 0;
  private queued = 0;
  private count = 0;
  /** The gain before it is smoothed, and how much of the way back up it goes in a sample. */
  private gain = 1;
  private readonly rise: number;
  /**
   * Two running means, one over the other: what they hold, their sums, and how many of the values
   * are below 1. With none of them below it the sum is set to what it has to be, so that no
   * rounding is left of an earlier peak.
   */
  private readonly box1: Float64Array;
  private readonly box2: Float64Array;
  private boxAt = 0;
  private sum1: number;
  private sum2: number;
  private below1 = 0;
  private below2 = 0;

  private energies: number[] = [];
  private readonly peaks: [number, number] = [0, 0];
  private least = 1;
  private readonly energy: WeightedEnergy;

  constructor(readonly sampleRate: number) {
    const half = Math.max(2, Math.round((AHEAD / 2) * sampleRate));
    const window = half * 2;
    this.half = half;
    this.latency = TruePeak.late + window;
    this.rise = 1 - Math.exp(-1 / (RELEASE * sampleRate));
    this.delay = [new Float32Array(this.latency), new Float32Array(this.latency)];
    this.wanted = new Float64Array(window + 2);
    this.wantedAt = new Float64Array(window + 2);
    this.box1 = new Float64Array(half).fill(1);
    this.box2 = new Float64Array(half).fill(1);
    this.sum1 = this.sum2 = half;
    this.energy = new WeightedEnergy(sampleRate, 2, 10, (energy) => this.energies.push(energy));
  }

  /** Whether it limits, and to how many dB below full scale. Holds for what comes in from now on. */
  set(o: { limiter: boolean; ceilingDb: number }): void {
    this.on = o.limiter;
    this.ceiling = 10 ** (o.ceilingDb / 20);
  }

  /**
   * Pass the two channels through, in place, in blocks of any length: how the sound is cut into
   * blocks does not change a bit of it. A sample that is no number, which a broken file can hold,
   * is taken for silence, or nothing after it could be measured.
   */
  process(channels: readonly Float32Array[]): void {
    const [left, right] = channels;
    const { half, wanted, wantedAt, box1, box2 } = this;
    const [delayL, delayR] = this.delay;
    const [detectL, detectR] = this.detectors;
    const window = half * 2;
    const size = window + 2;
    const n = left.length;
    let [peakL, peakR] = this.peaks;
    for (let i = 0; i < n; i++) {
      const l = left[i] - left[i] === 0 ? left[i] : 0;
      const r = right[i] - right[i] === 0 ? right[i] : 0;
      const heightL = detectL.push(l);
      const heightR = detectR.push(r);
      const height = heightL > heightR ? heightL : heightR;
      const want = this.on && height > this.ceiling ? this.ceiling / height : 1;

      // The least gain wanted over the window: what is larger than a later one can never be it.
      while (this.queued && wanted[(this.head + this.queued - 1) % size] >= want) this.queued--;
      const end = (this.head + this.queued) % size;
      wanted[end] = want;
      wantedAt[end] = this.count;
      this.queued++;
      while (wantedAt[this.head] < this.count - window) {
        this.head = (this.head + 1) % size;
        this.queued--;
      }
      this.count++;

      // Down at once, and back up bit by bit.
      const held = wanted[this.head];
      let gain = this.gain;
      gain = held < gain ? held : gain + (1 - gain) * this.rise;
      if (gain > held) gain = held;
      if (gain > 0.99999 && held === 1) gain = 1;
      this.gain = gain;

      // Two means over half the window each take the corners off.
      const out1 = box1[this.boxAt];
      box1[this.boxAt] = gain;
      this.below1 += (gain < 1 ? 1 : 0) - (out1 < 1 ? 1 : 0);
      this.sum1 = this.below1 ? this.sum1 + gain - out1 : half;
      const mean = this.sum1 / half;
      const out2 = box2[this.boxAt];
      box2[this.boxAt] = mean;
      this.below2 += (mean < 1 ? 1 : 0) - (out2 < 1 ? 1 : 0);
      this.sum2 = this.below2 ? this.sum2 + mean - out2 : half;
      const smooth = this.below2 ? this.sum2 / half : 1;
      if (++this.boxAt === half) this.boxAt = 0;
      if (smooth < this.least) this.least = smooth;

      left[i] = delayL[this.delayAt] * smooth;
      right[i] = delayR[this.delayAt] * smooth;
      delayL[this.delayAt] = l;
      delayR[this.delayAt] = r;
      if (++this.delayAt === this.latency) this.delayAt = 0;
      const absL = left[i] < 0 ? -left[i] : left[i];
      const absR = right[i] < 0 ? -right[i] : right[i];
      if (absL > peakL) peakL = absL;
      if (absR > peakR) peakR = absR;
    }
    this.peaks[0] = peakL;
    this.peaks[1] = peakR;
    this.energy.push(channels);
  }

  /** Whether a tenth of a second has gone by since the last `take`. */
  get due(): boolean {
    return this.energies.length > 0;
  }

  /** What has been measured of the sound that came out since the last call. */
  take(): MasterReading {
    const reading: MasterReading = {
      energies: this.energies,
      peaks: [this.peaks[0], this.peaks[1]],
      least: this.least,
    };
    this.energies = [];
    this.peaks.fill(0);
    this.least = 1;
    return reading;
  }
}
