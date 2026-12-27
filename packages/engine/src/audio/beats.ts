/**
 * Finds the beats of a song: where somebody would tap a foot, and which of the taps begin a bar.
 *
 * A song goes through `SongMeter` once, from beginning to end, and what is kept of it is how loud each
 * band of pitch is a hundred times a second and which notes sound. `beatsOf` then goes in four steps.
 * Where many bands grow louder at once something begins (`beginnings`); how far apart beginnings
 * come again tells the tempo, second for second, and a tempo that wanders or changes is followed
 * (`tempoAlong`); along that tempo the best chain of beginnings is looked for (`chain`), which goes
 * on evenly over beats on which nothing is played; and of the chains twice and half as fast, and the
 * other ones that fit the same song, the one is taken that is most like a beat (`likeness`).
 *
 * Whether a foot goes at 75 or at 150 is a matter of taste for many a song. So this is made to be right
 * but for that, and whoever disagrees makes it twice or half as fast (`beats.ts` in packages/core).
 */
import type { Beats } from '@tandem/core';
import { Fourier } from './fourier';

/** Looks a second. */
const LOOKS = 100;
/** Seconds of sound in a look, about. */
const LOOK = 0.024;
/** The notes are looked for in four times as much, where low ones can be told apart, every so many looks. */
const NOTES_EVERY = 4;
/** Hz: where the lowest band of pitch begins and the highest ends. Each is a sixth of an octave or `NARROWEST` wide. */
const [LOWEST, HIGHEST, NARROWEST] = [25, 11000, 45];
/** Hz: drums and basses play below, and between the two the voices of most instruments. */
const [LOW, HIGH] = [160, 2500];
/** Decibels from the softest to the loudest a byte holds. */
const DEPTH = 96;

const EDGES: number[] = [LOWEST];
while (EDGES[EDGES.length - 1] < HIGHEST) {
  const from = EDGES[EDGES.length - 1];
  EDGES.push(Math.max(from + NARROWEST, from * 2 ** (1 / 6)));
}
const BANDS = EDGES.length - 1;

/** What is kept of a song that was listened to. */
export interface SongPrint {
  /** `BANDS` bytes a look: how loud each band is, 0 for nothing. */
  levels: Uint8Array;
  /** Twelve numbers for every `NOTES_EVERY` looks: how much each note of the octave sounds. */
  notes: Float32Array;
  seconds: number;
}

/** Bytes or numbers that grow, however long the song is. */
class Growing<T extends Uint8Array | Float32Array> {
  private length = 0;
  constructor(private held: T) {}

  room(more: number): T {
    if (this.length + more > this.held.length) {
      const next = new (this.held.constructor as new (length: number) => T)(2 * this.held.length + more);
      next.set(this.held);
      this.held = next;
    }
    this.length += more;
    return this.held.subarray(this.length - more, this.length) as T;
  }

  all(): T {
    return this.held.slice(0, this.length) as T;
  }
}

/** Takes the print of a song, given to it one piece after the other. */
export class SongMeter {
  private readonly levels = new Growing(new Uint8Array(BANDS * LOOKS * 60));
  private readonly notes = new Growing(new Float32Array((12 * LOOKS * 60) / NOTES_EVERY));
  private readonly short: Fourier;
  private readonly long: Fourier;
  /** The last samples, as many as the long look takes, written round and round. */
  private readonly held: Float64Array;
  private readonly seen: [Float64Array, Float64Array];
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  /** For each band the bins it goes over, from the first to the one after the last. */
  private readonly bins: [number, number][];
  /** Which note of the octave each bin of the long look is, or -1. */
  private readonly note: Int8Array;
  private count = 0;
  private looks = 0;

