/**
 * How loud a whole video is, and what the master makes of it.
 *
 * The mix is gone through once, as it is before the master's fader, and leaves two numbers for
 * every thousandth of a second: how high the wave goes and how much energy it has. From these alone
 * comes what the fader and the limiter make of it at any setting, in a moment and without playing
 * anything again. So a person sees at once what moving the fader does to the loudness of the whole
 * video, and the button "Make it as loud as YouTube wants" can look for the place of the fader.
 *
 * Against the limiter itself, which works on every sample, the loudness found this way is right to a
 * few hundredths of a decibel, and for drums that are held down by 24 dB to a fifth of one.
 */
import { type LoudnessTarget, WeightedEnergy, integratedOf } from './loudness';
import { TruePeak } from './masterChain';
import type { AudioBus, AudioPlan, AudioSend, AudioVoice } from './mixdown';
import type { ProjectSettings, Track } from './types';
import { deepEqual, memoByRef } from './util';

/** A mix before the master's fader, in thousandths of a second. */
export interface MixProfile {
  /** How high the wave goes in each: 1 is full scale. */
  peaks: Float32Array;
  /** The weighted mean square of each. */
  energies: Float32Array;
}

/** Steps a second. */
const FINE = 1000;

/** Takes a mix, block by block, and makes its profile. */
export class MixProfiler {
  private peaks: Float32Array;
  private energies: Float32Array;
  private steps = 0;
  private samples = 0;
  private readonly detectors = [new TruePeak(), new TruePeak()];
  private readonly energy: WeightedEnergy;

  /** `seconds` is how long the mix will be, as far as that is known. */
  constructor(
    readonly sampleRate: number,
    seconds = 10,
  ) {
    const room = Math.max(1, Math.ceil(seconds * FINE)) + 2;
    this.peaks = new Float32Array(room);
    this.energies = new Float32Array(room);
    this.energy = new WeightedEnergy(sampleRate, 2, FINE, (energy) => {
      if (this.steps === this.energies.length) this.grow();
      this.energies[this.steps++] = energy;
    });
  }

  private grow(): void {
    const longer = (list: Float32Array): Float32Array => {
      const out = new Float32Array(list.length * 2);
      out.set(list);
      return out;
    };
    this.peaks = longer(this.peaks);
    this.energies = longer(this.energies);
  }

  /** The left and the right of the next stretch. */
  push(channels: readonly Float32Array[]): void {
    this.energy.push(channels);
    const [detectL, detectR] = this.detectors;
    const [left, right] = channels;
    const perSample = FINE / this.sampleRate;
    for (let i = 0; i < left.length; i++) {
      const l = detectL.push(left[i] - left[i] === 0 ? left[i] : 0);
      const r = detectR.push(right[i] - right[i] === 0 ? right[i] : 0);
      const height = l > r ? l : r;
      const step = Math.max(0, Math.floor((this.samples++ - TruePeak.late) * perSample));
      if (height > this.peaks[step]) this.peaks[step] = height;
    }
  }

  /** The profile of what has been taken so far. */
  profile(): MixProfile {
    return { peaks: this.peaks.slice(0, this.steps), energies: this.energies.slice(0, this.steps) };
  }
}

/** What the master makes of a mix. */
export interface Mastered {
  /** The loudness of the whole, in LUFS; −Infinity for silence. */
  lufs: number;
  /** The highest the wave goes, in dB below full scale. */
  truePeak: number;
  /** The most the limiter turns down, in dB: 0 when it has nothing to do. */
  reduction: number;
  /** Of the time in which there is sound, how much of it the limiter takes more than 6 dB of. */
  squashed: number;
}

/** The master's own settings: those of the project, or what they would be. */
export type MasterSettings = Pick<ProjectSettings, 'masterVolume' | 'limiter' | 'ceiling'>;

const toDb = (x: number): number => (x > 0 ? 20 * Math.log10(x) : -Infinity);

