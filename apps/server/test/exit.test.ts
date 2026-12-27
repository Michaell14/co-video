/** How `pnpm start` ends: the signals that end it, what it writes before that, and its exit code. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../build.mjs';
import { Api, sleep, tempDir, useServers, waitFor } from './helpers';
import type { Project } from './helpers';
import { usePrograms } from './share/processes';
import type { Program } from './share/processes';

const { connect } = useServers(); // also clears the temp directories away
const run = usePrograms();

let bundle: string;
beforeAll(async () => {
  bundle = join(await tempDir(), 'server.js');
  await buildServer(bundle);
});

/** The server as `pnpm start` runs it, with a project somebody has just changed. */
async function serve(before: readonly string[] = []) {
  const dataDir = await tempDir();
  const env = { ...process.env, DATA_DIR: dataDir, PORT: '0', HOST: '127.0.0.1', KEEP_FREE_BYTES: '0' };
  const [file, ...args] = [...before, process.execPath, bundle];
  const server: Program = run(file, args, { env });
  await server.says('listening');
  const { url } = JSON.parse(await readFile(join(dataDir, 'lock'), 'utf8')) as { url: string };
  return { server, dataDir, api: new Api(url) };
}

async function change(api: Api, project: Project, title: string): Promise<void> {
  const client = await connect(api, project, 'project').whenSynced();
  const watcher = await connect(api, project, 'project').whenSynced();
  client.map.set('title', title);
  await waitFor(() => watcher.map.get('title') === title, 'the server to have the change');
}

describe.skipIf(process.platform === 'win32')('the end of a server', () => {
  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    'comes after everything is written: %s',
    async (signal) => {
      const { server, dataDir, api } = await serve();
      const project = await api.createProject();
      await change(api, project, 'A film');
      server.signal(signal);
      // The shell the window belonged to says it as well. That is not somebody who will not wait.
      await sleep(20);
      expect(await server.end(signal)).toBe(0);

      const again = run(process.execPath, [bundle], {
        env: { ...process.env, DATA_DIR: dataDir, PORT: '0', HOST: '127.0.0.1' },
      });
      await again.says('listening');
      const { url } = JSON.parse(await readFile(join(dataDir, 'lock'), 'utf8')) as { url: string };
      const reader = await connect(new Api(url), project, 'project').whenSynced();
      expect(reader.map.get('title')).toBe('A film');
      expect(await again.end('SIGTERM')).toBe(0);
    },
  );

  it('is no good end when a document could not be written', async () => {
    // A file may have 100 blocks here, which is as good as a disk that is full.
    const { server, api } = await serve(['/bin/sh', '-c', 'ulimit -f 100; exec "$@"', 'sh']);
    const project = await api.createProject();
    await change(api, project, 'x'.repeat(200 * 1024));
    await server.says('could not persist');
    expect(await server.end('SIGTERM')).toBe(1);
    expect(server.output).toContain('[tandem] 1 document(s) could not be written');
  });
});
