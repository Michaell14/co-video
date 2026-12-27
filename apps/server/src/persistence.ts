/**
 * File-based persistence for one Yjs document.
 *
 *   <dir>/<kind>.snapshot   full state (`Y.encodeStateAsUpdate`) and its checksum (sum.ts),
 *                           replaced atomically
 *   <dir>/<kind>.log        append-only incremental updates received since that snapshot
 *
 * Log record:  u32be payload length | u32be CRC-32 of payload | payload (one Yjs update)
 *
 * Loading applies the snapshot and then replays the log. Updates are appended in small batches
 * as they arrive; once the log grows past ~1 MiB (and whenever the store is closed) the document
 * is compacted: a fresh snapshot is written and the log is emptied.
 *
 * Yjs updates are idempotent and commutative, which keeps the crash story simple: replaying an
 * update that is already contained in the snapshot is harmless, so "new snapshot + old log" (a
 * crash between the two steps of a compaction) loads to exactly the same document.
 */
import { constants } from 'node:fs';
import { access, copyFile, open, rename, rm, stat, truncate } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as Y from 'yjs';
import type { DocKind } from '@tandem/core';
import { isFull } from './space';
import { checkedState, withSum } from './sum';
import { RECOUNT_AFTER_STRUCTS, measureUpdate, weigh, weightOf } from './updateSize';
import { atomicWrite, crc32, fileSize, isNotFound, readFileIfExists } from './util';

const RECORD_HEADER_BYTES = 8;
/** Updates are written at most this long after they were applied (the brief allows up to 200 ms). */
const FLUSH_DELAY_MS = 100;
/** Back-off before retrying after a failed write (disk full, I/O error). */
const RETRY_DELAY_MS = 1000;
/** How long writing has to fail before the people in the project hear of it: a moment is nothing to them. */
const BEHIND_AFTER_MS = 2000;
/** How often a write that fails again and again is reported. */
const REPORT_AGAIN_MS = 10 * 60 * 1000;
/** Compact once the log is larger than this. */
export const COMPACT_LOG_BYTES = 1024 * 1024;
/**
 * How much is gone through at most in search of the next whole record of a damaged log. Behind one
 * large change, such as a version that was restored, it can take a gigabyte. This takes a second or two.
 */
const MAX_SEARCH_BYTES = 4 * 1024 ** 3;

/** The files of a document hold more than the server is set up to load. */
export class DocumentTooLargeError extends Error {
  constructor(paths: string[], size: number, limit: number, unit: 'bytes' | 'structs') {
    const hold = paths.length > 1 ? 'hold' : 'holds';
    super(`${paths.join(' and ')} ${hold} ${size} ${unit}, and at most ${limit} are loaded`);
    this.name = 'DocumentTooLargeError';
  }
}

export interface DocStoreLimits {
  /**
   * Largest snapshot that is loaded. The log may hold this much again plus one compaction's
   * worth: it collects every update taken since the snapshot, also ones that replaced each other.
   */
  maxBytes?: number;
  /**
   * Most the snapshot and the log may hold together: what the caller could hold of one document
   * if it held nothing else. Files beyond it will not fit however long the caller waits.
   */
  maxStoredBytes?: number;
  /** Most the stored document may weigh in structs (see updateSize.ts): they are what costs memory. */
  maxStructs?: number;
  /**
   * Called with the size of the stored files before any of them is read, and with the weight of
   * the snapshot and of each update in the log right before it is applied (now and then with a
   * negative amount, when a recount finds the document lighter than the sum of its updates).
   * Throwing stops the load there, which is how a caller keeps several loads within one budget.
   */
  reserveBytes?: (bytes: number) => void;
  reserveStructs?: (structs: number) => void;
}

/** The two files of a document, and how much each holds. */
export interface StoredDoc {
  snapshotPath: string;
  logPath: string;
  snapshotBytes: number;
  logBytes: number;
}

/** Whether an open file is the one that is found at `path` right now. */
async function isAt(handle: FileHandle, path: string): Promise<boolean> {
  // As big integers: a file number can have more digits than a number keeps apart.
  const held = await handle.stat({ bigint: true });
  try {
    const found = await stat(path, { bigint: true });
    return found.ino === held.ino && found.dev === held.dev;
  } catch (err) {
    if (isNotFound(err)) return false;
    throw err;
  }
}

