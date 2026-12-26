/**
 * Programme loudness, ITU-R BS.1770-4 / EBU R 128.
 *
 * `LoudnessMeter` is fed PCM in arbitrary chunks and reports integrated loudness in LUFS (K-weighted,
 * gated) and the sample peak. It is what "normalise this clip to −14 LUFS" measures with. The master
 * measures with the same: `WeightedEnergy` gives a number for every tenth of a second, and
 * `integratedOf`, `shortTermOf` and `momentaryOf` make a loudness of a list of them.
 *
 * This file is loaded into the audio thread as well (see `masterChain.ts`) and imports nothing.
 */

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** The two K-weighting stages for a given sample rate (the standard only tabulates 48 kHz). */
function kWeighting(sampleRate: number): [Biquad, Biquad] {
  // Stage 1: high shelf modelling the acoustic effect of the head.
  const f1 = 1681.974450955533;
  const g1 = 3.999843853973347;
  const q1 = 0.7071752369554196;
  const k1 = Math.tan((Math.PI * f1) / sampleRate);
  const vh = Math.pow(10, g1 / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  const d1 = 1 + k1 / q1 + k1 * k1;
  const shelf: Biquad = {
    b0: (vh + (vb * k1) / q1 + k1 * k1) / d1,
    b1: (2 * (k1 * k1 - vh)) / d1,
    b2: (vh - (vb * k1) / q1 + k1 * k1) / d1,
    a1: (2 * (k1 * k1 - 1)) / d1,
    a2: (1 - k1 / q1 + k1 * k1) / d1,
  };
  // Stage 2: the RLB high-pass.
  const f2 = 38.13547087602444;
  const q2 = 0.5003270373238773;
  const k2 = Math.tan((Math.PI * f2) / sampleRate);
  const d2 = 1 + k2 / q2 + k2 * k2;
  const highpass: Biquad = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (k2 * k2 - 1)) / d2,
    a2: (1 - k2 / q2 + k2 * k2) / d2,
  };
  return [shelf, highpass];
}

/** Channel weights: front channels count fully, surrounds 1.41 (≈ +1.5 dB), LFE not at all. */
function channelWeights(n: number): number[] {
  if (n === 6) return [1, 1, 1, 0, 1.41, 1.41];
  if (n === 5) return [1, 1, 1, 1.41, 1.41];
  return Array.from({ length: n }, () => 1);
}

const energyToLufs = (e: number): number => (e > 0 ? -0.691 + 10 * Math.log10(e) : -Infinity);

/**
 * What is this small in a filter's memory is nothing. A filter rings on for ever once the sound has
 * stopped, and long before that is over its numbers are too small for the processor to be quick
 * with them: without an end to it, silence takes several times as long as sound.
 */
export const RUNG_OUT = 1e-20;

/**
 * The energy of a sound as the ear weighs it, in even steps: the weighted mean square of each, over
 * all channels. A sample that is no number, which a broken file can hold, counts as silence: it
 * would stay in the filters for good.
 */
export class WeightedEnergy {
  /** The energy of every sample so far, added up. */
  sum = 0;
  private readonly stages: [Biquad, Biquad];
  private readonly weights: number[];
  /** Filter memories: per channel, per stage, [x1, x2, y1, y2]. */
  private readonly state: Float64Array[];
  private steps = 0;
  /** How much of the step under way there is: its energy, its samples, and how many it is to have. */
  private energy = 0;
  private filled = 0;
  private length: number;

  constructor(
    private readonly sampleRate: number,
    readonly channels: number,
    private readonly stepsPerSecond: number,
    private readonly onStep: (energy: number) => void,
  ) {
    this.stages = kWeighting(sampleRate);
    this.weights = channelWeights(channels);
    this.state = Array.from({ length: channels }, () => new Float64Array(8));
    this.length = this.lengthOf(0);
  }

  /** Samples in a step. A second of a rate that does not divide evenly has steps one sample apart. */
  private lengthOf(step: number): number {
    const per = this.sampleRate / this.stepsPerSecond;
    return Math.max(1, Math.round((step + 1) * per) - Math.round(step * per));
  }

