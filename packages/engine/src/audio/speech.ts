/**
 * Listens to files for where somebody speaks in them, one file after the other and each of them
 * once, while the page goes on with everything else. What comes of it is what tracks go down by
 * while somebody speaks (`duckingOf` in packages/core), in the preview, on the timeline and in an
 * export, and what pauses are told from (`planPauses`). For clips with Clear voice it then listens to
 * the noise in between as well (`noise.ts`).
 */
import {
  VoiceMeter,
  saidIn,
  speechIn,
  talkIn,
  type Hearing,
  type ID,
  type Spans,
  type TalkHearing,
  type WordHearing,
} from '@tandem/core';
import type { MediaLibrary } from '../media/library';
import { pageTurn } from '../turn';
import { Patiently, unlessAborted } from './graph';
import { type NoisePlace, type NoisePrint, type Quiet, quietOf } from './noise';
import { PrintWorks } from './prints';
import type { Sounding } from './retimed';
import { Sound, type SoundTrouble } from './sound';

/** The page gets a turn after so many milliseconds of listening. */
const SLICE_MS = 6;
/** How far the listening has got is told no more often than this (milliseconds). */
const TELL_MS = 200;
/** A file that is not there is looked for again after this long (milliseconds): it may be on its way. */
const RETRY_MS = 5000;
/** Seconds without any sound in a file, at the most, that are listened to as silence: what follows more is listened to by itself. */
const GAP = 10;

/** The share of the work that is done when it is known who speaks where, and the noise is still to come. */
const SPEECH_PART = 0.7;
/** Prints that are worked out at the same time as the sound for the next one is read. */
const PRINTS_AHEAD = 2;

/**
 * Why nothing is known of what is heard in a file: it was not to be had (`away`), which can be another matter
 * the next time, it cannot be read at all, or no sound of it can be decoded here.
 */
export type Unheard = 'away' | 'unreadable' | 'undecodable';

const NOTHING: Spans = [];
/** The print of a file in which there is no noise to be found, and none is taken out. */
const NO_NOISE: NoisePrint = { rate: 0, channels: 0, places: [], guessed: false };

/** What is known of a file. */
interface Heard {
  spans: Spans;
  /** The same with all that belongs to the words, and what else is heard between them (`talkIn`). */
  talk: Spans;
  /** Where something is said, parted by the short pauses as well (`saidIn`). */
  said: Spans;
  /** Nothing could be heard in it, and why. Nobody speaks in it then. */
  trouble?: Unheard;
  /** It was `away`. When to try again (`performance.now()`). */
  retryAt?: number;
}

/** The same for the noise in it. */
interface Printed {
  print: NoisePrint;
  retryAt?: number;
}

/** No noise is found in a file, for now (`again`) or for good. */
const noPrint = (again: boolean): Printed => ({
  print: NO_NOISE,
  ...(again && { retryAt: performance.now() + RETRY_MS }),
});

/** Who knows where somebody speaks, and for Clear voice what the noise of a file is like. */
export interface Listener extends Hearing {
  /** The print of a file's noise; null for as long as it is not known. */
  print?(assetId: ID): NoisePrint | null;
  /** The file could not be got at for that: `print` finds nothing in it, and is to be asked again. */
  noiseUnheard?(assetId: ID): boolean;
}

export class SpeechFinder implements Listener, TalkHearing, WordHearing {
  /** Goes up whenever `of` or `print` may answer something else than before. */
  version = 0;
  private readonly heard = new Map<ID, Heard>();
  private readonly prints = new Map<ID, Printed>();
  /** Files whose noise is asked for as well. */
  private readonly noisy = new Set<ID>();
  /** Files whose noise somebody has given up on: whoever plays them does not have it begun again. */
  private readonly left = new Set<ID>();
  /** Files still to be listened to, the one that is being listened to first. */
  private readonly waiting = new Set<ID>();
  private readonly listeners = new Set<() => void>();
  private running = false;
  private disposed = false;
  /** How much of the file being listened to has been, and how many files since the last time none was waiting. */
  private done = 0;
  private part = 0;
  private told = 0;
  private gone: (() => void) | null = null;
  private works: PrintWorks | null = null;