/**
 * Whether an open file has a name anywhere. One that was deleted takes everything that is written to
 * it, and all of that goes when it is closed. A folder that is moved to another disk ends like this:
 * it is copied there, and then deleted here.
 */
async function hasName(handle: FileHandle): Promise<boolean> {
  // Where not even that can be asked, the disk is gone, and the next write says so.
  return (await handle.stat().catch(() => null))?.nlink !== 0;
}

/** What is stored of a document, by the size of its files: nothing of them is read. */
export async function storedDoc(dir: string, kind: DocKind): Promise<StoredDoc> {
  const snapshotPath = join(dir, `${kind}.snapshot`);
  const logPath = join(dir, `${kind}.log`);
  return {
    snapshotPath,
    logPath,
    snapshotBytes: (await fileSize(snapshotPath)) ?? 0,
    logBytes: (await fileSize(logPath)) ?? 0,
  };
}

/** How large a log `DocStore.open` reads next to a snapshot of at most `maxBytes`. */
const maxLogBytesFor = (maxBytes: number): number => maxBytes + COMPACT_LOG_BYTES;

/**
 * Why files of these sizes are more than `limits` let `DocStore.open` read, or `null` when their
 * size is no reason to refuse them. Their weight in structs only shows when they are read.
 */
export function tooLargeToOpen(stored: StoredDoc, limits: DocStoreLimits): DocumentTooLargeError | null {
  const { snapshotPath, logPath, snapshotBytes, logBytes } = stored;
  const maxBytes = limits.maxBytes ?? Infinity;
  const maxLogBytes = maxLogBytesFor(maxBytes);
  const maxStoredBytes = limits.maxStoredBytes ?? Infinity;
  if (snapshotBytes > maxBytes) {
    return new DocumentTooLargeError([snapshotPath], snapshotBytes, maxBytes, 'bytes');
  }
  if (logBytes > maxLogBytes) {
    return new DocumentTooLargeError([logPath], logBytes, maxLogBytes, 'bytes');
  }
  if (snapshotBytes + logBytes > maxStoredBytes) {
    return new DocumentTooLargeError(
      [snapshotPath, logPath],
      snapshotBytes + logBytes,
      maxStoredBytes,
      'bytes',
    );
  }
  return null;
}

/** Frame updates as log records. */
export function encodeLogRecords(updates: readonly Uint8Array[]): Buffer {
  let total = 0;
  for (const update of updates) total += RECORD_HEADER_BYTES + update.byteLength;
  const out = Buffer.allocUnsafe(total);
  let pos = 0;
  for (const update of updates) {
    out.writeUInt32BE(update.byteLength, pos);
    out.writeUInt32BE(crc32(update), pos + 4);
    out.set(update, pos + RECORD_HEADER_BYTES);
    pos += RECORD_HEADER_BYTES + update.byteLength;
  }
  return out;
}

/**
 * Walk the records of a log from the offset `start`. Stops silently at the first record that is
 * incomplete or fails its checksum: that is what a crash in the middle of an append leaves behind,
 * and the framing after a damaged record cannot be trusted. `nextRecord` finds where to go on.
 * `end` is the offset just past the yielded record.
 */
export function* readLogRecords(log: Uint8Array, start = 0): Generator<{ update: Uint8Array; end: number }> {
  const view = new DataView(log.buffer, log.byteOffset, log.byteLength);
  let pos = start;
  while (pos + RECORD_HEADER_BYTES <= log.byteLength) {
    const length = view.getUint32(pos);
    const end = pos + RECORD_HEADER_BYTES + length;
    if (length === 0 || end > log.byteLength) return;
    // A plain Uint8Array view (not a Buffer, whose slice() semantics differ) is what Yjs expects.
    const update = new Uint8Array(log.buffer, log.byteOffset + pos + RECORD_HEADER_BYTES, length);
    if (crc32(update) !== view.getUint32(pos + 4)) return;
    yield { update, end };
    pos = end;
  }
}

/**
 * Where the next whole record begins behind a damaged one at `from`, or `null` when there is none.
 * Mostly the damage is in the update and its length still says where it ends. If not, any place
 * may be the beginning, and one where length and checksum fit is no accident. `work` is how many
 * bytes may be gone through for it, so that a log with odd contents cannot keep the server busy.
 */
