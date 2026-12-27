/**
 * Clear voice: the steady noise and the hum under a voice, taken out as far as somebody asks for.
 *
 * It stands between the sound of a file and whatever retimes it (`retimed.ts`), and gives the file's
 * own buffers with other samples in them: the same places, the same lengths, no delay. What the
 * noise is like it knows from the print of the file (`noise.ts`). Two things are done with it:
 *
 * - The tones of the print, hum above all, are subtracted. How each one stands is read off the looks
 *   around the moment in which nobody speaks at its pitch, so it also goes from under the voice.
 * - Everything else goes through a gate for every pitch. Where there is only noise the gate is down,
 *   always to the same place: what is left is the noise as it was, only quieter. Where there is a
 *   voice the gate is open.
 *
 * All that can go wrong with this can be heard. A gate that decides for each pitch and each moment by
 * itself lets the noise through in thousands of short chirps, because noise is above its own mean half
 * of the time. One that is careful about that lets the end of every word and every s go down with the
 * noise. So nothing is decided by a pitch alone. A gate opens where its surroundings, in time to both
 * sides and in pitch, say that there is somebody at all, and where its nearest neighbours say that it
 * is here; for an s, which is as wide as noise is, those are further apart than for the overtones of
 * a vowel. Both sides in time are there because the file is, in a preview as much as in an export.
 *
 * What the gates do for a sample hangs on the file's samples around it (`cleanReach`) and on nothing
 * else: the looks lie on a grid that is counted from the file's time zero. Read from any point, the
 * same sample comes out, so seeks, the chunks of an export and the two halves of a cut meet.
 */
import type { WrappedAudioBuffer } from 'mediabunny';
import { Fourier } from './fourier';
import {
  LAPS,
  type Look,
  type NoisePlace,
  type NoisePrint,
  SILENT,
  around,
  looks,
  rise,
  standing,
  takeOut,
  toneReach,
  toneWeights,
  widthAt,
  windowOf,
} from './noise';
import { type Sounding, sampleAt } from './retimed';
import type { SoundTrouble } from './sound';
import { Kept } from './stretch';

/** dB that the noise goes down for each point of strength: 15 at 50, 30 at 100. */
export const DEPTH = 0.3;
/** The strength from which on the hum is taken out whole. Taking it out costs the voice nothing. */
const HUM_WHOLE = 50;

/** Looks to each side that say whether there is anybody at all, and whether a voice is here. */
const WIDE_TIME = 4;
const NEAR_TIME = 2;
/** Times above the noise from which that is so, and from which it is sure: all around, close by, and a little wider. */
const SOMEBODY = 1.5;
const SURELY_SOMEBODY = 2.4;
const HERE = 1.6;
const SURELY_HERE = 3.2;
const HISS = 1.5;
const SURELY_HISS = 2.3;
/** Bins to each side that are close by, and a little wider: some at the lowest pitch, and a share of the pitch. */
const nearAt = (b: number): number => Math.max(1, Math.round(0.012 * b));
const hissAt = (b: number, wide: number): number => Math.max(2, Math.round(60 / wide + 0.05 * b));
/** Looks to each side over which the gates themselves are evened out. */
const EVEN = 1;
/** Looks to each side of one that its gates go by. */
const GATE_REACH = WIDE_TIME + EVEN;

/** The samples of a file, before and after one, that it is made from when it is cleaned by `print`. */
export function cleanReach(print: NoisePrint): number {
  const { size, hop } = looks(print.rate);
  const tones = print.places.some((place) => place.tones.length) ? toneReach(print.rate) : 0;
  // The looks a sample is in, those its gates go by, and those that say how the tones stand in these.
  return (LAPS + GATE_REACH + tones) * hop + size;
}

/** A look, and what has been made out about it. */
interface Heard extends Look {
  /** Times that its power is above the noise, evened out over the pitches near each: three ways. */
  near: Float64Array;
  hiss: Float64Array;
  wide: Float64Array;
}

/** The sum over looks of one of the three, weighted with more in the middle. */
function overTime(
  looksAround: readonly Heard[],
  of: 'near' | 'hiss' | 'wide',
  middle: number,
  reach: number,
  out: Float64Array,
): void {
  out.fill(0);
  let all = 0;
  for (let d = -reach; d <= reach; d++) {
    const w = 1 - Math.abs(d) / (reach + 1);
    const from = looksAround[middle + d][of];
    for (let b = 0; b < out.length; b++) out[b] += w * from[b];
    all += w;
  }
  for (let b = 0; b < out.length; b++) out[b] /= all;
}

