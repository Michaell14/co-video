/**
 * A file's sound decoded by a worker, for a preview whose page is too busy to decode it.
 *
 * The browser's `AudioDecoder` decodes elsewhere, but takes one packet at a time: the next one is
 * begun when the page has been told of the one before. A page whose every frame takes longer to
 * draw than a frame lasts has always the next frame to draw when it has done with one, and comes to
 * the decoder once between two of them. So a decoder in the page gives one packet a frame, however
 * fast it is. A packet of Opus is 20 ms: at 30 frames a second or fewer that is less sound than
 * plays meanwhile, and a voice that is once behind is never heard again. Reading a file goes the
 * same way, a piece for each turn of the page.
 *
 * In a worker neither waits for the page, which is handed what has been decoded meanwhile, many
 * packets at a time. The worker opens the file for itself and reads it with the same sink over the
 * same decoder (`offpage.worker.ts`), so its buffers are those the page would have made, at the
 * same times. There is one worker for the page, started when it is first needed, and stopped when
 * the last file it has read is closed.
 *
 * A file with a `fetch` of its own (`MediaLocation`) the worker cannot ask for. It has the page
 * do that, and is handed what comes. Each piece takes the page a turn, as a packet would, but there
 * are seconds of sound in one.
 */
import { InputDisposedError, type WrappedAudioBuffer } from 'mediabunny';
import { describeCause } from '../media/cause';
import type { MediaLocation } from '../media/input';

/** Where the worker has a file from. With `byPage` it has the page ask for it: see `Errand`. */
export type WorkerLocation = Pick<MediaLocation, 'blob' | 'url' | 'headers'> & { byPage?: boolean };

/** What the page asks of the worker. Reads and files go by numbers the page gives them. */
export type Ask =
  | { ask: 'read'; read: number; file: number; at: WorkerLocation; from?: number; to?: number }
  /** An answer of that read has been taken: there is room for one more. */
  | { ask: 'more'; read: number }
  | { ask: 'stop'; read: number }
  | { ask: 'close'; file: number }
  /** What has come of an errand is to be taken. */
  | { ask: 'take'; errand: number; got: Got };

/** The server's answer, a piece of the file (null: there are no more), or word that nothing comes. */
export type Got =
  | { status: number; headers: [string, string][] }
  | { piece: Uint8Array<ArrayBuffer> | null }
  | { failed: string };

/**
 * A request for a file that the worker has the page make, by a number of the worker's. The page
 * hands over as many pieces as there is room for, counted from the first, and none once it is over.
 */
export type Errand =
  | { errand: number; file: number; headers: [string, string][] }
  | { errand: number; room: number }
  | { errand: number; over: true };

/** Room for so many pieces there is from the start. A browser gives a piece 64 kB at the most. */
export const PIECES = 8;

/** One decoded buffer on its way to the page: its samples, one array for each channel. */
export interface Decoded {
  timestamp: number;
  rate: number;
  channels: Float32Array<ArrayBuffer>[];
}

/** The next buffers of a read, and whether they are the last: it has come to its end, or failed. */
export interface Answer {
  read: number;
  sound: Decoded[];
  end: boolean;
  error: { name: string; message: string } | null;
  /** The worker cannot get at the sound of the file, which the page has open. */
  unopened?: boolean;
}

/** What the worker says first: whether it has a decoder. */
export interface Hello {
  decodes: boolean;
}

/**
 * No worker decodes here: the browser would not start one, or gives it no decoder, or the worker
 * could not open the file.
 */
export class OffPageLost extends Error {
  constructor() {
    super('No worker decodes sound here.');
    this.name = 'OffPageLost';
  }
}

let worker: Worker | null = null;
/** Once it is found that no worker decodes here, none is asked again. */
let lost = false;
let numbers = 0;
/** The reads under way, each with what takes its answers; null for the last one when there is no worker. */
const reads = new Map<number, (answer: Answer | null) => void>();
/** The files the worker has open. */
const files = new Map<number, OffPage>();
/** The errands the page is on. */
const errands = new Map<number, { room: number; wake: () => void; ctrl: AbortController }>();

function stop(): void {
  worker?.terminate();
  worker = null;
  // Nobody is left to say that they are over.
  for (const { ctrl } of errands.values()) ctrl.abort();
  errands.clear();
}

function lose(): void {
  lost = true;
  stop();
  for (const take of Array.from(reads.values())) take(null);
}