  /** Feed planar samples: one Float32Array per channel, all the same length. */
  push(planes: readonly Float32Array[]): void {
    const n = planes[0]?.length ?? 0;
    const [s1, s2] = this.stages;
    const chans = Math.min(this.channels, planes.length);
    for (let i = 0; i < n; i++) {
      let frame = 0;
      for (let c = 0; c < chans; c++) {
        const sample = planes[c][i];
        const x = sample - sample === 0 ? sample : 0;
        const st = this.state[c];
        // Direct form I, twice.
        let y1 = s1.b0 * x + s1.b1 * st[0] + s1.b2 * st[1] - s1.a1 * st[2] - s1.a2 * st[3];
        if (y1 < RUNG_OUT && y1 > -RUNG_OUT) y1 = 0;
        st[1] = st[0];
        st[0] = x;
        st[3] = st[2];
        st[2] = y1;
        let y2 = s2.b0 * y1 + s2.b1 * st[4] + s2.b2 * st[5] - s2.a1 * st[6] - s2.a2 * st[7];
        if (y2 < RUNG_OUT && y2 > -RUNG_OUT) y2 = 0;
        st[5] = st[4];
        st[4] = y1;
        st[7] = st[6];
        st[6] = y2;
        frame += this.weights[c] * y2 * y2;
      }
      this.energy += frame;
      this.sum += frame;
      if (++this.filled === this.length) {
        this.onStep(this.energy / this.length);
        this.energy = 0;
        this.filled = 0;
        this.length = this.lengthOf(++this.steps);
      }
    }
  }
}

/** The mean of `list` from index `from` up to `to`. */
function meanOf(list: ArrayLike<number>, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += list[i];
  return sum / (to - from);
}

/**
 * The loudness of a whole programme in LUFS, of the energies of its tenths of a second: the mean of
 * its blocks of 0.4 s, without those that are silent and without those far below the rest. Null
 * when there is less than one block of it.
 */
export function integratedOf(steps: ArrayLike<number>): number | null {
  // 400 ms blocks with 75 % overlap = every run of four consecutive 100 ms steps.
  const n = steps.length - 3;
  if (n < 1) return null;
  const block = (i: number): number => (steps[i] + steps[i + 1] + steps[i + 2] + steps[i + 3]) / 4;
  /** The mean of the blocks over `gate` LUFS, and whether there are any. */
  const over = (gate: number): number | null => {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < n; i++) {
      const e = block(i);
      if (energyToLufs(e) <= gate) continue;
      sum += e;
      count++;
    }
    return count ? sum / count : null;
  };
  const audible = over(-70);
  if (audible === null) return -Infinity;
  return energyToLufs(over(Math.max(-70, energyToLufs(audible) - 10)) ?? audible);
}

/** The loudness of the last 3 seconds in LUFS, or of what there is of them; −Infinity for silence. */
export const shortTermOf = (steps: ArrayLike<number>): number =>
  steps.length ? energyToLufs(meanOf(steps, Math.max(0, steps.length - 30), steps.length)) : -Infinity;

/** The loudness of the last 0.4 seconds in LUFS, or of what there is of them; −Infinity for silence. */
export const momentaryOf = (steps: ArrayLike<number>): number =>
  steps.length ? energyToLufs(meanOf(steps, Math.max(0, steps.length - 4), steps.length)) : -Infinity;

export interface LoudnessResult {
  /** Integrated loudness in LUFS; −Infinity for silence. */
  lufs: number;
  /** Largest sample magnitude, in dBFS; −Infinity for silence. */
  peakDb: number;
  seconds: number;
}

export class LoudnessMeter {
  /** Weighted mean-square energy of every completed 100 ms step. */
  private readonly steps: number[] = [];
  private readonly energy: WeightedEnergy;
  private peak = 0;
  private total = 0;

  constructor(
    readonly sampleRate: number,
    readonly channels: number,
  ) {
    this.energy = new WeightedEnergy(sampleRate, channels, 10, (energy) => this.steps.push(energy));
  }

  /** Feed planar samples: one Float32Array per channel, all the same length. */
  push(planes: readonly Float32Array[]): void {
    const chans = Math.min(this.channels, planes.length);
    for (let c = 0; c < chans; c++) {
      for (const x of planes[c]) {
        const ax = x < 0 ? -x : x;
        if (ax > this.peak && ax < Infinity) this.peak = ax;
      }
    }
    this.energy.push(planes);
    this.total += planes[0]?.length ?? 0;
  }

