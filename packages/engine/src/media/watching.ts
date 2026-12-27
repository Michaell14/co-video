/**
 * Looking a video through for something: following a thing (`tracker.ts`) or how the camera moved
 * (`steady.ts`). That takes seconds or minutes, and what plays meanwhile must not be held up by it, so
 * it is done in a worker, which opens the file for itself and decodes it there. Giving it up ends the
 * worker, at once and whatever it is at.
 *
 * A file with a `fetch` of its own (`MediaLocation`) the worker cannot ask for. The page reads that one
 * and hands over the greys, which are small. Where no worker can be had at all the page does everything
 * itself, a frame at a time.
 */
import { FilmLost, openFilm, type Film, type FilmFault, type Wanted } from './film';
import type { MediaLocation } from './input';
import type { Grey } from './motion';
import { doJob, type Job, type Outcome, type Tell } from './watchJobs';

/** Somebody gave it up. */
export class WatchingStopped extends Error {
  constructor() {
    super('Stopped');
    this.name = 'WatchingStopped';
  }
}

export interface WatchOptions {
  signal?: AbortSignal;
  /** Told how far it is, from 0 to 1, and for following also where the thing was in the frame just looked at. */
  onProgress?: Tell;
}

/** What the page says to the worker. */
export type ToWatcher =
  | { do: Job; at: Pick<MediaLocation, 'blob' | 'url' | 'headers' | 'proxy'> | null; aspect?: number }
  /**
   * What was asked for with `want`: a frame, null when there are no more, or why there are none. `of`
   * says which asking it answers, since frames of the one before can still be on their way.
   */
  | { grey: Grey | null; of: number }
  | { fault: FilmFault; of: number };

/** And the worker to the page. */
export type FromWatcher =
  | { told: Parameters<Tell> }
  | { done: Outcome }
  | { failed: { why: FilmFault | null; message: string } }
  /** The worker cannot open the file. The page may be able to. */
  | { unopened: true }
  /** Frames are to be read by the page, `ahead` of them at most without word that they were taken. */
  | { want: Wanted; ahead: number; of: number }
  | { taken: true }
  | { enough: true };

function anyWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./watch.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
}

const address = (url: string): string => new URL(url, location.href).href;

/**
 * Does `job` with the file at `loc`. Throws `WatchingStopped` when it is given up, and `FilmLost` with
 * the reason when the file cannot be looked at.
 */
export async function watch<J extends Job>(
  loc: MediaLocation,
  job: J,
  { signal, onProgress }: WatchOptions = {},
): Promise<Outcome<J>> {
  const halt = (): void => {
    if (signal?.aborted) throw new WatchingStopped();
  };
  halt();
  const worker = anyWorker();
  if (!worker) {
    const film = await openFilm(loc);
    try {
      return await doJob(job, unhurried(film, halt), (...told) => {
        halt();
        onProgress?.(...told);
      });
    } finally {
      film.close();
    }
  }
  let film: Awaited<ReturnType<typeof openFilm>> | null = null;
  let feed: Feed | null = null;
  let stop = (): void => {};
  try {
    return await new Promise<Outcome<J>>((resolve, reject) => {
      const ask = (message: ToWatcher, transfer: Transferable[] = []): void =>
        worker.postMessage(message, transfer);
      stop = () => reject(new WatchingStopped());
      signal?.addEventListener('abort', stop, { once: true });
      const byPage = async (): Promise<void> => {
        try {
          film = await openFilm(loc);
          ask({ do: job, at: null, aspect: film.aspect });
        } catch (err) {
          reject(err);
        }
      };
      worker.onerror = (e) => {
        e.preventDefault();
        reject(new Error(e.message || 'The worker broke'));
      };
      worker.onmessage = ({ data }: MessageEvent<FromWatcher>) => {
        if ('told' in data) onProgress?.(...data.told);
        else if ('done' in data) resolve(data.done as Outcome<J>);
        else if ('failed' in data)
          reject(data.failed.why ? new FilmLost(data.failed.why) : new Error(data.failed.message));
        else if ('unopened' in data) void byPage();
        else if ('want' in data) {
          feed?.end();
          feed = new Feed(film!, data, ask);
        } else if ('taken' in data) feed?.taken();
        else feed?.end();
      };
      const { blob, url, headers, proxy, fetch: own } = loc;
      if (own && !blob && !proxy) void byPage();
      else
        ask({
          do: job,
          at: { ...(blob && { blob }), ...(proxy && { proxy }), ...(url && { url: address(url), headers }) },
        });
    });
  } finally {
    signal?.removeEventListener('abort', stop);
    worker.terminate();
    (feed as Feed | null)?.end();
    (film as { close(): void } | null)?.close();
  }
}

/** The page as the one who reads: it goes a few frames ahead of the worker and no further. */
class Feed {
  private room: number;
  private over = false;
  private wake: () => void = () => {};

  constructor(
    film: Film,
    { want, ahead, of }: { want: Wanted; ahead: number; of: number },
    private readonly give: (message: ToWatcher, transfer?: Transferable[]) => void,
  ) {
    this.room = ahead;
    void this.run(film, want, of);
  }

  private async run(film: Film, wanted: Wanted, of: number): Promise<void> {
    try {
      for await (const grey of film.greys(wanted)) {
        while (this.room <= 0 && !this.over) await new Promise<void>((wake) => (this.wake = wake));
        if (this.over) return;
        this.room--;
        this.give({ grey, of }, [grey.px.buffer as ArrayBuffer]);
      }
      if (!this.over) this.give({ grey: null, of });
    } catch (err) {
      if (!this.over) this.give({ fault: err instanceof FilmLost ? err.why : 'unreadable', of });
    }
  }

  taken(): void {
    this.room++;
    this.wake();
  }

  end(): void {
    this.over = true;
    this.wake();
  }
}

/** The same film, for a page that does everything itself: it has a turn for itself between two frames. */
function unhurried(film: Film, halt: () => void): Film {
  return {
    aspect: film.aspect,
    async *greys(wanted) {
      for await (const grey of film.greys(wanted)) {
        await new Promise((turn) => setTimeout(turn, 0));
        halt();
        yield grey;
      }
    },
  };
}
