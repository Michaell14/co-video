/**
 * Reading a file of this device to its end, off a disk that may not give all of it back.
 *
 * A bad place on a disk or a card fails every time, and a share that stumbles does not. So a place that
 * fails is asked for again, a little later each time, and is given up when it has failed three times
 * with nothing read in between. What is read is used elsewhere: an incomplete copy, or an upload with
 * a hole in it, would be taken for the file by everybody.
 */

/** How often one place of a file is asked for before it is given up. */
const TRIES = 3;
/** How long after the first failure (ms) it is asked for again. After the second it is twice as long. */
const AGAIN_MS = 1000;

/** A part of a file cannot be read, while the rest of it can. */
export class PartUnread extends Error {
  constructor() {
    super('A part of the file cannot be read');
  }
}

/** Whether the bytes of a file can still be had. It may have been moved, changed or deleted since. */
export async function isReadable(file: File): Promise<boolean> {
  try {
    await file.slice(0, 1).arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });

/**
 * What is to be done about the `failed`th failure in a row at one place: returns when it is time to ask
 * again, and throws what the reading comes to when it is not worth it.
 */
async function askAgain(file: File, err: unknown, failed: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || !(await isReadable(file))) throw err;
  if (failed >= TRIES) throw new PartUnread();
  signal.throwIfAborted();
  await pause(failed * AGAIN_MS, signal);
}

/** The bytes of a file from `from` up to `to`. */
export async function bytesOf(
  file: File,
  from: number,
  to: number,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  for (let failed = 0; ;) {
    try {
      return await file.slice(from, to).arrayBuffer();
    } catch (err) {
      await askAgain(file, err, ++failed, signal);
    }
  }
}

/** All of a file, from the first byte to the last. */
export function streamOf(file: File, signal: AbortSignal): ReadableStream<Uint8Array<ArrayBuffer>> {
  let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | null = null;
  let at = 0;
  let failed = 0;
  /** Nobody takes any more of it: the device is full, or the copy was given up. */
  let isOver = false;
  return new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      async pull(out) {
        while (!isOver) {
          let next: ReadableStreamReadResult<Uint8Array<ArrayBuffer>>;
          try {
            reader ??= (at ? file.slice(at) : file).stream().getReader();
            next = await reader.read();
          } catch (err) {
            reader = null;
            await askAgain(file, err, ++failed, signal);
            continue;
          }
          if (isOver) return;
          if (next.done) return out.close();
          // Something has come since the last failure, so the next one is at another place.
          failed = 0;
          at += next.value.byteLength;
          return out.enqueue(next.value);
        }
      },
      cancel: (reason) => {
        isOver = true;
        return reader?.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}
