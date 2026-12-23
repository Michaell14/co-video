/**
 * How long a server that cannot be reached is waited for.
 *
 * Playback waits for as long as it takes: what cannot be had now is asked for again, and the picture
 * turns up when the connection does. In the look at the media before an export someone is waiting for
 * an answer, and there the connection has to count as lost at some point. Being slow does not make it
 * lost. What is measured is only for how long nothing at all has come.
 */

/** Requests without a connection fail at once. For this long after the first they are made again. */
const FAILING_MS = 6_000;
const RETRY_SECONDS = 1;
/** A request that does not fail, and brings nothing either, is waited for this long. */
const SILENT_MS = 30_000;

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
 */
export class Patience {
  private readonly waits = new Set<Wait>();
  private heardAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Start to wait for one file. The wait is over when what `during` was given is. */
  begin(): Wait {
    if (!this.waits.size) this.heard();
    const wait = new Wait(this);
    this.waits.add(wait);
    this.listen();
    return wait;
  }

  heard(): void {
    this.heardAt = performance.now();
  }

  end(wait: Wait): void {
    this.waits.delete(wait);
    // A file that was refused, or is no media, was an answer too.
    if (!wait.lost) this.heard();
    if (this.waits.size || this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  private listen(): void {
    if (this.timer !== null || !this.waits.size) return;
    const left = this.heardAt + SILENT_MS - performance.now();
    this.timer = setTimeout(
      () => {
        this.timer = null;
        if (performance.now() - this.heardAt >= SILENT_MS) {
          const silent = Array.from(this.waits);
          this.waits.clear();
          for (const wait of silent) wait.giveUp();
        }
        this.listen();
      },
      Math.max(0, left),
    );
  }
}

/** The wait for one file: see `Patience.begin`. */
export class Wait {
  /** The server was given up on, and nothing has come from it since. */
  lost = false;
  private failingSince: number | null = null;
  private over = false;
  private readonly ending = new AbortController();
  private stop: (err: ConnectionLost) => void = () => {};

  constructor(private readonly patience: Patience) {}

  /** For the requests of this wait: they end with it. */
  get signal(): AbortSignal {
    return this.ending.signal;
  }

  /** What `work` comes to, or a `ConnectionLost` when the server cannot be reached for it. */
  async during<T>(work: Promise<T>): Promise<T> {
    try {
      const silence = new Promise<never>((_, reject) => (this.stop = reject));
      const done = await Promise.race([work, silence]);
      // Reading a file can go on without a part of it that could not be had, and then says something
      // about the file that is not so.
      if (this.lost) throw new ConnectionLost();
      return done;
    } catch (err) {
      throw this.lost && !(err instanceof ConnectionLost) ? new ConnectionLost(err) : err;
    } finally {
      this.over = true;
      this.patience.end(this);
      this.ending.abort();
    }
  }

  /** Something of the file has come. */
  readonly heard = (): void => {
    this.failingSince = null;
    this.lost = false;
    this.patience.heard();
  };

  /**
   * After a request that failed: the seconds until the next one, or null to give up. This is the
   * `getRetryDelay` of mediabunny's `UrlSource`, which by default never gives up on a connection.
   * An input outlives the wait for it to open, and from then on it is read with that default.
   */
  readonly retryDelay = (previousAttempts: number): number | null => {
    if (this.over) return Math.min(2 ** (previousAttempts - 2), 16);
    const now = performance.now();
    this.failingSince ??= now;
    if (now - this.failingSince < FAILING_MS) return RETRY_SECONDS;
    this.lost = true;
    return null;
  };

  giveUp(): void {
    this.lost = true;
    this.stop(new ConnectionLost());
  }
}