/** The mean of `x` over so many bins to each side of each, as `widths` says. `sums` is room to work in. */
function overPitch(x: Float64Array, widths: Int32Array, sums: Float64Array, out: Float64Array): void {
  const n = x.length;
  for (let b = 0; b < n; b++) sums[b + 1] = sums[b] + x[b];
  for (let b = 0; b < n; b++) {
    const from = Math.max(0, b - widths[b]);
    const to = Math.min(n - 1, b + widths[b]);
    out[b] = (sums[to + 1] - sums[from]) / (to + 1 - from);
  }
}

/**
 * One stretch of a file's sound, cleaned. Samples go in by their index in the file, in ascending
 * order, and come out by it a hop at a time, as soon as those they are made from have arrived.
 */
export class Cleaner {
  private readonly size: number;
  private readonly hop: number;
  private readonly bins: number;
  private readonly wide: number;
  private readonly fourier: Fourier;
  private readonly window: Float64Array;
  private readonly kept: Kept;
  /** Samples before this one are settled: given, or never to come and silent. */
  private known = -Infinity;
  private over = false;

  /** How far the gates go down (as a gain), and the share of the tones that is taken out. */
  private readonly depth: number;
  private readonly share: number;
  private readonly toneReach: number;
  private readonly weights: Float64Array;

  /** The looks so far, from number `firstLook` on: as they were taken, then without tones and judged. */
  private readonly taken: Look[] = [];
  private firstTaken: number;
  private readonly heard: Heard[] = [];
  private firstHeard: number;
  /** The gates of the looks from `firstGates` on, before they are evened out in time. */
  private readonly gates: Float64Array[] = [];
  private firstGates: number;
  /** The number of the look that is given back next, and the last one. */
  private next: number;
  private readonly last: number;
  /** Per channel, what the looks given back so far add up to where more are to come. */
  private readonly sum: Float64Array[];

  /** How the tones of a print stand in the looks, by place, tone and channel; from look `from` on. */
  private readonly stands = new Map<NoisePlace, { from: number; to: number; z: Float64Array[][] }>();

  private readonly widths: { one: Int32Array; near: Int32Array; hiss: Int32Array; wide: Int32Array };
  /** Arrays and looks that are used again. */
  private readonly spareHeard: Heard[] = [];
  private readonly spareTaken: Look[] = [];
  private readonly spareGates: Float64Array[] = [];
  private readonly one: Float32Array;
  private readonly work: Float64Array;
  private readonly sums: Float64Array;
  private readonly ratio: Float64Array;
  private readonly noise: Float64Array;
  private readonly open: Float64Array;
  private readonly by: { near: Float64Array; hiss: Float64Array; wide: Float64Array };

  /** `first` and `end` bound the samples wanted (`end` exclusive). `strength` is above 0, up to 100. */
  constructor(
    private readonly print: NoisePrint,
    strength: number,
    readonly first: number,
    readonly end: number,
  ) {
    const { rate, channels } = print;
    const { size, hop } = looks(rate);
    this.size = size;
    this.hop = hop;
    this.fourier = new Fourier(size);
    this.window = windowOf(size);
    this.kept = new Kept(channels);
    this.bins = size / 2 + 1;
    this.wide = rate / size;
    this.depth = 10 ** ((-DEPTH * strength) / 20);
    this.share = Math.min(1, strength / HUM_WHOLE);
    this.toneReach = print.places.some((place) => place.tones.length) ? toneReach(rate) : 0;
    this.weights = toneWeights(this.toneReach);
    // Look `k` has its middle on sample `k hop`. The samples from `j hop` on for a hop are in the looks
    // from `j - 1` to `j + 2`.
    this.next = Math.floor(first / hop) - 1;
    this.last = Math.floor((end - 1) / hop) + 2;
    this.firstGates = this.next - EVEN;
    this.firstHeard = this.firstGates - WIDE_TIME;
    this.firstTaken = this.firstHeard - this.toneReach;
    this.sum = Array.from({ length: channels }, () => new Float64Array(size));
    const widths = (of: (b: number) => number) => Int32Array.from({ length: this.bins }, (_, b) => of(b));
    this.widths = {
      one: widths(() => 1),
      near: widths(nearAt),
      hiss: widths((b) => hissAt(b, this.wide)),
      wide: widths((b) => widthAt(b, this.wide)),
    };
    this.one = new Float32Array(size);
    this.work = new Float64Array(size);
    this.sums = new Float64Array(this.bins + 1);
    this.ratio = new Float64Array(this.bins);
    this.noise = new Float64Array(this.bins);
    this.open = new Float64Array(this.bins);
    this.by = {
      near: new Float64Array(this.bins),
      hiss: new Float64Array(this.bins),
      wide: new Float64Array(this.bins),
    };
  }

