/**
 * The data folder while a server is running: moved to another place, or replaced by a copy. An
 * open file goes along when its folder is moved, and a path leads to whatever is there now. Moved
 * to another disk, a folder is copied there and deleted here, and the open file with it.
 */
import { existsSync } from 'node:fs';
import type { BigIntStats, StatOptions, Stats } from 'node:fs';
import { cp, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import * as Y from 'yjs';
import { DocStore } from '../src/persistence';
import { ProjectStore } from '../src/projects';
import { DiskSpace } from '../src/space';
import { VersionStore } from '../src/versions';
import { tempDir, upgradeStatus, useServers, waitFor } from './helpers';

const { start, connect } = useServers();

/** What the server says about it. Without this it would be in between the results of the tests. */
let warned: MockInstance;
let logged: MockInstance;
beforeEach(() => {
  warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

/** A document wired to a store the way a room does it. */
async function openDoc(dir: string): Promise<{ doc: Y.Doc; store: DocStore }> {
  const doc = new Y.Doc();
  const store = await DocStore.open(dir, 'project', doc);
  doc.on('update', (update: Uint8Array) => store.append(update));
  return { doc, store };
}

/** What a document that is stored in `dir` holds, without changing the files. */
async function read(dir: string): Promise<Record<string, unknown>> {
  const copy = await tempDir();
  await cp(dir, copy, { recursive: true });
  const { doc, store } = await openDoc(copy);
  await store.abandon();
  return doc.getMap('test').toJSON();
}

describe('a data folder that is away', () => {
  it('is not taken for projects that do not exist', async () => {
    const onSaveFailed = vi.fn<(err: unknown) => void>();
    const { api, dataDir } = await start({ onSaveFailed });
    const project = await api.createProject();
    const path = `/api/projects/${project.id}`;
    const client = await connect(api, project, 'project').whenSynced();
    const away = `${dataDir}-away`;
    await rename(dataDir, away);

    const ask = async (what: string, method = 'GET'): Promise<unknown[]> => {
      const headers = { 'Upload-Offset': '0', 'Upload-Length': '1' };
      const put = method === 'PUT' ? { headers, body: 'x' } : {};
      const res = await api.fetch(what, { method, token: project.token, ...put });
      return [res.status, await res.json()];
    };
    const answer = [503, { error: 'the server cannot get at its projects at the moment' }];
    expect(await ask(path)).toEqual(answer);
    expect(await ask(`${path}/versions`)).toEqual(answer);
    expect(await ask(`${path}/media/asset_one`, 'PUT')).toEqual(answer);
    expect(await ask(path, 'DELETE')).toEqual(answer);
    expect(await ask('/api/projects', 'POST')).toEqual(answer);
    expect(await upgradeStatus(api.wsUrl(project.id, 'project', project.token))).toBe(503);
    expect(existsSync(dataDir)).toBe(false);
    // Said once, whoever asks, with what there is to do about it.
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0][0]).toContain(
      `the folder ${join(dataDir, 'projects')} is not there any more`,
    );
    // Whoever only edits, which asks for nothing, brings it up as well.
    onSaveFailed.mockClear();
    client.map.set('title', 'A film');
    await waitFor(() => onSaveFailed.mock.calls.length > 0, 'the host to be told');
    expect(String(onSaveFailed.mock.calls[0][0])).toContain('Put it back.');

    // Back in its place, everything is as it was.
    await rename(away, dataDir);
    expect((await ask(path))[0]).toBe(200);
    expect(logged).not.toHaveBeenCalled();
  });

  it('is not begun anew by whoever was let in a moment before', async () => {
    const dataDir = join(await tempDir(), 'data');
    await mkdir(join(dataDir, 'projects'), { recursive: true });
    const projects = new ProjectStore(dataDir);
    const versions = new VersionStore(projects, new DiskSpace(dataDir, 0, () => undefined));
    const { id } = await projects.create('A film');
    await rename(dataDir, `${dataDir}-away`);
    const content = { state: new Uint8Array([0, 0]), assets: [] };
    await expect(versions.create(id, { name: 'A', author: '', auto: false }, content)).rejects.toThrow(
      'ENOENT',
    );
    await expect(projects.markDeleted(id)).rejects.toThrow('ENOENT');
    expect(existsSync(dataDir)).toBe(false);
  });
});

describe('a data folder that is moved while the server runs', () => {
  it('takes every change with it, and nothing is made in its old place', async () => {
    const { server, api, dataDir } = await start();
    const project = await api.createProject();
    const path = join('projects', project.id);
    const client = await connect(api, project, 'project').whenSynced();
    client.map.set('first', 1);
    const log = join(dataDir, path, 'project.log');
    await waitFor(() => existsSync(log), 'a log');
    const watcher = await connect(api, project, 'project').whenSynced();
    client.map.set('second', 2);
    await waitFor(() => watcher.map.has('second'), 'the server has both');

    const moved = join(await tempDir(), 'moved');
    await rename(dataDir, moved);
    client.map.set('third', 3);
    await waitFor(() => watcher.map.has('third'), 'the server has the third');
    await Promise.all([client.close(), watcher.close()]);
    await server.close();

    expect(await read(join(moved, path))).toEqual({ first: 1, second: 2, third: 3 });
    // A folder that begins anew here would be taken for the projects at the next start.
    expect(existsSync(dataDir)).toBe(false);
  });

  it('keeps what only its log has, when another folder is in its place by then', async () => {
    const root = await tempDir();
    const dir = join(root, 'project');
    await mkdir(dir);
    const { doc, store } = await openDoc(dir);
    doc.getMap('test').set('before', 1);
    await store.flush();
    await cp(dir, join(root, 'copy'), { recursive: true });
    doc.getMap('test').set('after', 2);
    await store.flush();

    await rename(dir, join(root, 'moved'));
    await rename(join(root, 'copy'), dir);
    doc.getMap('test').set('last', 3);
    await store.close();

    // Here the next start looks, and there is everything the server knew.
    expect(await read(dir)).toEqual({ before: 1, after: 2, last: 3 });
    // There are the files as they were moved: the server has not emptied the log they came with.
    expect(await read(join(root, 'moved'))).toMatchObject({ before: 1, after: 2 });
    expect(warned.mock.calls.flat().join('\n')).toContain(
      `${join(dir, 'project.log')} is not the file it was`,
    );
    expect(logged).not.toHaveBeenCalled();
  });

  it('goes on in its place after that as if nothing had been', async () => {
    const root = await tempDir();
    const dir = join(root, 'project');
    await mkdir(dir);
    const { doc, store } = await openDoc(dir);
    doc.getMap('test').set('before', 1);
    await store.flush();
    await cp(dir, join(root, 'copy'), { recursive: true });
    await rename(dir, join(root, 'moved'));
    await rename(join(root, 'copy'), dir);

    // Enough for a snapshot while the document is open, which is when the log is looked at.
    doc.getMap('test').set('big', 'x'.repeat(1024 * 1024 + 1));
    await store.flush();
    doc.getMap('test').set('big', '');
    doc.getMap('test').set('last', 3);
    await store.flush();
    expect(await read(dir)).toEqual({ before: 1, big: '', last: 3 });

    await store.close();
    expect(await read(dir)).toEqual({ before: 1, big: '', last: 3 });
    expect((await stat(join(dir, 'project.log'))).size).toBe(0);
    expect((await readdir(dir)).sort()).toEqual(['project.log', 'project.snapshot']);
    expect(warned).toHaveBeenCalledTimes(1);
  });
});

describe('a data folder that is moved to another disk while the server runs', () => {
  it('leaves the document in memory until it is back', async () => {
    const onSaveFailed = vi.fn<(err: unknown) => void>();
    const { server, api, dataDir } = await start({ onSaveFailed, roomIdleMs: 20, autoSnapshotMs: 0 });
    const project = await api.createProject();
    const log = join(dataDir, 'projects', project.id, 'project.log');
    const writes = async (): Promise<boolean> => (await stat(log)).size > 0;
    const client = await connect(api, project, 'project').whenSynced();
    client.map.set('first', 1);
    await vi.waitFor(async () => expect(await writes()).toBe(true));
    const elsewhere = join(await tempDir(), 'elsewhere');
    await cp(dataDir, elsewhere, { recursive: true });
    await rm(dataDir, { recursive: true });

    // Written to the log that is open, this would be nowhere.
    client.map.set('second', 2);
    await waitFor(() => onSaveFailed.mock.calls.length > 0, 'the host to be told');
    expect(String(onSaveFailed.mock.calls[0][0])).toMatch(
      /The folder .* is not there any more\. Put it back\./,
    );
    await client.close();
    await new Promise((resolve) => setTimeout(resolve, 200));

    await cp(elsewhere, dataDir, { recursive: true });
    const reader = await connect(api, project, 'project').whenSynced();
    expect(reader.map.toJSON()).toEqual({ first: 1, second: 2 });
    await reader.close();
    await server.close();
    expect(server.unsavedCount()).toBe(0);
    expect(await read(join(dataDir, 'projects', project.id))).toEqual({ first: 1, second: 2 });
  });

  it('takes a change along that was in time for the log, and not for the copy of it', async () => {
    const onSaveFailed = vi.fn<(err: unknown) => void>();
    const { api, dataDir } = await start({ onSaveFailed, roomIdleMs: 20, autoSnapshotMs: 0 });
    const project = await api.createProject();
    const log = join(dataDir, 'projects', project.id, 'project.log');
    const client = await connect(api, project, 'project').whenSynced();
    const written = async (key: string): Promise<void> => {
      const { size } = await stat(log);
      client.map.set(key, true);
      await vi.waitFor(async () => expect((await stat(log)).size).toBeGreaterThan(size));
    };
    await written('first');
    const elsewhere = join(await tempDir(), 'elsewhere');
    await cp(dataDir, elsewhere, { recursive: true });
    await written('second');
    await rm(dataDir, { recursive: true });

    // Nobody changes anything any more. The document is about to go when its log is looked for.
    await client.close();
    await waitFor(() => onSaveFailed.mock.calls.length > 0, 'the host to be told');
    await new Promise((resolve) => setTimeout(resolve, 100));
    await cp(elsewhere, dataDir, { recursive: true });
    const reader = await connect(api, project, 'project').whenSynced();
    expect(reader.map.toJSON()).toEqual({ first: true, second: true });
  });

  it('is not said to be saved when it never comes back', async () => {
    const { server, api, dataDir } = await start({ autoSnapshotMs: 0 });
    const project = await api.createProject();
    const client = await connect(api, project, 'project').whenSynced();
    client.map.set('first', 1);
    const log = join(dataDir, 'projects', project.id, 'project.log');
    await vi.waitFor(async () => expect((await stat(log)).size).toBeGreaterThan(0));
    await rm(dataDir, { recursive: true });
    await server.close();
    expect(server.unsavedCount()).toBe(1);
    expect(String(logged.mock.calls.flat())).toContain('could not persist a document on shutdown');
    expect(existsSync(dataDir)).toBe(false);
  });
});

describe('a disk that does not know how many names a file has', () => {
  it('is not taken for one from which the log is gone', async () => {
    const dir = await tempDir();
    const handle = await open(join(dir, 'any'), 'w');
    const files = Object.getPrototypeOf(handle) as FileHandle;
    await handle.close();
    const real = files.stat as (this: FileHandle, opts?: StatOptions) => Promise<Stats | BigIntStats>;
    vi.spyOn(files, 'stat').mockImplementation(async function (this: FileHandle, opts?: StatOptions) {
      return Object.assign(await real.call(this, opts), { nlink: 0 });
    } as FileHandle['stat']);
    const { doc, store } = await openDoc(dir);
    store.onSnapshot = vi.fn();
    doc.getMap('test').set('first', 1);
    await store.flush();
    // It is in the log, and the document is not written whole for every change.
    expect(store.onSnapshot).not.toHaveBeenCalled();
    expect(await read(dir)).toEqual({ first: 1 });
    await store.close();
    expect(warned).not.toHaveBeenCalled();
  });
});

describe('a disk that is away for a moment', () => {
  it('is written to again once it is back, although the file that was open never works again', async () => {
    const dir = await tempDir();
    const { doc, store } = await openDoc(dir);
    doc.getMap('test').set('before', 1);
    await store.flush();
    const { log } = store as unknown as { log: FileHandle };
    const fail = (): Promise<never> =>
      Promise.reject(Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' }));
    for (const what of ['appendFile', 'truncate', 'stat', 'close'] as const) {
      vi.spyOn(log, what).mockImplementation(fail);
    }

    doc.getMap('test').set('meanwhile', 2);
    await expect(store.flush()).rejects.toThrow('EIO');
    expect(store.hasUnwritten).toBe(true);
    // While the folder is away as well, it is asked for and nothing more: this happens every second,
    // and the document may be a large one.
    store.onSnapshot = vi.fn();
    await rename(dir, `${dir}-away`);
    await expect(store.flush()).rejects.toThrow('is not there any more');
    expect(store.onSnapshot).not.toHaveBeenCalled();
    await rename(`${dir}-away`, dir);
    await store.flush();
    expect(store.onSnapshot).toHaveBeenCalledTimes(1);
    expect(store.hasUnwritten).toBe(false);
    expect(await read(dir)).toEqual({ before: 1, meanwhile: 2 });
    doc.getMap('test').set('after', 3);
    await store.flush();
    expect(await read(dir)).toEqual({ before: 1, meanwhile: 2, after: 3 });
    await store.close();
    expect(await read(dir)).toEqual({ before: 1, meanwhile: 2, after: 3 });
    expect((await stat(join(dir, 'project.log'))).size).toBe(0);
    vi.restoreAllMocks();
    await log.close();
  });
});
