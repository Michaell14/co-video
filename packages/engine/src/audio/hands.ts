/** What the worker that listens to files is asked, and does: see `ears.ts`, which does it itself without one. */
import { PrintMeter, type Sample, type SoundPrint, laidOver, placesOf } from './align';
import { SongMeter, type SongPrint, beatsOf } from './beats';

/** What is asked of the worker, one thing after the other. */
export type EarJob =
  /** Another file comes. What was heard of one that broke off is not a part of it. */
  | { what: 'begin' }
  | { what: 'hear'; for: 'print' | 'beats'; samples: Float32Array<ArrayBuffer>; rate: number }
  | { what: 'print' }
  | { what: 'beats' }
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

/** One file as a meter hears it. It can go on at another rate, for a decoder that is new to it. */
class Heard<Print extends { seconds: number }> {
  private meter: { push(samples: Float32Array): void; print(): Print } | null = null;
  private rate = 0;
  private parts: Print[] = [];

  constructor(
    private readonly begin: (rate: number) => { push(samples: Float32Array): void; print(): Print },
    private readonly join: (parts: Print[], seconds: number) => Print,
  ) {}

  forget(): void {
    this.parts = [];
    this.meter = null;
    this.rate = 0;
  }

  hear(samples: Float32Array, rate: number): void {
    if (rate !== this.rate) this.close();
    this.rate = rate;
    (this.meter ??= this.begin(rate)).push(samples);
  }

  /** What was heard of the file, and the next one begins. */
  print(): Print {
    this.close();
    const { parts } = this;
    this.parts = [];
    if (parts.length === 1) return parts[0];
    return this.join(
      parts,
      parts.reduce((sum, { seconds }) => sum + seconds, 0),
    );
  }

  private close(): void {
    if (this.meter) this.parts.push(this.meter.print());
    this.meter = null;
    this.rate = 0;
  }
}

function joined<T extends Uint8Array | Float32Array>(parts: T[], to: new (length: number) => T): T {
  const all = new to(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** Does the jobs, in the worker or on the page. */
export class Hands {
  private readonly prints = new Heard<SoundPrint>(
    (rate) => new PrintMeter(rate),
    (parts, seconds) => ({
      levels: joined(
        parts.map((part) => part.levels),
        Uint8Array,
      ),
      seconds,
    }),
  );
  private readonly songs = new Heard<SongPrint>(
    (rate) => new SongMeter(rate),
    (parts, seconds) => ({
      levels: joined(
        parts.map((part) => part.levels),
        Uint8Array,
      ),
      notes: joined(
        parts.map((part) => part.notes),
        Float32Array,
      ),
      seconds,
    }),
  );

  do(job: EarJob): unknown {
    switch (job.what) {
      case 'begin':
        this.prints.forget();
        this.songs.forget();
        return null;
      case 'hear':
        (job.for === 'beats' ? this.songs : this.prints).hear(job.samples, job.rate);
        return null;
      case 'print':
        return this.prints.print();
      case 'beats':
        return beatsOf(this.songs.print());
      case 'places':
        return placesOf(job.a, job.b);
      case 'laid':
        return laidOver(job.a, job.b, job.reach, job.rate);
    }
  }
}
