/**
 * Listens to whole files for what can only be told of all of a file. It goes on beside everything else,
 * with the arithmetic in a worker, and can be given up at any moment.
 *
 * `alignFiles` lines files up by their sound: it listens to each of them once, compares them, and says on
 * what clock they all lie (`align.ts`). What is to become of the clips with these files is worked out in
 * packages/core (`planAlign`). `findBeats` finds the beats of a song (`beats.ts`), to be kept with the file.
 */
import type { Beats, ID, Lined } from '@tandem/core';
import type { MediaLibrary, OpenMedia } from '../media/library';
import { pageTurn } from '../turn';
import {
  type AlignWorks,
  type Doubt,
  type Ear,
  type Laid,
  type Match,
  type Place,
  type Run,
  type Sample,
  type SoundPrint,
  matchOf,
} from './align';
import { Patiently, unlessAborted } from './graph';
import { type EarAnswer, type EarAsk, type EarJob, Hands } from './hands';
import type { Sounding } from './retimed';
import { Sound, soundEnd, type SoundTrouble } from './sound';

// ─────────────────────────────────────────────────────────────── the worker ──

/** Once it is found that no worker starts here, none is tried again. */
let lost = false;

/** One worker, or the page where there is none. It ends with `close`. */
class Works implements AlignWorks {
  private worker: Worker | null = null;
  private hands: Hands | null = null;
  private numbers = 0;
  /** Why nothing more is done here, once that is so. */
  private closed: { reason: unknown } | null = null;
  private readonly asked = new Map<
    number,
    { made: (made: unknown) => void; failed: (err: unknown) => void }
  >();

  constructor() {
    if (lost || typeof Worker === 'undefined') return;
    try {
      this.worker = new Worker(new URL('./align.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      lost = true;
      return;
    }
    this.worker.onmessage = ({ data: { number, made } }: MessageEvent<EarAnswer>) => {
      this.asked.get(number)?.made(made);
      this.asked.delete(number);
    };
    // The script did not load, or it broke. What it had heard is gone, so this begins again without it.
    this.worker.onerror = () => {
      lost = true;
      this.close(new WorkerLost());
    };
  }

  async do(job: EarJob, given: Transferable[] = []): Promise<unknown> {
    if (this.closed) throw this.closed.reason;
    if (!this.worker) {
      await pageTurn();
      return (this.hands ??= new Hands()).do(job);
    }
    const number = ++this.numbers;
    return new Promise((made, failed) => {
      this.asked.set(number, { made, failed });
      this.worker!.postMessage({ number, job } satisfies EarAsk, given);
    });
  }

  places(a: SoundPrint, b: SoundPrint): Promise<Place[]> {
    return this.do({ what: 'places', a, b }) as Promise<Place[]>;
  }

  laid(a: Sample, b: Sample, reach: number, rate: number): Promise<Laid> {
    return this.do({ what: 'laid', a, b, reach, rate }, [
      a.samples.buffer,
      b.samples.buffer,
    ]) as Promise<Laid>;
  }

  /** What is under way ends at once, with `reason`. */
  close(reason: unknown): void {
    this.closed ??= { reason };
    this.worker?.terminate();
    for (const { failed } of this.asked.values()) failed(reason);
    this.asked.clear();
  }
}

class WorkerLost extends Error {}

// ──────────────────────────────────────────────────────────────── the files ──

/** The page gets a turn after so many milliseconds of listening. */
const SLICE_MS = 6;
/** Seconds of sound that are handed to the worker at a time, and how many of these may wait there. */
const HANDED = 2;
const WAITING = 4;
/** Seconds of silence, at the most, that a hole in a file is taken for. */
const HOLE = 3600;
/** The share of the work that is done when all have been listened to. */
const LISTENED = 0.85;

/** What was heard of each file of a library, for as long as it is that same file. */
const heard = new WeakMap<MediaLibrary, Map<ID, { of: OpenMedia; print: SoundPrint }>>();

interface OpenEar extends Ear {
  id: ID;
}

/**
 * Why a file cannot be lined up at all: it is not there, it cannot be read, or there is no sound in it that
 * can be played here.
 */
export type NoEar = 'missing' | 'unreadable' | 'silent';

const notHere = (media: string): NoEar => (media === 'unreadable' ? 'unreadable' : 'missing');

/** A file opens, and nothing of its sound can be decoded: that is not silence. */
class NothingDecoded extends Error {
  constructor() {
    super('Nothing of its sound could be decoded.');
  }
}

/** Why listening to a file came to nothing, which failed with `err`. */
const whyFailed = (media: OpenMedia, err: unknown): NoEar =>
  media.local || err instanceof NothingDecoded ? 'unreadable' : 'missing';

function soundOf(library: MediaLibrary, media: OpenMedia): Sounding {
  const own = new Sound(media.assetId, media.audio!, () => media.offPage, soundEnd(media));
  return library.patience && !media.local ? new Patiently(own, library.patience) : own;
}

/** One channel of what is in `buffer` from its sample `from` to `to`. */
function mixed(buffer: AudioBuffer, from: number, to: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.max(0, to - from));
  const { numberOfChannels: channels } = buffer;
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += data[from + i] / channels;
  }
  return out;
}