  constructor(private readonly rate: number) {
    const size = 2 ** Math.round(Math.log2(LOOK * rate));
    this.short = new Fourier(size);
    this.long = new Fourier(4 * size);
    this.held = new Float64Array(4 * size);
    this.seen = [new Float64Array(size), new Float64Array(4 * size)];
    this.re = new Float64Array(this.long.bins);
    this.im = new Float64Array(this.long.bins);
    const top = this.short.bins;
    this.bins = EDGES.slice(1).map((to, b) => {
      const from = Math.min(top, Math.max(1, Math.round((EDGES[b] * size) / rate)));
      return [from, Math.min(top, Math.max(from + 1, Math.round((to * size) / rate)))];
    });
    this.note = Int8Array.from({ length: this.long.bins }, (_, k) => {
      const hz = (k * rate) / (4 * size);
      return hz < 60 || hz > 2000 ? -1 : (Math.round(12 * Math.log2(hz / 55)) + 1200) % 12;
    });
  }

  push(samples: Float32Array): void {
    const { held } = this;
    for (let i = 0; i < samples.length;) {
      // The look `n` has its middle at (n + 1/2) / LOOKS seconds, and wants half its length after that.
      const wants = Math.round(((this.looks + 0.5) / LOOKS) * this.rate) + held.length / 2;
      const to = Math.min(samples.length, i + wants - this.count);
      // A decoder that breaks can give what is no number.
      for (; i < to; i++) held[this.count++ % held.length] = Number.isFinite(samples[i]) ? samples[i] : 0;
      if (this.count === wants) this.look();
    }
  }

  print(): SongPrint {
    const seconds = this.count / this.rate;
    const none = new Float32Array(this.held.length);
    const all = Math.ceil(seconds * LOOKS - 0.5);
    while (this.looks < all) {
      const wants = Math.round(((this.looks + 0.5) / LOOKS) * this.rate) + this.held.length / 2;
      this.push(none.subarray(0, Math.min(none.length, wants - this.count)));
    }
    return { levels: this.levels.all(), notes: this.notes.all(), seconds };
  }

  /** What the middle of the held samples has in it, by `fourier`, into `re` and `im`. */
  private see(fourier: Fourier, seen: Float64Array): void {
    const { held, count, re, im } = this;
    const lead = (held.length - seen.length) / 2;
    for (let k = 0; k < seen.length; k++)
      seen[k] = held[(count + lead + k) % held.length] * Math.sin((Math.PI * (k + 0.5)) / seen.length) ** 2;
    fourier.forward(seen, re, im);
  }

  private look(): void {
    const { re, im, bins, note } = this;
    this.see(this.short, this.seen[0]);
    const levels = this.levels.room(BANDS);
    // Power by the length of the look squared, so that it says the same at every sample rate.
    const by = (4 / this.short.size) ** 2;
    for (let b = 0; b < BANDS; b++) {
      const [from, to] = bins[b];
      let sum = 0;
      for (let k = from; k < to; k++) sum += re[k] * re[k] + im[k] * im[k];
      const db = 10 * Math.log10((sum * by) / Math.max(1, to - from) + 1e-20);
      levels[b] = Math.max(0, Math.min(255, Math.round((255 * (db + DEPTH)) / DEPTH)));
    }
    if (this.looks % NOTES_EVERY === 0) {
      this.see(this.long, this.seen[1]);
      const notes = this.notes.room(12);
      for (let k = 0; k < note.length; k++) if (note[k] >= 0) notes[note[k]] += Math.hypot(re[k], im[k]);
    }
    this.looks++;
  }
}

// ─────────────────────────────────────────────────────────────── beginnings ──

/** How much begins at each look: among the low notes, and in all of what sounds. */
interface Beginnings {
  low: Float64Array;
  all: Float64Array;
}

/** Sums of `x` up to each place, so that a mean over any stretch costs nothing. */
function sums(x: ArrayLike<number>, of: (v: number) => number = (v) => v): Float64Array {
  const out = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) out[i + 1] = out[i] + of(x[i]);
  return out;
}

const meanOf = (s: Float64Array, from: number, to: number): number =>
  to > from ? (s[to] - s[from]) / (to - from) : 0;

