/**
 * MediaStore: where a project's media bytes live.
 *
 *  - Imported files are copied into the Origin Private File System so they survive reloads and are
 *    read with fast random access.
 *  - When the project is shared, originals upload to the collaboration server in resumable chunks.
 *  - Collaborators stream media straight from the server (HTTP range requests) and cache it into
 *    their own OPFS in the background, so the first frame shows in a moment and scrubbing gets fast.
 */
import type { MediaLocation, MediaResolver } from '@tandem/engine';
import { errorIn, homeServer, isRefusal, placeOf, type Server } from './api';
import { guardLeaving } from './leaving';
import { oneAtATime, openInOtherTabs } from './moves';
import { Pace } from './pace';
import { COPY_MAX, LOOK_EVERY_BYTES, hasRoomFor, makeRoom } from './roomHere';
import { atStart } from './serverName';
import { bytesOf, isReadable, PartUnread, streamOf } from './steady';
import type { TabNews } from './tabs';

export interface MediaStatus {
  /** A full local copy exists. */
  local: boolean;
  /**
   * The local copy is an imported file held by this tab only: `saving` while it is being written to
   * the device, `failed` when that could not be done, so it is gone after a reload. `null` once it
   * is stored.
   */
  unsaved: 'saving' | 'failed' | null;
  /**
   * There was a local copy, and it can no longer be read: the file was changed or moved while it was
   * being imported, or the browser cleared its copy away. `local` is false then.
   */
  unreadable: boolean;
  /**
   * A part of the local file cannot be read, however often it is asked for (`steady.ts`). It is used
   * here all the same, with that part as damage, and is neither copied nor sent any more until
   * somebody asks for it (`readAgain`).
   */
  partUnread: boolean;
  /** 0…1 while uploading, otherwise null. */
  uploading: number | null;
  /** 0…1 while downloading, otherwise null. */
  downloading: number | null;
  /** A preview proxy exists on this device. */
  proxy: boolean;
  /** 0…1 while a proxy is being made, otherwise null. */
  proxying: number | null;
  /** Why the last upload or download stopped. Cleared when it is tried again. */
  transferError: string | null;
  /** Why the last proxy could not be made. Cleared when one is made again. */
  proxyError: string | null;
}

const EMPTY: MediaStatus = {
  local: false,
  unsaved: null,
  unreadable: false,
  partUnread: false,
  uploading: null,
  downloading: null,
  proxy: false,
  proxying: null,
  transferError: null,
  proxyError: null,
};
const PROXY_SUFFIX = '.proxy';

type Listener = () => void;

/**
 * How an upload or download ended. `retry` is trouble that passes by itself (the connection
 * dropped, the server was busy); `failed` needs something to change first (the server said no).
 */
export type TransferResult = 'done' | 'retry' | 'failed';

class TransferRefused extends Error {}

/** Said of a file that is not copied to this device. It plays all the same. */
const NO_ROOM_HERE = 'No room on this device for a copy, so it plays from where it is';
/** Said of a file that is not sent. It plays here all the same. */
const PART_UNREAD = 'Part of this file can’t be read from the disk';

/**
 * How often one file is fetched from the server while a project is open. A copy that cannot be read
 * is fetched anew. On a disk where that happens to every copy it would go on for ever, and take the
 * upload of whoever shares the project with it. The file then plays from the server.
 */
const FETCHES_MAX = 3;

/** Where an upload stands on the server. */
interface UploadState {
  /** How many bytes of the file the server holds, counted from the first: all, once it is complete. */
  offset: number;
  /** The server has made the asset of them. Until then nobody can fetch it, however many it holds. */
  complete: boolean;
}

/**
 * What an answer of the server says about the upload of a file of `size` bytes. An upload goes on
 * and ends by this alone, so that nothing is sent from a place other than the one the server named
 * and nothing counts as uploaded that it did not call complete. Only when its question got no
 * answer does an upload start from the beginning, and the server then says where to go on.
 *
 * Only a yes can say "complete", and it is taken as it is, whatever it says of the bytes: nothing
 * an upload could send changes an asset that is complete, and everyone else is sent to it on the
 * same word. Every other answer has to name the bytes stored, as a whole number that fits the
 * file. More bytes than the file has are not a part of this file. The editor never puts two files
 * under one id, so there is no telling what they are: they are left alone, the upload is tried
 * again later, and the server, unless it was set to keep them, clears away a part that nobody adds
 * to after some days.
 */
function uploadState(res: Response, size: number): UploadState {
  if (res.ok && res.headers.get('Upload-Complete') === '1') return { offset: size, complete: true };
  const named = res.headers.get('Upload-Offset') ?? '';
  if (!/^\d{1,15}$/.test(named)) throw new Error('Upload failed (answer not understood)');
  const offset = Number(named);
  if (offset > size) throw new Error('Upload failed (the server holds a longer file)');
  return { offset, complete: false };
}

/**
 * Why a file was not taken, by the answer to a piece of it, as words that a full stop is put behind. `place`
 * is whoever answered. What is tried again by itself says so: there is nothing to do about it.
 */
export function whyNotTaken(status: number, place: string): string {
  const Place = atStart(place);
  switch (status) {
    case 413:
      return `This file is larger than ${place} takes, so nobody else has it. Convert it to a smaller one and add that`;
    case 401:
    case 403:
      return `${Place} does not take files with the link you have. Ask for one that lets you edit`;
    case 404:
    case 410:
      return `${Place} does not have this project any more, so nobody else gets this file`;
    case 507:
      return `There is no room left on ${place}`;
  }
  return isRefusal(status)
    ? `${Place} did not take this file, so nobody else has it`
    : `${Place} could not take this file just now. It is tried again by itself`;
}

/** The same for a file that was asked for, and did not come. */
export function whyNotSent(status: number, place: string): string {
  const Place = atStart(place);
  switch (status) {
    case 401:
    case 403:
      return `${Place} does not hand out files for the link you have. Ask for a new one`;
    case 404:
    case 410:
      return `${Place} does not have this file. It comes when somebody who has it opens the project`;
  }
  return isRefusal(status)
    ? `${Place} did not hand out this file`
    : `${Place} could not send this file just now. It is tried again by itself`;
}

/**
 * How writing an imported file to the device ended. `unreadable`: it was not the device that failed,
 * the file itself is gone or was changed, and nothing of it is left to use. `changed`: all of it was
 * read and is stored, and somebody wrote to it meanwhile, so it may be neither the old file nor the new.
 * `part`: a part of it cannot be read, and there is no copy without that.
 */
export type SaveResult = 'saved' | 'changed' | 'no-space' | 'failed' | 'unreadable' | 'part';
const isSaved = (result: SaveResult): boolean => result === 'saved' || result === 'changed';

