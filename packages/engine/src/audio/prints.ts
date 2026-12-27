/** Has the prints of a file's noise worked out by a worker, or on the page where there is none. */
import { type NoisePlace, type Quiet, noisesIn } from './noise';

/** What the page asks of the worker: see `noisesIn`. */
export interface PrintAsk {
  number: number;
  quiet: Quiet;
  sound: Float32Array<ArrayBuffer>[][];
  rate: number;
  guessed: boolean;
}

export interface PrintAnswer {
  number: number;
  places: NoisePlace[];
}

/** Once it is found that no worker starts here, none is tried again. */
let lost = false;

/** One worker, for the prints of one file. It is started with the first of them, and ends with `close`. */
export class PrintWorks {
  private worker: Worker | null = null;
  private numbers = 0;
  private readonly asked = new Map<
    number,
    { ask: PrintAsk; done: (places: NoisePlace[]) => void; failed: (err: unknown) => void }
  >();
  private closed = false;

  /** The print of these stretches of the file; nothing once this is closed. */
  of(
    quiet: Quiet,
    sound: Float32Array<ArrayBuffer>[][],
    rate: number,
    guessed: boolean,
  ): Promise<NoisePlace[]> {
    if (this.closed) return Promise.resolve([]);
    const ask: PrintAsk = { number: ++this.numbers, quiet, sound, rate, guessed };
    return new Promise((done, failed) => {
      this.asked.set(ask.number, { ask, done, failed });
      this.send(ask);
    });
  }

  /** No more is wanted. What is under way ends at once, with nothing. */
  close(): void {
    this.closed = true;
    this.worker?.terminate();
    this.worker = null;
    for (const { done } of this.asked.values()) done([]);
    this.asked.clear();
  }

  private send(ask: PrintAsk): void {
    if (!this.worker && !lost && typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./noise.worker.ts', import.meta.url), { type: 'module' });
        this.worker.onmessage = ({ data }: MessageEvent<PrintAnswer>) => this.take(data);
        // The script did not load, or it broke.
        this.worker.onerror = () => {
          lost = true;
          this.worker?.terminate();
          this.worker = null;
          for (const { ask: left } of this.asked.values()) this.here(left);
        };
      } catch {
        lost = true;
      }
    }
    if (this.worker) this.worker.postMessage(ask);
    else this.here(ask);
  }

  /** Work one out on the page, which gets a turn first. Whoever waits for it hears of it when that fails. */
  private here({ number, quiet, sound, rate, guessed }: PrintAsk): void {
    setTimeout(() => {
      if (!this.asked.has(number)) return;
      try {
        this.take({ number, places: noisesIn(quiet, sound, rate, guessed) });
      } catch (err) {
        this.asked.get(number)?.failed(err);
        this.asked.delete(number);
      }
    }, 0);
  }

  private take({ number, places }: PrintAnswer): void {
    this.asked.get(number)?.done(places);
    this.asked.delete(number);
  }
}