/** Decibels under the loud places of a song from which on its bands say something. */
const SOFT = 40;
/** Looks to either side by which each part of the pitches is made as loud as it is elsewhere, and what is steady is taken off. */
const [EVENED, STEADY] = [500, 40];

function beginnings({ levels }: SongPrint): Beginnings {
  const n = levels.length / BANDS;
  // How loud the loud places are, of all the bands together.
  const loud = new Float64Array(n);
  for (let i = 0; i < n; i++)
    for (let b = 0; b < BANDS; b++) loud[i] = Math.max(loud[i], levels[i * BANDS + b]);
  const top = loud.slice().sort()[Math.floor(0.95 * n)] ?? 0;
  const floor = top - (SOFT * 255) / DEPTH;
  // Louder than two looks ago, in the band or beside it: a note that wavers does not begin anew.
  const parts = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  for (let i = 2; i < n; i++) {
    for (let b = 0; b < BANDS; b++) {
      const now = levels[i * BANDS + b];
      if (now <= floor) continue;
      const at = (i - 2) * BANDS + b;
      const was = Math.max(levels[at], b ? levels[at - 1] : 0, b + 1 < BANDS ? levels[at + 1] : 0, floor);
      if (now > was) parts[EDGES[b] < LOW ? 0 : EDGES[b] < HIGH ? 1 : 2][i] += now - was;
    }
  }
  // A bass drum is one or two bands and a cymbal twenty, and both count.
  const all = new Float64Array(n);
  for (const part of parts) {
    const s = sums(part, (v) => v * v);
    const least = 0.05 * meanOf(s, 0, n) + 1e-9;
    for (let i = 0; i < n; i++) {
      part[i] /= Math.sqrt(meanOf(s, Math.max(0, i - EVENED), Math.min(n, i + EVENED)) + least);
      all[i] += part[i];
    }
  }
  const s = sums(all);
  for (let i = 0; i < n; i++)
    all[i] = Math.max(0, all[i] - meanOf(s, Math.max(0, i - STEADY), Math.min(n, i + STEADY + 1)));
  return { low: parts[0], all };
}

// ──────────────────────────────────────────────────────────────────── tempo ──

/** Beats a minute that are looked for, and how many steps there are to an octave of them. */
const [SLOWEST, FASTEST, STEPS] = [50, 220, 72];
const TEMPI = Array.from(
  { length: Math.floor(Math.log2(FASTEST / SLOWEST) * STEPS) },
  (_, i) => SLOWEST * 2 ** (i / STEPS),
);
/** Looks by which the tempo is told, and from one time it is told to the next. */
const [HEARD, STEP] = [1000, 100];
/** Beats after which the same is expected again, and how much each says. */
const AGAIN = [
  [1, 1],
  [2, 0.8],
  [3, 0.5],
  [4, 0.8],
];
/** What a step of the tempo from one second to the next costs, how many it may take, and what any other jump costs. */
const [DRIFT, FAR, JUMP] = [0.02, 6, 0.6];

