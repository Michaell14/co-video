/** Room on the disk: what is kept free of media and named versions, and who hears that it is full. */
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, readdir, stat, statfs, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { VersionInfo } from '@tandem/core';
import { DiskSpace, keptFree } from '../src/space';
import { atomicWrite } from '../src/util';
import { buildServer } from '../build.mjs';
import { Api, tempDir, useServers, waitFor } from './helpers';
import type { Project } from './helpers';
import { usePrograms } from './share/processes';

const { start, connect } = useServers();
const run = usePrograms();
const GIB = 1024 ** 3;

const send = (api: Api, project: Project, token = project.token): Promise<Response> =>
  api.fetch(`/api/projects/${project.id}/media/asset_one`, {
    method: 'PUT',
    token,
    headers: { 'Upload-Offset': '0', 'Upload-Length': '4', 'Content-Type': 'video/mp4' },
    body: 'film',
  });

describe('room on the disk', () => {
  it('is kept free as far as it is wanted: two gigabytes, and less on a small disk', () => {
    expect(keptFree(2000 * GIB)).toBe(2 * GIB);
    expect(keptFree(10 * GIB)).toBe(0.5 * GIB);
  });

  it('is asked for before something is written', async () => {
    const { dataDir } = await start();
    const disk = await statfs(dataDir);
    const free = disk.bavail * disk.bsize;
    const onNoRoom = vi.fn();
    const space = new DiskSpace(dataDir, free / 2, onNoRoom);
    // Far enough on either side of the line for whatever else is written to this disk meanwhile.
    await space.assertRoomFor(free / 4);
    expect(onNoRoom).not.toHaveBeenCalled();
    await expect(space.assertRoomFor((free * 3) / 4)).rejects.toMatchObject({ status: 507 });
    expect(onNoRoom).toHaveBeenCalledTimes(1);
    // A disk that says nothing is tried.
    await new DiskSpace(`${dataDir}/not-there`, free, onNoRoom).assertRoomFor(free);
    expect(onNoRoom).toHaveBeenCalledTimes(1);
  });

  it('is refused to files and named versions when there is too little, and never to an edit', async () => {
    const onNoRoom = vi.fn();
    const first = await start();
    const project = await first.api.createProject();
    expect((await send(first.api, project)).status).toBe(204);
    await first.server.close();

    // More than any disk has: whatever is free here is too little.
    const options = { dataDir: first.dataDir, keepFreeBytes: Number.MAX_SAFE_INTEGER, onNoRoom };
    const { api } = await start({ ...options, autoSnapshotMs: 300 });
    const other = await api.createProject();
    const refused = await send(api, other);
    expect(refused.status).toBe(507);
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining('disk space') });
    expect(onNoRoom).toHaveBeenCalledTimes(1);

    const path = `/api/projects/${project.id}/versions`;
    expect((await api.json(path, { name: 'Rough cut' }, project.token)).status).toBe(507);
    expect(onNoRoom).toHaveBeenCalledTimes(2);

    // What is there already is no reason to refuse, and saying so again writes nothing.
    expect((await send(api, project)).status).not.toBe(507);
    // The documents, and the versions the server keeps of them by itself, may use the rest.
    const editor = await connect(api, project, 'project').whenSynced();
    editor.map.set('title', 'A film');
    const versions = async () =>
      (await (await api.fetch(path, { token: project.token })).json()) as VersionInfo[];
    let auto = 0;
    const looking = setInterval(() => void versions().then((all) => (auto = all.length)), 100);
    try {
      await waitFor(() => auto > 0, 'an automatic version');
    } finally {
      clearInterval(looking);
    }
    expect(onNoRoom).toHaveBeenCalledTimes(2);
  });
});

