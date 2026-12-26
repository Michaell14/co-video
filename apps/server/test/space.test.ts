/** Room on the disk: what is kept free of media and named versions, and who hears that it is full. */
import { statfs } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import type { VersionInfo } from '@tandem/core';
import { DiskSpace, keptFree } from '../src/space';
import { useServers, waitFor } from './helpers';
import type { Api, Project } from './helpers';

const { start, connect } = useServers();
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