/** The tempo at each second of a song, and how much alike it is one beat and more later: 1 is wholly. */
function tempoAlong({ all }: Beginnings): { path: number[]; alike: number } {
  const n = all.length;
  const smooth = Float64Array.from(
    all,
    (v, i) => 0.25 * (all[i - 1] ?? 0) + 0.5 * v + 0.25 * (all[i + 1] ?? 0),
  );
  const longest = Math.ceil((4 * 60 * LOOKS) / SLOWEST) + 1;
  const times = Math.max(1, Math.ceil(n / STEP));
  const like = new Float64Array(longest + 1);
  const from: Int16Array[] = [];
  const told: number[][] = [];
  let best = new Float64Array(TEMPI.length);
  for (let t = 0; t < times; t++) {
    const a = Math.max(0, Math.min(n - HEARD, Math.round((t + 0.5) * STEP - HEARD / 2)));
    const b = Math.min(n, a + HEARD);
    let mean = 0;
    for (let i = a; i < b; i++) mean += smooth[i] / (b - a);
    for (let lag = 0; lag <= longest; lag++) {
      let sum = 0;
      for (let i = a; i + lag < b; i++) sum += (smooth[i] - mean) * (smooth[i + lag] - mean);
      like[lag] = sum / Math.max(1, b - a - lag / 2);
    }
    const again = TEMPI.map((bpm) => {
      let sum = 0;
      for (const [beats, says] of AGAIN) {
        const lag = (beats * 60 * LOOKS) / bpm;
        const i = Math.floor(lag);
        sum += says * Math.max(0, like[i] + (lag - i) * (like[i + 1] - like[i]));
      }
      return sum / (like[0] + 1e-9);
    });
    told.push(again);
    let top = 0;
    for (let k = 1; k < best.length; k++) if (best[k] > best[top]) top = k;
    const next = new Float64Array(TEMPI.length);
    const came = new Int16Array(TEMPI.length);
    for (let k = 0; k < next.length; k++) {
      let [most, by] = [best[top] - JUMP, top];
      for (let j = Math.max(0, k - FAR); j <= Math.min(next.length - 1, k + FAR); j++) {
        const v = best[j] - DRIFT * Math.abs(j - k);
        if (v > most) [most, by] = [v, j];
      }
      next[k] = most + again[k] * Math.exp(-0.5 * Math.log2(TEMPI[k] / MIDDLE) ** 2);
      came[k] = by;
    }
    from.push(came);
    best = next;
  }
  let k = best.indexOf(Math.max(...best));
  const path: number[] = [];
  const alike: number[] = [];
  const most = AGAIN.reduce((sum, [, says]) => sum + says, 0);
  for (let t = times - 1; t >= 0; t--) {
    path.push(TEMPI[k]);
    alike.push(told[t][k] / most);
    k = from[t][k];
  }
  return { path: kept(path.reverse()), alike: middle(alike) };
}

/**
 * A song that jumps from one tempo to one of its `KIN` has not changed, only what is heard of it: that
 * is undone, the way it was counted for the longest time.
 */
function kept(path: readonly number[]): number[] {
  const by = [1];
  for (let t = 1; t < path.length; t++) {
    const jump = path[t] / path[t - 1];
    const kin = Math.abs(jump - 1) > 0.1 ? KIN.find((times) => Math.abs(jump / times - 1) < 0.018) : 1;
    by.push(by[t - 1] * (kin ?? 1));
  }
  const usual = middle(by);
  return path.map((bpm, t) => (bpm * usual) / by[t]);
}

// ──────────────────────────────────────────────────────────────── the chain ──

/** What it costs a beat to come sooner or later than the tempo says, by the square of how much. */
const EVENLY = 100;

/** The looks at which the beats are when they go by `path`, `times` as fast. */
function chain({ all }: Beginnings, path: readonly number[], times: number): number[] {
  const n = all.length;
  let power = 0;
  for (const v of all) power += v * v;
  const by = 1 / (Math.sqrt(power / Math.max(1, n)) + 1e-9);
  const best = new Float64Array(n);
  const from = new Int32Array(n).fill(-1);
  let costs = new Float64Array(0);
  let least = 0;
  let last = 0;
  for (let i = 0; i < n; i++) {
    const period = (60 * LOOKS) / (path[Math.min(path.length - 1, Math.floor(i / STEP))] * times);
    if (period !== last) {
      last = period;
      least = Math.ceil(0.6 * period);
      costs = Float64Array.from(
        { length: Math.floor(1.6 * period) - least + 1 },
        (_, k) => EVENLY * Math.log((least + k) / period) ** 2,
      );
    }
    let [most, was] = [0, -1];
    for (let k = 0; k < costs.length && i - least - k >= 0; k++) {
      const v = best[i - least - k] - costs[k];
      if (v > most) [most, was] = [v, i - least - k];
    }
    best[i] = by * (0.3 * (all[i - 1] ?? 0) + 0.4 * all[i] + 0.3 * (all[i + 1] ?? 0)) + most;
    from[i] = was;
  }
  let i = n - 1;
  for (let k = Math.max(0, n - Math.ceil(last)); k < n; k++) if (best[k] > best[i]) i = k;
  const out: number[] = [];
  for (; i >= 0; i = from[i]) out.push(i);
  return out.reverse();
}