/** The sound of a file from one second of a clip to another, with silence where there is none. */
async function readOf(sound: Sounding, start: number, from: number, to: number): Promise<Sample | null> {
  let out: Sample | null = null;
  if (to <= 0) return null;
  for await (const { buffer, timestamp } of sound.buffers(start + Math.max(0, from), start + to, () => {})) {
    const { sampleRate: rate, length } = buffer;
    out ??= { samples: new Float32Array(Math.round((to - from) * rate)), rate };
    if (rate !== out.rate) break;
    const at = Math.round((timestamp - start - from) * rate);
    const [first, end] = [Math.max(0, -at), Math.min(length, out.samples.length - at)];
    if (end > first) out.samples.set(mixed(buffer, first, end), at + first);
  }
  return out;
}

/** Listen to all of a file, for its print or for its beats, and give what the worker made of it. */
async function listenTo(
  sound: Sounding,
  start: number,
  what: 'print' | 'beats',
  works: Works,
  signal: AbortSignal | undefined,
  onHeard: (seconds: number) => void,
): Promise<unknown> {
  let at = 0;
  let since = performance.now();
  let held: Float32Array<ArrayBuffer>[] = [];
  let length = 0;
  let rate = 0;
  const under: Promise<unknown>[] = [];
  await works.do({ what: 'begin' });
  const hand = async (): Promise<void> => {
    if (!length) return;
    const samples = new Float32Array(length);
    let to = 0;
    for (const part of held) {
      samples.set(part, to);
      to += part.length;
    }
    [held, length] = [[], 0];
    const done = works.do({ what: 'hear', for: what, samples, rate }, [samples.buffer]);
    // What goes wrong is met when its turn comes to be waited for, or not at all when this is given up.
    done.catch(() => {});
    under.push(done);
    if (under.length > WAITING) await under.shift();
  };
  const hold = (samples: Float32Array<ArrayBuffer>): void => {
    held.push(samples);
    length += samples.length;
  };
  let broken = false;
  const report = ({ lost }: SoundTrouble): void => void (broken ||= lost === 'all');
  for await (const { buffer, timestamp } of sound.buffers(undefined, undefined, report)) {
    signal?.throwIfAborted();
    const { sampleRate } = buffer;
    if (sampleRate !== rate) await hand();
    rate = sampleRate;
    // Seconds are counted as a clip counts them, from where the media of the file begins.
    const begins = timestamp - start;
    if (begins - at > 0.001) {
      hold(new Float32Array(Math.round(Math.min(HOLE, begins - at) * rate)));
      at = begins;
    }
    const skip = Math.max(0, Math.round((at - begins) * rate));
    if (skip < buffer.length) {
      hold(mixed(buffer, skip, buffer.length));
      at = begins + buffer.length / rate;
    }
    if (length >= HANDED * rate) await hand();
    if (performance.now() - since > SLICE_MS) {
      onHeard(at);
      await pageTurn();
      since = performance.now();
    }
  }
  signal?.throwIfAborted();
  if (broken) throw new NothingDecoded();
  await hand();
  await Promise.all(under);
  return works.do({ what });
}

// ───────────────────────────────────────────────────────────── all together ──

export interface Aligned {
  /** Files that belong together, each group on the clock of its first file; no file is in two. */
  groups: Lined[][];
  /**
   * Files that belong to none for sure, and why. `maybe` is the likeliest place, where there is one, on
   * the clock on which the file `beside` lies itself: a person can look whether it is right. Of a file
   * that is in no group either and is only named there, there is nothing more to say.
   */
  unsure: { id: ID; why: Doubt | NoEar; maybe: (Lined & { beside: ID }) | null }[];
}