  /** The samples `[lo, hi)` that those asked for are made from. */
  get span(): [lo: number, hi: number] {
    return [
      (Math.floor(this.first / this.hop) - 1 - GATE_REACH - this.toneReach) * this.hop - this.size / 2,
      (this.last + GATE_REACH + this.toneReach) * this.hop + this.size / 2,
    ];
  }

  /**
   * Samples from `index` on, one array per channel. What lies between the end of the samples given
   * before and `index` is a gap in the file. Samples given twice count the first time.
   */
  push(index: number, data: readonly Float32Array[]): void {
    if (this.over) return;
    const end = index + data[0].length;
    const from = Math.max(index, this.known, this.firstTaken * this.hop - this.size / 2);
    if (from < end) this.kept.write(index, data, from - index, end - index);
    this.known = Math.max(this.known, end);
  }

  /** The sound has ended: what the looks reach beyond it is silence. */
  finish(): void {
    this.over = true;
  }

  /** The samples that follow the ones taken before, a hop of them; null when there are none yet, or no more. */
  take(): { first: number; data: Float64Array[] } | null {
    const { hop, sum } = this;
    while (this.next <= this.last) {
      const upTo = this.next + GATE_REACH + this.toneReach;
      if (!this.over && upTo * hop + this.size / 2 > this.known) return null;
      const k = this.next++;
      while (this.firstTaken + this.taken.length <= upTo) this.look();
      while (this.firstHeard + this.heard.length <= k + GATE_REACH) this.judge();
      while (this.firstGates + this.gates.length <= k + EVEN) this.decide();
      this.giveBack(k);
      this.tidy();
      // The looks from `k + 1` on begin a hop later than this one did: what lies before that is complete,
      // once all four that cover it have been through here.
      const first = (k - LAPS / 2) * hop;
      const data = sum.map((x) => {
        const done = x.slice(0, hop);
        x.copyWithin(0, hop);
        x.fill(0, x.length - hop);
        return done;
      });
      if (first + hop > this.first && first >= Math.floor(this.first / hop) * hop) return { first, data };
    }
    return null;
  }

  /** Take the next look at the sound. */
  private look(): void {
    const { size, window, one, work, print } = this;
    const at = (this.firstTaken + this.taken.length) * this.hop;
    const look: Look = this.spareTaken.pop() ?? {
      at,
      re: Array.from({ length: print.channels }, () => new Float64Array(this.bins)),
      im: Array.from({ length: print.channels }, () => new Float64Array(this.bins)),
    };
    look.at = at;
    for (let c = 0; c < print.channels; c++) {
      this.kept.read(c, at - size / 2, size, one);
      // A sample that is no number would be in every sample of the look.
      for (let i = 0; i < size; i++) work[i] = one[i] - one[i] === 0 ? one[i] * window[i] : 0;
      this.fourier.forward(work, look.re[c], look.im[c]);
    }
    this.kept.drop(at + this.hop - size / 2);
    this.taken.push(look);
  }

  /** The prints on both sides of a sample of the file, and how far it is from the one to the other. */
  private placesAt(at: number): [before: NoisePlace, after: NoisePlace, share: number] {
    const { places, rate } = this.print;
    const seconds = at / rate;
    let after = places.findIndex((place) => place.at > seconds);
    if (after < 0) after = places.length;
    const b = places[Math.max(0, after - 1)];
    const a = places[Math.min(places.length - 1, after)];
    return [b, a, a === b ? 0 : (seconds - b.at) / (a.at - b.at)];
  }