// ───────────────────────────────────────────────────────────────── likeness ──

/** Most songs are about this fast, in beats a minute, and so many octaves from it are not rare. */
const [MIDDLE, WIDE] = [126, 0.95];
/** The beats a minute that are given. */
const [LEAST, MOST] = [58, 208];
/** The other tempi that one song fits: what is found can be every second beat, or three for two. */
const KIN = [1, 1 / 2, 2, 2 / 3, 3 / 2, 1 / 3, 3, 3 / 4, 4 / 3];

/** The most that begins within two looks of `at`. */
function peak(x: Float64Array, at: number): number {
  let most = 0;
  for (let i = Math.max(0, Math.round(at) - 2); i <= Math.min(x.length - 1, Math.round(at) + 2); i++)
    if (x[i] > most) most = x[i];
  return most;
}

const middle = (x: readonly number[]): number => x.slice().sort((a, b) => a - b)[x.length >> 1];

const average = (x: readonly number[]): number => x.reduce((sum, v) => sum + v, 0) / Math.max(1, x.length);

/** How much like the beats of this song `chained` is: more is more. */
function likeness({ all }: Beginnings, chained: readonly number[], bpm: number): number {
  const on = chained.map((i) => peak(all, i));
  const strength = average(on);
  const between = (part: number): number =>
    average(chained.slice(1).map((i, k) => peak(all, chained[k] + part * (i - chained[k])))) / strength;
  const half = between(1 / 2);
  const third = (between(1 / 3) + between(2 / 3)) / 2;
  const even = average(on.filter((_, k) => k % 2 === 0));
  const odd = average(on.filter((_, k) => k % 2 === 1));
  // Every second one weaker, and nothing between them: these are twice as many as there are beats.
  const taken = (Math.abs(even - odd) / (even + odd)) * Math.max(0, 1 - half);
  const steps = chained.slice(1).map((i, k) => Math.log2(i - chained[k]));
  const uneven = average(steps.slice(1).map((s, k) => Math.abs(s - steps[k])));
  const clear = strength / (all.reduce((sum, v) => sum + v, 0) / all.length);
  return (
    Math.log(clear) -
    0.5 * (Math.log2(bpm / MIDDLE) / WIDE) ** 2 -
    1.9 * Math.max(0, half - 0.9) -
    4.5 * Math.max(0, third - 0.24) -
    0.6 * taken -
    6 * uneven
  );
}

// ───────────────────────────────────────────────────────────────── the bars ──

/** Beats a bar may have, and by how many of its own errors the first must be ahead of every other. */
const METERS = [4, 3];
const TOLD = 3.5;
/** What it costs that a bar is longer or shorter than the others, in the same measure. */
const ODD_BAR = 6;

/** Numbers as so many times their usual distance from what is usual. */
function measured(x: readonly number[]): number[] {
  const mean = average(x);
  const spread = Math.sqrt(average(x.map((v) => (v - mean) ** 2))) + 1e-9;
  return x.map((v) => Math.max(-2, Math.min(4, (v - mean) / spread)));
}

/**
 * How much each of `looks` is like the first beat of a bar. Chords change there and the bass and its
 * drum are heard there, more often than on any other beat of the bar. `begin` are the ones after a pause.
 */
