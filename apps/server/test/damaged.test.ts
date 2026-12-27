/** Files of a project that a bad disk, a bad copy or somebody's editor has damaged. */
import { mkdir, open, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import * as Y from 'yjs';
import type { VersionInfo } from '@tandem/core';
import { DocStore } from '../src/persistence';
import { withSum } from '../src/sum';
import { tempDir, useServers, waitFor } from './helpers';
import type { Api, Project } from './helpers';

const { start, connect } = useServers();
const HOUR = 60 * 60 * 1000;

let warned: MockInstance;
beforeEach(() => {
  warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

const damagedIn = async (dir: string): Promise<string[]> =>
  (await readdir(dir)).filter((name) => name.includes('damaged'));

/** A document of some size in which every value tells where it belongs. */
function someDocument(entries: number): Y.Doc {
  const doc = new Y.Doc();
  for (let i = 0; i < entries; i++) doc.getMap('test').set(`key ${i}`, `value of ${i}`);
  return doc;
}

describe('a damaged state of a document', () => {
  it('is never taken for a document that says something else', async () => {
    const dir = await tempDir();
    const doc = someDocument(20);
    const store = await DocStore.open(dir, 'project', doc);
    store.append(Y.encodeStateAsUpdate(doc));
    await store.close();
    const path = join(dir, 'project.snapshot');
    const good = await readFile(path);
    const load = async (): Promise<unknown> => {
      const loaded = new Y.Doc();
      await (await DocStore.open(dir, 'project', loaded)).abandon();
      return loaded.getMap('test').toJSON();
    };
    const expected = doc.getMap('test').toJSON();
    expect(await load()).toEqual(expected);

    // One bit of every byte. Yjs alone reads more than half of these without a complaint. The
    // bytes that only say that there is a checksum change nothing about the document.
    let refused = 0;
    for (let at = 0; at < good.byteLength; at++) {
      const damaged = Buffer.from(good);
      damaged[at] ^= 1 << (at % 8);
      await writeFile(path, damaged);
      try {
        expect(await load()).toEqual(expected);
      } catch (err) {
        expect(String(err)).toContain(`${path} is damaged`);
        refused++;
      }
      // It is left for somebody to look at.
      expect(await readFile(path)).toEqual(damaged);
    }
    expect(refused).toBe(good.byteLength - 4);
  });

  it.each([
    ['that is empty', (): Buffer => Buffer.alloc(0)],
    ['of zeros', (good: Buffer): Buffer => Buffer.alloc(good.byteLength)],
    ['that is half there', (good: Buffer): Buffer => good.subarray(0, good.byteLength / 2)],
  ])('is seen in a file %s, which has no checksum', async (_what, damage) => {
    const dir = await tempDir();
    const path = join(dir, 'project.snapshot');
    const left = damage(Buffer.from(Y.encodeStateAsUpdate(someDocument(20))));
    await writeFile(path, left);
    await expect(DocStore.open(dir, 'project', new Y.Doc())).rejects.toThrow(`${path} is damaged`);
    expect(await readFile(path)).toEqual(left);

    // A document with nothing in it is no damage.
    await writeFile(path, Y.encodeStateAsUpdate(new Y.Doc()));
    await (await DocStore.open(dir, 'project', new Y.Doc())).abandon();
  });

  it('is read by a server from before, and read from one', async () => {
    const dir = await tempDir();
    const path = join(dir, 'project.snapshot');
    const doc = someDocument(20);
    await writeFile(path, Y.encodeStateAsUpdate(doc));
    const loaded = new Y.Doc();
    const store = await DocStore.open(dir, 'project', loaded);
    expect(loaded.getMap('test').toJSON()).toEqual(doc.getMap('test').toJSON());
    store.append(Y.encodeStateAsUpdate(loaded));
    await store.close();

    // Now with a checksum. That server hands Yjs the whole file.
    expect((await stat(path)).size).toBe(Y.encodeStateAsUpdate(doc).byteLength + 8);
    const before = new Y.Doc();
    Y.applyUpdate(before, await readFile(path));
    expect(before.getMap('test').toJSON()).toEqual(doc.getMap('test').toJSON());
    expect(before.store.pendingStructs).toBeNull();
  });

  it('is not handed out as a version', async () => {
    const { api, dataDir } = await start({ autoSnapshotMs: 0 });
    const project = await api.createProject();
    const client = await connect(api, project, 'project').whenSynced();
    // More than is looked at in one go.
    const text = 'take '.repeat(150_000);
    client.doc.getText('script').insert(0, text);
    const watcher = await connect(api, project, 'project').whenSynced();
    await waitFor(() => watcher.doc.getText('script').length === text.length, 'the text');
    const made = await api.fetch(`/api/projects/${project.id}/versions`, {
      method: 'POST',
      token: project.token,
      body: '{"name":"Good"}',
    });
    const { id } = (await made.json()) as VersionInfo;
    const path = join(dataDir, 'projects', project.id, 'versions', `${id}.bin`);
    const fetchIt = () => api.fetch(`/api/projects/${project.id}/versions/${id}`, { token: project.token });

    const good = await readFile(path);
    const res = await fetchIt();
    // Exactly the state, as a server from before sends it.
    expect(res.headers.get('content-length')).toBe(String(good.byteLength - 8));
    expect(Buffer.from(await res.arrayBuffer())).toEqual(good.subarray(0, -8));
    // One that an earlier server stored has no checksum, and is sent as it is.
    await writeFile(path, good.subarray(0, -8));
    expect(Buffer.from(await (await fetchIt()).arrayBuffer())).toEqual(good.subarray(0, -8));

    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const at of [10, 300 * 1024, good.byteLength - 1]) {
      const damaged = Buffer.from(good);
      damaged[at] ^= 1;
      await writeFile(path, damaged);
      const refused = await fetchIt();
      expect(refused.status).toBe(500);
      expect(await refused.json()).toEqual({ error: 'this version is damaged and cannot be restored' });
      expect(said).toHaveBeenLastCalledWith(expect.stringContaining(`${path} is damaged`));
    }
    for (const left of ['', Buffer.alloc(good.byteLength)]) {
      await writeFile(path, left);
      expect((await fetchIt()).status).toBe(500);
    }
  });

  it('keeps the media of the project, as what a version refers to is not known then', async () => {
    const { api, server, dataDir } = await start({ autoSnapshotMs: 0 });
    const project = await api.createProject();
    const headers = { 'Upload-Offset': '0', 'Upload-Length': '4' };
    const media = `/api/projects/${project.id}/media/asset_one`;
    await api.fetch(media, { method: 'PUT', token: project.token, headers, body: 'film' });
    // From before the index said what a version refers to, and one letter of the id is wrong.
    const doc = new Y.Doc();
    doc.getMap('assets').set('asset_one', 1);
    const damaged = withSum(Y.encodeStateAsUpdate(doc));
    damaged[damaged.indexOf('asset_one')] ^= 1;
    const dir = join(dataDir, 'projects', project.id);
    await mkdir(join(dir, 'versions'));
    await writeFile(join(dir, 'versions', 'version_one.bin'), damaged);
    const entry = { id: 'version_one', name: 'Old', createdAt: 1, author: '', auto: false };
    await writeFile(join(dir, 'versions.json'), JSON.stringify([entry]));
    expect(await server.sweepUnusedMedia(Date.now())).toBe(0);
    expect(await server.sweepUnusedMedia(Date.now() + 100 * HOUR)).toBe(0);
    expect((await api.fetch(media, { token: project.token })).status).toBe(200);
  });
});

describe('a document in which a change waits for one that was lost', () => {
  it('keeps the media of the project, as the change may be the one that adds a file', async () => {
    const { api, server, dataDir } = await start({ autoSnapshotMs: 0 });
    const project = await api.createProject();
    const headers = { 'Upload-Offset': '0', 'Upload-Length': '4' };
    const media = `/api/projects/${project.id}/media/asset_one`;
    await api.fetch(media, { method: 'PUT', token: project.token, headers, body: 'film' });
    // What a damaged log leaves of three changes by the same person.
    const theirs = new Y.Doc();
    const changes: Uint8Array[] = [];
    theirs.on('update', (update: Uint8Array) => changes.push(update));
    for (const name of ['first', 'second']) theirs.getMap('test').set(name, true);
    theirs.getMap('assets').set('asset_one', new Y.Map());
    const left = new Y.Doc();
    const store = await DocStore.open(join(dataDir, 'projects', project.id), 'project', left);
    for (const change of [changes[0], changes[2]]) {
      store.append(change);
      Y.applyUpdate(left, change);
    }
    await store.close();

    expect(await server.sweepUnusedMedia(Date.now())).toBe(0);
    expect(await server.sweepUnusedMedia(Date.now() + 100 * HOUR)).toBe(0);
    // The person comes back with everything.
    const client = await connect(api, project, 'project').whenSynced();
    expect([...client.doc.getMap('assets').keys()]).toEqual([]);
    Y.applyUpdate(client.doc, Y.encodeStateAsUpdate(theirs));
    const reader = await connect(api, project, 'project').whenSynced();
    await waitFor(() => reader.doc.getMap('assets').has('asset_one'), 'the asset');
    expect(await (await api.fetch(media, { token: project.token })).text()).toBe('film');

    // Now nothing waits any more, and the file goes once it is taken out.
    client.doc.getMap('assets').delete('asset_one');
    await waitFor(() => !reader.doc.getMap('assets').has('asset_one'), 'the asset to be out');
    expect(await server.sweepUnusedMedia(Date.now())).toBe(0);
    expect(await server.sweepUnusedMedia(Date.now() + 100 * HOUR)).toBe(1);
  });
});

const list = async (api: Api, project: Project): Promise<VersionInfo[]> => {
  const res = await api.fetch(`/api/projects/${project.id}/versions`, { token: project.token });
  expect(res.status).toBe(200);
  return (await res.json()) as VersionInfo[];
};
const save = async (api: Api, project: Project, name: string): Promise<VersionInfo> => {
  const res = await api.fetch(`/api/projects/${project.id}/versions`, {
    method: 'POST',
    token: project.token,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as VersionInfo;
};

/** A project with two versions, the first of which is all that refers to a media file. */
async function withVersions() {
  const { api, server, dataDir } = await start({ autoSnapshotMs: 0 });
  const project = await api.createProject();
  const dir = join(dataDir, 'projects', project.id);
  const client = await connect(api, project, 'project').whenSynced();
  const headers = { 'Upload-Offset': '0', 'Upload-Length': '4' };
  const media = `/api/projects/${project.id}/media/asset_one`;
  await api.fetch(media, { method: 'PUT', token: project.token, headers, body: 'film' });
  const watcher = await connect(api, project, 'project').whenSynced();
  client.doc.getMap('assets').set('asset_one', new Y.Map());
  await waitFor(() => watcher.doc.getMap('assets').has('asset_one'), 'the asset');
  const first = await save(api, project, 'First');
  client.doc.getMap('assets').delete('asset_one');
  await waitFor(() => !watcher.doc.getMap('assets').has('asset_one'), 'the asset to be out');
  const second = await save(api, project, 'Second');
  // Made two days ago, as the files have it.
  const then = new Date(Date.now() - 48 * HOUR);
  await utimes(join(dir, 'versions', `${first.id}.bin`), then, then);
  return { api, server, project, dir, path: join(dir, 'versions.json'), media, first, second, then };
}

describe('a damaged list of versions', () => {
  it.each([
    ['empty', () => ''],
    ['cut short', (text: string) => text.slice(0, text.length / 2)],
    ['full of zeros', (text: string) => '\0'.repeat(text.length)],
    ['of another kind', () => '{}'],
  ])('is made anew from the versions themselves: one that is %s', async (_, damage) => {
    const { api, server, project, dir, path, media, first, second, then } = await withVersions();
    const damaged = damage(await readFile(path, 'utf8'));
    await writeFile(path, damaged);

    const found = { name: 'Recovered version', author: '', auto: false };
    // Asked for twice at once, as two people do who open the list.
    const [listed, again] = await Promise.all([list(api, project), list(api, project)]);
    expect(listed).toEqual([
      { ...found, id: second.id, createdAt: expect.any(Number) as number },
      { ...found, id: first.id, createdAt: then.getTime() },
    ]);
    expect(again).toEqual(listed);
    expect(Math.abs(listed[0].createdAt - second.createdAt)).toBeLessThan(HOUR);
    const [kept, ...more] = await damagedIn(dir);
    expect(more).toEqual([]);
    expect(await readFile(join(dir, kept), 'utf8')).toBe(damaged);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0][0]).toContain(`${path} is damaged`);
    expect(warned.mock.calls[0][0]).toContain(join(dir, kept));

    // They can be restored and deleted, new ones are added, and what they refer to is kept.
    const bin = await api.fetch(`/api/projects/${project.id}/versions/${first.id}`, { token: project.token });
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(await bin.arrayBuffer()));
    expect(doc.getMap('assets').has('asset_one')).toBe(true);
    await save(api, project, 'Third');
    expect((await list(api, project)).map(({ name }) => name)).toEqual([
      'Third',
      'Recovered version',
      'Recovered version',
    ]);
    expect(await server.sweepUnusedMedia(Date.now())).toBe(0);
    expect(await server.sweepUnusedMedia(Date.now() + 100 * HOUR)).toBe(0);
    expect((await api.fetch(media, { token: project.token })).status).toBe(200);
    expect(warned).toHaveBeenCalledTimes(1);
  });

  it('keeps what can still be read of it, and is mended by a sweep before that judges by it', async () => {
    const { api, server, project, path, media, first, second } = await withVersions();
    const [one, two] = JSON.parse(await readFile(path, 'utf8')) as object[];
    await writeFile(path, JSON.stringify([{ ...one, name: 7 }, two]));
    expect(await server.sweepUnusedMedia(Date.now())).toBe(0);
    expect(await server.sweepUnusedMedia(Date.now() + 100 * HOUR)).toBe(0);
    expect((await api.fetch(media, { token: project.token })).status).toBe(200);
    expect(await list(api, project)).toEqual([
      second,
      expect.objectContaining({ id: first.id, name: 'Recovered version' }),
    ]);
  });
});

describe('a list of versions that is missing', () => {
  it('is made anew from the versions as well, before a sweep judges by it', async () => {
    const { api, server, project, dir, path, media, first, second } = await withVersions();
    await rm(path);
    expect(await server.sweepUnusedMedia(Date.now())).toBe(0);
    expect(await server.sweepUnusedMedia(Date.now() + 100 * HOUR)).toBe(0);
    expect((await api.fetch(media, { token: project.token })).status).toBe(200);
    expect((await list(api, project)).map(({ id }) => id)).toEqual([second.id, first.id]);
    expect(await damagedIn(dir)).toEqual([]);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0][0]).toContain(`${path} is missing`);
  });

  it('is nothing to speak of in a project without versions', async () => {
    const { api, dataDir } = await start({ autoSnapshotMs: 0 });
    const project = await api.createProject();
    expect(await list(api, project)).toEqual([]);
    await mkdir(join(dataDir, 'projects', project.id, 'versions'));
    expect(await list(api, project)).toEqual([]);
    expect(warned).not.toHaveBeenCalled();
  });
});

