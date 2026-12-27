/**
 * A video file as something to be looked at from one end to the other: its frames in greys, small, one
 * after the other, forwards or backwards. For whatever follows, steadies or measures. The preview goes
 * another way (`sources.ts`): it wants single frames in colour, and as fast as can be.
 *
 * It works the same in the page and in a worker.
 */
import { VideoSampleSink, type Input, type InputVideoTrack, type VideoSample } from 'mediabunny';
import { inputFor, type MediaLocation } from './input';
import type { Grey } from './motion';
import { ConnectionLost, Patience } from './patience';

/** Which frames are wanted. */
export interface Wanted {
  /** Seconds from the beginning of the file. The frame that is seen at `from` is the first one. */
  from: number;
  /** Before `from` to go backwards. */
  to: number;
  /** How wide the greys are to be. A smaller file gives smaller ones. */
  width: number;
  /** Frames that come sooner after the last one than this (seconds) are left out, but for the last of all. */
  least?: number;
}

export interface Shot extends Grey {
  /** When the frames begin that were left out between this one and the one before it in the file. */
  leftOut?: number[];
}

export interface Film {
  /** Its width by its height, as it is seen. */
  readonly aspect: number;
  greys(wanted: Wanted): AsyncIterable<Shot>;
}

/**
 * Why there is nothing to look at: the browser cannot read or decode the file, or there is no
 * connection to the server that has it.
 */
export type FilmFault = 'unreadable' | 'unreachable';

export class FilmLost extends Error {
  constructor(
    readonly why: FilmFault,
    cause?: unknown,
  ) {
    super(why === 'unreachable' ? 'The server could not be reached' : 'The file could not be read', {
      cause,
    });
    this.name = 'FilmLost';
  }
}

/**
 * Times in a file are rounded, and those in a proxy of it by another measure. A frame that begins this
 * soon after a moment is the one that is seen at it. The same goes for the preview (`sources.ts`).
 */
export const NEARLY = 0.002;

/** Codecs whose decoders give the frames in the order of their packets: see `OpenMedia.inOrder`. */
const IN_ORDER: ReadonlySet<string> = new Set(['vp8', 'vp9', 'av1']);

/** Going backwards, so many seconds are decoded at a time, as frames can only be decoded forwards. */
const CHUNK = 1;

export interface OpenFilm extends Film {
  close(): void;
}

/** Opens the picture of the file at `loc`: the proxy, when there is one, since that is quicker to decode. */
export async function openFilm(loc: MediaLocation): Promise<OpenFilm> {
  const patience = loc.blob ? null : new Patience();
  const waited = <T>(work: Promise<T>): Promise<T> => (patience ? patience.during(work) : work);
  for (const from of loc.proxy ? [{ blob: loc.proxy }, loc] : [loc]) {
    let input: Input | null = null;
    try {
      input = inputFor(from, from.blob ? null : patience);
      const track = await waited(input.getPrimaryVideoTrack());
      if (!track || !(await track.canDecode()) || !(track.displayWidth > 0)) throw new Error('No picture');
      const start = await waited(track.getFirstTimestamp());
      const open = input;
      return {
        aspect: track.displayWidth / track.displayHeight,
        greys: (wanted) => greysOf(track, start, wanted, waited),
        close: () => open.dispose(),
      };
    } catch (err) {
      input?.dispose();
      // A proxy that is no good is simply not used.
      if (from === loc) throw new FilmLost(err instanceof ConnectionLost ? 'unreachable' : 'unreadable', err);
    }
  }
  throw new FilmLost('unreadable');
}

async function* greysOf(
  track: InputVideoTrack,
  start: number,
  { from, to, width, least = 0 }: Wanted,
  waited: <T>(work: Promise<T>) => Promise<T>,
): AsyncGenerator<Shot, void, unknown> {
  const w = Math.max(16, Math.round(Math.min(width, track.displayWidth)));
  const h = Math.max(16, Math.round((w * track.displayHeight) / track.displayWidth));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false })!;
  ctx.imageSmoothingQuality = 'medium';
  const sink = new VideoSampleSink(track);
  const inOrder = IN_ORDER.has(track.codec ?? '');
  const shotOf = (sample: VideoSample, t: number, leftOut: number[]): Shot => {
    // A frame that is see-through lies on black, as it does in the preview.
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    sample.draw(ctx, 0, 0, w, h);
    sample.close();
    const { data } = ctx.getImageData(0, 0, w, h);
    const px = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < px.length; i++, j += 4)
      px[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
    return { t, w, h, px, ...(leftOut.length && { leftOut }) };
  };
  const read = async function* (a: number, b: number): AsyncGenerator<Shot, void, unknown> {
    const samples = sink.samples(start + a + NEARLY, start + b + NEARLY);
    /** The one that was left out just now: it may be the last. */
    let out: { sample: VideoSample; t: number } | null = null;
    let leftOut: number[] = [];
    try {
      let last = -Infinity;
      for (;;) {
        const next = await waited(samples.next());
        if (next.done) {
          const rest = out;
          out = null;
          if (rest) yield shotOf(rest.sample, rest.t, leftOut);
          return;
        }
        const sample = next.value;
        // Behind a frame that the decoder passed over, the frame itself knows its time better than its
        // place in the row (see `lateness` in `sources.ts`).
        const own = inOrder ? (sample.toCanvasImageSource() as VideoFrame).timestamp / 1e6 : 0;
        const t = Math.max(sample.timestamp, own > sample.timestamp + 0.001 ? own : 0) - start;
        if (out) {
          out.sample.close();
          leftOut.push(out.t);
          out = null;
        }
        // The first one may have begun long before it is asked for.
        if (t - last < least - NEARLY) {
          out = { sample, t };
          continue;
        }
        last = t;
        yield shotOf(sample, t, leftOut);
        leftOut = [];
      }
    } finally {
      out?.sample.close();
      void samples.return();
    }
  };
  try {
    if (to >= from) yield* read(from, Math.max(to, from + NEARLY));
    else {
      let before = Infinity;
      // The first piece ends just after the frame that is seen at `from`, so that it is in it.
      for (let end = from + NEARLY; ;) {
        const begin = Math.max(to, end - CHUNK);
        const part: Shot[] = [];
        for await (const grey of read(begin, end)) part.push(grey);
        for (const grey of part.reverse())
          if (grey.t < before - NEARLY) {
            before = grey.t;
            yield grey;
          }
        if (begin <= to) return;
        end = begin;
      }
    }
  } catch (err) {
    throw err instanceof ConnectionLost ? new FilmLost('unreachable', err) : new FilmLost('unreadable', err);
  }
}
