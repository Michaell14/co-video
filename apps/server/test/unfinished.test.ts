/** What a server leaves behind that is killed in the middle of writing a file, and where it goes. */
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { VersionInfo } from '@tandem/core';
import { buildServer } from '../build.mjs';
import { Api, tempDir, useServers, waitFor } from './helpers';
import { hasGone, usePrograms } from './share/processes';

const { start, connect } = useServers();
const run = usePrograms();

let bundle: string;
let killer: string;
beforeAll(async () => {
  const dir = await tempDir();
  bundle = join(dir, 'server.js');
  await buildServer(bundle);
  // Kills the process at the moment it has written the file whose name ends as asked, and before
  // that file gets its own name.
  killer = join(dir, 'killer.mjs');
  await writeFile(
    killer,
    `import { readlinkSync } from 'node:fs';
     import { open } from 'node:fs/promises';
     const handle = await open(process.execPath);
     const files = Object.getPrototypeOf(handle);
     await handle.close();
     const real = files.datasync;
     files.datasync = async function () {
       await real.call(this);
       const path = readlinkSync('/proc/self/fd/' + this.fd);
       if (new RegExp(process.env.KILL_AT).test(path)) process.kill(process.pid, 'SIGKILL');
     };`,
  );
});

const killedAt = (at: string, dataDir: string) =>
  run(process.execPath, ['--import', killer, bundle], {
    env: { ...process.env, KILL_AT: at, DATA_DIR: dataDir, PORT: '0', HOST: '127.0.0.1' },
  });

/** Make a file look as if it had been written two hours ago. */
async function age(path: string): Promise<void> {
  const then = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await utimes(path, then, then);
}

// The names of open files are looked up in /proc.
describe.skipIf(process.platform !== 'linux')('a server that is killed while it writes', () => {
  it.each(['secret', 'identity', 'lock'])('leaves no second copy of %s for good', async (name) => {
    const dataDir = await tempDir();
    const server = killedAt(`/${name}\\.[0-9a-f]+\\.tmp$`, dataDir);
    await server.end();
    expect(await hasGone(server.pid)).toBe(true);
    const [left, ...others] = (await readdir(dataDir)).filter((file) => file.endsWith('.tmp'));
    expect(left).toMatch(new RegExp(`^${name}\\.`));
    expect(others).toEqual([]);

    // One this young may belong to a server that is starting at the same moment.
    const next = await start({ dataDir });
    await next.server.sweepUnusedMedia();
    expect(existsSync(join(dataDir, left))).toBe(true);
    await next.server.close();
    await age(join(dataDir, left));
    // Not everything in this folder need be ours.
    await writeFile(join(dataDir, 'letter.tmp'), 'Dear all');
    await age(join(dataDir, 'letter.tmp'));
    await start({ dataDir });
    await waitFor(() => !existsSync(join(dataDir, left)), 'the file to go');
    expect(existsSync(join(dataDir, 'letter.tmp'))).toBe(true);
  });

  it('leaves no half a version for good, and nothing of the project is touched', async () => {
    const dataDir = await tempDir();
    const server = killedAt('\\.bin\\.tmp$', dataDir);
    await server.says('listening');
    const { url } = JSON.parse(await readFile(join(dataDir, 'lock'), 'utf8')) as { url: string };
    const api = new Api(url);
    const project = await api.createProject();
    const path = `/api/projects/${project.id}/versions`;
    await expect(api.json(path, { name: 'Rough cut' }, project.token)).rejects.toThrow();
    const dir = join(dataDir, 'projects', project.id);
    const [left] = await readdir(join(dir, 'versions'));
    expect(left).toMatch(/\.bin\.tmp$/);
    await age(join(dir, 'versions', left));
    // Something that is no file is none of ours.
    await mkdir(join(dir, 'versions', 'folder.tmp'));
    await age(join(dir, 'versions', 'folder.tmp'));

    const next = await start({ dataDir });
    await waitFor(() => !existsSync(join(dir, 'versions', left)), 'the file to go');
    expect(existsSync(join(dir, 'versions', 'folder.tmp'))).toBe(true);
    await connect(next.api, project, 'project').whenSynced();
    expect((await next.api.json(path, { name: 'Rough cut' }, project.token)).status).toBe(200);
    const listed = (await (await next.api.fetch(path, { token: project.token })).json()) as VersionInfo[];
    expect(listed.map(({ name }) => name)).toEqual(['Rough cut']);
  });
});
