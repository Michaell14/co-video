/** Files of a project that a bad disk, a bad copy or somebody's editor has damaged. */
import { readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import * as Y from 'yjs';
import type { VersionInfo } from '@tandem/core';
import { useServers, waitFor } from './helpers';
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

describe('a damaged list of versions', () => {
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

describe('a damaged meta.json', () => {
  it.each([
    ['empty', ''],
    ['cut short', '{"createdAt":17'],
    ['nothing', 'null'],
    ['full of zeros', '\0'.repeat(60)],
  ])('keeps nobody from the project: one that is %s', async (_, text) => {
    const { api, dataDir } = await start();
    const project = await api.createProject('A film');
    const path = join(dataDir, 'projects', project.id, 'meta.json');
    await writeFile(path, text);
    const written = Math.round((await stat(path)).mtimeMs);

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
