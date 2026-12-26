/**
 * The sound of a microphone, taken from it by a worker.
 *
 * The browser hands a track's sound over in pieces of about 10 ms, one for each turn of whoever
 * reads it, and keeps no more than a few that were not read: the oldest go. A page that draws
 * without a pause has one turn a frame, which is less than a piece in 10 ms, and a page that is
 * held up has none, so a take read by the page has holes, up to nearly all of it. A worker has
 * nothing else to do. It reads the pieces as they come and passes them on many at a time, and what
 * was passed on waits for the page however long that takes.
 */

/** What the page tells the worker: first where the sound is, then from when and until when to keep it. */
export type Told = { sound: ReadableStream<AudioData> } | { keep: boolean };

/**
 * Pieces of the take, in order; `last` when no more are to come, and `error` when that is because
 * the sound could not be read any further. An empty one says the worker is up.
 */
export interface Taken {
  pieces: AudioData[];
  last: boolean;
  error?: unknown;
}

/** How many pieces are kept that the worker has not read yet: a second of sound. */
const UNREAD = 100;
/** How long the script of the worker may take to load before the page does without it (ms). */
const PATIENCE = 5000;

declare const MediaStreamTrackProcessor:
  | (new (init: { track: MediaStreamTrack; maxBufferSize?: number }) => {
      readonly readable: ReadableStream<AudioData>;
    })
  | undefined;

export class Capture {
  /** Told of the pieces of the take as they come. They are the receiver's to close. */
  onPieces: (pieces: AudioData[]) => void = () => {};
  /** The sound cannot be read any further, or the worker broke: there will be no more of the take. */
  onError: ((cause: unknown) => void) | null = null;
  private last: (() => void) | null = null;
  /** The worker broke, and answers nothing any more. */
  private broken = false;

  private constructor(private readonly worker: Worker) {
    worker.onmessage = ({ data }: MessageEvent<Taken>) => {
      if (data.pieces.length) this.onPieces(data.pieces);
      // In this order: whoever hears of the error ends the take, and that has an answer of its own.
      if (data.last) this.last?.();
      if (data.error) this.onError?.(data.error);
    };
    worker.onerror = ({ message }) => {
      this.broken = true;
      this.last?.();
      this.onError?.(new Error(message));
    };
  }

  /**
   * A worker that is reading `track`, and keeps nothing yet. Null where the browser hands no sound
   * to a worker.
   */
  static async open(track: MediaStreamTrack): Promise<Capture | null> {
    if (typeof MediaStreamTrackProcessor === 'undefined' || typeof Worker === 'undefined') return null;
    let worker: Worker | null = null;
    try {
      const made = new Worker(new URL('./capture.worker.ts', import.meta.url), { type: 'module' });
      worker = made;
      await new Promise<void>((up, down) => {
        made.onmessage = () => up();
        made.onerror = down;
        setTimeout(down, PATIENCE);
      });
      // Only now that it reads at once: what is not read in time is lost.
      const { readable } = new MediaStreamTrackProcessor({ track, maxBufferSize: UNREAD });
      made.postMessage({ sound: readable } satisfies Told, [readable]);
      return new Capture(made);
    } catch {
      worker?.terminate();
      return null;
    }
  }

  /** The take begins now. */
  begin(): void {
    this.worker.postMessage({ keep: true } satisfies Told);
  }

  /** The take ends now. Resolves once all of it that can be had has been handed over. */
  end(): Promise<void> {
    if (this.broken) return Promise.resolve();
    return new Promise((resolve) => {
      this.last = resolve;
      this.worker.postMessage({ keep: false } satisfies Told);
    });
  }

  close(): void {
    this.worker.terminate();
    this.last?.();
  }
}
