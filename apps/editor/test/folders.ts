/**
 * The files the editor keeps on a device, as far as it uses them: folders in folders, files that are
 * empty until they are written to their end, and files that go away under whoever holds them.
 */

/** A file whose bytes can go away, as when the stick it is on is pulled out, or that others write to. */
export class Loose extends File {
  gone = false;
  changed = false;
  private check(): void {
    if (this.gone) throw new DOMException('The file is not there.', 'NotFoundError');
    if (this.changed) throw new DOMException('The file could not be read.', 'NotReadableError');
  }
  override slice(...args: Parameters<File['slice']>): Blob {
    const part = super.slice(...args);
    return Object.assign(part, {
      arrayBuffer: async () => {
        this.check();
        return new Response(super.slice(...args)).arrayBuffer();
      },
    });
  }
  override stream(): ReturnType<File['stream']> {
    const whole = super.stream();
    const check = (): void => this.check();
    return whole.pipeThrough(
      new TransformStream({
        transform(piece, out) {
          check();
          out.enqueue(piece);
        },
      }),
    ) as ReturnType<File['stream']>;
  }
}

/**
 * A file on a disk with bad places: whoever reads the byte `at` one of them gets an error, the first
 * `fails` times. `asked` counts how often that was. It is read in pieces of a hundred bytes.
 */
export class BadDisk extends File {
  asked = 0;
  private readonly places: { at: number; fails: number }[];

  constructor(
    private readonly content: Uint8Array<ArrayBuffer>,
    ...places: { at: number; fails?: number }[]
  ) {
    super([content], 'bad.mp4');
    this.places = places.map(({ at, fails = Infinity }) => ({ at, fails }));
  }
  /** The disk is as good as new. */
  heal(): void {
    this.places.length = 0;
  }
  private read(from: number, to: number): Uint8Array<ArrayBuffer> {
    const bad = this.places.find(({ at, fails }) => fails > 0 && from <= at && at < to);
    if (bad) {
      bad.fails--;
      this.asked++;
      throw new DOMException('The file could not be read.', 'NotReadableError');
    }
    return this.content.slice(from, to);
  }
  override slice(from = 0, to = this.size): Blob {
    return Object.assign(super.slice(from, to), {
      arrayBuffer: async () => this.read(from, Math.min(to, this.size)).buffer,
      stream: () => this.piecewise(from, Math.min(to, this.size)),
    });
  }
  override stream(): ReturnType<File['stream']> {
    return this.piecewise(0, this.size);
  }
  private piecewise(from: number, end: number): ReturnType<File['stream']> {
    let at = from;
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull: (out) => {
        if (at >= end) return out.close();
        const next = Math.min(end, at + 100);
        out.enqueue(this.read(at, next));
        at = next;
      },
    }) as ReturnType<File['stream']>;
  }
}

export class Folder {
  readonly folders = new Map<string, Folder>();
  readonly files = new Map<string, Loose>();
  /** What is being written, by name: it goes on when it is told to. */
  readonly held = new Map<string, () => void>();
  /** Writing waits to be told to go on. */
  slow = false;
  full = false;
  /** Called with everything read, before the file is there. */
  finishing: (name: string) => Promise<void> = async () => {};

  getDirectoryHandle = async (name: string): Promise<Folder> => {
    let folder = this.folders.get(name);
    if (!folder) this.folders.set(name, (folder = new Folder()));
    return folder;
  };

  getFileHandle = async (name: string, options?: { create?: boolean }) => {
    if (!this.files.has(name)) {
      if (!options?.create) throw new DOMException('Not there.', 'NotFoundError');
      this.files.set(name, new Loose([], name));
    }
    return {
      getFile: async () => this.files.get(name)!,
      createWritable: async () => {
        if (this.slow) await new Promise<void>((go) => this.held.set(name, go));
        this.held.delete(name);
        const pieces: Uint8Array<ArrayBuffer>[] = [];
        const stream = new WritableStream<Uint8Array<ArrayBuffer>>({
          write: (piece) => {
            if (this.full) throw new DOMException('No room.', 'QuotaExceededError');
            pieces.push(piece);
          },
          close: async () => {
            await this.finishing(name);
            this.files.set(name, new Loose(pieces, name));
          },
        });
        /** A stream into a file can also be written to piece by piece, without a writer of its own. */
        const write = async (piece: Uint8Array<ArrayBuffer>): Promise<void> => {
          const writer = stream.getWriter();
          await writer.write(piece).finally(() => writer.releaseLock());
        };
        return Object.assign(stream, { write });
      },
    };
  };

  removeEntry = async (name: string): Promise<void> => {
    const file = this.files.get(name);
    if (file) file.gone = true;
    this.files.delete(name);
    this.folders.delete(name);
  };

  entries = async function* (this: Folder) {
    const handle = (name: string) => ({ kind: 'file', getFile: async () => this.files.get(name)! });
    yield* Array.from(this.files.keys(), (name) => [name, handle(name)] as const);
  };
  keys = async function* (this: Folder) {
    yield* this.files.keys();
  };
}
