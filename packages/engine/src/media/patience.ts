/**
 * How long a server that cannot be reached is waited for.
 *
 * Playback waits for as long as it takes: what cannot be had now is asked for again, and the picture
 * turns up when the connection does. In an export, and in the look at the media before it, someone is
 * waiting for the end, and there the connection has to count as lost at some point. Being slow does
 * not make it lost. What is measured is only for how long nothing at all has come.
 */

/** Requests without a connection fail at once. For this long after the first they are waited for. */
const FAILING_MS = 6_000;
/** A request that does not fail, and brings nothing either, is waited for this long. */
const SILENT_MS = 30_000;
/**
 * Once the server has been given up on, whoever comes next gets what is there without it: what has
 * come before, which takes no longer than this to be handed over.
 */
const AT_HAND_MS = 250;
/** How often it is looked at whether to go on waiting. */
const LOOK_MS = 100;
/** Between a request that failed and the next: soon enough to find the server back within `FAILING_MS`. */
export const RETRY_SECONDS = 1;

/** The server could not be reached, which says nothing about the file that was asked for. */
export class ConnectionLost extends Error {
  constructor(cause?: unknown) {
    super('The server could not be reached', { cause });
    this.name = 'ConnectionLost';
  }
}

/**
 * The patience with one server, shared by the files that are read from it. They are often asked for
 * all at once, and a browser has only a few requests under way at a time: one that is still in the
 * queue is not taken for silence as long as something comes for the others.
 *
 * It is only the waiting that ends. Whatever reads a file goes on asking until it is closed, and that
 * is how it is known when the server is back: after that it is waited for as if nothing had been.
 */
export class Patience {
  private heardAt = -Infinity;
  /** Since when requests have failed, with nothing coming for any other. */
  private failingSince: number | null = null;
  /** It was given up on, and nothing has come since. */
  private lost = false;

  /** Something has come from the server. */
  readonly heard = (): void => {
    this.heardAt = performance.now();
    this.failingSince = null;
    this.lost = false;
  };

  /** `ask`, for the requests to this server: what comes of them is noted. */
  through(ask: typeof fetch): typeof fetch {
    return async (input, init) => {
      try {
        const response = await ask(input, init);
        // Whatever it says: a file that is refused is an answer too.
        this.heard();
        return response;
      } catch (err) {
        if (!init?.signal?.aborted) this.failingSince ??= performance.now();
        throw err;
      }
    };
  }

  /** `fetch`, for the requests to this server. */
  readonly fetch: typeof fetch = this.through((input, init) => fetch(input, init));

  /**
   * What `work` comes to, or a `ConnectionLost` when the server cannot be reached for it. `asking`
   * says whether it is the server that `work` waits for; while it is not, it takes the time it takes.
   */
  async during<T>(work: Promise<T>, asking: () => boolean = () => true): Promise<T> {
    let timer: ReturnType<typeof setInterval> | undefined;
    const givenUp = new Promise<never>((_, reject) => {
      let since = asking() ? performance.now() : null;
      timer = setInterval(() => {
        if (!asking()) return;
        since ??= performance.now();
        if (performance.now() < this.until(since)) return;
        this.lost = true;
        reject(new ConnectionLost());
      }, LOOK_MS);
    });
    try {
      return await Promise.race([work, givenUp]);
    } finally {
      clearInterval(timer);
    }
  }

  /** Until when someone waits who has been waiting since `since`. */
  private until(since: number): number {
    const least = since + AT_HAND_MS;
    if (this.lost) return least;
    const silent = Math.max(since, this.heardAt) + SILENT_MS;
    return this.failingSince === null
      ? silent
      : Math.min(silent, Math.max(least, this.failingSince + FAILING_MS));
  }
}