export interface AlignOptions {
  /** How much is done, from 0 to 1, and what is being done. */
  onProgress?: (part: number, doing: 'listening' | 'comparing') => void;
  /** Aborting it gives it up, and the call fails with its reason. */
  signal?: AbortSignal;
}

/** What `run`s of a file say, seen from the clock that `on` puts the file on in which they were found. */
export function through(runs: readonly Run[], on: Lined): Run[] {
  return runs.flatMap((run) => {
    const middle = run.at + (run.rate * (run.from + run.to)) / 2;
    const near = on.runs.reduce((best, one) =>
      Math.abs(middle - (one.from + one.to) / 2) < Math.abs(middle - (best.from + best.to) / 2) ? one : best,
    );
    return { ...run, at: near.at + near.rate * run.at, rate: near.rate * run.rate };
  });
}

/**
 * Listen to the files `ids` and line them up. The first of them is what the others are lined up with,
 * where they have anything in common with it. Files that were listened to before and have not changed
 * are not listened to again.
 */
export async function alignFiles(
  library: MediaLibrary,
  ids: readonly ID[],
  options: AlignOptions = {},
): Promise<Aligned> {
  return withWorks(options.signal, (works) => alignedBy(works, library, ids, options));
}

/** Have it done in a worker, or once more on the page where that turns out not to work, until `signal` says stop. */
async function withWorks<T>(signal: AbortSignal | undefined, work: (works: Works) => Promise<T>): Promise<T> {
  for (let again = false; ; again = true) {
    signal?.throwIfAborted();
    const works = new Works();
    const stop = (): void => works.close(signal!.reason);
    signal?.addEventListener('abort', stop);
    try {
      // What it waits for can be a server that does not answer: nobody who has given it up waits with it.
      return await unlessAborted(work(works), signal);
    } catch (err) {
      if (again || !(err instanceof WorkerLost)) throw err;
    } finally {
      signal?.removeEventListener('abort', stop);
      works.close(new Error('done'));
    }
  }
}