/** An imported file that only this page has: the device holds no copy of it, or not yet. */
interface Unsaved {
  file: File;
  done: Promise<SaveResult>;
  cancel: AbortController;
  /** The copy is still being written. Once it is not and the entry is still here, it failed. */
  saving: boolean;
  /** How many bytes of it are written. */
  written: number;
  /** The file itself cannot be read any more, and the copy under way may still have got all of it. */
  gone: boolean;
  /** A part of it cannot be read, and it is not copied again until somebody asks for that. */
  part: boolean;
  /** The project still lists the file, and no server has it: this page is all there is of it. */
  atStake: boolean;
}

/**
 * Imported files the device has no copy of, by project and asset: the copy is still being written,
 * or it could not be made. Kept outside the store because both outlive it. Leaving a project must
 * not cut a copy short, and coming back to it has to find the file that is only in memory: a file
 * that could not be saved stays usable for as long as the page does.
 */
const unsaved = new Map<string, Unsaved>();

/** How long after a file could not be saved that is tried again. */
const SAVE_AGAIN_MS = 60_000;

/** A copy that waits to be written, or is being written. */
interface Save {
  size: number;
  write: () => Promise<void>;
}
/** The smallest first: a photograph is not to wait for an hour of film that came in with it. */
const waiting: Save[] = [];
const underWay = new Set<Save>();

/**
 * Copies are written one after the other; in parallel they only compete for the same disk. A file
 * that comes in later and is smaller than the one being written is written beside it, though.
 */
function writeNext(): void {
  const next = waiting[0];
  const [large, ...more] = underWay;
  if (!next || more.length || (large && next.size >= large.size)) return;
  waiting.shift();
  underWay.add(next);
  void next.write().finally(() => {
    underWay.delete(next);
    writeNext();
  });
  writeNext();
}

function save(size: number, write: () => Promise<SaveResult>): Promise<SaveResult> {
  return new Promise((resolve, reject) => {
    waiting.push({ size, write: () => write().then(resolve, reject) });
    waiting.sort((a, b) => a.size - b.size);
    writeNext();
  });
}

const unsavedPrefix = (projectId: string): string => `${projectId}/`;

// Imports are in the pool before they are on the device. Until a copy is written this page is all
// it has of a file, and for one that could not be saved it stays so. So leaving the page asks first,
// whichever screen is showing by then.
guardLeaving(() => (Array.from(unsaved.values()).some((held) => held.atStake) ? 'import' : null));

/** Uploads that are under way, on whichever screen. What they send is on its way to somebody. */
const sending = new Set<object>();
// The others are waiting for the rest of it, and get it only while this page is open.
guardLeaving(() => (sending.size ? 'upload' : null));

/** Whether another program has written to a file since it was chosen. One that was deleted is not changed. */
async function isChanged(file: File): Promise<boolean> {
  return file
    .slice(0, 1)
    .arrayBuffer()
    .then(
      () => false,
      (err: unknown) => (err as Error)?.name !== 'NotFoundError',
    );
}

/**
 * Take away the entry of a file that was never written to its end. It is empty until it is. One that
 * is not is whole: another tab was quicker.
 */
async function dropUnfinished(dir: FileSystemDirectoryHandle, name: string): Promise<void> {
  try {
    const { size } = await (await dir.getFileHandle(name)).getFile();
    if (size === 0) await dir.removeEntry(name);
  } catch {
    // There is none, or it is in use.
  }
}

/**
 * Write an imported file to the device. Where that has no room for it, what is in the bin goes first,
 * as long as there is something and all of it together would be enough.
 */
async function saveToDevice(
  dir: Promise<FileSystemDirectoryHandle | null>,
  assetId: string,
  file: File,
  signal: AbortSignal,
  written: (bytes: number) => void,
): Promise<SaveResult> {
  for (;;) {
    let there = 0;
    const count = (bytes: number): void => {
      there += bytes;
      written(bytes);
    };
    let missing = 0;
    const full = (bytes: number): void => void (missing = bytes);
    const result = await writeToDevice(dir, assetId, file, signal, count, full);
    if (result !== 'no-space' || signal.aborted) return result;
    if (!(await makeRoom(missing || file.size - there)) || signal.aborted) return result;
    // From the beginning.
    written(-there);
  }
}

/** One attempt. `full` is told how many bytes were missing, where the browser said so beforehand. */
async function writeToDevice(
  dir: Promise<FileSystemDirectoryHandle | null>,
  assetId: string,
  file: File,
  signal: AbortSignal,
  written: (bytes: number) => void,
  full: (missing: number) => void,
): Promise<SaveResult> {
  const target = await dir;
  if (signal.aborted) return 'failed';
  if (!target) return (await isReadable(file)) ? 'failed' : 'unreadable';
  try {
    const { quota, usage } = await navigator.storage.estimate();
    if (quota !== undefined && usage !== undefined && file.size > quota - usage) {
      full(file.size - (quota - usage));
      return 'no-space';
    }
    const handle = await target.getFileHandle(assetId, { create: true });
    // The stream writes to a temporary file that replaces the real one on close, and piping
    // aborts it when anything goes wrong: a failed copy never leaves a truncated file behind.
    const count = new TransformStream<Uint8Array, Uint8Array>({
      transform(piece, out) {
        written(piece.byteLength);
        out.enqueue(piece);
      },
    });
    await streamOf(file, signal)
      .pipeThrough(count, { signal })
      .pipeTo(await handle.createWritable(), { signal });
    // The browser does not stop at a file that is written to while it is read: the copy can have the
    // beginning of what it was and the end of what it is.
    return (await isChanged(file)) ? 'changed' : 'saved';
  } catch (err) {
    await dropUnfinished(target, assetId);
    if (err instanceof PartUnread) return 'part';
    if (!signal.aborted && !(await isReadable(file))) return 'unreadable';
    return (err as Error)?.name === 'QuotaExceededError' ? 'no-space' : 'failed';
  }
}

export interface RemoteAccess {
  projectId: string;
  token: string;
  canWrite: boolean;
  /** The server that has the project. The home server when it is not said. */
  server?: Server;
}