describe('a list of versions that cannot be written', () => {
  it('leaves no version behind that nobody can see', async () => {
    const { api, project, dir, path, first, second } = await withVersions();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await mkdir(`${path}.tmp`);
    const refused = await api.fetch(`/api/projects/${project.id}/versions`, {
      method: 'POST',
      token: project.token,
      body: '{"name":"Third"}',
    });
    expect(refused.status).toBe(500);
    expect((await readdir(join(dir, 'versions'))).sort()).toEqual(
      [`${first.id}.bin`, `${second.id}.bin`].sort(),
    );
  });

  it('names a new version once when it has to be made anew for it', async () => {
    const { api, project, path, first, second } = await withVersions();
    await writeFile(path, '');
    const third = await save(api, project, 'Third');
    expect((await list(api, project)).map(({ id, name }) => [id, name])).toEqual([
      [third.id, 'Third'],
      [second.id, 'Recovered version'],
      [first.id, 'Recovered version'],
    ]);
  });

  it('is told from memory while the disk has no room to mend it', async () => {
    const { api, project, dir, path, first, second } = await withVersions();
    await writeFile(path, '');
    const handle = await open(path);
    const files = Object.getPrototypeOf(handle) as FileHandle;
    await handle.close();
    const noRoom = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    vi.spyOn(files, 'writeFile').mockRejectedValue(noRoom);
    for (let i = 0; i < 2; i++) {
      expect((await list(api, project)).map(({ id }) => id)).toEqual([second.id, first.id]);
    }
    expect(await damagedIn(dir)).toEqual([]);
    expect(await readFile(path, 'utf8')).toBe('');
  });
});