function nextRecord(log: Uint8Array, from: number, work: { bytes: number }): number | null {
  const view = new DataView(log.buffer, log.byteOffset, log.byteLength);
  const isRecord = (pos: number): boolean => {
    if (pos + RECORD_HEADER_BYTES > log.byteLength) return false;
    const length = view.getUint32(pos);
    if (length === 0 || pos + RECORD_HEADER_BYTES + length > log.byteLength) return false;
    work.bytes -= length;
    return !readLogRecords(log, pos).next().done;
  };
  if (from + RECORD_HEADER_BYTES > log.byteLength) return null;
  const claimedEnd = from + RECORD_HEADER_BYTES + view.getUint32(from);
  if (isRecord(claimedEnd)) return claimedEnd;
  for (let pos = from + 1; pos + RECORD_HEADER_BYTES < log.byteLength && work.bytes > 0; pos++) {
    if (isRecord(pos)) return pos;
  }
  return null;
}

/** What a damaged log is kept as beside the one that goes on without the damage. */
const damagedName = (logPath: string): string => `${logPath}.damaged-${Date.now()}`;

/** Whether what a log holds from `from` on is no more than the beginning of a record, or nothing. */
function isTorn(log: Uint8Array, from: number): boolean {
  if (from + RECORD_HEADER_BYTES > log.byteLength) return true;
  const length = new DataView(log.buffer, log.byteOffset, log.byteLength).getUint32(from);
  return length === 0 || from + RECORD_HEADER_BYTES + length > log.byteLength;
}

export class DocStore {
  /** Updates applied to the document but not yet written to the log. */
  private pending: Uint8Array[] = [];
  /** What `pending` will take up in the log. */
  private pendingBytes = 0;
  /** Told the exact encoded size of the document each time a snapshot of it is taken. */
  onSnapshot: ((bytes: number) => void) | undefined;
  /** Told each time updates could not be written. They are kept, and tried again before long. */
  onFailure: ((err: unknown) => void) | undefined;
  /** Called when changes have not reached the disk for a moment (`false`), and when they have again. */
  onStored: ((ok: boolean) => void) | undefined;
  /** Since when writing has failed. */
  private failingSince: number | null = null;
  /** Whether `onStored` was last told that it does. */
  private behind = false;
  private timer: NodeJS.Timeout | undefined;
  /** When a failed write was last reported. Forgotten once a write succeeds. */
  private reportedAt = -Infinity;
  /**
   * The open log is of no use any more: it was deleted, or its disk went away and did not take it
   * along when it came back. What it had since the last snapshot may be nowhere but in the document,
   * so only a snapshot will do, and a new log beside it.
   */
  private logLost = false;
  /** All disk work runs through this chain, one operation at a time. */
  private chain: Promise<void> = Promise.resolve();
  private closed = false;

  private constructor(
    private readonly doc: Y.Doc,
    private readonly snapshotPath: string,
    private readonly logPath: string,
    private log: FileHandle,
    /** Whether this file system can tell that `log` is still the file at `logPath`, or any at all. */
    private readonly tellsFilesApart: boolean,
    /** Size of the snapshot file. */
    private snapshotBytes: number,
    /** Bytes currently in the log file, which are valid records unless it was not mended. */
    private logBytes: number,
    /** Whether the log is without damaged places. One that has some is kept when it is done with. */
    private logMended: boolean,
    /**
     * The log is never grown past the first, nor the two files together past the second, so that
     * `open()` accepts whatever a crash leaves behind.
     */
    private readonly maxLogBytes: number,
    private readonly maxStoredBytes: number,
  ) {}

