/**
 * Files that will not go when their project is deleted, because another program has one of them
 * open (Windows) or it belongs to another user. Root may remove anything, so that is played here.
 */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempDir, useServers, waitFor } from './helpers';

const stuck = vi.hoisted(() => ({ project: '' }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const rm: typeof real.rm = async (path, options) => {
    if (stuck.project && String(path).endsWith(stuck.project)) {
      throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${String(path)}'`), {
        code: 'EBUSY',
      });
    }
    return real.rm(path, options);
  };
  return { ...real, rm };
});

const { start } = useServers();
const HOUR = 60 * 60 * 1000;

afterEach(() => {
  stuck.project = '';
  vi.restoreAllMocks();
});

describe('a deleted project whose files will not go', () => {
  it('is deleted all the same, and its files go once they can', async () => {
    const every = vi.spyOn(globalThis, 'setInterval');
    const { api, dataDir } = await start({ unusedMediaExpiryHours: 0, uploadExpiryDays: 0 });
    const hourly = every.mock.calls.filter(([, ms]) => ms === HOUR).map(([run]) => run);
    expect(hourly).toHaveLength(1);
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { id, token } = await api.createProject();
    const dir = join(dataDir, 'projects', id);

    stuck.project = id;
    const remove = () => api.fetch(`/api/projects/${id}`, { method: 'DELETE', token });
    expect((await remove()).status).toBe(204);
    expect(said).toHaveBeenCalledTimes(1);
    expect(String(said.mock.calls[0][0])).toContain(`could not remove all files of project ${id}`);
    expect(existsSync(dir)).toBe(true);
    // For everybody it is gone, and asking again changes nothing about it.
    expect((await api.fetch(`/api/projects/${id}`, { token })).status).toBe(410);
    expect((await remove()).status).toBe(204);

    stuck.project = '';
    hourly[0]();
    await waitFor(() => !existsSync(dir), 'the files to go');
  });

  it('does not keep the server from starting with the others', async () => {
    const dataDir = await tempDir();
    const first = await start({ dataDir });
    const other = await first.api.createProject();
    await first.server.close();
    const id = 'project_that_is_deleted';
    await mkdir(join(dataDir, 'deleted'));
    await writeFile(join(dataDir, 'deleted', id), '{}');
    await mkdir(join(dataDir, 'projects', id));

    stuck.project = id;
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const second = await start({ dataDir });
    expect((await second.api.fetch(`/api/projects/${other.id}`, { token: other.token })).status).toBe(200);
    expect(said).toHaveBeenCalledTimes(1);
    await second.server.close();

    stuck.project = '';
    await start({ dataDir });
    expect(existsSync(join(dataDir, 'projects', id))).toBe(false);
  });
});
