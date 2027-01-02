/**
 * A GIF of the film: which frames it shows, how large it will be, and the making of it, with the
 * arithmetic in a worker. What a GIF is written like stands in `palette.ts`, `dither.ts` and `writer.ts`.
 */
import { resolveFrame, rootOf, type ClipLayer, type FrameDesc, type Project } from '@tandem/core';
import { Compositor } from '../gl/compositor';
import { MediaLibrary, type MediaResolver } from '../media/library';
import { Patience } from '../media/patience';
import { SourceManager } from '../media/sources';
import { pageTurn } from '../turn';
import { GifHands, type GifAnswer, type GifAsk, type GifJob, type Weight } from './hands';

/** The longest film a GIF is made of, in seconds. It has no sound and half the size of a film for each. */
export const GIF_SECONDS = 30;
/** Pictures in a second. More are not told from these, and take their room. */
export const GIF_RATE = 15;

/** Pictures the colours are chosen from in any case, spread over the film. */
const LOOKS = 60;
/**
 * How far two of those may be from each other, as the mean of their blocks in 0 to 255, before all pictures
 * between them are looked at too. A fade to black lies in there, or a flash: its dark reds and blues are in
 * none of the others, and it would be drawn in whatever is nearest, which is blue or purple.
 */
const APART = 32;
/** Blocks a picture is told from another by, across and down, and every how many pixels it is looked at. */
const BLOCKS = [8, 6] as const;
const EVERY = 4;
/** For the size that is told beforehand: places in the film, and pictures drawn one after the other at each. */
const PLACES = 6;
const RUN = 3;

/** One worker that makes one GIF, or the page where there is none. It ends with `close`. */
export class GifMaker {
  private worker: Worker | null = null;
  private hands: GifHands | null = null;
  private numbers = 0;
  private closed: Error | null = null;
  private readonly asked = new Map<
    number,
    { made: (made: unknown) => void; failed: (err: unknown) => void }
  >();
  /** The picture the worker is at. Another is handed to it when this one is in the file. */
  private last: Promise<unknown> = Promise.resolve();

  constructor() {
    if (typeof Worker === 'undefined') return;
    this.worker = new Worker(new URL('./gif.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data: { number, made, failed } }: MessageEvent<GifAnswer>) => {
      const waits = this.asked.get(number);
      this.asked.delete(number);
      if (failed) waits?.failed(new Error(failed));
      else waits?.made(made);
    };
    this.worker.onerror = () => this.close(new Error('The part that makes the GIF did not start.'));
  }

  private async do(job: GifJob, given: Transferable[] = []): Promise<unknown> {
    if (this.closed) throw this.closed;
    if (!this.worker) {
      await pageTurn();
      return (this.hands ??= new GifHands()).do(job);
    }
    const number = ++this.numbers;
    return new Promise((made, failed) => {
      this.asked.set(number, { made, failed });
      this.worker!.postMessage({ number, job } satisfies GifAsk, given);
    });
  }

  /** Hand over a picture, and come back when the one before it is done. */
  private async hand(job: GifJob & { pixels: Uint8Array }): Promise<void> {
    const before = this.last;
    this.last = this.do(job, [job.pixels.buffer as ArrayBuffer]);
    // Whoever waits for it next hears of what went wrong with it.
    this.last.catch(() => {});
    await before;
  }

  look = (pixels: Uint8Array): Promise<void> => this.hand({ what: 'look', pixels });
  add = (pixels: Uint8Array, stands: number): Promise<void> => this.hand({ what: 'add', pixels, stands });

  async begin(width: number, height: number): Promise<void> {
    await this.last;
    await this.do({ what: 'begin', width, height });
  }

  async end(): Promise<Uint8Array<ArrayBuffer>> {
    await this.last;
    return (await this.do({ what: 'end' })) as Uint8Array<ArrayBuffer>;
  }

  weigh(runs: Uint8Array[][], width: number, height: number): Promise<Weight> {
    return this.do({ what: 'weigh', runs, width, height }) as Promise<Weight>;
  }

  /** What is under way ends at once. */
  close(reason = new Error('Given up')): void {
    this.closed ??= reason;
    this.worker?.terminate();
    for (const { failed } of this.asked.values()) failed(this.closed);
    this.asked.clear();
  }
}

/** When picture `i` of a film with `fps` pictures a second begins, in the hundredths a GIF counts in. */
export const gifClock = (i: number, fps: number): number => Math.round((i * 100) / fps);

/** `many` of the `total` pictures, evenly spread, each once. */
function spread(total: number, many: number): number[] {
  const all = Math.min(total, many);
  return Array.from({ length: all }, (_, k) => Math.floor(((k + 0.5) * total) / all));
}

/** Which of the `total` pictures the colours are chosen from: the first, the last and some from everywhere between. */
export const gifLooks = (total: number, most = LOOKS): number[] => [
  ...new Set([0, ...spread(total, most), total - 1]),
];

/** What a picture is told from another by: the mean red, green and blue of its blocks. */
export function gifSign(pixels: Uint8Array, width: number, height: number): Float32Array {
  const [across, down] = BLOCKS;
  const sum = new Float32Array(across * down * 3);
  const count = new Float32Array(across * down);
  for (let y = 0; y < height; y += EVERY)
    for (let x = 0; x < width; x += EVERY) {
      const block = Math.floor((y * down) / height) * across + Math.floor((x * across) / width);
      const at = (y * width + x) * 4;
      count[block]++;
      for (let c = 0; c < 3; c++) sum[block * 3 + c] += pixels[at + c];
    }
  return sum.map((v, i) => v / Math.max(1, count[Math.floor(i / 3)]));
}

/**
 * The pictures that have to be looked at besides `looks`, whose `signs` these are: all between two that are far
 * apart. In a film that stands or moves slowly there are none, and where much happens they are the half of it.
 */
export function gifLooksBetween(looks: readonly number[], signs: readonly Float32Array[]): number[] {
  const far = (a: Float32Array, b: Float32Array): boolean => {
    let sum = 0;
    for (let i = 0; i < a.length; i += 3)
      sum += Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]);
    return sum / (a.length / 3) > APART;
  };
  return looks.flatMap((from, k) => {
    const to = looks[k + 1];
    if (to === undefined || !far(signs[k], signs[k + 1])) return [];
    return Array.from({ length: to - from - 1 }, (_, i) => from + 1 + i);
  });
}