export class MediaStore {
  private readonly files = new Map<string, File>();
  private readonly status = new Map<string, MediaStatus>();
  private readonly listeners = new Set<Listener>();
  private dir: Promise<FileSystemDirectoryHandle | null> | null = null;
  private remote: (RemoteAccess & { server: Server }) | null = null;
  private readonly uploads = new Map<string, AbortController>();
  private readonly downloads = new Map<string, AbortController>();
  private readonly proxies = new Map<string, File>();
  /** How often the file of each asset has been fetched from the server since the project was opened. */
  private readonly fetched = new Map<string, number>();
  /** The files of which it has been said that the others do not get them: see `partUnread`. */
  private readonly notSent = new Set<string>();
  private readonly proxyJobs = new Map<string, AbortController>();
  /** Proxy jobs run one at a time: each one already uses every core the encoder can get. */
  private proxyQueue: Promise<unknown> = Promise.resolve();
  /** Files that another tab has imported and that are not on the device, and which tab that is. */
  private readonly lent = new Map<string, { file: File; from: number; failed: boolean }>();
  /** Of the copies that are being written since the last time none was: all their bytes, and those of the ones done. */
  private batch = { bytes: 0, done: 0 };
  private toldAt = 0;
  private retry: ReturnType<typeof setTimeout> | null = null;
  /** Nothing of the project is to be on this device any more: see `leaveDevice`. */
  private left = false;
  private destroyed = false;
  private version = 0;

  /** Called when an asset becomes available locally (so decoders can switch to the fast path). */
  onLocal: (assetId: string) => void = () => {};
  /** Called when the copy of an asset on this device turned out to be gone, and with it `local`. */
  onLost: (assetId: string) => void = () => {};
  /** Has something for the other tabs that have the project open. */
  onNews: (news: TabNews) => void = () => {};
  /** Called when an upload completes. */
  onUploaded: (assetId: string) => void = () => {};
  /**
   * Called when a part of an asset's file cannot be read: see `MediaStatus.partUnread`. Once when that
   * is found, and once more when it is to be sent for the first time after that.
   */
  onPartUnread: (assetId: string) => void = () => {};
  /** Called when an asset's proxy appears or goes away. */
  onProxy: (assetId: string) => void = () => {};
  /**
   * Called when the server says that it does not hold a file it was asked for as one the project
   * calls uploaded. Answers whether the project has been put right about it: then the download
   * did not fail, there simply was nothing to download.
   */
  onMissing: (assetId: string) => boolean = () => false;

  constructor(private readonly projectId: string) {}

  setRemote(remote: RemoteAccess | null): void {
    const server = remote && (remote.server ?? homeServer());
    this.remote = remote && server && { ...remote, server };
  }

  // ───────────────────────────────────────────────────────────── status ──

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = (): number => this.version;

  get(assetId: string): MediaStatus {
    return this.status.get(assetId) ?? EMPTY;
  }

  private patch(assetId: string, p: Partial<MediaStatus>): void {
    this.status.set(assetId, { ...this.get(assetId), ...p });
    this.tell();
  }

  private tell(): void {
    this.version++;
    for (const fn of Array.from(this.listeners)) fn();
  }

  // ─────────────────────────────────────────────────────────────── OPFS ──

  private directory(): Promise<FileSystemDirectoryHandle | null> {
    if (!this.dir) {
      this.dir = (async () => {
        try {
          const root = await navigator.storage.getDirectory();
          const app = await root.getDirectoryHandle('tandem', { create: true });
          return await app.getDirectoryHandle(this.projectId, { create: true });
        } catch {
          return null;
        }
      })();
    }
    return this.dir;
  }

  /** The copy of an asset stored on this device, if it is complete. */
  private async readStored(assetId: string): Promise<File | null> {
    const dir = await this.directory();
    if (!dir) return null;
    try {
      const file = await (await dir.getFileHandle(assetId)).getFile();
      return file.size === 0 ? null : file;
    } catch {
      return null;
    }
  }

  private async readLocal(assetId: string): Promise<File | null> {
    const mem = this.files.get(assetId);
    if (mem) return mem;
    const held = unsaved.get(this.saveKey(assetId));
    if (held && !held.gone) {
      this.follow(assetId, held);
      return held.file;
    }
    const file = await this.readStored(assetId);
    if (!file) return null;
    this.files.set(assetId, file);
    if (!this.get(assetId).local) this.patch(assetId, { local: true, unreadable: false });
    return file;
  }

  /**
   * Scan OPFS so `local` flags are right before anything asks. With `prune`, files that belong to no
   * asset (removed in an earlier session, or a download that never finished) are deleted so removed
   * footage does not keep occupying the disk.
   */
  async init(assetIds: string[], prune = false): Promise<void> {
    await Promise.all(assetIds.flatMap((id) => [this.readLocal(id), this.readProxy(id)]));
    void navigator.storage?.persist?.().catch(() => false);
    if (prune && !(await this.isInUse())) void this.prune(new Set(assetIds));
  }

  /**
   * Another tab has the project open, and may be reading what this one knows nothing of: a file it
   * is importing, or one that somebody has just taken out of the project and may bring back.
   */
  private async isInUse(): Promise<boolean> {
    return (await openInOtherTabs(this.projectId)) !== false;
  }

  private async prune(keep: ReadonlySet<string>): Promise<void> {
    const dir = await this.directory();
    if (!dir) return;
    try {
      const stale: string[] = [];
      const entries = (dir as unknown as { keys(): AsyncIterable<string> }).keys();
      for await (const name of entries) {
        // `<id>` and `<id>.proxy`, plus what an unfinished write leaves beside them: the browser's
        // `.crswap` file, or a `.part` from versions that wrote downloads to one first.
        let id = name;
        const partial = /\.(part|crswap)$/.exec(id);
        if (partial) id = id.slice(0, partial.index);
        const proxy = id.endsWith(PROXY_SUFFIX);
        if (proxy) id = id.slice(0, -PROXY_SUFFIX.length);
        const busy = proxy
          ? this.proxyJobs.has(id)
          : this.downloads.has(id) || !!unsaved.get(this.saveKey(id))?.saving;
        // An asset imported since the scan began is not in `keep` yet, but it is ours.
        const wanted = keep.has(id) || this.files.has(id);
        if (!wanted || (partial && !busy)) stale.push(name);
      }
      for (const name of stale) await dir.removeEntry(name).catch(() => {});
    } catch {
      // Listing is best-effort; nothing depends on it.
    }
  }

  private saveKey(assetId: string): string {
    return unsavedPrefix(this.projectId) + assetId;
  }

  /**
   * Take in a freshly imported file. It is usable from memory as soon as this returns; the copy
   * that survives a reload is written in the background, and the promise tells how that went.
   */
  import(assetId: string, file: File): Promise<SaveResult> {
    this.lent.delete(assetId);
    return this.write(assetId, {
      file,
      done: Promise.resolve('failed'),
      cancel: new AbortController(),
      saving: true,
      written: 0,
      gone: false,
      part: false,
      atStake: true,
    });
  }