function firstness(
  { notes }: SongPrint,
  { low, all }: Beginnings,
  looks: readonly number[],
  begin: ReadonlySet<number>,
): number[] {
  const many = notes.length / 12;
  const sung = looks.map((from, k) => {
    const to = Math.min(looks[k + 1] ?? Infinity, from + 2 * LOOKS);
    const out = new Array<number>(12).fill(0);
    // Not the beat itself, where a drum has all notes, and the ones before still sound.
    const first = Math.ceil((from + 0.2 * (to - from)) / NOTES_EVERY);
    for (let i = first; i < Math.min(many, to / NOTES_EVERY); i++)
      for (let note = 0; note < 12; note++) out[note] += notes[i * 12 + note];
    const mean = average(out);
    const size = Math.hypot(...out.map((v) => v - mean)) + 1e-9;
    return out.map((v) => (v - mean) / size);
  });
  const other = looks.map((_, k) =>
    !k || begin.has(k) ? 0 : 1 - sung[k].reduce((sum, v, note) => sum + v * sung[k - 1][note], 0),
  );
  const [chord, bass, any] = [
    measured(other),
    measured(looks.map((i) => peak(low, i))),
    measured(looks.map((i) => peak(all, i))),
  ];
  return looks.map((_, k) => chord[k] + 0.6 * bass[k] + 0.2 * any[k]);
}

/** Which of the beats begin a bar, or none where that cannot be told, by how much each is like it. */
function firstsOf(says: readonly number[], begin: ReadonlySet<number>): number[] {
  const told = METERS.map((meter) => {
    // The place in the bar of every beat, along which it says the most.
    const from: number[][] = [];
    let best = new Array<number>(meter).fill(0);
    says.forEach((v, k) => {
      const top = best.indexOf(Math.max(...best));
      const free = begin.has(k);
      const came = best.map((_, place) => {
        const usual = (place + meter - 1) % meter;
        return free || best[top] - ODD_BAR > best[usual] ? top : usual;
      });
      best = came.map((was, place) => {
        const usual = was === (place + meter - 1) % meter;
        return best[was] - (free || usual ? 0 : ODD_BAR) + (place ? 0 : v);
      });
      from.push(came);
    });
    const places: number[] = [];
    for (let k = says.length - 1, place = best.indexOf(Math.max(...best)); k >= 0; k--) {
      places.push(place);
      place = from[k][place];
    }
    places.reverse();
    const by = Array.from({ length: meter }, (_, place) => says.filter((_, k) => places[k] === place));
    const spread = Math.sqrt(average(by.flatMap((list) => list.map((v) => (v - average(list)) ** 2))));
    const next = Math.max(...by.slice(1).map(average));
    const sure = (average(by[0]) - next) / (spread * Math.sqrt((2 * meter) / says.length) + 1e-9);
    return { sure, places };
  });
  const best = told.reduce((a, b) => (b.sure > a.sure ? b : a));
  return best.sure > TOLD ? best.places.flatMap((place, k) => (place ? [] : [k])) : [];
}

// ─────────────────────────────────────────────────────────────── all of that ──

/**
 * How much alike a song has to be one beat later. Speech, applause, waves and noise come to 0.04 to 0.07,
 * and what has a beat to 0.15 and more, but for a few strings that slow down and hurry as they like.
 */
const ALIKE = 0.1;
/** Seconds of sound without which no tempo can be told. */
const SHORT = 4;
/** The part of the usual strength under which nothing is played on a beat. */
const NOTHING = 0.15;
/** Beats in a row on which nothing is played before that is a pause and no longer a stop in the song. */
const STOP = 8;
/** Seconds after something has begun until the look that says so. */
const LATE = 0.0045;
/** Beats to either side along which each is made even, and by how many seconds it may be moved for it. */
const [ALONG, MOVED] = [4, 0.015];