async function alignedBy(
  works: Works,
  library: MediaLibrary,
  ids: readonly ID[],
  { onProgress, signal }: AlignOptions,
): Promise<Aligned> {
  let told = 0;
  const tell = (part: number, doing: 'listening' | 'comparing'): void => {
    told = Math.max(told, part);
    onProgress?.(told, doing);
  };
  const unsure: Aligned['unsure'] = [];
  const files: { id: ID; media: OpenMedia; sound: Sounding; length: number }[] = [];
  for (const id of new Set(ids)) {
    const media = await library.open(id, true);
    signal?.throwIfAborted();
    if (typeof media === 'string') unsure.push({ id, why: notHere(media), maybe: null });
    else if (!media.audio || !media.audioDecodable) unsure.push({ id, why: 'silent', maybe: null });
    else {
      const ends = (await media.audio.computeDuration().catch(() => 0)) || 0;
      const length = Math.max(1, ends - media.audioStart);
      files.push({ id, media, sound: soundOf(library, media), length });
    }
  }
  const known = heard.get(library) ?? new Map<ID, { of: OpenMedia; print: SoundPrint }>();
  heard.set(library, known);
  const news = files.filter(({ id, media }) => known.get(id)?.of !== media);
  const all = news.reduce((sum, { length }) => sum + length, 0);
  const listened = all ? LISTENED : 0;
  let before = 0;
  const ears: OpenEar[] = [];
  for (const file of files) {
    let why: NoEar | null = null;
    const { id, media, sound, length } = file;
    if (news.includes(file)) {
      const onHeard = (at: number): void =>
        tell((listened * (before + Math.min(at, length))) / all, 'listening');
      try {
        const print = await listenTo(sound, media.audioStart, 'print', works, signal, onHeard);
        known.set(id, { of: media, print: print as SoundPrint });
      } catch (err) {
        signal?.throwIfAborted();
        if (err instanceof WorkerLost) throw err;
        console.warn(`[audio] ${id}: could not be listened to`, err);
        known.delete(id);
        why = whyFailed(media, err);
      }
      before += length;
    }
    const print = known.get(id)?.print;
    if (!print) unsure.push({ id, why: why ?? 'missing', maybe: null });
    // Nothing louder than nothing in all of it.
    else if (print.seconds > 0 && !print.levels.some((level) => level > 0))
      unsure.push({ id, why: 'silent', maybe: null });
    else ears.push({ id, print, read: (from, to) => readOf(sound, media.audioStart, from, to) });
  }

  // Each is compared with the first of a group, and with the others in it when that says nothing: two
  // cameras that ran one after the other have only the recorder in common that ran all the time.
  const groups: { lined: Lined; ear: OpenEar }[][] = [];
  const doubts = new Map<ID, Aligned['unsure'][number]>();
  const compared = new Map<string, Match>();
  const most = Math.max(1, (ears.length * (ears.length - 1)) / 2);
  const compare = async (a: OpenEar, b: OpenEar): Promise<Match> => {
    const pair = `${a.id} ${b.id}`;
    const had = compared.get(pair);
    if (had) return had;
    const part = (done: number): void =>
      tell(listened + ((1 - listened) * Math.min(most, compared.size + done)) / most, 'comparing');
    part(0);
    const match = await matchOf(a, b, works, signal, part);
    compared.set(pair, match);
    return match;
  };
  let left = ears;
  while (left.length) {
    const [first, ...rest] = left;
    const whole: Run = { from: 0, to: first.print.seconds, at: 0, rate: 1 };
    const group = [{ lined: { id: first.id, runs: [whole], uneven: 0, rough: false }, ear: first }];
    let open = rest;
    for (let found = true; found;) {
      found = false;
      for (const ear of open) {
        for (const { lined, ear: other } of group) {
          const match = await compare(other, ear);
          const { uneven, rough } = match;
          const place = { id: ear.id, runs: through(match.runs, lined), uneven, rough };
          if (!match.doubt) {
            group.push({ lined: place, ear });
            doubts.delete(ear.id);
            found = true;
            break;
          }
          const had = doubts.get(ear.id);
          const maybe = match.runs.length ? { ...place, beside: other.id } : null;
          if (!had || (maybe && !had.maybe)) doubts.set(ear.id, { id: ear.id, why: match.doubt, maybe });
        }
      }
      open = open.filter((ear) => !group.some((one) => one.ear === ear));
    }
    groups.push(group);
    left = open;
  }
  onProgress?.(1, 'comparing');
  const together = groups.filter((group) => group.length > 1);
  const alone = new Set(groups.filter((group) => group.length === 1).map(([{ ear }]) => ear.id));
  for (const [only, ...others] of groups) {
    if (others.length) continue;
    const { id, print } = only.ear;
    // The first of them is what the others were compared with, and has no doubt of its own.
    const beside = [...doubts.values()].filter(({ maybe }) => maybe?.beside === id);
    if (!doubts.has(id) && beside.some((other) => alone.has(other.id))) continue;
    const why = beside[0]?.why ?? (print.seconds < 4 ? 'short' : 'strange');
    unsure.push(doubts.get(id) ?? { id, why, maybe: null });
  }
  return { groups: together.map((group) => group.map(({ lined }) => lined)), unsure };
}

// ──────────────────────────────────────────────────────────────── the beats ──

/** What came of listening for the beats of a file: they, or why there are none. */
export type Tapped = { beats: Beats } | { beats: null; why: 'none' | NoEar };

/**
 * Listen to a file and find its beats. `none` is what comes back where nothing in it goes with a foot:
 * somebody who speaks, the sea, or music that slows down and hurries as it likes.
 */
export function findBeats(
  library: MediaLibrary,
  id: ID,
  { onProgress, signal }: { onProgress?: (part: number) => void; signal?: AbortSignal } = {},
): Promise<Tapped> {
  let told = 0;
  const tell = (part: number): void => onProgress?.((told = Math.max(told, part)));
  return withWorks(signal, async (works) => {
    const media = await library.open(id, true);
    signal?.throwIfAborted();
    if (typeof media === 'string') return { beats: null, why: notHere(media) };
    if (!media.audio || !media.audioDecodable) return { beats: null, why: 'silent' };
    const ends = (await media.audio.computeDuration().catch(() => 0)) || 0;
    const length = Math.max(1, ends - media.audioStart);
    const onHeard = (at: number): void => tell((0.95 * Math.min(at, length)) / length);
    let beats: Beats | null;
    try {
      const sound = soundOf(library, media);
      beats = (await listenTo(sound, media.audioStart, 'beats', works, signal, onHeard)) as Beats | null;
    } catch (err) {
      signal?.throwIfAborted();
      if (err instanceof WorkerLost) throw err;
      console.warn(`[audio] ${id}: could not be listened to`, err);
      return { beats: null, why: whyFailed(media, err) };
    }
    tell(1);
    return beats ? { beats } : { beats: null, why: 'none' };
  });
}