  /** Take the tones out of the next look, and hold what is left against the noise. */
  private judge(): void {
    const k = this.firstHeard + this.heard.length;
    const { bins, print, ratio, noise, sums, widths } = this;
    const from = this.taken[k - this.firstTaken];
    const heard: Heard = this.spareHeard.pop() ?? {
      at: 0,
      re: from.re.map(() => new Float64Array(bins)),
      im: from.im.map(() => new Float64Array(bins)),
      near: new Float64Array(bins),
      hiss: new Float64Array(bins),
      wide: new Float64Array(bins),
    };
    heard.at = from.at;
    from.re.forEach((x, c) => heard.re[c].set(x));
    from.im.forEach((x, c) => heard.im[c].set(x));
    const [before, after, way] = this.placesAt(from.at);
    if (way < 1) this.withoutTones(heard, k, before, 1 - way);
    if (way > 0) this.withoutTones(heard, k, after, way);
    ratio.fill(0);
    let count = 0;
    for (let c = 0; c < print.channels; c++) {
      const one = before.levels[c];
      const other = after.levels[c];
      let all = 0;
      for (let b = 0; b < bins; b++) all += noise[b] = one[b] + way * (other[b] - one[b]);
      // Beside a channel with nothing in it the other one is judged alone.
      if (all <= SILENT * this.size) continue;
      const least = (all / bins) * 1e-9;
      const re = heard.re[c];
      const im = heard.im[c];
      for (let b = 0; b < bins; b++) ratio[b] += (re[b] * re[b] + im[b] * im[b]) / (noise[b] + least);
      count++;
    }
    if (count > 1) for (let b = 0; b < bins; b++) ratio[b] /= count;
    // Without any noise there is nothing to take away.
    if (!count) ratio.fill(Infinity);
    for (const of of ['near', 'hiss', 'wide'] as const) {
      if (count) overPitch(ratio, widths[of], sums, heard[of]);
      else heard[of].fill(1e9);
    }
    this.heard.push(heard);
  }

  /** Take the tones of a print out of look `k`, as far as `share` and the strength say. */
  private withoutTones(heard: Look, k: number, place: NoisePlace, share: number): void {
    if (!place.tones.length) return;
    const { rate, channels } = this.print;
    const reach = this.toneReach;
    let stands = this.stands.get(place);
    if (!stands || stands.to < k - reach - 1) {
      const room = 4 * (2 * reach + 1);
      const z = place.tones.map(() => Array.from({ length: channels }, () => new Float64Array(2 * room)));
      stands = { from: k - reach, to: k - reach - 1, z };
      this.stands.set(place, stands);
    }
    const room = stands.z[0][0].length / 2;
    while (stands.to < k + reach) {
      stands.to++;
      // At the end of the room the looks that are still needed move to its beginning.
      if (stands.to - stands.from >= room) {
        const gone = k - reach - stands.from;
        for (const tone of stands.z) for (const z of tone) z.copyWithin(0, 2 * gone);
        stands.from += gone;
      }
      const look = this.taken[stands.to - this.firstTaken];
      const i = stands.to - stands.from;
      place.tones.forEach(({ hz }, t) => {
        for (let c = 0; c < channels; c++) standing(look, c, hz, rate, this.size, stands!.z[t][c], i);
      });
    }
    place.tones.forEach(({ hz, amps }, t) => {
      amps.forEach((amp, c) => {
        if (!amp) return;
        const [r, m] = around(stands.z[t][c], k - reach - stands.from, amp, this.weights);
        takeOut(heard, c, hz, rate, this.size, r * share * this.share, m * share * this.share);
      });
    });
  }

  /** How far each gate of the next look is open, by what is around it. */
  private decide(): void {
    const k = this.firstGates + this.gates.length;
    const { heard, by, bins, depth, sums } = this;
    const middle = k - this.firstHeard;
    overTime(heard, 'near', middle, NEAR_TIME, by.near);
    overTime(heard, 'hiss', middle, NEAR_TIME, by.hiss);
    overTime(heard, 'wide', middle, WIDE_TIME, by.wide);
    const [before, after, way] = this.placesAt(k * this.hop);
    const { near, hiss, wide } = by;
    const { open } = this;
    const down = Math.log(depth);
    for (let b = 0; b < bins; b++) {
      // Noise that comes and goes is not taken down by a gate that would come and go with it.
      const hold = before.holds[b] + way * (after.holds[b] - before.holds[b]);
      const floor = hold === 1 ? depth : Math.exp(down * hold);
      const anybody = rise(wide[b], SOMEBODY, SURELY_SOMEBODY);
      if (anybody === 0 || !(near[b] > 1)) {
        open[b] = floor;
        continue;
      }
      const here = 1 - (1 - rise(near[b], HERE, SURELY_HERE)) * (1 - rise(hiss[b], HISS, SURELY_HISS));
      open[b] = floor + (1 - floor) * anybody * here * (1 - 1 / near[b]);
    }
    // One bin to each side, so that no gate stands alone.
    const evened = this.spareGates.pop() ?? new Float64Array(bins);
    overPitch(open, this.widths.one, sums, evened);
    this.gates.push(evened);
  }