/** The beats of a song, or null where there is nothing that a foot could go with. */
export function beatsOf(print: SongPrint): Beats | null {
  if (print.seconds < SHORT) return null;
  const heard = beginnings(print);
  if (!heard.all.some((v) => v > 0)) return null;
  const { path, alike } = tempoAlong(heard);
  if (alike < ALIKE * Math.max(1, HEARD / LOOKS / print.seconds)) return null;
  const usual = middle(path);
  let best: { looks: number[]; score: number } | null = null;
  for (const times of KIN) {
    const bpm = usual * times;
    if (bpm < LEAST || bpm > MOST) continue;
    const looks = chain(heard, path, times);
    if (looks.length < 6) continue;
    const score = likeness(heard, looks, bpm);
    if (!best || score > best.score) best = { looks, score };
  }
  if (!best) return null;
  const { looks, begin } = played(heard, onTheBeat(print, heard, best.looks));
  if (looks.length < 6) return null;
  const at = evened(looks, begin).map((s) => Math.max(0, Math.round(1000 * s)));
  const after = new Set(begin);
  return { at, ones: firstsOf(firstness(print, heard, looks, after), after) };
}

/**
 * `looks`, or the places half way between them: of a song that is counted at half its speed, the beats
 * one and three and not two and four, which are the louder ones where a snare drum is on them.
 */
function onTheBeat(print: SongPrint, heard: Beginnings, looks: number[]): number[] {
  const between = looks.slice(1).map((i, k) => (looks[k] + i) / 2);
  if (average(between.map((i) => peak(heard.all, i))) < 0.4 * average(looks.map((i) => peak(heard.all, i))))
    return looks;
  const both = looks.flatMap((i, k) => (k < between.length ? [i, between[k]] : [i]));
  const says = firstness(print, heard, both, new Set());
  const [on, off] = [0, 1].map((odd) => says.filter((_, k) => k % 2 === odd));
  const spread = Math.sqrt(average([on, off].flatMap((x) => x.map((v) => (v - average(x)) ** 2))));
  if (average(off) - average(on) <= TOLD * spread * Math.sqrt(2 / off.length)) return looks;
  // At either end there is one more.
  const [first, last] = [
    2 * looks[0] - between[0],
    2 * looks[looks.length - 1] - between[between.length - 1],
  ];
  return [first, ...between, last].filter((i) => i >= 0 && i < heard.all.length);
}

/**
 * The beats on which the song goes on, and which of them are the first after a pause. The chain goes
 * through a pause as if there was none, and is stretched there until it fits what comes after it.
 */
function played({ all }: Beginnings, looks: readonly number[]): { looks: number[]; begin: number[] } {
  const on = looks.map((i) => peak(all, i));
  const least = NOTHING * middle(on);
  const step = looks.slice(1).map((i, k) => i - looks[k]);
  const usual = middle(step);
  const out: number[] = [];
  const begin: number[] = [];
  for (let k = 0; k < looks.length;) {
    let end = k;
    while (end < looks.length && on[end] <= least) end++;
    if (end === k) {
      out.push(looks[k++]);
      continue;
    }
    const inside = k > 0 && end < looks.length;
    const beats = inside ? (looks[end] - looks[k - 1]) / (end - k + 1) / usual : 0;
    // In a stop everybody goes on counting, and comes in again on the beat.
    if (inside && end - k <= STOP && (end - k < 3 || Math.abs(Math.log2(beats)) < 0.06))
      out.push(...looks.slice(k, end));
    else begin.push(out.length);
    k = end;
  }
  return { looks: out, begin: [...new Set([0, ...begin])].filter((k) => k < out.length) };
}

/** Seconds of the beats, each on the line through those around it where they go evenly. */
function evened(looks: readonly number[], begin: readonly number[]): number[] {
  const seconds = looks.map((i) => (i + 0.5) / LOOKS - LATE);
  return seconds.map((s, k) => {
    const first = begin.reduce((a, b) => (b <= k ? b : a), 0);
    const end = begin.find((b) => b > k) ?? looks.length;
    const reach = Math.min(ALONG, k - first, end - 1 - k);
    if (reach < 1) return s;
    let sum = 0;
    for (let i = k - reach; i <= k + reach; i++) sum += seconds[i];
    const even = sum / (2 * reach + 1);
    return Math.abs(even - s) < MOVED ? even : s;
  });
}
