/**
 * Listens to files for where somebody speaks in them, one file after the other and each of them
 * once, while the page goes on with everything else. What comes of it is what tracks go down by
 * while somebody speaks (`duckingOf` in packages/core), in the preview, on the timeline and in an
 * export.
 */
import { VoiceMeter, type Hearing, type ID, type Spans } from '@tandem/core';
import type { MediaLibrary } from '../media/library';
import { Patiently } from './graph';
import { Sound } from './sound';

/** The page gets a turn after so many milliseconds of listening. */
const SLICE_MS = 6;
/** How far the listening has got is told no more often than this (milliseconds). */
const TELL_MS = 200;
/** A file that is not there is looked for again after this long (milliseconds): it may be on its way. */
const RETRY_MS = 5000;
/** Seconds without any sound in a file, at the most, that are listened to as silence: what follows more is listened to by itself. */
const GAP = 10;

const NOTHING: Spans = [];

/** What is known of a file. */
interface Heard {
  spans: Spans;
  /** It could not be got at. When to try again (`performance.now()`), and until then nobody speaks in it. */
  retryAt?: number;
}

export class SpeechFinder implements Hearing {
  /** Goes up whenever `of` may answer something else than before. */
  version = 0;
  private readonly heard = new Map<ID, Heard>();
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

  /** How far the listening is, from 0 to 1, over all the files asked for. 1 when there is nothing left to do. */
  progress(): number {
    return this.waiting.size ? (this.done + this.part) / (this.done + this.waiting.size) : 1;
  }

  /** Be told whenever there is something new: how far it is, or what was found. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Resolves when every one of these files has been listened to. Aborting `signal` ends the wait with its reason. */
  async ready(ids: readonly ID[], signal?: AbortSignal): Promise<void> {
    const missing = (): boolean => ids.filter((id) => this.of(id) === null).length > 0;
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

  /** The file has changed, or has arrived: what was found out about it holds no longer. */
  forget(assetId: ID): void {
    const first = this.waiting.values().next().value;
    // One that is being listened to now is listened to anew, from its beginning.
    if (first === assetId) this.gone?.();
    if (!this.heard.delete(assetId)) return;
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
      let left = false;
      this.gone = () => {
        left = true;
      };
      const heard = await this.listen(id, () => left || this.disposed);
      this.gone = null;
      if (this.disposed) break;
      // It changed in the meantime: once more.
      if (!heard) continue;
      this.heard.set(id, heard);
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

  /** Listen to one file; null when `stopped` says that it is no longer wanted. */
  private async listen(assetId: ID, stopped: () => boolean): Promise<Heard | null> {
    this.part = 0;
    const nothing = (again: boolean): Heard =>
      again ? { spans: NOTHING, retryAt: performance.now() + RETRY_MS } : { spans: NOTHING };
    try {
      const media = await this.library.open(assetId, true);
      if (stopped()) return null;
      if (typeof media === 'string') return nothing(media !== 'unreadable');
      if (!media.audio || !media.audioDecodable) return nothing(false);
      const { patience } = this.library;
      const own = new Sound(assetId, media.audio);
      const sound = patience && !media.local ? new Patiently(own, patience) : own;
      const length = (await media.audio.computeDuration().catch(() => 0)) || 0;
      /** What is being listened to: one stretch of the file, from its second `from` on, and where that has got to. */
      let part: { meter: VoiceMeter; from: number } | null = null;
      let at = 0;
      const spans: (readonly [number, number])[] = [];
      const close = (): void => {
        if (part) for (const [a, b] of part.meter.spans()) spans.push([part.from + a, part.from + b]);
        part = null;
      };
      let since = performance.now();
      for await (const { buffer, timestamp } of sound.buffers(undefined, undefined, () => {})) {
        if (stopped()) return null;
        const { sampleRate, numberOfChannels, length: samples } = buffer;
        // Seconds are counted as a clip counts them, from where the media of the file begins.
        const begins = timestamp - media.audioStart;
        const gap = begins - at;
        // Another decoder has taken over, which can give another rate, or there was nothing for long.
        if (part && (gap > GAP || part.meter.sampleRate !== sampleRate)) close();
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
          this.part = length > 0 ? Math.min(0.99, at / length) : 0;
          this.tell(false);
          await new Promise((resolve) => setTimeout(resolve, 0));
          since = performance.now();
        }
      }
      if (stopped()) return null;
      close();
      return { spans };
    } catch (err) {
      if (stopped()) return null;
      // The file went away, or its server did. The mixer meets the same and says so.
      console.warn(`[audio] ${assetId}: could not be listened to`, err);
      return nothing(true);
    }
  }
}