  /** Copy a file that only this page has to the device. */
  private write(assetId: string, held: Unsaved): Promise<SaveResult> {
    const key = this.saveKey(assetId);
    const { file, cancel } = held;
    const dir = this.directory();
    const written = (bytes: number): void => {
      held.written += bytes;
      this.tellNowAndThen();
    };
    held.saving = true;
    held.written = 0;
    held.done = save(file.size, () => saveToDevice(dir, assetId, file, cancel.signal, written));
    unsaved.set(key, held);
    void held.done.then((result) => {
      held.saving = false;
      held.part = result === 'part';
      // A file the device could not take stays where a later visit to the project finds it. One that
      // cannot be read any more is of no use to anyone.
      const isOver = isSaved(result) || result === 'unreadable';
      if (isOver && unsaved.get(key) === held) unsaved.delete(key);
    });
    this.follow(assetId, held);
    this.onNews({ what: 'lent', assetId, file });
    return held.done;
  }

  /** The device did not take a file. It may have room for it later, so it is asked again now and then. */
  private tryAgainLater(): void {
    if (this.retry || this.destroyed) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      if (!this.destroyed && !this.left) this.tryAgain();
    }, SAVE_AGAIN_MS);
  }

  private tryAgain(): void {
    for (const [assetId, held] of this.own()) if (!held.saving && !held.part) void this.write(assetId, held);
  }

  /**
   * Somebody asks for a file once more of which a part could not be read. What stands in the way may
   * have been put right: a card that was cleaned, a share that is there again. Resolves to whether all
   * of it is on this device now, or null where it is not this page that has to bring it there.
   */
  async readAgain(assetId: string): Promise<boolean | null> {
    this.patch(assetId, { partUnread: false, transferError: null });
    this.notSent.delete(assetId);
    const held = unsaved.get(this.saveKey(assetId));
    if (!held) return null;
    held.part = false;
    return isSaved(await (held.saving ? held.done : this.write(assetId, held)));
  }

  /** A part of the file that is here cannot be read, and what was to be done with it stops. */
  private partFailed(assetId: string): void {
    const held = unsaved.get(this.saveKey(assetId));
    if (held) held.part = true;
    const isNews = !this.get(assetId).partUnread;
    this.patch(assetId, { partUnread: true, transferError: PART_UNREAD });
    if (this.remote) this.notSent.add(assetId);
    if (isNews) this.onPartUnread(assetId);
  }

  /** The files of this project that only this page has, by asset. */
  private own(): [string, Unsaved][] {
    const prefix = unsavedPrefix(this.projectId);
    return Array.from(unsaved).flatMap(([key, held]) =>
      key.startsWith(prefix) ? [[key.slice(prefix.length), held]] : [],
    );
  }

  /** What is written changes many times a second, and is drawn a few times. */
  private tellNowAndThen(): void {
    const now = performance.now();
    if (now - this.toldAt < 250) return;
    this.toldAt = now;
    this.tell();
  }

  /** The copies of this project's imported files that are still being written to the device. */
  private writing(): Unsaved[] {
    return this.own().flatMap(([, held]) => (held.saving ? [held] : []));
  }

  /** An imported file of this project is still being written to the device. */
  get saving(): boolean {
    return this.writing().length > 0;
  }

  /**
   * How far that is: the files that are still to be written, those that another tab writes among
   * them, and which part (0…1) of all that came in together is there, or `null` when only another tab
   * knows. `null` when nothing is.
   */
  savingProgress(): { files: number; share: number | null } | null {
    const writing = this.writing();
    const files = writing.length + Array.from(this.lent.values()).filter(({ failed }) => !failed).length;
    if (!files) return null;
    const done = this.batch.done + writing.reduce((sum, held) => sum + held.written, 0);
    return { files, share: this.batch.bytes ? Math.min(1, done / this.batch.bytes) : null };
  }

  /** How many files of the project this device did not take, and no server has. */
  get unkept(): number {
    const failed = this.own().filter(([, held]) => !held.saving && held.atStake).length;
    return failed + Array.from(this.lent.values()).filter((held) => held.failed).length;
  }

  /** Whether any of those is tried again by itself. */
  get savesLater(): boolean {
    return this.own().some(([, held]) => !held.saving && held.atStake && !held.part);
  }

  /** Resolves once none is: every copy has by then landed on the device, or failed and said so. */
  async savesSettled(): Promise<void> {
    for (let writing = this.writing(); writing.length; writing = this.writing())
      await Promise.all(writing.map((held) => held.done));
  }

  /** Serve an asset from a file only this page has, and note how its save ends if one is running. */
  private follow(assetId: string, held: Unsaved): void {
    this.files.set(assetId, held.file);
    if (held.saving) this.batch.bytes += held.file.size;
    this.patch(assetId, {
      local: true,
      unsaved: held.saving ? 'saving' : 'failed',
      unreadable: false,
      partUnread: held.part,
      ...(held.part && { transferError: PART_UNREAD }),
    });
    if (!held.saving) {
      this.tryAgainLater();
      return;
    }
    void held.done.then(async (result) => {
      this.batch.done += held.file.size;
      if (!this.writing().length) this.batch = { bytes: 0, done: 0 };
      // Read back from the device so memory no longer pins the user's original file.
      const stored = isSaved(result) ? await this.readStored(assetId) : null;
      // Removed or replaced while the copy was being written: nothing left to report on. But the
      // file may only have gone from where it was, and the copy of it is whole.
      if (this.files.get(assetId) !== held.file) {
        if (stored && this.get(assetId).unreadable) void this.look(assetId);
        this.tell();
        return;
      }
      if (result === 'unreadable') {
        this.lose(assetId);
        return;
      }
      if (stored) {
        this.files.set(assetId, stored);
        this.onNews({ what: 'media', assetId });
      } else {
        this.onNews({ what: 'lent', assetId, file: held.file, failed: true });
        this.tryAgainLater();
      }
      this.patch(assetId, { unsaved: stored ? null : 'failed' });
      if (result === 'part') this.partFailed(assetId);
      // The picture and the sound were read from the original so far, and that may have been
      // changed or deleted once it was copied.
      if (stored && !(await isReadable(held.file))) this.onLocal(assetId);
    });
  }

  /** The copy of an asset that was here cannot be read any more. What the server has is used instead. */
  private lose(assetId: string): void {
    const held = unsaved.get(this.saveKey(assetId));
    // What only this page had is of no use to anyone now, unless a copy of it is just being written.
    if (held?.saving) held.gone = true;
    else unsaved.delete(this.saveKey(assetId));
    this.files.delete(assetId);
    this.lent.delete(assetId);
    // The folder may have gone with it, and is made anew then.
    if (!this.left) this.dir = null;
    // An upload that broke off over this is not one to try again.
    this.patch(assetId, {
      local: false,
      unsaved: null,
      unreadable: true,
      partUnread: false,
      transferError: null,
    });
    this.onLost(assetId);
  }

  /**
   * The copy of an asset that is here, once it is certain that it can be read. A file is only an
   * address: what it leads to may have gone, or may have been replaced by another tab.
   */
  private async readChecked(assetId: string): Promise<File | null> {
    const file = await this.readLocal(assetId);
    if (!file || (await isReadable(file))) return file;
    if (this.files.get(assetId) !== file) return this.files.get(assetId) ?? null;
    const stored = this.get(assetId).unsaved ? null : await this.readStored(assetId);
    if (stored && (await isReadable(stored))) {
      this.files.set(assetId, stored);
      return stored;
    }
    if (this.files.get(assetId) === file) this.lose(assetId);
    return null;
  }

  /**
   * What the project says of its files now. Leaving the page asks about those that only the page
   * has: not about one that was taken out of the project, or that has reached the server. A project
   * that is not shared any more (`isShared`) has no server to have it from.
   */
  noteAssets(assets: Readonly<Record<string, { uploaded: boolean }>>, isShared = true): void {
    let changed = false;
    for (const [assetId, held] of this.own()) {
      const asset = assets[assetId];
      const atStake = !!asset && !(isShared && asset.uploaded);
      changed ||= atStake !== held.atStake;
      held.atStake = atStake;
    }
    if (changed) this.tell();
  }

  // ───────────────────────────────────────────────────────── other tabs ──

  /** Another tab of this project says something of its media: see `TabNews`. */
  hear(news: TabNews, from: number): void {
    if (news.what === 'media') void this.look(news.assetId);
    else if (news.what === 'lent') this.borrow(news.assetId, news.file, from, news.failed);
    else if (news.what === 'hello') this.lend();
    else if (news.what === 'bye') this.takeOver(from);
  }

  /** Offer a tab that has just come what the device does not have yet. */
  private lend(): void {
    for (const [assetId, { file, saving }] of this.own())
      this.onNews({ what: 'lent', assetId, file, failed: !saving });
  }

  /** Use a file from memory that another tab has, and is still writing to the device or could not. */
  private borrow(assetId: string, file: File, from: number, failed = false): void {
    const known = this.lent.has(assetId);
    if (!known && (this.files.has(assetId) || unsaved.has(this.saveKey(assetId)))) return;
    this.lent.set(assetId, { file, from, failed });
    this.files.set(assetId, file);
    this.patch(assetId, { local: true, unsaved: failed ? 'failed' : 'saving', unreadable: false });
    if (!known) this.onLocal(assetId);
  }

  /** That tab has gone, and what it had not brought to the device is for this one to bring there. */
  private takeOver(from: number): void {
    for (const [assetId, held] of Array.from(this.lent)) {
      if (held.from !== from) continue;
      this.lent.delete(assetId);
      void this.readStored(assetId).then((stored) => {
        if (stored) void this.look(assetId);
        else if (this.files.get(assetId) === held.file) void this.import(assetId, held.file);
      });
    }
  }

  /** What is on the device of an asset has changed, by another tab's doing. */
  private async look(assetId: string): Promise<void> {
    if (unsaved.has(this.saveKey(assetId))) return;
    const before = this.files.get(assetId);
    const stored = await this.readStored(assetId);
    this.lent.delete(assetId);
    if (stored) {
      this.files.set(assetId, stored);
      this.patch(assetId, { local: true, unsaved: null, unreadable: false });
      if (!before || !(await isReadable(before))) this.onLocal(assetId);
    }
    const had = this.proxies.delete(assetId);
    if ((await this.readProxy(assetId)) || had) {
      this.patch(assetId, { proxy: this.proxies.has(assetId) });
      this.onProxy(assetId);
    }
  }

  /**
   * The project is being deleted from this device, and this session goes on without it: nothing is
   * written there any more, and what it had there is asked of the server. Files that only this page
   * has are left as they are.
   */
  leaveDevice(): void {
    this.left = true;
    this.dir = Promise.resolve(null);
    for (const assetId of Array.from(this.files.keys())) {
      if (this.get(assetId).unsaved) continue;
      this.files.delete(assetId);
      this.patch(assetId, { local: false });
      this.onLocal(assetId);
    }
    for (const assetId of Array.from(this.proxies.keys())) {
      this.proxies.delete(assetId);
      this.patch(assetId, { proxy: false });
    }
  }

  /** It is kept on this device after all, with whatever of its files is still there or in memory. */
  returnToDevice(): void {
    this.left = false;
    this.dir = null;
    this.tryAgain();
    for (const assetId of Array.from(this.files.keys())) void this.readChecked(assetId);
  }

  async remove(assetId: string): Promise<void> {
    this.uploads.get(assetId)?.abort();
    this.downloads.get(assetId)?.abort();
    this.proxyJobs.get(assetId)?.abort();
    const key = this.saveKey(assetId);
    unsaved.get(key)?.cancel.abort();
    unsaved.delete(key);
    this.files.delete(assetId);
    this.proxies.delete(assetId);
    this.status.delete(assetId);
    const dir = await this.directory();
    await dir?.removeEntry(assetId).catch(() => {});
    await dir?.removeEntry(assetId + PROXY_SUFFIX).catch(() => {});
  }

  // ───────────────────────────────────────────────────────────── proxies ──

  private async readProxy(assetId: string): Promise<File | null> {
    const mem = this.proxies.get(assetId);
    if (mem) return mem;
    const dir = await this.directory();
    if (!dir) return null;
    try {
      const file = await (await dir.getFileHandle(assetId + PROXY_SUFFIX)).getFile();
      if (file.size === 0) return null;
      this.proxies.set(assetId, file);
      if (!this.get(assetId).proxy) this.patch(assetId, { proxy: true });
      return file;
    } catch {
      return null;
    }
  }

  /**
   * Make a preview proxy for a video asset from its local original. Jobs are queued; the returned
   * promise resolves true once this one's proxy exists.
   */
  buildProxy(assetId: string): Promise<boolean> {
    if (this.proxyJobs.has(assetId) || this.destroyed) return Promise.resolve(false);
    const ctrl = new AbortController();
    this.proxyJobs.set(assetId, ctrl);
    this.patch(assetId, { proxying: 0, proxyError: null });
    const job = this.proxyQueue.then(() => this.runProxy(assetId, ctrl));
    this.proxyQueue = job.catch(() => false);
    return job;
  }

  private async runProxy(assetId: string, ctrl: AbortController): Promise<boolean> {
    const name = assetId + PROXY_SUFFIX;
    const dir = await this.directory();
    try {
      // Loaded on demand: this module is also used by the home screen, which must stay light.
      const { createProxy, ProxyCancelled } = await import('@tandem/engine');
      if (ctrl.signal.aborted) throw new ProxyCancelled();
      const source = await this.readLocal(assetId);
      if (!dir || !source) throw new Error('The original file has to be on this device to make a proxy.');
      const handle = await dir.getFileHandle(name, { create: true });
      // Written in place: the stream only replaces the file when it is closed, so there is no
      // half-made proxy to be found, and nothing to copy afterwards.
      const writable = await handle.createWritable();
      let last = 0;
      try {
        await createProxy(source, writable, {
          signal: ctrl.signal,
          onProgress: (f) => {
            const now = performance.now();
            if (now - last < 200) return;
            last = now;
            this.patch(assetId, { proxying: f });
          },
        });
        await writable.close();
      } catch (err) {
        await writable.abort().catch(() => {});
        throw err;
      }
      this.proxies.set(assetId, await handle.getFile());
      this.patch(assetId, { proxying: null, proxy: true });
      this.onProxy(assetId);
      this.onNews({ what: 'media', assetId });
      return true;
    } catch (err) {
      // What is left is the empty file the stream was opened on, unless an earlier proxy is still there.
      if (dir) await dropUnfinished(dir, name);
      if ((err as Error)?.name === 'ProxyCancelled' || ctrl.signal.aborted)
        this.patch(assetId, { proxying: null });
      else
        this.patch(assetId, {
          proxying: null,
          proxyError: err instanceof Error ? err.message : 'Could not make a proxy',
        });
      return false;
    } finally {
      this.proxyJobs.delete(assetId);
    }
  }

  cancelProxy(assetId: string): void {
    this.proxyJobs.get(assetId)?.abort();
  }

  /**
   * Give up the proxies that are being made or wait for their turn. Resolves once none of them has a
   * file open: a directory in which one is cannot be deleted.
   */
  async stopProxies(): Promise<void> {
    for (const c of this.proxyJobs.values()) c.abort();
    await this.proxyQueue;
  }

  async removeProxy(assetId: string): Promise<void> {
    this.proxyJobs.get(assetId)?.abort();
    if (!this.proxies.delete(assetId) && !this.get(assetId).proxy) return;
    this.patch(assetId, { proxy: false });
    // Decoders must let go of the file before it disappears.
    this.onProxy(assetId);
    const dir = await this.directory();
    await dir?.removeEntry(assetId + PROXY_SUFFIX).catch(() => {});
    this.onNews({ what: 'media', assetId });
  }

  /** Make a proxy anew that is no use as it is. Whoever hears of it later has the new one already. */
  private renewProxy(assetId: string, useless: File): void {
    if (this.proxies.get(assetId) !== useless) return;
    void this.removeProxy(assetId).then(() => this.buildProxy(assetId));
  }

  /** Bytes used by this project's local media. */
  async usage(): Promise<number> {
    let total = 0;
    for (const f of this.files.values()) total += f.size;
    return total;
  }

  // ─────────────────────────────────────────────────────────── resolver ──

  /**
   * `uploaded(assetId)` tells whether the server has the complete file. `useProxy` (preview only;
   * never pass it for an export) says whether a proxy may stand in for the picture.
   */
  resolver(uploaded: (assetId: string) => boolean, useProxy?: (assetId: string) => boolean): MediaResolver {
    return async (assetId): Promise<MediaLocation | null> => {
      const local = await this.readChecked(assetId);
      if (local) {
        const proxy = useProxy?.(assetId) ? await this.readProxy(assetId) : null;
        if (!proxy) return { blob: local };
        return { blob: local, proxy, onUselessProxy: () => this.renewProxy(assetId, proxy) };
      }
      if (this.remote && uploaded(assetId)) {
        const { server, projectId, token } = this.remote;
        const url = server.mediaUrl(projectId, assetId, token);
        return server.fetch ? { url, fetch: server.fetch } : { url };
      }
      return null;
    };
  }

  // ───────────────────────────────────────────────────────────── upload ──

  /** Whether uploads and downloads have a server to talk to. */
  get connected(): boolean {
    return this.remote !== null;
  }

  private transferFailed(assetId: string, err: unknown, what: 'Upload' | 'Download'): TransferResult {
    // `fetch` reports a lost connection as a bare TypeError whose text says nothing to a user, and a
    // file that has gone under the upload is found out when it is tried again.
    const lost = !(err instanceof Error) || err instanceof TypeError || err instanceof DOMException;
    this.patch(assetId, { transferError: lost ? `${what} interrupted` : err.message });
    return err instanceof TransferRefused ? 'failed' : 'retry';
  }

  /**
   * Upload an asset to the server, resuming from wherever a previous attempt stopped. `done` is
   * returned, and the asset reported as uploaded, when the server has said that it is complete and
   * for nothing less: from then on everyone else goes to the server for the file.
   */
  async upload(assetId: string, mime: string): Promise<TransferResult> {
    const remote = this.remote;
    if (!remote || !remote.canWrite || this.uploads.has(assetId) || this.destroyed) return 'retry';
    const file = await this.readChecked(assetId);
    if (!file) return 'retry';
    if (this.get(assetId).partUnread) {
      // Said once more where it was found out before anybody else was in the project.
      if (!this.notSent.has(assetId)) this.onPartUnread(assetId);
      this.notSent.add(assetId);
      return 'failed';
    }
    const ctrl = new AbortController();
    this.uploads.set(assetId, ctrl);
    sending.add(ctrl);
    const { server, projectId, token } = remote;
    try {
      this.patch(assetId, { uploading: 0, transferError: null });
      // The upload stands where the server last said it does, and that is what the bar shows.
      const heard = (res: Response): UploadState => {
        const state = uploadState(res, file.size);
        const share = state.complete ? 1 : file.size ? state.offset / file.size : 0;
        this.patch(assetId, { uploading: share });
        return state;
      };
      const head = await server.probeMedia(projectId, assetId, token, ctrl.signal);
      // A question that was not answered leaves the beginning to start from. If the server holds
      // something after all, it refuses the first request and names the place to go on from.
      let state: UploadState = head.ok ? heard(head) : { offset: 0, complete: false };
      let conflicts = 0;
      const pace = new Pace();
      // Having sent the last byte is not the end: everyone else gets the asset only once the
      // server has completed it, so the upload goes on until the server says that it has.
      while (!state.complete) {
        const { offset } = state;
        // Read before it is sent: a request whose body fails on the way ends like one that lost its
        // connection, and the server would be taken for gone.
        const to = Math.min(file.size, offset + pace.size);
        const bytes = new Blob([await bytesOf(file, offset, to, ctrl.signal)]);
        const piece = {
          offset,
          total: file.size,
          mime: mime || 'application/octet-stream',
          // Nothing is left to send when the server already holds every byte, and a request is
          // made all the same. A server that could not complete the asset when the last byte
          // came in (its disk was full, it was stopped) does so on a request that adds nothing.
          // An empty file is stored the same way.
          body: bytes,
        };
        const began = performance.now();
        const res = await server.putMedia(projectId, assetId, token, piece, ctrl.signal);
        pace.took(performance.now() - began);
        if (res.status === 409) {
          // The server has a different idea of where we are: follow it.
          if (++conflicts > 5) throw new Error('Upload kept desynchronising');
          state = heard(res);
          continue;
        }
        if (!res.ok) {
          const message = whyNotTaken(res.status, placeOf(server));
          throw isRefusal(res.status) ? new TransferRefused(message) : new Error(message);
        }
        state = heard(res);
        // A request that was taken leaves the server with more than it had, or with the asset.
        // An answer that says neither would be asked for again without end.
        if (!state.complete && state.offset <= offset) throw new Error('Upload made no progress');
      }
      this.patch(assetId, { uploading: null, partUnread: false, transferError: null });
      this.onUploaded(assetId);
      return 'done';
    } catch (err) {
      this.patch(assetId, { uploading: null });
      if (err instanceof PartUnread) {
        // By now the copy of it can be there, and that is another file on another disk.
        if (this.files.get(assetId) !== file) return 'retry';
        this.partFailed(assetId);
        return 'failed';
      }
      return ctrl.signal.aborted ? 'retry' : this.transferFailed(assetId, err, 'Upload');
    } finally {
      sending.delete(ctrl);
      this.uploads.delete(assetId);
    }
  }

  /**
   * Ask the server whether it holds the whole of an asset's file. `null` when it could not be
   * asked, or gave no answer to go by.
   */
  async held(assetId: string, signal?: AbortSignal): Promise<boolean | null> {
    const remote = this.remote;
    if (!remote || this.destroyed) return null;
    try {
      // The same question an upload starts with: answered for a file that is not there, too.
      const res = await remote.server.probeMedia(remote.projectId, assetId, remote.token, signal);
      if (res.ok) return res.headers.get('Upload-Complete') === '1';
      return isRefusal(res.status) ? false : null;
    } catch {
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────── download ──

  /**
   * Cache a server-hosted asset into OPFS. Safe to call repeatedly. `size` is how large the project
   * says the file is. A server that is not our own is held to it: what sends more than that is not
   * sending the file, and could fill the disk.
   */
  async download(assetId: string, size = 0): Promise<TransferResult> {
    const remote = this.remote;
    if (!remote || this.downloads.has(assetId) || this.destroyed) return 'retry';
    if (await this.readChecked(assetId)) return 'done';
    if ((this.fetched.get(assetId) ?? 0) >= FETCHES_MAX) return 'failed';
    const dir = await this.directory();
    if (!dir) return 'failed';
    const ctrl = new AbortController();
    this.downloads.set(assetId, ctrl);
    let writable: FileSystemWritableFileStream | null = null;
    try {
      this.patch(assetId, { downloading: 0, transferError: null });
      const { server } = remote;
      const res = await server.getMedia(remote.projectId, assetId, remote.token, ctrl.signal);
      // Only the server itself knows what it holds, not the error page of what stands in front of it.
      if (res.status === 404 && (await errorIn(res)) !== null && this.onMissing(assetId)) {
        this.patch(assetId, { downloading: null });
        return 'done';
      }
      if (!res.ok || !res.body) {
        const message = whyNotSent(res.status, placeOf(server));
        throw isRefusal(res.status) ? new TransferRefused(message) : new Error(message);
      }
      const total = Number(res.headers.get('Content-Length') ?? 0);
      const most = server.explicit ? size || COPY_MAX : Infinity;
      const expected = size || total;
      if (!(await hasRoomFor(expected))) {
        void res.body.cancel().catch(() => {});
        throw new TransferRefused(NO_ROOM_HERE);
      }
      const handle = await dir.getFileHandle(assetId, { create: true });
      // Written in place: until the stream is closed the file reads as empty, which `readStored`
      // treats as absent, so a partial download is never mistaken for the asset.
      writable = await handle.createWritable();
      const reader = res.body.getReader();
      let got = 0;
      let lastReport = 0;
      let lookedAt = 0;
      for (;;) {
        const { done, value } = await reader.read().catch((err: unknown) => {
          // The connection broke off, and somebody else may be there next. A device that has no room
          // for the file, or a server that cannot read it, says nothing of the kind.
          if (!ctrl.signal.aborted) server.lose();
          throw err;
        });
        if (done) break;
        got += value.byteLength;
        if (got > most) {
          void reader.cancel().catch(() => {});
          throw new TransferRefused('Download failed (the file is larger than the project says)');
        }
        await writable.write(value);
        if (got - lookedAt >= LOOK_EVERY_BYTES) {
          lookedAt = got;
          if (!(await hasRoomFor(Math.max(0, expected - got)))) {
            void reader.cancel().catch(() => {});
            throw new TransferRefused(NO_ROOM_HERE);
          }
        }
        const now = performance.now();
        if (total && now - lastReport > 200) {
          lastReport = now;
          this.patch(assetId, { downloading: got / total });
        }
      }
      await writable.close();
      this.fetched.set(assetId, (this.fetched.get(assetId) ?? 0) + 1);
      this.files.set(assetId, await handle.getFile());
      this.patch(assetId, { downloading: null, local: true, unreadable: false });
      this.onLocal(assetId);
      return 'done';
    } catch (err) {
      // Let go of the temporary file first; the entry cannot be removed while the stream holds it.
      await writable?.abort().catch(() => {});
      await dropUnfinished(dir, assetId);
      this.patch(assetId, { downloading: null });
      return ctrl.signal.aborted ? 'retry' : this.transferFailed(assetId, err, 'Download');
    } finally {
      this.downloads.delete(assetId);
    }
  }

  /** Stop the uploads and downloads under way: the server they were for has gone. */
  cancelTransfers(): void {
    for (const c of this.uploads.values()) c.abort();
    for (const c of this.downloads.values()) c.abort();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.retry) clearTimeout(this.retry);
    for (const c of this.uploads.values()) c.abort();
    for (const c of this.downloads.values()) c.abort();
    for (const c of this.proxyJobs.values()) c.abort();
    this.listeners.clear();
  }
}