  /**
   * `before` is somebody who has listened to files already: what it has found out is not found out
   * again. An export takes what the open project knows that way, and listens to the rest itself, on
   * a library that does not wait for a server for ever.
   */
  constructor(
    private readonly library: MediaLibrary,
    private readonly before: SpeechFinder | null = null,
  ) {}

  /** What has been found out about a file; null when nothing has, and nobody is made to listen for it. */
  known(assetId: ID): Spans | null {
    const own = this.heard.get(assetId);
    if (own) return own.retryAt === undefined ? own.spans : null;
    return this.before?.known(assetId) ?? null;
  }

  /**
   * Where somebody speaks in a file; null while it is being listened to, which the first question
   * starts. A file that is not there, or has no sound that can be decoded, has nobody in it.
   */
  of(assetId: ID): Spans | null {
    const known = this.known(assetId);
    if (known) return known;
    const own = this.heard.get(assetId);
    if (!own || performance.now() >= own.retryAt!) this.listenTo(assetId);
    return own?.spans ?? null;
  }

  /**
   * What may not be cut into in a file, for whoever takes the pauses out: every word with its breath and
   * its soft ends, and what else is heard. Null while it is being listened to, which this starts as `of`
   * does. Ask `unheard` as well: a file that is not there has nobody in it here either.
   */
  talk(assetId: ID): Spans | null {
    if (this.of(assetId) === null) return null;
    return this.heard.get(assetId)?.talk ?? this.before?.talk(assetId) ?? null;
  }

  /** Where something is said in a file, parted by every short pause: what a text is laid along. As `talk` else. */
  said(assetId: ID): Spans | null {
    if (this.of(assetId) === null) return null;
    return this.heard.get(assetId)?.said ?? this.before?.said(assetId) ?? null;
  }

  /** A file could not be listened to: whether somebody speaks in it is not known. */
  unheard(assetId: ID): boolean {
    return this.whyUnheard(assetId) !== null;
  }

  /** Why that is; null for a file that was listened to, or that nobody has asked for. */
  whyUnheard(assetId: ID): Unheard | null {
    const own = this.heard.get(assetId);
    return own ? (own.trouble ?? null) : (this.before?.whyUnheard(assetId) ?? null);
  }

  /** The same of its noise, which can also be what alone could not be listened to. */
  whyNoiseUnheard(assetId: ID): Unheard | null {
    return this.whyUnheard(assetId) ?? (this.noiseUnheard(assetId) ? 'away' : null);
  }

  /** The print of a file's noise, if it has been found; null when not, and nobody is made to listen for it. */
  knownPrint(assetId: ID): NoisePrint | null {
    const own = this.prints.get(assetId);
    if (own) return own.retryAt === undefined ? own.print : null;
    return this.before?.knownPrint(assetId) ?? null;
  }

  /** A file could not be got at when its noise was to be listened to: what that is like is not known. */
  noiseUnheard(assetId: ID): boolean {
    return this.prints.get(assetId)?.retryAt !== undefined;
  }

  /**
   * What the noise of a file is like, for clips with Clear voice; null while it is being listened to,
   * which the first question starts. It takes as long as `of` does and a little more. In a file that is
   * not there, or without sound, there is none: a print with no places.
   */
  print(assetId: ID): NoisePrint | null {
    const known = this.knownPrint(assetId);
    if (known) return known;
    const own = this.prints.get(assetId);
    if (!this.left.has(assetId) && (!own || performance.now() >= own.retryAt!)) {
      this.noisy.add(assetId);
      this.listenTo(assetId);
    }
    return own?.print ?? null;
  }

  /** Somebody has given up on the noise of a file, and it is not known. `ready` takes it up again. */
  noiseLeft(assetId: ID): boolean {
    return this.left.has(assetId) && !this.knownPrint(assetId);
  }

  /** How far the listening is, from 0 to 1, over all the files asked for. 1 when there is nothing left to do. */
  progress(): number {
    return this.waiting.size ? (this.done + this.part) / (this.done + this.waiting.size) : 1;
  }