/** What the limiter looks at and smooths over, in steps of the profile, and its way back up: see `MasterChain`. */
const LOOK = 5;
const RISE = 1 - Math.exp(-1 / (0.1 * FINE));
/** The weights of the smoothing: a triangle. */
const SMOOTH = Array.from({ length: LOOK + 1 }, (_, k) => 1 + Math.min(k, LOOK - k));
const SMOOTH_SUM = SMOOTH.reduce((a, b) => a + b, 0);
/** Half: the limiter takes six decibels. */
const HARD = 10 ** (-6 / 20);
/** What is quieter than 60 dB below full scale is no sound to be squashed. */
const SOUND = 1e-6;

/** Steps of a tenth of a second, which is what the loudness is made of. */
const TENTH = 100;

/**
 * What a profile comes to over each tenth of a second, and over all of it. Most of a video asks
 * nothing of the limiter, and that is gone through by these, a hundred steps at once: whoever moves
 * the fader sees the loudness of the whole video at every step.
 */
const tenths = memoByRef(({ peaks, energies }: MixProfile) => {
  const n = Math.floor(peaks.length / TENTH);
  const highest = new Float32Array(n + 1);
  const sums = new Float64Array(n);
  // The least and the most energy of a step.
  const least = new Float32Array(n).fill(Infinity);
  const most = new Float32Array(n);
  let all = 0;
  for (let i = 0; i < peaks.length; i++) {
    const t = Math.floor(i / TENTH);
    const e = energies[i];
    all += e;
    if (peaks[i] > highest[t]) highest[t] = peaks[i];
    if (t === n) continue;
    sums[t] += e;
    if (e < least[t]) least[t] = e;
    if (e > most[t]) most[t] = e;
  }
  return { highest, sums, least, most, all };
});

/** What comes out of the master with these settings, by the profile of the mix alone. */
export function profileThrough(profile: MixProfile, o: MasterSettings): Mastered {
  const { peaks, energies } = profile;
  const whole = tenths(profile);
  const n = peaks.length;
  const volume = 10 ** (o.masterVolume / 20);
  const ceiling = 10 ** (o.ceiling / 20);
  const steps = new Float64Array(whole.sums.length);
  let highest = 0;
  let least = 1;
  let hard = 0;
  let sounding = 0;
  let sum = 0;
  // The gain wanted at each of the last steps, and the gain that was held at them.
  const wanted = new Float64Array(LOOK + 1).fill(1);
  const held = new Float64Array(LOOK + 1).fill(1);
  let gain = 1;
  /** Up to which step something is wanted, or still on its way back up. */
  let busy = -1;
  for (let i = 0; i < n + LOOK; i++) {
    // At the start of a tenth, with nothing left to do: those that ask for nothing, and in front of
    // which nothing does, are taken whole.
    if (i > busy && gain === 1 && i >= LOOK && (i - LOOK) % TENTH === 0) {
      let t = (i - LOOK) / TENTH;
      for (; t < steps.length; t++) {
        const height = whole.highest[t] * volume;
        if (o.limiter && Math.max(height, whole.highest[t + 1] * volume) > ceiling) break;
        if (height > highest) highest = height;
        if (whole.least[t] * volume * volume > SOUND) sounding += TENTH;
        else if (whole.most[t] * volume * volume > SOUND)
          for (let k = t * TENTH; k < (t + 1) * TENTH; k++)
            if (energies[k] * volume * volume > SOUND) sounding++;
        steps[t] = (whole.sums[t] / TENTH) * volume * volume;
      }
      i = t * TENTH + LOOK;
      if (i >= n + LOOK) break;
    }
    const slot = i % (LOOK + 1);
    const height = i < n ? peaks[i] * volume : 0;
    const want = o.limiter && height > ceiling ? ceiling / height : 1;
    wanted[slot] = want;
    if (want < 1) busy = i + LOOK;
    if (i <= busy || gain < 1) {
      let low = 1;
      for (let k = 0; k <= LOOK; k++) if (wanted[k] < low) low = wanted[k];
      gain = low < gain ? low : Math.min(low, gain + (1 - gain) * RISE);
      if (gain > 0.99999) gain = 1;
      if (gain < 1) busy = Math.max(busy, i + LOOK);
    }
    held[slot] = gain;
    // The sound comes out as much later as the limiter looks ahead.
    const at = i - LOOK;
    if (at < 0) continue;
    let g = 1;
    if (i <= busy) {
      g = 0;
      for (let k = 0; k <= LOOK; k++) g += SMOOTH[k] * held[(at + k) % (LOOK + 1)];
      g /= SMOOTH_SUM;
    }
    if (g < least) least = g;
    const out = peaks[at] * volume * g;
    if (out > highest) highest = out;
    if (energies[at] * volume * volume > SOUND) {
      sounding++;
      if (g < HARD) hard++;
    }
    sum += energies[at] * g * g;
    if (at % TENTH === TENTH - 1) {
      steps[(at / TENTH) | 0] = (sum / TENTH) * volume * volume;
      sum = 0;
    }
  }
  // Shorter than it takes to tell what is quiet and what is not: all of it counts.
  const plain = n && whole.all > 0 ? -0.691 + 10 * Math.log10((whole.all / n) * volume * volume) : -Infinity;
  return {
    lufs: integratedOf(steps) ?? plain,
    truePeak: toDb(highest),
    reduction: least < 1 ? -toDb(least) : 0,
    squashed: sounding ? hard / sounding : 0,
  };
}