/**
 * Let go of the imported files of a project that only this page has: they were held for a later visit
 * to it, and there will be none. A copy that is still being written is stopped and waited for.
 */
export async function stopSaving(projectId: string): Promise<void> {
  const prefix = unsavedPrefix(projectId);
  const writing: Promise<SaveResult>[] = [];
  for (const [key, held] of Array.from(unsaved)) {
    if (!key.startsWith(prefix)) continue;
    unsaved.delete(key);
    held.cancel.abort();
    if (held.saving) writing.push(held.done);
  }
  await Promise.all(writing);
}

/** Delete all locally stored media for a project. */
export async function deleteProjectMedia(projectId: string): Promise<void> {
  // While a file in it is open for writing the directory cannot be removed, and would stay on the
  // device with nothing left that knows of it.
  await stopSaving(projectId);
  try {
    const root = await navigator.storage.getDirectory();
    const app = await root.getDirectoryHandle('tandem', { create: true });
    await app.removeEntry(projectId, { recursive: true });
  } catch {
    /* nothing stored */
  }
}

/** How much room the media of a project takes on this device, previews among it. */
export async function projectMediaSize(projectId: string): Promise<number> {
  let size = 0;
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await (await root.getDirectoryHandle('tandem')).getDirectoryHandle(projectId);
    const entries = (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries();
    for await (const [, handle] of entries)
      if (handle.kind === 'file') size += (await (handle as FileSystemFileHandle).getFile()).size;
  } catch {
    // Nothing is stored, or it is just being deleted.
  }
  return size;
}