  /** Be told whenever there is something new: how far it is, or what was found. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Resolves when every one of the files `ids` has been listened to, and the noise of every one of
   * `noisy` is known. Aborting `signal` ends the wait with its reason.
   */
  async ready(ids: readonly ID[], signal?: AbortSignal, noisy: readonly ID[] = []): Promise<void> {
    const missing = (): boolean => {
      for (const id of noisy) this.left.delete(id);
      return (
        ids.filter((id) => this.of(id) === null).length +
          noisy.filter((id) => this.print(id) === null).length >
        0
      );
    };
    while (missing()) {
      signal?.throwIfAborted();
      if (this.disposed) return;
      await new Promise<void>((resolve, reject) => {
        const off = this.subscribe(() => over(resolve));
        const stop = (): void => over(() => reject(signal!.reason));
        const over = (then: () => void): void => {
          off();
          signal?.removeEventListener('abort', stop);
          then();
        };
        signal?.addEventListener('abort', stop);
      });
    }
  }

  /**
   * Somebody has given up waiting for these files, and they are not listened to any further. Whoever waits
   * for one of them all the same is told, asks again, and it is begun anew. Not so with `noise`, for whoever
   * has given up on that: the mixer asks for it for as long as it plays such a clip.
   */
  leave(assetIds: readonly ID[], noise = false): void {
    const first = this.first();
    for (const id of assetIds) {
      if (noise) this.left.add(id);
      this.noisy.delete(id);
      if (this.waiting.delete(id) && id === first) this.gone?.();
    }
    this.tell(true);
  }

  /** The file has changed, or has arrived: what was found out about it holds no longer. */
  forget(assetId: ID): void {
    const first = this.waiting.values().next().value;
    // One that is being listened to now is listened to anew, from its beginning.
    if (first === assetId) this.gone?.();
    this.left.delete(assetId);
    const print = this.prints.delete(assetId);
    if (!this.heard.delete(assetId) && !print) return;
    this.version++;
    this.tell(true);
  }

  dispose(): void {
    this.disposed = true;
    this.gone?.();
    this.waiting.clear();
    this.tell(true);
    this.listeners.clear();
  }

  private tell(now: boolean): void {
    const at = performance.now();
    if (!now && at - this.told < TELL_MS) return;
    this.told = at;
    for (const fn of Array.from(this.listeners)) fn();
  }

  private listenTo(assetId: ID): void {
    if (this.disposed) return;
    this.waiting.add(assetId);
    if (!this.running) void this.run();
  }

  private async run(): Promise<void> {
    this.running = true;
    // Whoever asked goes on first: it may ask for more in the same breath.
    await Promise.resolve();
    for (let id = this.first(); id !== undefined; id = this.first()) {
      const given = new AbortController();
      const stopped = (): boolean => given.signal.aborted || this.disposed;
      this.gone = () => {
        given.abort();
        this.works?.close();
      };
      // What is given up can hang on a server that does not answer: those behind it do not wait with it.
      const orGone = <T>(listening: Promise<T>): Promise<T | null> =>
        unlessAborted(listening, given.signal).catch(() => null);
      let spans = this.known(id);
      if (!spans) {
        const heard = await orGone(this.listen(id, stopped));
        if (this.disposed) break;
        // It changed in the meantime: once more.
        if (!heard) continue;
        this.heard.set(id, heard);
        spans = heard.spans;
      }
      if (this.noisy.has(id) && !this.knownPrint(id)) {
        // However far the last look at the clock was: all of it has been listened to.
        this.part = SPEECH_PART;
        this.version++;
        this.tell(true);
        // Where nobody could be heard, the voice itself would be taken for the noise.
        const trouble = this.whyUnheard(id);
        const print = trouble
          ? noPrint(trouble === 'away')
          : await orGone(this.listenToNoise(id, spans, stopped));
        if (this.disposed) break;
        if (!print) continue;
        this.prints.set(id, print);
        this.noisy.delete(id);
      }
      this.gone = null;
      this.waiting.delete(id);
      this.done++;
      this.part = 0;
      this.version++;
      this.tell(true);
    }
    this.running = false;
    this.done = this.part = 0;
  }