describe('a damaged meta.json', () => {
  it.each([
    ['empty', ''],
    ['cut short', '{"createdAt":17'],
    ['nothing', 'null'],
    ['full of zeros', '\0'.repeat(60)],
    ['not there', null],
  ])('keeps nobody from the project: one that is %s', async (_, text) => {
    const { api, dataDir } = await start();
    const project = await api.createProject('A film');
    const dir = join(dataDir, 'projects', project.id);
    const path = join(dir, 'meta.json');
    await (text === null ? rm(path) : writeFile(path, text));
    const written = Math.round(text === null ? (await stat(dir)).birthtimeMs : (await stat(path)).mtimeMs);

    const info = await api.fetch(`/api/projects/${project.id}`, { token: project.token });
    expect(info.status).toBe(200);
    expect(await info.json()).toMatchObject({ name: '', createdAt: written, updatedAt: written });
    const client = await connect(api, project, 'project').whenSynced();
    client.map.set('title', 'A film');
    // The next change writes the file anew, with the same time of its beginning.
    let meta: unknown;
    await vi.waitFor(
      async () => {
        meta = JSON.parse(await readFile(path, 'utf8'));
        expect(meta).toMatchObject({ createdAt: written, name: '' });
      },
      { timeout: 15_000, interval: 50 },
    );
  });
});