/**
 * Copy the originals of the given assets from one project to another, as far as this device has them (a
 * project file opened as a new project brings along the media its source has here). Returns how many
 * could not be copied although they are here, mostly for want of space: they are offline in the new
 * project, and whoever then deletes the old one, taking the new one for all of it, loses them.
 */
export async function copyProjectMedia(fromId: string, toId: string, assetIds: string[]): Promise<number> {
  const onlyHere = (id: string): Unsaved | undefined => unsaved.get(unsavedPrefix(fromId) + id);
  for (const id of assetIds) await onlyHere(id)?.done;
  // What the device did not take is in this page only, and stays with the project it was imported into.
  const missed = new Set(assetIds.filter(onlyHere));
  const { from, to } = await directories(fromId, toId).catch(() => ({ from: null, to: null }));
  for (const id of from ? assetIds : []) {
    if (!from || !(await isStored(from, id))) continue;
    await copyFile(from, to, id).then(
      () => missed.delete(id),
      () => missed.add(id),
    );
  }
  return missed.size;
}

/** What is said, behind a “but”, of a new project that `n` files did not come along to. */
export const notCopied = (n: number): string =>
  `${n} of its files could not be copied and ${n === 1 ? 'shows' : 'show'} as offline. This device may be full.`;

/** Whether a folder has a file by this name with something in it. One that is just being written has not. */
const isStored = (dir: FileSystemDirectoryHandle, name: string): Promise<boolean> =>
  dir
    .getFileHandle(name)
    .then((handle) => handle.getFile())
    .then(
      (file) => file.size > 0,
      () => false,
    );