  private first(): ID | undefined {
    return this.waiting.values().next().value;
  }

  /** The sound of a file, where it begins and how long it is; or why there is none, and null for one without any. */
  private async open(
    assetId: ID,
  ): Promise<{ sound: Sounding; start: number; length: number } | { trouble: Unheard | null }> {
    const media = await this.library.open(assetId, true);
    if (typeof media === 'string') return { trouble: media === 'unreadable' ? 'unreadable' : 'away' };
    if (!media.audio) return { trouble: null };
    if (!media.audioDecodable) return { trouble: 'undecodable' };
    const { patience } = this.library;
    const own = new Sound(assetId, media.audio);
    const ends = (await media.audio.computeDuration().catch(() => 0)) || 0;
    return {
      sound: patience && !media.local ? new Patiently(own, patience) : own,
      start: media.audioStart,
      length: Math.max(0, ends - media.audioStart),
    };
  }

  /** Listen to one file; null when `stopped` says that it is no longer wanted. */
  private async listen(assetId: ID, stopped: () => boolean): Promise<Heard | null> {
    this.part = 0;
    const nothing = (trouble: Unheard | null): Heard => ({
      spans: NOTHING,
      talk: NOTHING,
      said: NOTHING,
      ...(trouble && { trouble }),
      ...(trouble === 'away' && { retryAt: performance.now() + RETRY_MS }),
    });
    try {
      const file = await this.open(assetId);
      if (stopped()) return null;
      if ('trouble' in file) return nothing(file.trouble);
      const { sound, start, length } = file;
      const share = this.noisy.has(assetId) ? SPEECH_PART : 1;
      /** What is being listened to: one stretch of the file, from its second `from` on, and where that has got to. */
      let part: { meter: VoiceMeter; from: number } | null = null;
      let at = 0;
      const spans: (readonly [number, number])[] = [];
      const talk: (readonly [number, number])[] = [];
      const said: (readonly [number, number])[] = [];
      const close = async (): Promise<void> => {
        if (!part) return;
        const { meter, from } = part;
        part = null;
        const notes = meter.notes();
        // Each of these goes over all of it, which takes a while for a recording of hours.
        const speech = speechIn(notes);
        await pageTurn();
        const whole = talkIn(notes, speech);
        await pageTurn();
        for (const [a, b] of saidIn(notes, whole)) said.push([from + a, from + b]);
        for (const [a, b] of whole) talk.push([from + a, from + b]);
        for (const [a, b] of speech) spans.push([from + a, from + b]);
      };
      let since = performance.now();
      // It opens, and nothing of its sound can be decoded: that is not silence.
      let broken = false;
      const report = ({ lost }: SoundTrouble): void => void (broken ||= lost === 'all');
      for await (const { buffer, timestamp } of sound.buffers(undefined, undefined, report)) {
        if (stopped()) return null;
        const { sampleRate, numberOfChannels, length: samples } = buffer;
        // Seconds are counted as a clip counts them, from where the media of the file begins.
        const begins = timestamp - start;
        const gap = begins - at;
        // Another decoder has taken over, which can give another rate, or there was nothing for long.
        if (part && (gap > GAP || part.meter.sampleRate !== sampleRate)) await close();
        if (!part) {
          at = Math.max(0, begins);
          part = { meter: new VoiceMeter(sampleRate, numberOfChannels), from: at };
        } else if (gap > 0.001) {
          const nothing = new Float32Array(Math.round(gap * sampleRate));
          part.meter.push(Array.from({ length: numberOfChannels }, () => nothing));
          at = begins;
        }
        // What lies before the start is what a decoder gives to get going, and no clip plays it.
        const skip = Math.max(0, Math.round((at - begins) * sampleRate));
        if (skip < samples) {
          part.meter.push(
            Array.from({ length: numberOfChannels }, (_, c) => buffer.getChannelData(c).subarray(skip)),
          );
          at = begins + samples / sampleRate;
        }
        if (performance.now() - since > SLICE_MS) {
          this.part = length > 0 ? share * Math.min(0.99, at / length) : 0;
          this.tell(false);
          await pageTurn();
          since = performance.now();
        }
      }
      if (stopped()) return null;
      if (broken) return nothing('unreadable');
      await close();
      if (stopped()) return null;
      return { spans, talk, said };
    } catch (err) {
      if (stopped()) return null;
      // The file went away, or its server did. The mixer meets the same and says so.
      console.warn(`[audio] ${assetId}: could not be listened to`, err);
      return nothing('away');
    }
  }

