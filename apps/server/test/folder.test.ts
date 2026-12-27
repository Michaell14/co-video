/**
 * The data folder while a server is running: moved to another place, or replaced by a copy. An
 * open file goes along when its folder is moved, and a path leads to whatever is there now.
 */
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import * as Y from 'yjs';
import { DocStore } from '../src/persistence';
import { tempDir, useServers, waitFor } from './helpers';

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