/** The same for a copy that is worth nothing unless all of it is there: throws at the first file that fails. */
export async function copyAllProjectMedia(fromId: string, toId: string, assetIds: string[]): Promise<void> {
  if (!assetIds.length) return;
  const { from, to } = await directories(fromId, toId);
  for (const id of assetIds) await copyFile(from, to, id);
}

async function directories(
  fromId: string,
  toId: string,
): Promise<{ from: FileSystemDirectoryHandle; to: FileSystemDirectoryHandle }> {
  const root = await navigator.storage.getDirectory();
  const app = await root.getDirectoryHandle('tandem', { create: true });
  return {
    from: await app.getDirectoryHandle(fromId),
    to: await app.getDirectoryHandle(toId, { create: true }),
  };
}

async function copyFile(
  from: FileSystemDirectoryHandle,
  to: FileSystemDirectoryHandle,
  id: string,
): Promise<void> {
  const file = await (await from.getFileHandle(id)).getFile();
  if (file.size === 0) return;
  // Copied before, by a move that was cut short.
  const there = await to.getFileHandle(id).then(
    (handle) => handle.getFile(),
    () => null,
  );
  if (there?.size === file.size) return;
  try {
    const dest = await to.getFileHandle(id, { create: true });
    await file.stream().pipeTo(await dest.createWritable());
  } catch (err) {
    await to.removeEntry(id).catch(() => {});
    throw err;
  }
}