  /**
   * Listen to the noise of one file, in which somebody speaks in `spans`; null when it is no longer
   * wanted. The stretches without speech are read here, and what they are like a worker works out.
   */
  private async listenToNoise(assetId: ID, spans: Spans, stopped: () => boolean): Promise<Printed | null> {
    const works = (this.works = new PrintWorks());
    try {
      const file = await this.open(assetId);
      if (stopped()) return null;
      if ('trouble' in file) return noPrint(file.trouble === 'away');
      const { places, guessed } = quietOf(spans, 0, file.length);
      let format: { rate: number; channels: number } | null = null;
      const under: Promise<NoisePlace[]>[] = [];
      const made: NoisePlace[] = [];
      for (const [i, quiet] of places.entries()) {
        const heard: Quiet = [];
        const sound: Float32Array<ArrayBuffer>[][] = [];
        for (const [from, to] of quiet) {
          const got = await stretch(file.sound, file.start + from, file.start + to);
          if (stopped()) return null;
          // Of a file that changes its format on the way, the print is of what it has first.
          if (!got || (format && (got.rate !== format.rate || got.channels.length !== format.channels)))
            continue;
          format ??= { rate: got.rate, channels: got.channels.length };
          heard.push([from, to]);
          sound.push(got.channels);
        }
        if (format && sound.length) {
          const print = works.of(heard, sound, format.rate, guessed);
          // One that fails is met when its turn comes to be waited for.
          print.catch(() => {});
          under.push(print);
        }
        while (under.length > PRINTS_AHEAD) made.push(...(await under.shift()!));
        this.part = SPEECH_PART + (1 - SPEECH_PART) * ((i + 1) / (places.length + 1));
        this.tell(false);
        await pageTurn();
        if (stopped()) return null;
      }
      for (const place of under) made.push(...(await place));
      if (stopped()) return null;
      return { print: format && made.length ? { ...format, places: made, guessed } : NO_NOISE };
    } catch (err) {
      if (stopped()) return null;
      console.warn(`[audio] ${assetId}: its noise could not be listened to`, err);
      return noPrint(true);
    } finally {
      works.close();
      if (this.works === works) this.works = null;
    }
  }
}

/** The samples of a sound from one second to another, up to where it changes its format or has a gap; null when there are none. */
async function stretch(
  sound: Sounding,
  from: number,
  to: number,
): Promise<{ rate: number; channels: Float32Array<ArrayBuffer>[] } | null> {
  const parts: Float32Array[][] = [];
  let rate = 0;
  let next = 0;
  let length = 0;
  for await (const { buffer, timestamp } of sound.buffers(from, to, () => {})) {
    const { sampleRate, numberOfChannels } = buffer;
    if (parts.length) {
      if (sampleRate !== rate || numberOfChannels !== parts[0].length) break;
      if (Math.abs(timestamp - next) > 0.001) break;
    }
    rate = sampleRate;
    next = timestamp + buffer.length / rate;
    const a = Math.max(0, Math.round((from - timestamp) * rate));
    const b = Math.min(buffer.length, Math.round((to - timestamp) * rate));
    if (a >= b) continue;
    parts.push(Array.from({ length: numberOfChannels }, (_, c) => buffer.getChannelData(c).subarray(a, b)));
    length += b - a;
  }
  if (!length) return null;
  const channels = parts[0].map((_, c) => {
    const all = new Float32Array(length);
    let at = 0;
    for (const part of parts) {
      all.set(part[c], at);
      at += part[c].length;
    }
    return all;
  });
  return { rate, channels };
}