  /**
   * Load the persisted state into `doc` (which should be empty) and return a store that will
   * persist further updates handed to `append()`.
   *
   * A snapshot that is damaged makes this throw: starting from an empty document would
   * later overwrite the damaged file with that emptiness, turning a recoverable problem into
   * data loss. A log whose last record is incomplete, on the other hand, is expected after a crash,
   * and that record is cut off. Damage anywhere else costs the records it is in and no others, and
   * the log as it was is kept beside the one that goes on without them.
   *
   * Files larger than `limits` allow are not read, and loading stops before the update that
   * would make the document heavier than they allow (DocumentTooLargeError; `doc` is then left
   * half loaded and must be discarded). A document costs many times its size in memory, and one
   * that is too large to hold must not take the documents of every other project down with it.
   */
  static async open(dir: string, kind: DocKind, doc: Y.Doc, limits: DocStoreLimits = {}): Promise<DocStore> {
    const stored = await storedDoc(dir, kind);
    const { snapshotPath, logPath, snapshotBytes } = stored;
    const tooLarge = tooLargeToOpen(stored, limits);
    if (tooLarge) throw tooLarge;
    const maxLogBytes = maxLogBytesFor(limits.maxBytes ?? Infinity);
    const maxStoredBytes = limits.maxStoredBytes ?? Infinity;
    limits.reserveBytes?.(snapshotBytes + stored.logBytes);

    const snapshot = await readFileIfExists(snapshotPath);
    const log = await readFileIfExists(logPath);

    // Nothing is awaited from here until the document is complete, so whoever keeps count of
    // the documents in memory sees every load either not at all or in full.
    const maxStructs = limits.maxStructs ?? Infinity;
    let structs = 0;
    let sinceCount = 0;
    /** Make sure there is room for an update before it is applied. */
    const weighIn = (update: Uint8Array, path: string): void => {
      let weight = 0;
      try {
        weight = weightOf(measureUpdate(update, doc));
      } catch {
        // Not something the walk can follow. Whether it is an update at all is for Yjs to say.
      }
      if (sinceCount + weight > RECOUNT_AFTER_STRUCTS) {
        // A log of thousands of edits to one field weighs thousands of structs and leaves a few.
        const held = weigh(doc);
        limits.reserveStructs?.(held - structs);
        structs = held;
        sinceCount = 0;
      }
      if (structs + weight > maxStructs) {
        throw new DocumentTooLargeError([path], structs + weight, maxStructs, 'structs');
      }
      limits.reserveStructs?.(weight);
      structs += weight;
      sinceCount += weight;
    };

    if (snapshot) {
      const damaged = `${snapshotPath} is damaged. The document is not opened, so that nothing is written over the file. Put it back from a backup`;
      const state = checkedState(snapshot);
      if (!state) throw new Error(damaged);
      weighIn(state, snapshotPath);
      try {
        Y.applyUpdate(doc, state);
      } catch (cause) {
        throw new Error(damaged, { cause });
      }
    }

    let logBytes = 0;
    let mended = true;
    if (log) {
      const taken: Uint8Array[] = [];
      const work = { bytes: MAX_SEARCH_BYTES };
      let pos = 0;
      let damaged = 0;
      for (;;) {
        for (const { update, end } of readLogRecords(log, pos)) {
          weighIn(update, logPath);
          try {
            Y.applyUpdate(doc, update);
          } catch {
            break; // checksum matched but Yjs rejects it: treat like any other damaged record
          }
          taken.push(update);
          logBytes += RECORD_HEADER_BYTES + update.byteLength;
          pos = end;
        }
        if (pos === log.byteLength) break;
        const next = nextRecord(log, pos, work);
        if (next === null) break;
        damaged += next - pos;
        pos = next;
      }
      const rest = log.byteLength - pos;
      if (damaged > 0 || !isTorn(log, pos)) {
        const kept = damagedName(logPath);
        try {
          await copyFile(logPath, kept, constants.COPYFILE_EXCL);
          // Without the damaged places, so that whoever reads it next finds all of the others.
          await atomicWrite(logPath, encodeLogRecords(taken));
        } catch (err) {
          await rm(kept, { force: true }).catch(() => undefined);
          if (!isFull(err)) throw err;
          // No reason not to open the project: this goes on behind the damaged places, which the
          // next start gets past as this one did.
          mended = false;
          logBytes = log.byteLength;
        }
        console.warn(
          `[tandem] ${logPath} is damaged: ${damaged + rest} of its ${log.byteLength} bytes cannot be read. The ${taken.length} changes in the rest of it were taken, and the file as it was is kept${mended ? ` as ${kept}` : ', as there is no room on the disk to mend it'}`,
        );
      } else if (rest > 0) {
        console.warn(
          `[tandem] ${logPath}: dropping ${rest} trailing bytes that do not form a complete record`,
        );
        // New records must follow the last good one, otherwise the next load would misread them.
        await truncate(logPath, pos);
      }
    }

    // O_APPEND: every write lands at the current end of the file, also right after a truncate.
    const handle = await open(logPath, 'a');
    // Some network drives number their files anew each time they are asked. There the question
    // would be answered wrongly, and is not put.
    const tellsFilesApart = (await isAt(handle, logPath).catch(() => false)) && (await hasName(handle));
    return new DocStore(
      doc,
      snapshotPath,
      logPath,
      handle,
      tellsFilesApart,
      snapshotBytes,
      logBytes,
      mended,
      maxLogBytes,
      maxStoredBytes,
    );
  }

