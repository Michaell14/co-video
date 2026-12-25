import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../build.mjs';
import { DataDirInUseError, startLocked, whoAnswers } from '../src/lock';
import type { LockNote } from '../src/lock';
import { tempDir, useServers } from './helpers';
import { usePrograms } from './share/processes';

const { start: startServer } = useServers(); // also clears the temp directories away
const run = usePrograms();

let bundle: string;
beforeAll(async () => {
  bundle = join(await tempDir(), 'server.js');
  await buildServer(bundle);
});

const readNote = async (dataDir: string): Promise<LockNote> =>
  JSON.parse(await readFile(join(dataDir, 'lock'), 'utf8')) as LockNote;

/** The server as `pnpm start` runs it, on `dataDir`. */
const serve = (dataDir: string) =>
  run(process.execPath, [bundle], {
    env: { ...process.env, DATA_DIR: dataDir, PORT: '0', HOST: '127.0.0.1' },
  });

describe('a data directory', () => {
  it('is used by one server at a time, and is free again once that one has ended', async () => {
    const dataDir = await tempDir();
    const first = serve(dataDir);
    await first.says('listening');
    const note = await readNote(dataDir);
    expect(note).toMatchObject({ pid: first.pid, host: hostname() });
    expect((await fetch(`${note.url}/api/health`)).status).toBe(200);

    const second = serve(dataDir);
    expect(await second.end()).toBe(1);
    expect(second.output).toContain(
      `[tandem] could not start: another Tandem server (process ${first.pid}, port ${note.port}) is running on ${dataDir}`,
    );
    expect(await readNote(dataDir)).toEqual(note);
    expect((await fetch(`${note.url}/api/health`)).status).toBe(200);

    await expect(startLocked({ dataDir })).rejects.toBeInstanceOf(DataDirInUseError);

    const code = await first.end('SIGTERM');
    // Windows has no such signal: there it is killed, and leaves its note like the next one.
    if (process.platform !== 'win32') {
      expect(code).toBe(0);
      expect(existsSync(join(dataDir, 'lock'))).toBe(false);
    }
    const third = serve(dataDir);
    await third.says('listening');
    await third.end('SIGTERM');
  });

  it('goes to one of two servers that are started in the same moment', async () => {
    for (let i = 0; i < 4; i++) {
      const dataDir = await tempDir();
      const both = [serve(dataDir), serve(dataDir)];
      expect(await Promise.race(both.map((server) => server.end()))).toBe(1);
      const [winner, loser] = both[0].code === undefined ? both : [both[1], both[0]];
      await winner.says('listening');
      expect(loser.output).toContain(`another Tandem server (process ${winner.pid}, port `);
      expect(await readNote(dataDir)).toMatchObject({ pid: winner.pid });
      expect((await readdir(dataDir)).sort()).toEqual(['identity', 'lock', 'projects', 'secret']);
      await winner.end('SIGKILL');
    }
  });

  it('is not taken from a server that is there and does not answer', async () => {
    const dataDir = await tempDir();
    const silent = createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;
    const holder = { pid: process.ppid, port, host: hostname(), url: `http://127.0.0.1:${port}` };
    await writeFile(join(dataDir, 'lock'), JSON.stringify(holder));
    try {
      await expect(startLocked({ dataDir })).rejects.toMatchObject({
        holder,
        answer: 'silent',
        message: expect.stringContaining(' and does not answer; stop that one first') as string,
      });
      expect(await readdir(dataDir)).toEqual(['lock']);
    } finally {
      silent.closeAllConnections();
      silent.close();
    }
  });

  it('is not kept by a server that was killed', async () => {
    const dataDir = await tempDir();
    const killed = serve(dataDir);
    await killed.says('listening');
    await killed.end('SIGKILL');
    expect(await readNote(dataDir)).toMatchObject({ pid: killed.pid });

    const next = await startLocked({ dataDir, siteDist: null, editorDist: null });
    expect(await readNote(dataDir)).toMatchObject({ pid: process.pid, port: next.port });
    await next.close();
    expect(existsSync(join(dataDir, 'lock'))).toBe(false);
  });

  it('is not kept by a note that says nothing about a server that runs here', async () => {
    const dataDir = await tempDir();
    const { server } = await startServer();
    // A process that is alive for certain and is not this one.
    const alive = process.ppid;
    const stranger = createServer((_req, res) => res.end('{"ok":true}'));
    await new Promise<void>((resolve) => stranger.listen(0, '127.0.0.1', resolve));
    const { port: strangerPort } = stranger.address() as AddressInfo;
    const good = { pid: alive, port: server.port, host: hostname(), url: server.url };
    const nobodyThere = { ...good, port: 1, url: 'http://127.0.0.1:1' };
    const stale: unknown[] = [
      { ...good, host: 'another-computer' },
      nobodyThere,
      { ...good, port: strangerPort, url: `http://127.0.0.1:${strangerPort}` },
      { ...good, pid: 0 },
      { ...good, pid: 'x' },
      { ...good, url: 'file:///etc/passwd' },
      null,
      [],
    ];
    try {
      for (const note of [...stale.map((one) => JSON.stringify(one)), '', '{"pid":']) {
        await writeFile(join(dataDir, 'lock'), note);
        const next = await startLocked({ dataDir, siteDist: null, editorDist: null });
        expect(await readNote(dataDir), note).toMatchObject({ pid: process.pid, port: next.port });
        await next.close();
      }
      // The same note with everything right in it does keep it.
      await writeFile(join(dataDir, 'lock'), JSON.stringify(good));
      await expect(startLocked({ dataDir })).rejects.toMatchObject({ holder: good });
    } finally {
      stranger.close();
    }
  });

  it('is not taken from a note of long ago whose port and process number are in use again', async () => {
    const dataDir = await tempDir();
    const before = await startLocked({ dataDir, siteDist: null, editorDist: null });
    const { port } = before;
    await before.close();
    // The number belongs to another process by now, and at the port it is the new server itself
    // that will answer.
    const note = { pid: process.ppid, port, host: hostname(), url: `http://127.0.0.1:${port}` };
    await writeFile(join(dataDir, 'lock'), JSON.stringify(note));
    const next = await startLocked({ dataDir, port, siteDist: null, editorDist: null });
    expect(await readNote(dataDir)).toMatchObject({ pid: process.pid, port });
    await next.close();
  });
});

describe('who answers at an address', () => {
  it('is a Tandem, another program or nobody', async () => {
    const { server } = await startServer({ createKey: 'k'.repeat(40) });
    expect(await whoAnswers(server.url)).toMatchObject({ name: 'tandem', create: 'key' });

    const silent = createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;
    expect(await whoAnswers(`http://127.0.0.1:${port}`, 100)).toBe('silent');
    silent.closeAllConnections();
    await new Promise((resolve) => silent.close(resolve));
    expect(await whoAnswers(`http://127.0.0.1:${port}`)).toBeNull();
    // This computer may have no IPv6, which is as good as nobody.
    expect(await whoAnswers(`http://[::1]:${port}`)).toBeNull();
  });
});
