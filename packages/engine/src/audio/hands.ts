/** What the worker that lines recordings up is asked, and does: see `ears.ts`, which does it itself without one. */
import { PrintMeter, type Sample, type SoundPrint, laidOver, placesOf } from './align';

/** What is asked of the worker, one thing after the other. */
export type EarJob =
  | { what: 'hear'; samples: Float32Array<ArrayBuffer>; rate: number }
  | { what: 'print' }
  | { what: 'places'; a: SoundPrint; b: SoundPrint }
  | { what: 'laid'; a: Sample; b: Sample; reach: number; rate: number };

export interface EarAsk {
  number: number;
  job: EarJob;
}

export interface EarAnswer {
  number: number;
  made: unknown;
}

/** Does the jobs, in the worker or on the page. */
export class Hands {
  private meter: PrintMeter | null = null;
  private rate = 0;
  private before: SoundPrint[] = [];

  do(job: EarJob): unknown {
    switch (job.what) {
      case 'hear':
        if (job.rate !== this.rate) this.close();
        this.rate = job.rate;
        (this.meter ??= new PrintMeter(job.rate)).push(job.samples);
        return null;
      case 'print': {
        this.close();
        const [levels, seconds] = [this.before.map((part) => part.levels), this.before.map((p) => p.seconds)];
        this.before = [];
        const all = new Uint8Array(levels.reduce((sum, { length }) => sum + length, 0));
        let at = 0;
        for (const part of levels) {
          all.set(part, at);
          at += part.length;
        }
        return { levels: all, seconds: seconds.reduce((sum, s) => sum + s, 0) } satisfies SoundPrint;
      }
      case 'places':
        return placesOf(job.a, job.b);
      case 'laid':
        return laidOver(job.a, job.b, job.reach, job.rate);
    }
  }

  /** A file can go on at another rate, for a decoder that is new to it. */
  private close(): void {
    if (this.meter) this.before.push(this.meter.print());
    this.meter = null;
    this.rate = 0;
  }
}