/** The stretch of the film a GIF is made of. */
export interface GifFilm {
  width: number;
  height: number;
  /** Frames of the main timeline, `to` exclusive. */
  from: number;
  to: number;
  /** Pictures in a second. */
  fps: number;
}

/** The frame of the project that picture `i` shows. */
const frameAt = (project: Project, { from, to, fps }: GifFilm, i: number): number => {
  const rate = project.settings.fpsNum / project.settings.fpsDen;
  return from + Math.min(to - from - 1, Math.floor((i / fps) * rate + 1e-6));
};

/** What stands in a frame, as far as a cut can be told by it: every clip that is drawn, and how often. */
function shown(desc: FrameDesc): string {
  const keys: string[] = [];
  const add = (l: ClipLayer | null): void => {
    if (!l) return;
    keys.push(l.key);
    if (l.inner) keys.push(shown(l.inner));
  };
  for (const layer of desc.layers) {
    if (layer.kind === 'clip') add(layer.layer);
    else {
      add(layer.a);
      add(layer.b);
    }
  }
  return keys.join(' ');
}

/**
 * How large the GIF will be, in bytes. A few short stretches of the film are made into one: the first
 * picture of each says what a cut costs, those after it what goes on. How often there is a cut is
 * counted. It is told in a second or two, and is as good as those stretches stand for the rest.
 */
export async function measureGif(
  given: Project,
  resolver: MediaResolver,
  film: GifFilm,
  signal: AbortSignal,
): Promise<number> {
  const project = rootOf(given);
  const { width, height, from, to, fps } = film;
  const rate = project.settings.fpsNum / project.settings.fpsDen;
  const total = Math.max(1, Math.round(((to - from) / rate) * fps));
  const places = spread(Math.max(1, total - RUN + 1), PLACES);
  const canvas = new OffscreenCanvas(width, height);
  const compositor = new Compositor(canvas);
  compositor.setSize(width, height);
  const library = new MediaLibrary(resolver, new Patience());
  const sources = new SourceManager(compositor.glx, library);
  sources.sequential = true;
  const maker = new GifMaker();
  const giveUp = (): void => maker.close();
  signal.addEventListener('abort', giveUp);
  try {
    const runs: Uint8Array[][] = [];
    for (const at of places) {
      const run: Uint8Array[] = [];
      for (let i = at; i < Math.min(total, at + RUN); i++) {
        signal.throwIfAborted();
        const desc = resolveFrame(project, frameAt(project, film, i));
        await sources.prepare(project, desc, true, width, height);
        signal.throwIfAborted();
        compositor.render(project, desc, sources, { skipPresent: true });
        run.push(compositor.readPixels());
        sources.releaseUnused();
        sources.collect();
        await pageTurn();
      }
      runs.push(run);
    }
    const { first, next } = await maker.weigh(runs, width, height);
    let cuts = 1;
    let before = '';
    for (let i = 0; i < total; i++) {
      const now = shown(resolveFrame(project, frameAt(project, film, i)));
      if (i && now !== before) cuts++;
      before = now;
    }
    return Math.round(800 + cuts * first + (total - cuts) * next);
  } finally {
    signal.removeEventListener('abort', giveUp);
    maker.close();
    sources.dispose();
    compositor.dispose();
    library.dispose();
  }
}
