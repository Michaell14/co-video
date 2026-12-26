/**
 * Files of which a part cannot be read: a bad block on a disk, a card that wears out, a copy on a share
 * that lost a piece.
 *
 * Whoever reads such a file gets an error at that place, and what demuxes it is no further with it: the
 * reader that met the error is kept, and fails for everything near by from then on. So the place is read
 * here as if there were nothing but zeros in it. That is what a file is like that was copied off such a
 * disk, and everything that shows, plays and exports films knows how to get past it (see `losses.ts`).
 *
 * A file that has gone altogether, because it was moved, changed or deleted, is told from that by its
 * first byte: then the error is handed on, for `MediaLibrary.doubt` to look into.
 */

/** Whether the bytes of a file of this device can still be had: it may have been moved, changed or deleted. */
export const isReadable = (file: Blob): Promise<boolean> =>
  file
    .slice(0, 1)
    .arrayBuffer()
    .then(
      () => true,
      () => false,
    );

/** Bytes that are given up at a time. A disk takes seconds to find out that it cannot read a block. */
const PIECE = 2 ** 16;
/** Where one piece after the other fails, twice as many are given up each time, up to this. */
const MOST = 2 ** 20;
/** After so long (ms) a place that could not be read is asked for again: a share can have come back. */
const HOLD_MS = 60_000;

interface Dead {
  from: number;
  to: number;
  /** When it was last found that it cannot be read. */
  at: number;
}

/** What is known of one file, shared by all that read it. */
class Places {
  private dead: Dead[] = [];

  constructor(readonly file: Blob) {}

  /** The place that cannot be read which holds `pos`, or else the first one behind it. */
  next(pos: number): Dead | null {
    const now = performance.now();
    this.dead = this.dead.filter((d) => now - d.at < HOLD_MS);
    return this.dead.reduce<Dead | null>(
      (first, d) => (d.to > pos && (!first || d.from < first.from) ? d : first),
      null,
    );
  }

  /** The bytes from `pos` up to `end` at the most, with zeros for what cannot be read. */
  async piece(pos: number, end: number): Promise<Uint8Array<ArrayBuffer>> {
    const before = this.dead.find((d) => d.to === pos);
    const length = before ? Math.min(MOST, before.to - before.from) : PIECE;
    const to = Math.min(end, Math.floor(pos / PIECE) * PIECE + Math.max(PIECE, length));
    try {
      const bytes = await this.file.slice(pos, Math.min(to, pos + PIECE)).arrayBuffer();
      if (!bytes.byteLength) throw new Error('The file is shorter than it was.');
      return new Uint8Array(bytes);
    } catch (err) {
      if (!(await isReadable(this.file))) throw err;
      const at = performance.now();
      if (before) Object.assign(before, { to, at });
      else this.dead.push({ from: pos, to, at });
      console.warn(`[media] ${to - pos} bytes from ${pos} on cannot be read`, err);
      return new Uint8Array(to - pos);
    }
  }
}

/**
 * The part of a file from `from` to `to`, as what demuxes it reads it: in a stream, or all at once. The
 * bytes are the file's own, straight from the browser, for as long as they can be had.
 */
export class Mended extends Blob {
  private readonly places: Places;

  constructor(
    file: Blob | Places,
    private readonly from = 0,
    private readonly to = file instanceof Places ? file.file.size : file.size,
  ) {
    const places = file instanceof Places ? file : new Places(file);
    super([places.file.slice(from, to)], { type: places.file.type });
    this.places = places;
  }

  override slice(start = 0, end = this.size): Blob {
    const at = (n: number): number => this.from + Math.min(this.size, Math.max(0, n < 0 ? this.size + n : n));
    return new Mended(this.places, at(start), Math.max(at(start), at(end)));
  }

  override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
    const { places, to } = this;
    let pos = this.from;
    let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | null = null;
    /** The stream has broken off, so the place is not far: what lies in front of it can still be had. */
    let looking = false;
    const next = async (): Promise<Uint8Array<ArrayBuffer> | null> => {
      while (pos < to) {
        const dead = places.next(pos);
        if (dead && dead.from <= pos) {
          looking = false;
          return new Uint8Array(Math.min(to, dead.to) - pos);
        }
        if (looking) return places.piece(pos, Math.min(to, dead?.from ?? to));
        try {
          reader ??= places.file
            .slice(pos, dead?.from ?? to)
            .stream()
            .getReader();
          const { value } = await reader.read();
          if (value) return value;
          // It came to the end that was asked for, unless the file has become shorter.
          looking = pos < (dead?.from ?? to);
        } catch {
          looking = true;
        }
        reader = null;
      }
      return null;
    };
    return new ReadableStream(
      {
        pull: async (out) => {
          const bytes = await next();
          if (!bytes) return out.close();
          pos += bytes.length;
          out.enqueue(bytes);
        },
        cancel: (reason) => reader?.cancel(reason),
      },
      // What was not asked for is not read: the browser has some more in store as it is.
      { highWaterMark: 0 },
    );
  }

  override async arrayBuffer(): Promise<ArrayBuffer> {
    const { places, from, to } = this;
    if ((places.next(from)?.from ?? to) >= to) {
      const all = await places.file
        .slice(from, to)
        .arrayBuffer()
        .catch(() => null);
      if (all) return all;
    }
    const bytes = new Uint8Array(to - from);
    for (let pos = from; pos < to;) {
      const dead = places.next(pos);
      if (dead && dead.from <= pos) {
        pos = dead.to;
        continue;
      }
      const piece = await places.piece(pos, Math.min(to, dead?.from ?? to));
      bytes.set(piece, pos - from);
      pos += piece.length;
    }
    return bytes.buffer;
  }
}