/**
 * Move a project's media on this device under a new project id (used when publishing). An import
 * still being copied to the device is not waited for; a caller that wants it moved too waits for
 * `MediaStore.savesSettled` first. Every tab that had the project open does this, and a tab that
 * comes second finds the files there when it is done. With `keep` everything stays under the old id
 * as well. Returns whether all of it is under the new one.
 */
export async function moveProjectMedia(fromId: string, toId: string, keep = false): Promise<boolean> {
  const all = await oneAtATime(`move.${fromId}`, () => moveStoredMedia(fromId, toId, keep));
  // Files the device could not keep exist in this page only. They change address with the rest,
  // so the project still has them under its new id and can upload them from there.
  const prefix = unsavedPrefix(fromId);
  for (const [key, held] of Array.from(unsaved)) {
    if (!key.startsWith(prefix)) continue;
    if (!keep) unsaved.delete(key);
    unsaved.set(unsavedPrefix(toId) + key.slice(prefix.length), held);
  }
  return all;
}

async function moveStoredMedia(fromId: string, toId: string, keep: boolean): Promise<boolean> {
  let app: FileSystemDirectoryHandle;
  try {
    const root = await navigator.storage.getDirectory();
    app = await root.getDirectoryHandle('tandem', { create: true });
  } catch {
    // A browser that keeps no files has none to move.
    return true;
  }
  const from = await app.getDirectoryHandle(fromId).catch(() => null);
  if (!from) return true;
  let all = true;
  try {
    const to = await app.getDirectoryHandle(toId, { create: true });
    const entries = (from as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries();
    for await (const [name, handle] of entries) {
      if (handle.kind !== 'file') continue;
      const file = handle as FileSystemFileHandle & {
        move?: (dir: FileSystemDirectoryHandle, name: string) => Promise<void>;
      };
      try {
        if (keep || !file.move) throw new Error('no move');
        await file.move(to, name);
      } catch {
        // No atomic move in this browser: copy the bytes instead. One file that finds no room is no
        // reason to leave the others behind.
        await copyFile(from, to, name).catch((err: unknown) => {
          console.warn('[media] could not move a file of the project', err);
          all = false;
        });
      }
    }
  } catch (err) {
    console.warn('[media] could not move project media', err);
    all = false;
  }
  // What could not be moved is nowhere else.
  if (all && !keep) await app.removeEntry(fromId, { recursive: true }).catch(() => {});
  return all;
}