/** The second at which the mix is loudest: where the limiter has most to do, whatever the fader. */
export function loudestMoment({ peaks }: MixProfile): number {
  let at = 0;
  for (let i = 1; i < peaks.length; i++) if (peaks[i] > peaks[at]) at = i;
  return at / FINE;
}

/** Where the master's fader has to be for a video to be as loud as it is to be. */
export interface FaderPlace extends Mastered {
  /** dB, to a tenth: what to write as `masterVolume`. */
  volume: number;
  /** The ceiling that goes with it: lower than the one there is where the target takes no more. */
  ceiling: number;
  /**
   * What kept it from being as loud as asked: nothing, the limiter, which would squash the loudest
   * moments (`loudestMoment` says where they are), or the end of the fader's way.
   */
  held: 'none' | 'limiter' | 'fader';
}

/** The lowest and the highest place of the master's fader, in dB. */
export const MASTER_RANGE = { min: -60, max: 12 } as const;
/** How much of the time with sound the limiter may take more than 6 dB of: one slammed door is no reason to stay quiet. */
const SQUASHED = 0.01;

/**
 * Look for the place of the fader at which the mix is as loud as `target` asks, with the limiter on
 * and its ceiling at `ceiling` or where the target needs it. Null for a mix with no sound in it.
 */
export function faderFor(profile: MixProfile, target: LoudnessTarget, ceiling: number): FaderPlace | null {
  const least = Math.min(ceiling, target.most ?? ceiling);
  const at = (tenths: number): Mastered =>
    profileThrough(profile, { masterVolume: tenths / 10, limiter: true, ceiling: least });
  let low = MASTER_RANGE.min * 10;
  let high = MASTER_RANGE.max * 10;
  const top = at(high);
  if (top.lufs === -Infinity) return null;
  const place = (tenths: number, held: FaderPlace['held']): FaderPlace => ({
    ...at(tenths),
    volume: tenths / 10,
    ceiling: least,
    held,
  });
  const fits = (m: Mastered): boolean => m.squashed <= SQUASHED;
  if (top.lufs <= target.lufs && fits(top))
    return place(high, top.lufs > target.lufs - 0.1 ? 'none' : 'fader');
  // The highest place that is no louder than asked and squashes no more than it may.
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    const m = at(middle);
    if (m.lufs <= target.lufs && fits(m)) low = middle;
    else high = middle;
  }
  const [under, over] = [at(low), at(high)];
  if (!fits(over)) return place(low, target.lufs - under.lufs > 0.1 ? 'limiter' : 'none');
  return place(over.lufs - target.lufs < target.lufs - under.lufs ? high : low, 'none');
}