  /** The gates of look `k`, evened out over the looks beside it. */
  private gatesOf(k: number): Float64Array {
    const at = k - this.firstGates;
    const before = this.gates[at - 1];
    const own = this.gates[at];
    const after = this.gates[at + 1];
    const { open } = this;
    for (let b = 0; b < open.length; b++) open[b] = (before[b] + 2 * own[b] + after[b]) / 4;
    return open;
  }

  /** Send look `k` through its gates, and add it to the sound. */
  private giveBack(k: number): void {
    const { work, window, size } = this;
    const gates = this.gatesOf(k);
    const { re, im } = this.heard[k - this.firstHeard];
    // Four windows on top of one another make two: see `windowOf`.
    const by = 2 / LAPS;
    re.forEach((x, c) => {
      const y = im[c];
      for (let b = 0; b < gates.length; b++) {
        x[b] *= gates[b];
        y[b] *= gates[b];
      }
      this.fourier.inverse(x, y, work);
      const sum = this.sum[c];
      for (let i = 0; i < size; i++) sum[i] += work[i] * window[i] * by;
    });
  }

  /** Let go of the looks that nothing goes by any more. */
  private tidy(): void {
    while (this.firstTaken < this.next + EVEN + WIDE_TIME - this.toneReach && this.taken.length) {
      this.spareTaken.push(this.taken.shift()!);
      this.firstTaken++;
    }
    while (this.firstHeard < this.next - GATE_REACH) {
      this.spareHeard.push(this.heard.shift()!);
      this.firstHeard++;
    }
    while (this.firstGates < this.next - EVEN) {
      this.spareGates.push(this.gates.shift()!);
      this.firstGates++;
    }
    const seconds = ((this.next - this.toneReach) * this.hop) / this.print.rate;
    for (const place of this.stands.keys()) {
      const after = this.print.places[this.print.places.indexOf(place) + 1];
      if (after && after.at < seconds) this.stands.delete(place);
    }
  }
}

/** Seconds read beyond what is needed on both sides: the buffer that holds a place can begin this much earlier. */
const SLACK = 0.15;
/** How far (seconds) a read can begin before the first buffer that it gives, and end behind the last. */
export const cleanAhead = (print: NoisePrint): number => cleanReach(print) / print.rate + SLACK;

/** A buffer of the file that waits for its samples to be cleaned. */
interface Waiting {
  of: WrappedAudioBuffer;
  /** The sample of the file that it begins with. */
  index: number;
  data: Float32Array<ArrayBuffer>[];
  /** How many of its samples are there. */
  filled: number;
}

/** A stretch of a read in which the decoded sound goes on without a gap that matters. */
interface Series {
  cleaner: Cleaner | null;
  /** What came before the first buffer that is wanted, and is only needed around it. */
  before: { index: number; data: Float32Array[] }[];
  /** The time of the first of the buffers that follow one another, the sample it was placed on, and how many have followed. */
  origin: number;
  placed: number;
  counted: number;
}

/**
 * The sound of a file without its noise, read as `Sound` is read. It gives the buffers the file gives,
 * at their times and as long as they are, and each of them once the file has been read a little further.
 */
export class Cleaned implements Sounding {
  /**
   * `start` is the file's time zero in the timestamps of `sound` (the asset's `audioStart`).
   * `strength` is above 0, up to 100. `make` wraps the samples of one buffer, which are its to keep, in
   * what the mixer plays. `turn`, where given, is awaited between two decoded buffers.
   */
  constructor(
    private readonly sound: Sounding,
    private readonly start: number,
    private readonly print: NoisePrint,
    private readonly strength: number,
    private readonly make: (channels: Float32Array<ArrayBuffer>[], rate: number) => AudioBuffer,
    private readonly turn?: () => Promise<void>,
  ) {}

  get rate(): number | null {
    return this.sound.rate;
  }

