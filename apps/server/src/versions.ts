/**
 * Named and automatic versions of the `project` document.
 *
 *   <project>/versions.json        the versions, oldest first: VersionInfo plus `assets`, the ids
 *                                  of the media files the version refers to
 *   <project>/versions/<vid>.bin   full document state (`Y.encodeStateAsUpdate`) and its checksum
 *                                  (sum.ts)
 */
import { constants } from 'node:fs';
import { copyFile, readdir, rm, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { newId } from '@tandem/core';
import type { VersionInfo } from '@tandem/core';
import { HttpError } from './http';
import type { ProjectStore } from './projects';
import type { VersionContent } from './references';
import { isFull } from './space';
import type { DiskSpace } from './space';
import { checkedState, withSum } from './sum';
import {
  assertValidId,
  atomicWrite,
  isNotFound,
  isValidId,
  KeyedQueue,
  makeFolder,
  readFileIfExists,
} from './util';

/** Automatic versions beyond this many are pruned, oldest first. Named versions are never pruned. */
export const MAX_AUTO_VERSIONS = 50;
export const AUTO_VERSION_NAME = 'Auto-save';
/** What a version is called whose entry was lost with a damaged index. */
export const FOUND_VERSION_NAME = 'Recovered version';
/** Named versions of one project that may wait to be written. People save one at a time. */
const MAX_WAITING = 3;

/** A version as the index keeps it. `assets` is missing in entries from before it was recorded. */
interface StoredVersion extends VersionInfo {
  assets?: string[];
}

const isVersionInfo = (value: unknown): value is VersionInfo => {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Partial<VersionInfo>;
  return (
    isValidId(v.id) &&
    typeof v.name === 'string' &&
    typeof v.createdAt === 'number' &&
    typeof v.author === 'string' &&
    typeof v.auto === 'boolean'
  );
};

/** An index entry as it is kept: the fields the API lists, and `assets` when it is a list of ids. */
function readStored(value: unknown): StoredVersion[] {
  if (!isVersionInfo(value)) return [];
  const { id, name, createdAt, author, auto } = value;
  const { assets } = value as StoredVersion;
  const info: VersionInfo = { id, name, createdAt, author, auto };
  return [Array.isArray(assets) && assets.every(isValidId) ? { ...info, assets } : info];
}

/** What the versions of a project refer to, as worked out at one moment. */
export interface VersionReferences {
  /**
   * The ids of the assets some version refers to, or `null` when that could not be told for every
   * version: then nothing is known, and nothing may be concluded.
   */
  assets: ReadonlySet<string> | null;
  /** False once a version was created after `assets` was worked out: it is not covered. */
  current(): boolean;
  /** Stop keeping `current` up to date. Call it when the answer is no longer needed. */
  release(): void;
}

/** Whether an answer of `references` still covers every version of its project. */
interface Answer {
  current: boolean;
}

export class VersionStore {
  /** Serialises index updates per project so concurrent creates cannot lose each other's entry. */
  private readonly queue = new KeyedQueue();
  /** Answers of `references` that are still in use, by project, to be told of a new version. */
  private readonly answers = new Map<string, Set<Answer>>();
  /** How many named versions of a project were asked for and are not written yet. */
  private readonly waiting = new Map<string, number>();

  constructor(
    private readonly projects: ProjectStore,
    private readonly space: DiskSpace,
  ) {}

  private indexPath(projectId: string): string {
    return join(this.projects.dir(projectId), 'versions.json');
  }

  /** Path of a version's binary. Throws on a malformed id, so it is safe to call with route params. */
  binPath(projectId: string, versionId: string): string {
    assertValidId(versionId, 'version id');
    return join(this.projects.dir(projectId), 'versions', `${versionId}.bin`);
  }

  /** The ids of the versions whose files are there, whether or not the index names them. */
  private async stored(projectId: string): Promise<string[]> {
    const names = await readdir(join(this.projects.dir(projectId), 'versions')).catch((err: unknown) => {
      if (isNotFound(err)) return [];
      throw err;
    });
    return names
      .filter((name) => name.endsWith('.bin'))
      .map((name) => name.slice(0, -'.bin'.length))
      .filter(isValidId);
  }

  /**
   * The index as it is on disk. `whole` is false when it is damaged, and `versions` is then what
   * can still be read of it. One that is missing is damaged as well when there are versions.
   */
  private async readFile(projectId: string): Promise<{ versions: StoredVersion[]; whole: boolean }> {
    const raw = await readFileIfExists(this.indexPath(projectId));
    if (!raw) return { versions: [], whole: (await this.stored(projectId)).length === 0 };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      // Empty, cut short, or with something else in it.
    }
    if (!Array.isArray(parsed)) return { versions: [], whole: false };
    const versions = parsed.flatMap(readStored);
    return { versions, whole: versions.length === parsed.length };
  }

  /** The index, made anew first if it is damaged. Only to be called within `queue`. */
  private async readIndex(projectId: string): Promise<StoredVersion[]> {
    const { versions, whole } = await this.readFile(projectId);
    return whole ? versions : this.mend(projectId, versions);
  }

  /**
   * Make a damaged index anew from what can still be read of it and from the files of the
   * versions themselves, which are all there: only what the versions were called is lost. Going on
   * without them would hide them from everybody, let the next version write over the last trace
   * of them, and let a sweep take the media that only they refer to for unused. The files do not
   * say which versions were automatic either, so none of those found is ever pruned.
   */
  private async mend(projectId: string, versions: StoredVersion[]): Promise<StoredVersion[]> {
    const path = this.indexPath(projectId);
    const index = await this.withFound(projectId, versions);
    let kept: string | null = `${path}.damaged-${Date.now()}`;
    await copyFile(path, kept, constants.COPYFILE_EXCL).catch((err: unknown) => {
      if (!isNotFound(err)) throw err;
      kept = null;
    });
    try {
      await atomicWrite(path, JSON.stringify(index));
    } catch (err) {
      // The file is as it was, and the next try makes a copy of its own.
      if (kept) await rm(kept, { force: true }).catch(() => undefined);
      throw err;
    }
    console.warn(
      `[tandem] ${path} is ${kept ? 'damaged' : 'missing'} and was made anew: ${index.length - versions.length} versions it did not name any more are called "${FOUND_VERSION_NAME}" now${kept ? `. The file as it was is kept as ${kept}` : ''}`,
    );
    return index;
  }

  /**
   * What can still be read of a damaged index, and the versions it does not name. Those come first,
   * and the others stay in the order they were made in, by which the automatic ones are pruned:
   * their dates may be from while the clock was ahead.
   */
  private async withFound(projectId: string, versions: StoredVersion[]): Promise<StoredVersion[]> {
    const listed = new Set(versions.map((version) => version.id));
    const found: StoredVersion[] = [];
    for (const id of await this.stored(projectId)) {
      if (listed.has(id)) continue;
      const createdAt = Math.round((await stat(this.binPath(projectId, id))).mtimeMs);
      found.push({ id, name: FOUND_VERSION_NAME, createdAt, author: '', auto: false });
    }
    return [...found.sort((a, b) => a.createdAt - b.createdAt), ...versions];
  }

  /** All versions, newest first. */
  async list(projectId: string): Promise<VersionInfo[]> {
    const { versions, whole } = await this.readFile(projectId);
    // Read without waiting for a version that is being written, unless there is something to mend.
    const index = whole
      ? versions
      : await this.queue.run(projectId, () =>
          this.readIndex(projectId).catch((err: unknown) => {
            if (!isFull(err)) throw err;
            // Mended when there is room. Whoever wants to restore a version need not wait for that.
            return this.withFound(projectId, versions);
          }),
        );
    // Reverse first so that entries with the same timestamp come out latest-created first
    // (Array.prototype.sort is stable).
    return index
      .reverse()
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(({ id, name, createdAt, author, auto }) => ({ id, name, createdAt, author, auto }));
  }

  /**
   * Store the project as `take` finds it as a named version, and return its index entry. It is
   * taken when it is this version's turn to be written, and not before: a copy of the document is
   * as large as the document, and of those that were asked for at the same time only one is to be
   * in memory. Refused when several wait already, and while the disk has no room to spare: these
   * versions stay until somebody deletes them. `take` has to stay possible until this resolves.
   */
  async save(
    projectId: string,
    input: { name: string; author: string },
    take: () => VersionContent,
  ): Promise<VersionInfo> {
    const waiting = this.waiting.get(projectId) ?? 0;
    if (waiting >= MAX_WAITING) {
      throw new HttpError(429, 'other versions of this project are being saved, try again', {
        'Retry-After': '1',
      });
    }
    this.waiting.set(projectId, waiting + 1);
    try {
      return await this.create(projectId, { ...input, auto: false }, async () => {
        await this.space.assertRoomFor(0);
        return take();
      });
    } catch (err) {
      throw isFull(err) ? this.space.noRoom() : err;
    } finally {
      const left = (this.waiting.get(projectId) ?? 1) - 1;
      if (left > 0) this.waiting.set(projectId, left);
      else this.waiting.delete(projectId);
    }
  }

  /**
   * Store a new version and return its index entry. Its content is given, or asked for when it is
   * its turn. Content that is given has been taken in the same turn of the event loop: an answer of
   * `references` that does not cover the new version is marked as out of date here and now, before
   * the version is on disk.
   */
  create(
    projectId: string,
    input: { name: string; author: string; auto: boolean },
    given: VersionContent | (() => Promise<VersionContent>),
  ): Promise<VersionInfo> {
    for (const answer of this.answers.get(projectId) ?? []) answer.current = false;
    return this.queue.run(projectId, async () => {
      const content = typeof given === 'function' ? await given() : given;
      const info: VersionInfo = {
        id: newId(),
        name: input.name,
        createdAt: Date.now(),
        author: input.author,
        auto: input.auto,
      };
      const index = await this.readIndex(projectId);
      index.push({ ...info, assets: content.assets });
      const pruned = input.auto ? pruneAutoVersions(index) : [];
      // Binary first, index second: a crash in between leaves an unreferenced file, never a
      // listed version without content.
      await makeFolder(join(this.projects.dir(projectId), 'versions'));
      const path = this.binPath(projectId, info.id);
      await atomicWrite(path, withSum(content.state));
      try {
        await atomicWrite(this.indexPath(projectId), JSON.stringify(index));
      } catch (err) {
        // Whoever asked for it is told that it is not there, so nothing would ever remove it.
        await unlink(path).catch(() => undefined);
        throw err;
      }
      await Promise.all(pruned.map((old) => unlink(this.binPath(projectId, old.id)).catch(() => undefined)));
      return info;
    });
  }

  /**
   * Delete a version. Resolves to whether there was one: deleting what is not there is not an
   * error. The media the version referred to is not touched here; what nothing else refers to
   * goes with the next sweep that finds it old enough.
   */
  remove(projectId: string, versionId: string): Promise<boolean> {
    assertValidId(versionId, 'version id');
    return this.queue.run(projectId, async () => {
      const index = await this.readIndex(projectId);
      const kept = index.filter((version) => version.id !== versionId);
      const listed = kept.length < index.length;
      const writeIndex = (): Promise<void> => atomicWrite(this.indexPath(projectId), JSON.stringify(kept));
      const removeFile = (): Promise<void> =>
        unlink(this.binPath(projectId, versionId)).catch((err: unknown) => {
          if (!isNotFound(err)) throw err;
        });
      // Index first, binary second: as when a version is made, a crash in between leaves an
      // unreferenced file and never a listed version without content.
      if (listed) {
        await writeIndex().catch(async (err: unknown) => {
          if (!isFull(err)) throw err;
          // Deleting is how somebody makes room, and the room for the index is what the version has.
          await removeFile();
          await writeIndex();
        });
      }
      await removeFile();
      return listed;
    });
  }

  /**
   * The assets the versions of a project refer to, every version that was ever asked to be
   * created up to now included. A version stored before the index kept its assets has them read
   * from its content, by `read` (which answers `null` when it cannot), and noted for next time.
   */
  references(projectId: string, read: (state: Uint8Array) => string[] | null): Promise<VersionReferences> {
    // In use from this moment: a version asked for from now on is one the answer may not cover.
    const answer: Answer = { current: true };
    const inUse = this.answers.get(projectId) ?? new Set<Answer>();
    this.answers.set(projectId, inUse.add(answer));
    const release = (): void => {
      inUse.delete(answer);
      if (inUse.size === 0 && this.answers.get(projectId) === inUse) this.answers.delete(projectId);
    };
    // Behind every version that was asked for before, so that the index holds them all.
    const reading = this.queue.run(projectId, async () => {
      const index = await this.readIndex(projectId);
      const assets = new Set<string>();
      let known = true;
      let noted = false;
      for (const version of index) {
        if (!version.assets) {
          const file = await readFileIfExists(this.binPath(projectId, version.id));
          const state = file && checkedState(file);
          const found = state ? read(state) : file ? null : [];
          if (!found) {
            known = false;
            continue;
          }
          version.assets = found;
          noted = true;
        }
        for (const id of version.assets) assets.add(id);
      }
      if (noted) {
        await atomicWrite(this.indexPath(projectId), JSON.stringify(index)).catch((err: unknown) => {
          // Worked out again the next time. A full disk is what the answer is waited for on.
          if (!isFull(err)) throw err;
        });
      }
      return { assets: known ? assets : null, current: () => answer.current, release };
    });
    reading.catch(release);
    return reading;
  }

  /** Resolves once nothing that was asked of the versions of a project is still being written. */
  settle(projectId: string): Promise<void> {
    return this.queue.run(projectId, async () => undefined);
  }
}

/**
 * Remove the oldest automatic versions from `index` (in place) until at most MAX_AUTO_VERSIONS remain.
 * The oldest are those made first, which is how the index is ordered, and not those with the
 * earliest date: a clock that was ahead for a while leaves fifty dates that lie in the future, and
 * going by them would throw away every version made since it was put right, the moment it is made.
 */
function pruneAutoVersions<T extends VersionInfo>(index: T[]): T[] {
  const autos = index.filter((v) => v.auto);
  const excess = autos.slice(0, Math.max(0, autos.length - MAX_AUTO_VERSIONS));
  for (const old of excess) index.splice(index.indexOf(old), 1);
  return excess;
}