  result(): LoudnessResult {
    const seconds = this.total / this.sampleRate;
    const peakDb = this.peak > 0 ? 20 * Math.log10(this.peak) : -Infinity;
    // Too short to gate: the plain K-weighted level is the best available answer.
    const lufs = integratedOf(this.steps) ?? energyToLufs(this.total ? this.energy.sum / this.total : 0);
    return { lufs, peakDb, seconds };
  }
}

/**
 * Gain (dB) that brings material measured at `lufs` to `target`, held back so the sample peak stays
 * under `ceilingDb`. Returns null for silence.
 */
export function normalizationGain(measured: LoudnessResult, target: number, ceilingDb = -1): number | null {
  if (!Number.isFinite(measured.lufs)) return null;
  const wanted = target - measured.lufs;
  const headroom = Number.isFinite(measured.peakDb) ? ceilingDb - measured.peakDb : Infinity;
  return Math.min(wanted, headroom);
}

/** Somewhere a video goes, and how loud it is best there. */
export interface LoudnessTarget {
  /** What the project keeps (`ProjectSettings.loudnessTarget`). */
  id: string;
  /** What it is called in a list. */
  name: string;
  lufs: number;
  /** What the button does: "Make it as loud as …". */
  as: string;
  /** What to say of a video that is quieter by more than 1 dB, after "2.4 dB quieter than ". */
  quieter: string;
  /** And of one that is louder, after "2.4 dB louder than ". */
  louder: string;
  /** What to say of one that is within 1 dB of it, after "Just right for ". Null for "there". */
  right: string | null;
  /** The highest ceiling of the limiter (dB) it takes, where that is below the usual −1. */
  most?: number;
  /** Something to know about the number. */
  note?: string;
}

/**
 * The places a person can choose from. What each number is for is said in words, and the number
 * stands small beside it: `lufs` is what the button and the sentences work with.
 */
export const LOUDNESS_TARGETS: readonly LoudnessTarget[] = [
  {
    id: 'youtube',
    name: 'YouTube',
    lufs: -14,
    as: 'YouTube wants',
    quieter: 'YouTube wants. YouTube will not turn it up.',
    louder: 'YouTube wants. YouTube will turn it down.',
    right: 'YouTube',
  },
  {
    id: 'spotify',
    name: 'Spotify',
    lufs: -14,
    as: 'Spotify wants',
    quieter: 'Spotify wants.',
    louder: 'Spotify wants. Spotify will turn it down.',
    right: 'Spotify',
  },
  {
    id: 'social',
    name: 'TikTok, Instagram',
    lufs: -14,
    as: 'most videos there',
    quieter: 'most videos there.',
    louder: 'most videos there.',
    right: null,
    note: 'TikTok and Instagram name no number. −14 LUFS is what most videos there have.',
  },
  {
    id: 'podcast',
    name: 'Apple Podcasts',
    lufs: -16,
    as: 'Apple Podcasts wants',
    quieter: 'Apple Podcasts wants.',
    louder: 'Apple Podcasts wants.',
    right: 'Apple Podcasts',
  },
  {
    id: 'tv-eu',
    name: 'Television in Europe',
    lufs: -23,
    as: 'television in Europe wants',
    quieter: 'television in Europe wants.',
    louder: 'television in Europe allows.',
    right: 'television in Europe',
  },
  {
    id: 'tv-us',
    name: 'Television in the USA',
    lufs: -24,
    as: 'television in the USA wants',
    quieter: 'television in the USA wants.',
    louder: 'television in the USA allows.',
    right: 'television in the USA',
    most: -2,
  },
];

/** The target a project has chosen. One that this version does not know, from a later one, is shown as YouTube. */
export const loudnessTarget = (id: string): LoudnessTarget =>
  LOUDNESS_TARGETS.find((t) => t.id === id) ?? LOUDNESS_TARGETS[0];

/** How a loudness compares with a target, as a sentence. Silence has none to compare. */
export function loudnessVerdict(lufs: number, target: LoudnessTarget): string {
  const off = lufs - target.lufs;
  if (off < -1) return `${(-off).toFixed(1)} dB quieter than ${target.quieter}`;
  if (off > 1) return `${off.toFixed(1)} dB louder than ${target.louder}`;
  return `Just right ${target.right === null ? 'there' : `for ${target.right}`}.`;
}
