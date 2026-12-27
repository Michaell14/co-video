/** The worker behind `watching.ts`: it opens one file, does one job with it, and is ended by the page. */
import { FilmLost, openFilm, type Film, type FilmFault } from './film';
import type { Grey } from './motion';
import { doJob, type Job } from './watchJobs';
import type { FromWatcher, ToWatcher } from './watching';

interface Port {
  postMessage(message: FromWatcher): void;
}

/** So many frames the page may be ahead when it reads them. */
const AHEAD = 6;

/** The file as the page reads it. */
class PageFilm implements Film {
  private readonly come: (Grey | null | { fault: FilmFault })[] = [];
  private wake: () => void = () => {};
  private asked = 0;

  constructor(
    private readonly port: Port,
    readonly aspect: number,
  ) {}

  take(message: Exclude<ToWatcher, { do: Job }>): void {
    if (message.of !== this.asked) return;
    this.come.push('fault' in message ? message : message.grey);
    this.wake();
  }

  async *greys(want: Parameters<Film['greys']>[0]): AsyncGenerator<Grey, void, unknown> {
    this.come.length = 0;
    this.port.postMessage({ want, ahead: AHEAD, of: ++this.asked });
    try {
      for (;;) {
        while (!this.come.length) await new Promise<void>((wake) => (this.wake = wake));
        const next = this.come.shift()!;
        if (!next) return;
        if ('fault' in next) throw new FilmLost(next.fault);
        this.port.postMessage({ taken: true });
        yield next;
      }
    } finally {
      this.port.postMessage({ enough: true });
    }
  }
}

/** Answers what the page asks, on `port`. */
export function serve(port: Port): (message: ToWatcher) => void {
  let paged: PageFilm | null = null;
  const run = async (job: Job, film: Film): Promise<void> => {
    try {
      port.postMessage({ done: await doJob(job, film, (...told) => port.postMessage({ told })) });
    } catch (err) {
      const why = err instanceof FilmLost ? err.why : null;
      port.postMessage({ failed: { why, message: err instanceof Error ? err.message : String(err) } });
    }
  };
  return (message) => {
    if (!('do' in message)) paged?.take(message);
    else if (message.at) {
      const { at, do: job } = message;
      void openFilm(at).then(
        (film) => run(job, film),
        (err: unknown) => {
          // Nobody else would reach the server either.
          if (err instanceof FilmLost && err.why === 'unreachable')
            port.postMessage({ failed: { why: err.why, message: err.message } });
          else port.postMessage({ unopened: true });
        },
      );
    } else void run(message.do, (paged = new PageFilm(port, message.aspect!)));
  };
}

declare const WorkerGlobalScope: (new () => unknown) | undefined;
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const port = self as unknown as Port & { onmessage: ((e: MessageEvent<ToWatcher>) => void) | null };
  const take = serve(port);
  port.onmessage = ({ data }) => take(data);
}
