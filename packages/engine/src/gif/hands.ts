/** What the worker that makes a GIF is asked, and does: see `maker.ts`, which does it itself without one. */
import { type Palette, Colours } from './palette';
import { GifWriter } from './writer';

/** What is asked of it, one thing after the other. The pictures have four bytes for each pixel. */
export type GifJob =
  /** One of the pictures the colours are chosen from. */
  | { what: 'look'; pixels: Uint8Array }
  /** All of those have been seen: the file begins. */
  | { what: 'begin'; width: number; height: number }
  /** The next picture of the file, and how long it stands, in hundredths of a second. */
  | { what: 'add'; pixels: Uint8Array; stands: number }
  | { what: 'end' }
  /** How many bytes a picture takes that begins something, and one that goes on (see `measure`). */
  | { what: 'weigh'; runs: Uint8Array[][]; width: number; height: number };

export interface Weight {
  first: number;
  next: number;
}

export interface GifAsk {
  number: number;
  job: GifJob;
}

export interface GifAnswer {
  number: number;
  made: unknown;
  failed?: string;
}

const mean = (all: number[]): number => all.reduce((sum, n) => sum + n, 0) / Math.max(1, all.length);

export class GifHands {
  private colours = new Colours();
  private writer: GifWriter | null = null;

  do(job: GifJob): unknown {
    switch (job.what) {
      case 'look':
        this.colours.look(job.pixels);
        return null;
      case 'begin':
        this.writer = new GifWriter(job.width, job.height, this.palette());
        return null;
      case 'add':
        this.writer!.add(job.pixels, job.stands);
        return null;
      case 'end':
        return this.writer!.end();
      case 'weigh':
        return this.weigh(job.runs, job.width, job.height);
    }
  }

  private palette(): Palette {
    const palette = this.colours.palette();
    this.colours = new Colours();
    return palette;
  }

  private weigh(runs: Uint8Array[][], width: number, height: number): Weight {
    for (const run of runs) for (const pixels of run) this.colours.look(pixels);
    const palette = this.palette();
    const [first, next]: number[][] = [[], []];
    for (const run of runs) {
      const writer = new GifWriter(width, height, palette);
      let before = writer.length;
      run.forEach((pixels, i) => {
        writer.add(pixels, 7);
        writer.flush();
        (i ? next : first).push(writer.length - before);
        before = writer.length;
      });
    }
    return { first: mean(first), next: mean(next) };
  }
}