describe('a disk without any room left', () => {
  /** From now on no byte fits into a file any more while `isFull` says so. A name still does. */
  async function fill(dataDir: string, isFull: () => boolean = () => true): Promise<void> {
    const handle = await open(join(dataDir, 'secret'));
    const files = Object.getPrototypeOf(handle) as FileHandle;
    await handle.close();
    for (const write of ['appendFile', 'writeFile'] as const) {
      const real = files[write];
      vi.spyOn(files, write).mockImplementation(function (this: FileHandle, ...args) {
        if (!isFull()) return real.apply(this, args);
        return Promise.reject(
          Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }),
        );
      });
    }
  }
  afterEach(() => vi.restoreAllMocks());

  it('is what whoever wants to store something is told, whatever it is', async () => {
    const onNoRoom = vi.fn();
    const { api, dataDir } = await start({ onNoRoom, autoSnapshotMs: 0 });
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await fill(dataDir);
    const refused = await api.fetch('/api/projects', { method: 'POST' });
    expect(refused.status).toBe(507);
    expect(await refused.json()).toEqual({ error: 'the server is out of disk space' });
    expect(onNoRoom).toHaveBeenCalledTimes(1);
    expect(said).not.toHaveBeenCalled();
    // And nothing stays of the project that was not made.
    expect(await readdir(join(dataDir, 'projects'))).toEqual([]);
  });

  it('gets some from media that nothing needs, although what is found out about them cannot be noted', async () => {
    const { api, dataDir, server } = await start({ autoSnapshotMs: 0 });
    const project = await api.createProject();
    expect((await send(api, project)).status).toBe(204);
    // From before the index said what a version refers to: that is read from the version, and noted.
    const dir = join(dataDir, 'projects', project.id);
    await mkdir(join(dir, 'versions'));
    await writeFile(join(dir, 'versions', 'version_one.bin'), Y.encodeStateAsUpdate(new Y.Doc()));
    const index = JSON.stringify([{ id: 'version_one', name: 'Old', createdAt: 1, author: '', auto: false }]);
    await writeFile(join(dir, 'versions.json'), index);
    const hour = 60 * 60 * 1000;
    await fill(dataDir);
    expect(await server.sweepUnusedMedia(Date.now())).toBe(0);
    expect(await server.sweepUnusedMedia(Date.now() + 25 * hour)).toBe(1);
    expect(await readdir(join(dir, 'media'))).toEqual([]);
    expect(await readFile(join(dir, 'versions.json'), 'utf8')).toBe(index);
  });

  it('gets some when a project is deleted', async () => {
    const { api, dataDir, server } = await start({ autoSnapshotMs: 0 });
    const project = await api.createProject();
    const path = `/api/projects/${project.id}`;
    await fill(dataDir);
    expect((await api.fetch(path, { method: 'DELETE', token: project.token })).status).toBe(204);
    expect(existsSync(join(dataDir, 'projects', project.id))).toBe(false);
    expect((await api.fetch(path, { token: project.token })).status).toBe(410);
    vi.restoreAllMocks();

    // It stays deleted, though there was no room to write when it was.
    await server.close();
    expect(await readdir(join(dataDir, 'deleted'))).toEqual([project.id]);
    const again = await start({ dataDir });
    expect((await again.api.fetch(path, { token: project.token })).status).toBe(410);
  });

  it('gets some when a version is deleted', async () => {
    const { api, dataDir } = await start({ autoSnapshotMs: 0 });
    const project = await api.createProject();
    const path = `/api/projects/${project.id}/versions`;
    const made: VersionInfo[] = [];
    for (const name of ['Rough cut', 'Fine cut']) {
      made.push((await (await api.json(path, { name }, project.token)).json()) as VersionInfo);
    }
    const [rough, fine] = made;
    const versions = join(dataDir, 'projects', project.id, 'versions');
    // Full until the version itself has made room.
    await fill(dataDir, () => existsSync(join(versions, `${rough.id}.bin`)));
    const res = await api.fetch(`${path}/${rough.id}`, { method: 'DELETE', token: project.token });
    expect(res.status).toBe(204);
    const left = (await (await api.fetch(path, { token: project.token })).json()) as VersionInfo[];
    expect(left).toEqual([fine]);
    expect(await readdir(versions)).toEqual([`${fine.id}.bin`]);
  });

  it('is not used up by a file that did not fit', async () => {
    const dir = await tempDir();
    const path = join(dir, 'file');
    await atomicWrite(path, 'before');
    await atomicWrite(join(dir, 'secret'), 'x');
    await fill(dir);
    await expect(atomicWrite(path, 'after')).rejects.toMatchObject({ code: 'ENOSPC' });
    expect((await readdir(dir)).sort()).toEqual(['file', 'secret']);
    expect(await readFile(path, 'utf8')).toBe('before');
  });
});

describe.skipIf(process.platform === 'win32')('a disk that takes no file as large as that', () => {
  it('says so once, and keeps nothing of it', async () => {
    const dir = await tempDir();
    const bundle = join(dir, 'server.js');
    const dataDir = join(dir, 'data');
    await buildServer(bundle);
    // 100 blocks of 512 bytes, or of 1024 with some shells.
    const env = { ...process.env, DATA_DIR: dataDir, PORT: '0', HOST: '127.0.0.1' };
    const limited = ['-c', 'ulimit -f 100; exec "$@"', 'sh', process.execPath, bundle];
    const server = run('/bin/sh', limited, { env });
    await server.says('listening');
    const { url } = JSON.parse(await readFile(join(dataDir, 'lock'), 'utf8')) as { url: string };
    const api = new Api(url);
    const project = await api.createProject();
    const total = 200 * 1024;
    const put = (offset: number, size: number): Promise<Response> =>
      api.fetch(`/api/projects/${project.id}/media/asset_one`, {
        method: 'PUT',
        token: project.token,
        headers: { 'Upload-Offset': String(offset), 'Upload-Length': String(total) },
        body: Buffer.alloc(size, 1),
      });
    // As much as fits is taken, as nobody can tell yet.
    expect((await put(0, 40 * 1024)).status).toBe(204);
    const part = join(dataDir, 'projects', project.id, 'media', 'asset_one.part');
    expect((await stat(part)).size).toBe(40 * 1024);
    const refused = await put(40 * 1024, 160 * 1024);
    // A refusal the editor does not ask about again, unlike one for a disk that is full.
    expect(refused.status).toBe(413);
    expect(await refused.json()).toEqual({ error: 'the disk of this server takes no file of this size' });
    expect(existsSync(part)).toBe(false);
    expect(await server.end('SIGTERM')).toBe(0);
  });
});