  /**
   * The buffers that hold seconds `[from, to)`, in the timestamps of the file. Sound of another rate or
   * with other channels than the print was taken from is given as it is: a file that changes on the way
   * has a print for most of it.
   */
  async *buffers(
    from = -Infinity,
    to = Infinity,
    report?: (trouble: SoundTrouble) => void,
    read?: { failing: boolean },
  ): AsyncGenerator<WrappedAudioBuffer, void, unknown> {
    const { rate, channels } = this.print;
    const reach = cleanReach(this.print);
    const ahead = cleanAhead(this.print);
    let asked = from - ahead;
    // A read that turns out to begin too late is given up for one that begins earlier, before anything
    // was given. What it could not decode is told of by the one that follows.
    let unsaid: SoundTrouble[] | null = [];
    const tell = (trouble: SoundTrouble): void => {
      if (unsaid) unsaid.push(trouble);
      else report?.(trouble);
    };
    const commit = (): void => {
      const kept = unsaid;
      unsaid = null;
      kept?.forEach((trouble) => report?.(trouble));
    };
    let series: Series | null = null;
    const waiting: Waiting[] = [];
    try {
      for (let again = true; again;) {
        again = false;
        const decode = this.sound.buffers(
          asked > -Infinity ? asked : undefined,
          to < Infinity ? to + ahead : undefined,
          tell,
          read,
        );
        for await (const wb of decode) {
          const { buffer, timestamp } = wb;
          const wanted = timestamp + buffer.length / buffer.sampleRate > from && timestamp < to;
          if (buffer.sampleRate !== rate || buffer.numberOfChannels !== channels) {
            commit();
            if (series) yield* this.end(series, waiting);
            series = null;
            if (wanted) yield wb;
            continue;
          }
          let index: number = series ? series.placed + series.counted : 0;
          // Buffers follow one another to the sample, whatever the rounding of their times says: see
          // `Retimed.buffers`, which places them in the same way.
          if (!series || !(Math.abs((timestamp - series.origin) * rate - series.counted) < 1.5)) {
            const at = sampleAt((timestamp - this.start) * rate);
            // Two sounds this far apart know nothing of one another.
            if (series && at - index > 2 * reach) {
              yield* this.end(series, waiting);
              series = null;
            }
            series ??= { cleaner: null, before: [], origin: 0, placed: 0, counted: 0 };
            series.origin = timestamp;
            series.placed = index = at;
            series.counted = 0;
          }
          series.counted += buffer.length;
          const data = Array.from({ length: channels }, (_, c) => buffer.getChannelData(c));
          if (wanted && !series.cleaner) {
            const needs = this.start + (index - reach) / rate;
            // Only of a file whose buffers are longer than any that is known of.
            if (unsaid && needs < asked && timestamp <= from) {
              asked = needs;
              again = true;
              unsaid = [];
              series = null;
              break;
            }
            series.cleaner = new Cleaner(this.print, this.strength, index, Infinity);
            for (const one of series.before) series.cleaner.push(one.index, one.data);
            series.before = [];
          }
          if (wanted) commit();
          if (series.cleaner) series.cleaner.push(index, data);
          else series.before.push({ index, data });
          if (wanted) {
            const room = data.map((x) => new Float32Array(x.length));
            waiting.push({ of: wb, index, data: room, filled: 0 });
          }
          yield* this.give(series, waiting);
          // The file is only read on for what waits.
          if (!waiting.length && timestamp >= to) return;
          await this.turn?.();
        }
      }
      if (series) yield* this.end(series, waiting);
    } finally {
      commit();
    }
  }

  /** The sound of a series is over: what still waits of it needs no more of the file. */
  private *end(series: Series, waiting: Waiting[]): Generator<WrappedAudioBuffer, void, unknown> {
    series.cleaner?.finish();
    yield* this.give(series, waiting);
  }

  /** Put what is clean where it belongs, and give the buffers that are complete with it. */
  private *give({ cleaner }: Series, waiting: Waiting[]): Generator<WrappedAudioBuffer, void, unknown> {
    while (cleaner && waiting.length) {
      const got = cleaner.take();
      if (!got) return;
      const end = got.first + got.data[0].length;
      for (const one of waiting) {
        const length = one.data[0].length;
        const from = Math.max(one.index, got.first);
        const to = Math.min(one.index + length, end);
        if (from >= to) continue;
        for (let c = 0; c < one.data.length; c++)
          one.data[c].set(got.data[c].subarray(from - got.first, to - got.first), from - one.index);
        one.filled = to - one.index;
      }
      while (waiting.length && waiting[0].filled === waiting[0].data[0].length) {
        const { of, data } = waiting.shift()!;
        const { timestamp, duration } = of;
        yield { buffer: this.make(data, this.print.rate), timestamp, duration };
      }
    }
  }
}
