import { spawnSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync } from 'node:fs';
import { open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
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

/** Send a request that never ends. It is given two seconds when the server ends, whose port is closed by then. */
async function keepBusy(url: string): Promise<void> {
  const pending = request(`${url}/api/projects`, { method: 'POST', headers: { 'Content-Length': '9' } });
  pending.on('error', () => undefined).flushHeaders();
  await new Promise((resolve) => setTimeout(resolve, 200));
}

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
      expect((await readdir(dataDir)).sort()).toEqual(['deleted', 'identity', 'lock', 'projects', 'secret']);
      await winner.end('SIGKILL');
    }
  });

  it('is not free before a server that is ending has written everything', async () => {
    const dataDir = await tempDir();
    const first = serve(dataDir);
    await first.says('listening');
    const { url, port } = await readNote(dataDir);
    await keepBusy(url);
    const ended = first.end('SIGTERM');
    if (process.platform === 'win32') return void (await ended);
    while ((await whoAnswers(`http://127.0.0.1:${port}`, 100)) !== null);
    expect(first.code).toBeUndefined();
    expect(await readNote(dataDir)).toMatchObject({ pid: first.pid, ending: expect.any(Number) as number });

    const second = serve(dataDir);
    await second.says('listening');
    expect(first.code).toBe(0);
    expect(await readNote(dataDir)).toMatchObject({ pid: second.pid });
    expect(await ended).toBe(0);
    await second.end('SIGTERM');
    expect(existsSync(join(dataDir, 'lock'))).toBe(false);
  });

  it('is not waited for long, as a server can be killed while it is ending', async () => {
    const dataDir = await tempDir();
    // Its number is that of another program by now.
    const killed = { pid: process.ppid, port: 1, host: hostname(), url: 'http://127.0.0.1:1' };
    const ago = async (ms: number): Promise<number> => {
      await writeFile(join(dataDir, 'lock'), JSON.stringify({ ...killed, ending: Date.now() - ms }));
      const began = performance.now();
      await (await startLocked({ dataDir, siteDist: null, editorDist: null })).close();
      return performance.now() - began;
    };
    expect(await ago(29_000)).toBeGreaterThan(900);
    // Longer ago than any server takes, or in the time to come, as the clock was put back since:
    // waiting for these would take longer than a test may.
    await ago(60_000);
    await ago(-600_000);
  });

  it('is not free before that either when the computer has got another name since', async () => {
    const dataDir = await tempDir();
    const note = { pid: process.ppid, port: 1, host: 'name-in-the-other-network', url: 'http://127.0.0.1:1' };
    const path = join(dataDir, 'lock');
    await writeFile(path, JSON.stringify({ ...note, ending: Date.now() }));
    let gone = false;
    const second = startLocked({ dataDir, siteDist: null, editorDist: null }).then((server) => {
      expect(gone).toBe(true);
      return server;
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    gone = true;
    await rm(path);
    await (await second).close();
  });

  it('is said to be ending for as long as that takes', async () => {
    const dataDir = await tempDir();
    const server = await startLocked({ dataDir, siteDist: null, editorDist: null });
    await keepBusy(server.url);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const closed = server.close();
      await vi.waitFor(async () => expect((await readNote(dataDir)).ending).toBeDefined());
      const { ending } = await readNote(dataDir);
      // The interval begins a moment after the note is there.
      await vi.waitFor(async () => {
        vi.advanceTimersByTime(10_000);
        expect((await readNote(dataDir)).ending).toBeGreaterThan(ending as number);
      });
      await closed;
      expect(existsSync(join(dataDir, 'lock'))).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is said to be ending on a disk without any room, too', async () => {
    const dataDir = await tempDir();
    const server = await startLocked({ dataDir, siteDist: null, editorDist: null });
    await keepBusy(server.url);
    const note = await readNote(dataDir);
    const handle = await open(join(dataDir, 'lock'));
    const files = Object.getPrototypeOf(handle) as FileHandle;
    await handle.close();
    vi.spyOn(files, 'writeFile').mockRejectedValue(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }));
    try {
      const closed = server.close();
      await vi.waitFor(
        async () =>
          expect(await readNote(dataDir)).toEqual({ ...note, ending: expect.any(Number) as number }),
        { interval: 1 },
      );
      await closed;
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('is kept by its server when the computer has got another name since', async () => {
    const dataDir = await tempDir();
    const first = serve(dataDir);
    await first.says('listening');
    // The name is what the note says and not what the computer is called: a test cannot change that.
    const note = { ...(await readNote(dataDir)), host: 'name-in-the-other-network' };
    await writeFile(join(dataDir, 'lock'), JSON.stringify(note));
    await expect(startLocked({ dataDir })).rejects.toMatchObject({ holder: note });
    const second = serve(dataDir);
    expect(await second.end()).toBe(1);
    expect(second.output).toContain(`another Tandem server (process ${first.pid}, port ${note.port})`);

    // That server gone, the note keeps nobody, and neither does another Tandem at its port.
    await first.end('SIGKILL');
    const { server } = await startServer();
    for (const port of [note.port, server.port]) {
      await writeFile(join(dataDir, 'lock'), JSON.stringify({ ...note, port }));
      const next = await startLocked({ dataDir, siteDist: null, editorDist: null });
      expect(await readNote(dataDir)).toMatchObject({ pid: process.pid, host: hostname() });
      await next.close();
    }
  });

  it('is not taken from a server that is there and does not answer', async () => {
    const dataDir = await tempDir();
    const silent = createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;
    const holder = { pid: process.ppid, port, host: hostname(), url: `http://127.0.0.1:${port}` };
    const renamed = { ...holder, host: 'name-in-the-other-network' };
    try {
      for (const note of [holder, renamed]) {
        await writeFile(join(dataDir, 'lock'), JSON.stringify(note));
        await expect(startLocked({ dataDir })).rejects.toMatchObject({
          holder: note,
          answer: 'silent',
          message: expect.stringContaining(' and does not answer; stop that one first') as string,
        });
        expect(await readdir(dataDir)).toEqual(['lock']);
      }
      // A process that is not there has not fallen asleep, whoever has its port by now.
      const { pid } = spawnSync(process.execPath, ['--version']);
      await writeFile(join(dataDir, 'lock'), JSON.stringify({ ...renamed, pid }));
      await (await startLocked({ dataDir, siteDist: null, editorDist: null })).close();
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
