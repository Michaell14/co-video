/**
 * The full state of a document as it is kept on disk (snapshots and versions), with a checksum
 * behind it, as every record of a log has one in front:
 *
 *   state (one Yjs update) | "TdCk" | u32be CRC-32 of the state
 *
 * A bad disk changes a byte here and there, and Yjs reads many such states without a complaint, as
 * a project that nobody made. It reads an update from the front and does not look at what comes
 * behind it, so a server from before there was a checksum reads these files like any other. A
 * file without one is from such a server, and is taken as it is.
 */
import type { FileHandle } from 'node:fs/promises';
import { crc32 } from './util';

const MARK = Buffer.from('TdCk', 'latin1');
const SUM_BYTES = MARK.byteLength + 4;
/** How much of a file is in memory at a time while it is checked. */
const CHUNK_BYTES = 256 * 1024;

export function withSum(state: Uint8Array): Buffer {
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(state));
  return Buffer.concat([state, MARK, sum]);
}

/** The checksum in the last bytes of a file, or `null` when there is none. */
function sumIn(tail: Buffer): number | null {
  if (tail.byteLength < SUM_BYTES || !tail.subarray(-SUM_BYTES, -4).equals(MARK)) return null;
  return tail.readUInt32BE(tail.byteLength - 4);
}

/**
 * Whether a file without a checksum cannot be a state at all, going by how it begins. Losing the
 * power leaves many a file empty or full of zeros, and to Yjs any number of zeros is the state of
 * an empty document, of which the first two are all that is ever written.
 */
const isBlank = (beginning: Buffer, size: number): boolean =>
  size === 0 || (size > 2 && beginning[0] === 0 && beginning[1] === 0);

/** The state in the contents of a file, or `null` when they are not what was written. */
export function checkedState(file: Buffer): Uint8Array | null {
  const sum = sumIn(file);
  // A plain Uint8Array view (not a Buffer, whose slice() semantics differ) is what Yjs expects.
  const state = new Uint8Array(
    file.buffer,
    file.byteOffset,
    file.byteLength - (sum === null ? 0 : SUM_BYTES),
  );
  const whole = sum === null ? !isBlank(file, file.byteLength) : crc32(state) === sum;
  return whole ? state : null;
}

/**
 * The same for a file that is only passed on: how many bytes at its beginning are the state. The
 * file is gone through a piece at a time, as many people may ask for a large one at once.
 */
export async function checkedLength(file: FileHandle): Promise<number | null> {
  const { size } = await file.stat();
  const tail = Buffer.alloc(Math.min(size, SUM_BYTES));
  await file.read(tail, 0, tail.byteLength, size - tail.byteLength);
  const sum = sumIn(tail);
  if (sum === null) {
    const beginning = Buffer.alloc(2);
    await file.read(beginning, 0, 2, 0);
    return isBlank(beginning, size) ? null : size;
  }
  const length = size - SUM_BYTES;
  const chunk = Buffer.alloc(Math.min(length, CHUNK_BYTES));
  let found = 0;
  for (let pos = 0; pos < length;) {
    const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.byteLength, length - pos), pos);
    if (bytesRead === 0) return null;
    found = crc32(chunk.subarray(0, bytesRead), found);
    pos += bytesRead;
  }
  return found === sum ? length : null;
}