// ─────────────────────────────────────────────── whether it still holds ──

/** What of a track is heard. Its name, its colour, its height and the like are not. */
const heardOf = (t: Track): unknown[] => [
  t.volumeKeys?.length ? t.volumeKeys : t.volume,
  t.pan,
  t.eq?.enabled ? t.eq : null,
  t.compressor?.enabled ? t.compressor : null,
  t.duck?.enabled ? t.duck : null,
  t.speech,
];

const sameBus = (a: AudioBus, b: AudioBus): boolean =>
  a === b ||
  (a.key === b.key &&
    a.into === b.into &&
    a.by === b.by &&
    a.marked === b.marked &&
    (a.track === b.track || deepEqual(heardOf(a.track), heardOf(b.track))));

/** What of a clip is heard: all of it that says which sound it plays, where, and how loud. */
const sameClip = (a: AudioVoice['clip'], b: AudioVoice['clip']): boolean =>
  a === b ||
  (a.start === b.start &&
    a.duration === b.duration &&
    a.sourceIn === b.sourceIn &&
    a.assetId === b.assetId &&
    a.seqId === b.seqId &&
    a.speed === b.speed &&
    a.reverse === b.reverse &&
    a.freeze === b.freeze &&
    (a.keepPitch === true) === (b.keepPitch === true) &&
    a.volume === b.volume &&
    a.pan === b.pan &&
    a.fadeIn === b.fadeIn &&
    a.fadeOut === b.fadeOut &&
    a.clearVoice === b.clearVoice &&
    deepEqual(a.ramp, b.ramp) &&
    deepEqual(a.keyframes.volume ?? [], b.keyframes.volume ?? []) &&
    deepEqual(a.keyframes.pan ?? [], b.keyframes.pan ?? []));

const sameSend = (a: AudioSend, b: AudioSend): boolean =>
  a === b ||
  (a.key === b.key &&
    a.into === b.into &&
    a.from === b.from &&
    a.to === b.to &&
    a.mix === b.mix &&
    a.prev === b.prev &&
    a.next === b.next &&
    sameClip(a.clip, b.clip));

const sameVoice = (a: AudioVoice, b: AudioVoice): boolean =>
  a === b ||
  (a.key === b.key && a.bus === b.bus && a.from === b.from && a.to === b.to && sameClip(a.clip, b.clip));

/** Whether two lists hold the same things, in whatever order they come. */
function sameAll<T extends { key: string }>(
  a: readonly T[],
  b: readonly T[],
  same: (a: T, b: T) => boolean,
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  let byKey: Map<string, T> | null = null;
  return a.every((x, i) => {
    if (b[i].key === x.key) return same(x, b[i]);
    byKey ??= new Map(b.map((y): [string, T] => [y.key, y]));
    const y = byKey.get(x.key);
    return !!y && same(x, y);
  });
}

/**
 * Whether two plans of one project sound the same before the master: a measurement of the one then
 * holds for the other. The fader, the limiter, its ceiling and the target are in no plan, so moving
 * them never makes it old, and neither does what is done to the picture. Files are not looked at: one
 * that has come in the meantime, or was listened to for speech, is for the caller to know of.
 */
export const soundsTheSame = (a: AudioPlan, b: AudioPlan): boolean =>
  a === b ||
  (sameAll(a.buses, b.buses, sameBus) &&
    sameAll(a.sends, b.sends, sameSend) &&
    sameAll(a.voices, b.voices, sameVoice));