function ask(message: Ask): void {
  if (lost) return;
  if (!worker) {
    try {
      worker = new Worker(new URL('./offpage.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      lose();
      return;
    }
    // The script did not load, or it broke: what is asked of it is not answered any more.
    worker.onerror = lose;
    worker.onmessage = ({ data }: MessageEvent<Answer | Hello | Errand>) => {
      if ('read' in data) reads.get(data.read)?.(data);
      else if ('errand' in data) run(data);
      else if (!data.decodes) lose();
    };
  }
  worker.postMessage(message);
}

function run(message: Errand): void {
  if ('file' in message) {
    const { errand, file, headers } = message;
    void files.get(file)?.fetchFor(errand, headers);
    return;
  }
  const under = errands.get(message.errand);
  if (!under) return;
  if ('over' in message) under.ctrl.abort();
  else {
    under.room = message.room;
    under.wake();
  }
}

/** The sound of the file at `at`, as `AudioBufferSink` gives it for the file's primary audio track. */
export class OffPage {
  private readonly file = ++numbers;
  /** The reads of this file that are under way. */
  private readonly under = new Set<number>();
  private closed = false;
  private unopened = false;

  constructor(private readonly at: MediaLocation) {}

  /** Whether the file is read from a server: its worker asks for all it needs of it once more. */
  get far(): boolean {
    return !this.at.blob;
  }

  /** Whether there is any point in asking. */
  get usable(): boolean {
    return !lost && !this.unopened && typeof Worker !== 'undefined';
  }

  /**
   * The buffers `AudioBufferSink.buffers(from, to)` gives, and the error it throws, by its name and
   * its message. Throws `OffPageLost` when there is no worker to give them, or none any more, and
   * when it cannot open the file: that is for whoever has it open to read then.
   */
  async *buffers(from?: number, to?: number): AsyncGenerator<WrappedAudioBuffer, void, unknown> {
    if (this.closed) throw new InputDisposedError();
    if (lost || this.unopened) throw new OffPageLost();
    const read = ++numbers;
    const answers: (Answer | null)[] = [];
    let wake = (): void => {};
    reads.set(read, (answer) => {
      answers.push(answer);
      wake();
    });
    this.under.add(read);
    let over = false;
    try {
      files.set(this.file, this);
      const { blob, headers } = this.at;
      const at = blob ? { blob } : { url: this.url, headers, byPage: !!this.at.fetch };
      ask({ ask: 'read', read, file: this.file, at, from, to });
      while (!over) {
        while (!answers.length) await new Promise<void>((resolve) => (wake = resolve));
        const answer = answers.shift()!;
        if (!answer) throw new OffPageLost();
        over = answer.end;
        if (answer.unopened) {
          this.unopened = true;
          throw new OffPageLost();
        }
        if (!over) ask({ ask: 'more', read });
        for (const { timestamp, rate, channels } of answer.sound) {
          const { length } = channels[0];
          const buffer = new AudioBuffer({ numberOfChannels: channels.length, length, sampleRate: rate });
          channels.forEach((samples, c) => buffer.copyToChannel(samples, c));
          yield { buffer, timestamp, duration: length / rate };
        }
        if (answer.error) throw Object.assign(new Error(answer.error.message), { name: answer.error.name });
      }
    } finally {
      reads.delete(read);
      this.under.delete(read);
      if (!over) ask({ ask: 'stop', read });
    }
  }

  /** A worker takes an address to be relative to its own script. */
  private get url(): string {
    return new URL(this.at.url!, location.href).href;
  }

  /**
   * Ask for the file for the worker, which has said in `headers` which part of it. It is not asked
   * where: the page asks for no other address on its word.
   */
  async fetchFor(errand: number, headers: [string, string][]): Promise<void> {
    const ctrl = new AbortController();
    const { signal } = ctrl;
    const under = { room: PIECES, wake: () => {}, ctrl };
    errands.set(errand, under);
    signal.addEventListener('abort', () => under.wake());
    const tell = (got: Got): void => {
      if (!signal.aborted) ask({ ask: 'take', errand, got });
    };
    try {
      const res = await this.at.fetch!(this.url, { headers, signal });
      if (!res.body) throw new TypeError(`The server answered ${res.status}, and nothing else`);
      tell({ status: res.status, headers: Array.from(res.headers) });
      const reader = res.body.getReader();
      for (let given = 0; ; given++) {
        while (given >= under.room && !signal.aborted) await new Promise<void>((wake) => (under.wake = wake));
        const piece = signal.aborted ? null : ((await reader.read()).value ?? null);
        tell({ piece });
        if (!piece) break;
      }
    } catch (err) {
      tell({ failed: describeCause(err) });
    } finally {
      // The next worker counts from the beginning again: by now the number may be of one of its own.
      if (errands.get(errand) === under) errands.delete(errand);
    }
  }

  /** The file is not to be read any more: reads under way end as reads of a disposed `Input` do. */
  close(): void {
    this.closed = true;
    const { name, message } = new InputDisposedError();
    for (const read of Array.from(this.under))
      reads.get(read)?.({ read, sound: [], end: true, error: { name, message } });
    if (!files.delete(this.file)) return;
    if (files.size) ask({ ask: 'close', file: this.file });
    else stop();
  }
}

/** For how long (seconds) a file is read on that nobody plays yet. */
const WARMED = 5;

/** A read by the worker of what the page may ask of it soon. */
export interface Warming {
  /** The first of the sound has come. */
  readonly there: boolean;
  /** Where in the file (seconds) it stops. */
  readonly to: number;
  /** It is of no use any more. */
  stop(): void;
}

/**
 * Have the worker open `file` and read on from second `from` of it, so that it has the sound at
 * hand when it is asked for what follows. Where it cannot, the sound is never there.
 */
export function warm(file: Pick<OffPage, 'buffers'>, from: number): Warming {
  let stopped = false;
  let there = false;
  const to = from + WARMED;
  void (async () => {
    try {
      for await (const _ of file.buffers(from, to)) {
        if (stopped) return;
        there = true;
      }
    } catch {
      // Whoever plays the file has it open, and is told by its own reads what is wrong with it.
    }
  })();
  return {
    get there() {
      return there;
    },
    to,
    stop() {
      stopped = true;
    },
  };
}
