/** Small filesystem / concurrency helpers shared by the server modules. */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fdatasyncSync,
  fsyncSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as zlib from 'node:zlib';

/**
 * The one and only shape an id may have (projects, assets, versions).
 *
 * This is the path-traversal guard: ids end up as file and directory names, so nothing that
 * could contain a separator, a dot or a NUL byte may ever get past it.
 */
export const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

export const isValidId = (value: unknown): value is string => typeof value === 'string' && ID_RE.test(value);

/** Throws on anything that is not a well-formed id. Used right where paths are built (defence in depth). */
export function assertValidId(value: unknown, what = 'id'): asserts value is string {
  if (!isValidId(value)) throw new Error(`refusing to build a path from an invalid ${what}`);
}

export const errorCode = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null ? (err as NodeJS.ErrnoException).code : undefined;

export const isNotFound = (err: unknown): boolean => {
  const code = errorCode(err);
  return code === 'ENOENT' || code === 'ENOTDIR';
};

/** True for the errors a stream reports when the peer simply went away mid-transfer. */
export const isClientAbort = (err: unknown): boolean => {
  const code = errorCode(err);
  return code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'ECONNRESET' || code === 'EPIPE';
};

/** `readFile` that resolves to `null` when the file does not exist. */
export async function readFileIfExists(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

/** Size of a regular file, or `null` if it does not exist. */
export async function fileSize(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

/**
 * Make a folder inside one that exists, unless it is there already. The folders above it are never
 * made: when one of them is missing, the data folder was moved or its disk is gone, and a new one
 * in its place would be taken for it from then on.
 */
export async function makeFolder(path: string): Promise<void> {
  try {
    await mkdir(path);
  } catch (err) {
    if (errorCode(err) !== 'EEXIST') throw err;
  }
}

/** Best-effort fsync of a directory so a rename inside it survives power loss (not supported on Windows). */
async function syncDir(dir: string): Promise<void> {
  try {
    const handle = await open(dir, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    /* not supported on this platform / filesystem */
  }
}

/**
 * Replace `path` atomically: readers see either the old or the new content, never a partial file.
 * The temp file is fsynced before the rename so a crash cannot leave an empty file behind.
 *
 * Callers must serialise writes to the same path (the temp name is fixed on purpose, so a
 * leftover from a crash is simply overwritten by the next write instead of piling up).
 */
export async function atomicWrite(path: string, data: string | Uint8Array, mode = 0o644): Promise<void> {
  const tmp = `${path}.tmp`;
  const handle = await open(tmp, 'w', mode);
  try {
    try {
      await handle.writeFile(data);
      await handle.datasync();
    } finally {
      await handle.close();
    }
    await rename(tmp, path);
  } catch (err) {
    // On a disk that is full, what did fit of it would be the room the next small write needs.
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  await syncDir(dirname(path));
}

/** Make an empty file, or empty the one there is. Its name takes room, where a full disk often has some. */
export async function writeEmpty(path: string): Promise<void> {
  await (await open(path, 'w')).close();
  await syncDir(dirname(path));
}

/**
 * Make `path` with this content, unless there is something at it already. Resolves to whether it
 * was made. Of several that try at the same time one succeeds, and nobody ever finds an empty file
 * or half of one there: neither the others, nor the next start after this one was interrupted or
 * ran out of disk space.
 */
export async function createWhole(path: string, data: string | Uint8Array, mode = 0o644): Promise<boolean> {
  // A name of its own for each attempt, as nobody else is to write into this one.
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const handle = await open(tmp, 'wx', mode);
    try {
      await handle.writeFile(data);
      await handle.datasync();
    } finally {
      await handle.close();
    }
    // The mode passed to open() is filtered by the umask; make sure it really is the one asked for.
    await chmod(tmp, mode).catch(() => undefined);
    try {
      await link(tmp, path);
    } catch (err) {
      if (errorCode(err) === 'EEXIST') throw err;
      // A file system without hard links, such as that of most USB sticks. Copying is the next
      // best thing: it leaves nothing behind either when the disk is full.
      await copyFile(tmp, path, constants.COPYFILE_EXCL);
    }
    await syncDir(dirname(path));
    return true;
  } catch (err) {
    if (errorCode(err) === 'EEXIST') return false;
    throw err;
  } finally {
    await rm(tmp, { force: true });
  }
}

/** What `createWhole` calls the file it writes first, and `lock.ts` the note it has moved aside. */
const ONE_OF_A_KIND = /^(?:lock|secret|identity|create-key)\.[0-9a-f]{12}\.tmp$/;

/**
 * Remove the files in `dir` that were to become another one and are from before `before`: what a
 * server was writing when it was killed. The next write to the same place takes most of them, and
 * there is none for a version, or for a project nobody opens any more. The data directory itself
 * may be one that holds other things as well, so there only the names we make are looked at
 * (`ownNamesOnly`). Resolves to how many there were.
 */
export async function removeUnfinished(dir: string, before: number, ownNamesOnly = false): Promise<number> {
  const names = await readdir(dir).catch((err: unknown) => {
    if (isNotFound(err)) return [];
    throw err;
  });
  let removed = 0;
  for (const name of names) {
    if (!(ownNamesOnly ? ONE_OF_A_KIND.test(name) : name.endsWith('.tmp'))) continue;
    const path = join(dir, name);
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.mtimeMs >= before) continue;
      await rm(path);
      removed++;
    } catch (err) {
      // It has become what it was to become in the meantime.
      if (!isNotFound(err)) throw err;
    }
  }
  return removed;
}

/**
 * `atomicWrite` within the caller's own turn of the event loop, for a small file that is read,
 * judged and written again in one go: nothing else gets to run between the read and the write,
 * so no two of its writers can find each other half-way.
 */
export function atomicWriteSync(path: string, data: string, mode = 0o644): void {
  const tmp = `${path}.tmp`;
  const file = openSync(tmp, 'w', mode);
  try {
    try {
      writeFileSync(file, data);
      fdatasyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  try {
    const dir = openSync(dirname(path), 'r');
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  } catch {
    /* not supported on this platform / filesystem */
  }
}

/** Runs async jobs one at a time per key (e.g. per project), in arrival order. */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(key: string, job: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(job);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }
}

export const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const CRC_TABLE = /* @__PURE__ */ (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** Table-driven CRC-32 (IEEE), for Node versions that predate `zlib.crc32` (< 20.15 / < 22.2). */
export function crc32Fallback(data: Uint8Array, before = 0): number {
  let c = ~before;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * CRC-32 (IEEE) of `data` as an unsigned 32-bit integer. With the one of what came `before` it,
 * the CRC-32 of both together.
 */
export const crc32: (data: Uint8Array, before?: number) => number =
  typeof zlib.crc32 === 'function' ? (data, before = 0) => zlib.crc32(data, before) : crc32Fallback;
