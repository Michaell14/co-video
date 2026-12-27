/**
 * Project directories and their `meta.json`, and the record of the projects that were deleted.
 *
 *   <dataDir>/projects/<projectId>/   everything a project holds
 *   <dataDir>/deleted/<projectId>     { deletedAt }: the project was deleted by its owner
 *
 * A deleted project leaves its id behind and nothing else. The record is what makes the deletion
 * final: it is written before the first file goes, so a deletion that was cut short is finished
 * the next time the server starts, the id is never given to a new project (the links to the old
 * one are still signed for it), and whoever comes back with such a link is told what happened
 * instead of "not found".
 */
import type { Stats } from 'node:fs';
import { mkdir, readdir, rm, rmdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { newProjectId, PROJECT_DELETED } from '@tandem/core';
import { HttpError } from './http';
import { isFull } from './space';
import {
  assertValidId,
  atomicWrite,
  errorCode,
  isNotFound,
  isValidId,
  KeyedQueue,
  makeFolder,
  readFileIfExists,
  writeEmpty,
} from './util';

export interface ProjectMeta {
  /** Milliseconds since the epoch. */
  createdAt: number;
  /** Milliseconds since the epoch; bumped when a document, version or asset changes. */
  updatedAt: number;
  name: string;
}

/** `updatedAt` is coalesced: however busy a project is, its meta.json is rewritten at most this often. */
const TOUCH_FLUSH_MS = 2000;

export class ProjectStore {
  /** `<dataDir>/projects` */
  readonly root: string;
  /** `<dataDir>/deleted` */
  private readonly graveyard: string;
  /** The ids of the projects that were deleted, as recorded in the graveyard. */
  private readonly deleted = new Set<string>();
  /** Projects whose `updatedAt` moved since it was last written, with the new value. */
  private readonly touched = new Map<string, number>();
  private readonly writes = new KeyedQueue();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    dataDir: string,
    /** Told when the folder of all projects is found to be gone, each time that is noticed. */
    private readonly onAway: () => void = () => undefined,
  ) {
    this.root = join(dataDir, 'projects');
    this.graveyard = join(dataDir, 'deleted');
  }

  /**
   * Read which projects were deleted, and remove what is still on disk of any of them: a
   * deletion that the process did not live to finish. Call once, before the first request.
   */
  async open(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.graveyard);
    } catch (err) {
      if (isNotFound(err)) return;
      throw err;
    }
    for (const id of names.filter(isValidId)) this.deleted.add(id);
    await this.removeLeftovers();
  }

  /**
   * Remove what is still on disk of any deleted project. A file that will not go, because another
   * program has it open or it belongs to somebody else, is no reason to keep everybody from the
   * other projects: it is said, and there is a next time.
   */
  async removeLeftovers(): Promise<void> {
    if (this.deleted.size === 0) return;
    for (const id of await readdir(this.root)) {
      if (!this.deleted.has(id)) continue;
      await this.remove(id).catch((err: unknown) => {
        console.error(`[tandem] could not remove all files of project ${id}, which was deleted:`, err);
      });
    }
  }

  /**
   * Absolute directory of a project. The only place a project id becomes a path, and so the one
   * place that keeps everything from reading or writing the files of a project that was deleted:
   * for such a project it throws the answer the request gets.
   */
  dir(id: string): string {
    assertValidId(id, 'project id');
    if (this.deleted.has(id)) throw new HttpError(410, PROJECT_DELETED);
    return join(this.root, id);
  }

  /**
   * Throws when the folder of all projects is not there. Nothing here ever removes it, so it was
   * moved, or the disk it is on is gone, and a project that is not found then is not one that does
   * not exist: whoever was told so would throw their link away.
   */
  private async assertThere(): Promise<void> {
    try {
      await stat(this.root);
    } catch (err) {
      if (!isNotFound(err)) throw err;
      this.onAway();
      throw new HttpError(503, 'the server cannot get at its projects at the moment');
    }
  }

  private metaPath(id: string): string {
    return join(this.dir(id), 'meta.json');
  }

  /** The ids of all projects there are. */
  async list(): Promise<string[]> {
    return (await readdir(this.root)).filter((id) => isValidId(id) && !this.deleted.has(id));
  }

  async create(name: string): Promise<{ id: string; meta: ProjectMeta }> {
    const now = Date.now();
    const meta: ProjectMeta = { createdAt: now, updatedAt: now, name };
    // 20 random base-62 characters do not collide in practice; the loop only makes sure that an
    // existing project can never be taken over by a freshly created one, nor the id of a deleted
    // one by anybody.
    for (let attempt = 0; attempt < 5; attempt++) {
      const id = newProjectId();
      if (this.deleted.has(id)) continue;
      try {
        await mkdir(this.dir(id));
      } catch (err) {
        if (errorCode(err) === 'EEXIST') continue;
        await this.assertThere();
        throw err;
      }
      try {
        await atomicWrite(this.metaPath(id), JSON.stringify(meta));
      } catch (err) {
        // Nobody will ever hear of this one.
        await rmdir(this.dir(id)).catch(() => undefined);
        throw err;
      }
      return { id, meta };
    }
    throw new Error('could not allocate a project id');
  }

  private async readMeta(id: string): Promise<ProjectMeta | null> {
    if (this.deleted.has(id)) return null;
    let raw = await readFileIfExists(this.metaPath(id));
    let folder: Stats | null = null;
    if (!raw) {
      await this.assertThere();
      folder = await stat(this.dir(id)).catch((err: unknown) => {
        if (isNotFound(err)) return null;
        throw err;
      });
      if (!folder) return null;
      // Once more, as all of it may have been away a moment ago.
      raw = await readFileIfExists(this.metaPath(id));
    }
    let parsed: Partial<ProjectMeta> = {};
    try {
      parsed = (JSON.parse(raw?.toString('utf8') ?? '{}') ?? {}) as Partial<ProjectMeta>;
    } catch {
      // Damaged. A name and two times are no reason to keep people from the project itself, and
      // neither is a file that is missing. What the file was last written at has to do for the
      // times, or what its folder was made at, and the next change writes it anew.
    }
    let { createdAt } = parsed;
    if (typeof createdAt !== 'number') {
      createdAt = Math.round(
        raw || !folder
          ? (await stat(this.metaPath(id))).mtimeMs
          : // Not every file system knows it.
            folder.birthtimeMs || folder.mtimeMs,
      );
    }
    return {
      createdAt,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : createdAt,
      name: typeof parsed.name === 'string' ? parsed.name : '',
    };
  }

  /** The project's metadata, or `null` if there is no such project. */
  async get(id: string): Promise<ProjectMeta | null> {
    const meta = await this.readMeta(id);
    if (!meta) return null;
    const pending = this.touched.get(id);
    return pending === undefined ? meta : { ...meta, updatedAt: Math.max(meta.updatedAt, pending) };
  }

  async exists(id: string): Promise<boolean> {
    return (await this.readMeta(id)) !== null;
  }

  /** Whether the project was deleted by its owner: there was one with this id, and there never will be again. */
  isDeleted(id: string): boolean {
    return this.deleted.has(id);
  }

  /**
   * Record that a project is deleted. Once this resolves the project is gone for every request,
   * whatever is still on disk, and stays gone across restarts. The files are for `remove`, when
   * whoever was writing them has stopped.
   */
  async markDeleted(id: string): Promise<void> {
    assertValidId(id, 'project id');
    if (this.deleted.has(id)) return;
    const record = join(this.graveyard, id);
    try {
      await makeFolder(this.graveyard);
      await atomicWrite(record, JSON.stringify({ deletedAt: Date.now() }));
    } catch (err) {
      if (!isFull(err)) throw err;
      // Deleting is how somebody makes room. It is the name of the record that counts.
      await writeEmpty(record);
    }
    this.deleted.add(id);
    this.touched.delete(id);
  }

  /**
   * Delete everything a project that is recorded as deleted still has on disk. Safe to repeat.
   * It takes its turn behind a write of the project's `meta.json` that is under way.
   */
  remove(id: string): Promise<void> {
    assertValidId(id, 'project id');
    if (!this.deleted.has(id)) throw new Error('only the files of a project recorded as deleted are removed');
    return this.writes.run(id, () =>
      rm(join(this.root, id), { recursive: true, force: true, maxRetries: 3 }),
    );
  }

  /** Record that the project changed just now. Cheap enough to call on every document update. */
  touch(id: string): void {
    if (this.deleted.has(id)) return;
    this.touched.set(id, Date.now());
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, TOUCH_FLUSH_MS);
    this.timer.unref();
  }

  /** Write all pending `updatedAt` changes. Called on a timer and on shutdown. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    await Promise.all(
      [...this.touched].map(([id, updatedAt]) =>
        this.writes
          .run(id, async () => {
            const meta = await this.readMeta(id);
            // Deleted while its `meta.json` was being read, the project has no time of a last
            // change left to keep, and the path of the file is no longer handed out.
            if (!meta || meta.updatedAt >= updatedAt || this.deleted.has(id)) return;
            await atomicWrite(this.metaPath(id), JSON.stringify({ ...meta, updatedAt }));
          })
          .catch((err: unknown) => {
            // The folder of all projects is away, which `onAway` was told.
            if (err instanceof HttpError) return;
            console.error(`[tandem] could not update meta.json of project ${id}:`, err);
          })
          // Forget the entry only once it is on disk (or hopeless), and only if nothing newer arrived,
          // so `get()` never reports an older `updatedAt` than it did a moment ago.
          .finally(() => {
            if (this.touched.get(id) === updatedAt) this.touched.delete(id);
          }),
      ),
    );
  }
}