  /** Queue an update (as emitted by the document's `update` event) for writing. */
  append(update: Uint8Array): void {
    if (this.closed) return;
    this.pending.push(update);
    this.pendingBytes += RECORD_HEADER_BYTES + update.byteLength;
    this.schedule(FLUSH_DELAY_MS);
  }

  /** Whether an update was handed over that is not on disk, or not any more. */
  get hasUnwritten(): boolean {
    return this.pending.length > 0 || this.logLost;
  }

  /** Write everything queued so far. Resolves once it is on disk. */
  flush(): Promise<void> {
    if (this.closed) return this.chain;
    return this.enqueue(() => this.writePending());
  }

  /**
   * Final persist: fold everything into a fresh snapshot, empty the log, release the file handle.
   * No update handed to `append()` before this call is lost.
   */
  async close(): Promise<void> {
    if (this.closed) return this.chain;
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.enqueue(async () => {
      try {
        if (this.pending.length > 0 || this.logBytes > 0) {
          await this.lookForLog();
          try {
            await this.compact();
          } catch (err) {
            if (this.logLost) throw err;
            // The snapshot could not be written; the log alone still preserves everything.
            console.error(`[tandem] compaction of ${this.snapshotPath} failed, keeping the log:`, err);
            await this.appendPending();
          }
        }
      } finally {
        await this.closeLog(this.log);
      }
    });
  }

  /**
   * Stop without the final persist, for a document whose files are about to be deleted: what is
   * queued is dropped and no snapshot is taken. Resolves once a write that was under way has ended
   * and the file handle is released, so that nothing of this store touches the directory again.
   */
  async abandon(): Promise<void> {
    if (this.closed) return this.chain;
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = [];
    this.pendingBytes = 0;
    await this.enqueue(() => this.closeLog(this.log));
  }

  /** Let go of an open log. One that was lost may not even be closed without a complaint. */
  private async closeLog(log: FileHandle): Promise<void> {
    await log.close().catch((err: unknown) => {
      if (!this.logLost) throw err;
    });
  }

  /** Notice that the log was deleted. Asked before it is written to or relied on. */
  private async lookForLog(): Promise<void> {
    if (this.tellsFilesApart && !(await hasName(this.log))) this.logLost = true;
  }

  private enqueue(op: () => Promise<void>): Promise<void> {
    const run = this.chain.then(op);
    // Keep the chain usable after a failure; the caller of `enqueue` still sees the rejection.
    this.chain = run.catch(() => undefined);
    return run;
  }

  private schedule(delayMs: number): void {
    if (this.timer || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flush().then(
        () => {
          this.reportedAt = -Infinity;
          this.failingSince = null;
          if (this.behind) this.onStored?.(true);
          this.behind = false;
        },
        (err: unknown) => {
          // Tried every second for as long as it takes, which can be days, and the disk that is
          // full may be the one the log of the server goes to.
          const now = performance.now();
          if (now - this.reportedAt >= REPORT_AGAIN_MS) {
            this.reportedAt = now;
            console.error(`[tandem] could not persist updates for ${this.snapshotPath}, still trying:`, err);
          }
          // The updates are still queued (see appendPending); try again shortly.
          this.schedule(RETRY_DELAY_MS);
          this.onFailure?.(err);
          this.failingSince ??= now;
          if (this.behind || !this.hasUnwritten || now - this.failingSince < BEHIND_AFTER_MS) return;
          this.behind = true;
          this.onStored?.(false);
        },
      );
    }, delayMs);
  }

  private async writePending(): Promise<void> {
    if (this.pending.length > 0 || this.logBytes > 0) await this.lookForLog();
    // A batch the log has no room for goes straight into a snapshot, which covers it just as well.
    const roomInLog = Math.min(this.maxLogBytes, this.maxStoredBytes - this.snapshotBytes);
    if (this.logLost || this.logBytes + this.pendingBytes > roomInLog) {
      await this.compact();
      return;
    }
    await this.appendPending();
    if (this.logBytes > COMPACT_LOG_BYTES) await this.compact();
  }

  /** Append all queued updates to the log as one write + fdatasync (group commit). */
  private async appendPending(): Promise<void> {
    if (this.pending.length === 0) return;
    const batch = this.pending;
    const batchBytes = this.pendingBytes;
    this.pending = [];
    this.pendingBytes = 0;
    const records = encodeLogRecords(batch);
    try {
      await this.log.appendFile(records);
      await this.log.datasync();
      this.logBytes += records.byteLength;
    } catch (err) {
      // Put the batch back for a retry, and cut off whatever part of it reached the file so the
      // retry does not end up behind a torn record.
      this.pending = batch.concat(this.pending);
      this.pendingBytes += batchBytes;
      await this.log.truncate(this.logBytes).catch(() => undefined);
      // A disk that was unplugged for a moment, or a drive in a network: the file that was open then
      // never works again, and its folder does. Room is all that is missing on a disk that is full.
      if (!isFull(err)) this.logLost = true;
      throw err;
    }
  }

  /** Throws while no snapshot could be written, for the folder it goes to. */
  private async assertFolder(): Promise<void> {
    const dir = dirname(this.snapshotPath);
    try {
      await access(dir, constants.W_OK);
    } catch (cause) {
      // Read by the person whose computer it is, who has moved it.
      throw isNotFound(cause)
        ? new Error(`The folder ${dir} is not there any more. Put it back.`, { cause })
        : cause;
    }
  }

  /** Write a full snapshot, then empty the log. */
  private async compact(): Promise<void> {
    // Tried every second while the folder is away or the disk is only for reading, which is no reason
    // to go through the whole document every second.
    if (this.logLost) await this.assertFolder();
    // Taken synchronously, so the snapshot contains every update applied so far — including the
    // ones still queued, which therefore no longer need to reach the log. Updates that arrive
    // while we are writing are queued as usual and appended after the truncate.
    const covered = this.pending;
    const coveredBytes = this.pendingBytes;
    this.pending = [];
    this.pendingBytes = 0;
    const state = Y.encodeStateAsUpdate(this.doc);
    this.onSnapshot?.(state.byteLength);
    const snapshot = withSum(state);
    try {
      await atomicWrite(this.snapshotPath, snapshot);
    } catch (err) {
      this.pending = covered.concat(this.pending);
      this.pendingBytes += coveredBytes;
      throw err;
    }
    this.snapshotBytes = snapshot.byteLength;
    // The snapshot went to a path, and the log is an open file, which stays the same one when its
    // folder is moved. Emptied then, it would take from the moved project what only the log has.
    if (this.logLost || (this.tellsFilesApart && !(await isAt(this.log, this.logPath)))) {
      await this.goOnAtPath();
      return;
    }
    // From here on a failure costs nothing but disk space: the snapshot already holds everything.
    if (!this.logMended) {
      await rename(this.logPath, damagedName(this.logPath));
      this.logMended = true;
      await this.reopenLog();
      return;
    }
    await this.log.truncate(0);
    this.logBytes = 0;
  }

  /**
   * The files were moved or replaced while they were in use, and a snapshot has just been written
   * to where they were, which is where the next start looks. So that is where this goes on, and
   * the log that belongs to the others keeps what it holds.
   */
  private async goOnAtPath(): Promise<void> {
    console.warn(
      `[tandem] ${this.logPath} is not the file it was: ${
        this.logLost
          ? 'that was deleted while the server was running, or the disk it is on was away. The document goes on here, with everything the server knows'
          : 'its folder was moved or replaced while the server was running. The document goes on here, and what was moved is left as it is'
      }`,
    );
    await this.reopenLog();
  }

  /** Go on in the file that is at the path of the log now, or in a new one there. */
  private async reopenLog(): Promise<void> {
    const before = this.log;
    // Until that is open, there is no log to rely on.
    this.logLost = true;
    this.log = await open(this.logPath, 'a');
    this.logBytes = (await this.log.stat()).size;
    await this.closeLog(before);
    this.logLost = false;
  }
}
