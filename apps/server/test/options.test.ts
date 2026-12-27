import { existsSync } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import { connect as netConnect, createServer as createSocketServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { optionsFromEnvironment } from '../src/environment';
import { createTandemServer } from '../src/server';
import { Api, rawGet, tempDir, useServers, waitFor } from './helpers';

const { start, connect } = useServers();
const KEY = 'k'.repeat(20) + 'A_-9'.repeat(6);

const create = (api: Api, headers: Record<string, string> = {}, path = '/api/projects') =>
  api.fetch(path, { method: 'POST', headers });

describe('the create key', () => {
  it('is what a new project has to come with', async () => {
    const { api } = await start({ createKey: KEY, publicUrl: 'https://tandem.example.com' });
    expect(await (await api.fetch('/api/health')).json()).toMatchObject({
      create: 'key',
      publicUrl: 'https://tandem.example.com',
    });

    const without = await create(api);
    expect(without.status).toBe(401);
    expect(without.headers.get('www-authenticate')).toBe('Bearer');
    // An address ends up in logs and in the browser's history, so the key does not count there.
    expect((await create(api, {}, `/api/projects?t=${KEY}`)).status).toBe(401);
    for (const wrong of [`${KEY}x`, KEY.slice(1), KEY.toLowerCase(), 'x']) {
      expect((await create(api, { Authorization: `Bearer ${wrong}` })).status, wrong).toBe(403);
    }

    const made = await create(api, { Authorization: `Bearer ${KEY}` });
    expect(made.status).toBe(200);
    const project = (await made.json()) as { id: string; token: string };
    expect((await api.fetch(`/api/projects/${project.id}`, { token: project.token })).status).toBe(200);
    // It opens nothing else.
    expect((await api.fetch(`/api/projects/${project.id}`, { token: KEY })).status).toBe(401);
  });

  it('is asked for before a request counts, so strangers use up nothing', async () => {
    const { api } = await start({ createKey: KEY, createsPerHour: 1 });
    for (let i = 0; i < 5; i++) expect((await create(api)).status).toBe(401);
    expect((await create(api, { Authorization: `Bearer ${KEY}` })).status).toBe(200);
    expect((await create(api, { Authorization: `Bearer ${KEY}` })).status).toBe(429);
  });

  it('opens nothing on a server where nobody may make projects', async () => {
    const { api } = await start({ createKey: KEY, openCreate: false });
    expect(await (await api.fetch('/api/health')).json()).toMatchObject({ create: 'closed' });
    expect((await create(api, { Authorization: `Bearer ${KEY}` })).status).toBe(403);
  });

  it('has to be long, or the server does not start', async () => {
    const dataDir = await tempDir();
    for (const createKey of ['', 'short', 'a'.repeat(31), 'a'.repeat(201), `${'a'.repeat(40)} b`]) {
      const failure = createTandemServer({ dataDir, createKey }).then(
        () => 'started',
        (err: Error) => err.message,
      );
      expect(await failure).toMatch(/32 to 200 characters.*randomBytes\(32\)/s);
      if (createKey) expect(await failure).not.toContain(createKey);
    }
  });
});

describe('the public address', () => {
  it('has to be one that others can use', async () => {
    const dataDir = await tempDir();
    for (const publicUrl of ['http://example.com', 'https://example.com/app/', 'example.com', '']) {
      await expect(createTandemServer({ dataDir, publicUrl })).rejects.toThrow(/PUBLIC_URL/);
    }
  });
});

describe('CORS', () => {
  it('has no headers at all when the editor is of the same origin', async () => {
    const { api } = await start({ corsOrigin: null });
    for (const res of [
      await api.fetch('/api/health', { headers: { Origin: 'https://evil.example' } }),
      await api.fetch('/api/projects', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }),
      await api.fetch('/api/nope'),
    ]) {
      const names = [...res.headers.keys()].filter((name) => /^(access-control|cross-origin)/.test(name));
      expect(names).toEqual([]);
    }
  });
});

describe('an editor that is hosted elsewhere', () => {
  const EDITOR = 'https://someone.example/co-video/app/';

  it('is where a server without one of its own sends people', async () => {
    const { server } = await start({ editorDist: null, siteDist: null, editorUrl: `${EDITOR}#/old` });
    const to = async (path: string) => {
      const { status, headers } = await rawGet(server.url, path);
      return { status, location: headers.location, cache: headers['cache-control'] };
    };
    const redirect = { status: 302, cache: 'no-store' };
    // The bare address is no link to a project, and the editor says so there.
    expect(await to('/')).toEqual({ ...redirect, location: `${EDITOR}#/shared` });
    for (const path of ['/app', '/app/', '/app/p/abc', '/app/index.html']) {
      expect(await to(path)).toEqual({ ...redirect, location: EDITOR });
    }
    for (const path of ['/apple', '/robots.txt', '//evil.example/', '/api/nope']) {
      expect(await to(path), path).toMatchObject({ status: 404 });
    }
    expect((await new Api(server.url).fetch('/', { method: 'POST' })).status).toBe(405);
  });

  it('is not used while the server has an editor, and leaves a site where it is', async () => {
    const dist = await tempDir();
    await writeFile(join(dist, 'index.html'), 'own editor');
    const own = await start({ editorDist: dist, siteDist: null, editorUrl: EDITOR });
    expect(await rawGet(own.server.url, '/app/')).toMatchObject({ status: 200, body: 'own editor' });
    expect((await rawGet(own.server.url, '/')).status).toBe(404);

    const site = await start({ editorDist: null, siteDist: dist, editorUrl: EDITOR });
    expect(await rawGet(site.server.url, '/')).toMatchObject({ status: 200, body: 'own editor' });
    expect((await rawGet(site.server.url, '/app/')).headers.location).toBe(EDITOR);
  });

  it('has to be an address', async () => {
    const dataDir = await tempDir();
    for (const editorUrl of ['javascript:alert(1)', 'someone.example/app/', '']) {
      await expect(createTandemServer({ dataDir, editorUrl })).rejects.toThrow(/EDITOR_URL/);
    }
  });
});

describe('several addresses to listen on', () => {
  // Every address in 127.0.0.0/8 is this computer on Linux. Elsewhere only the first of them is.
  const second = process.platform === 'linux' ? '127.0.0.2' : '::1';
  const urlOf = (host: string, port: number) => `http://${host.includes(':') ? `[${host}]` : host}:${port}`;

  it('serves requests and sockets on each, and closes them all', async () => {
    const dataDir = await tempDir();
    const server = await createTandemServer({ dataDir, hosts: ['127.0.0.1', second], siteDist: null });
    const base = urlOf(second, server.port);
    const other = new Api(base);
    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
    const project = await other.createProject();
    const here = await connect(new Api(server.url), project, 'project').whenSynced();
    const there = await connect(other, project, 'project').whenSynced();
    here.map.set('from', 'the first address');
    await expect.poll(() => there.map.get('from')).toBe('the first address');

    // A connection that says nothing must not keep the server from closing.
    const silent = netConnect(server.port, second);
    const ended = new Promise((resolve) => silent.once('close', resolve));
    silent.on('error', () => undefined);
    await new Promise((resolve) => silent.once('connect', resolve));

    await server.close();
    await ended;
    expect(there.closed).toBe(true);
    await expect(fetch(`${base}/api/health`)).rejects.toThrow();
  });

  it('does not start when one of them is taken', async () => {
    const stranger = createSocketServer();
    await new Promise<void>((resolve) => stranger.listen(0, second, resolve));
    const { port } = stranger.address() as AddressInfo;
    try {
      const starting = createTandemServer({
        dataDir: await tempDir(),
        port,
        hosts: ['127.0.0.1', second],
      });
      await expect(starting).rejects.toMatchObject({ code: 'EADDRINUSE' });
      // Nothing is left listening on the address that was free.
      await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow();
    } finally {
      stranger.close();
    }
  });

  it('starts on a computer without IPv6, but not on an address that is not there', async () => {
    const hasIpv6 = Object.values(networkInterfaces()).some((all) =>
      all?.some((one) => one.address === '::1'),
    );
    const server = await createTandemServer({ dataDir: await tempDir(), hosts: ['127.0.0.1', '::1'] });
    expect((await fetch(`${server.url}/api/health`)).status).toBe(200);
    if (hasIpv6) expect((await fetch(`http://[::1]:${server.port}/api/health`)).status).toBe(200);
    await server.close();

    // An address from the range set aside for documentation: no computer has it.
    const starting = createTandemServer({ dataDir: await tempDir(), hosts: ['127.0.0.1', '192.0.2.1'] });
    await expect(starting).rejects.toMatchObject({ code: 'EADDRNOTAVAIL' });
  });
});

describe('a disk that is full', () => {
  /** Two projects that were changed after the disk was full, and nobody in them any more. */
  async function leftOnFullDisk() {
    const onSaveFailed = vi.fn();
    const { server, api, dataDir } = await start({ onSaveFailed, roomIdleMs: 20 });
    const projects = [await api.createProject(), await api.createProject()];
    const complained = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const handle = await open(join(dataDir, 'secret'));
    const files = Object.getPrototypeOf(handle) as typeof handle;
    await handle.close();
    const full = Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    vi.spyOn(files, 'appendFile').mockRejectedValue(full);
    const whole = vi.spyOn(files, 'writeFile').mockRejectedValue(full);
    const editors = await Promise.all(
      projects.map(async (project) => {
        const client = await connect(api, project, 'project').whenSynced();
        client.map.set('title', 'A film');
        return client;
      }),
    );
    await waitFor(() => onSaveFailed.mock.calls.length >= 2, 'both to be reported');
    expect(onSaveFailed).toHaveBeenCalledWith(full);
    await Promise.all(editors.map((client) => client.close()));
    // Many times as long as a room without anybody stays loaded, and time for another try.
    const tries = onSaveFailed.mock.calls.length;
    await waitFor(() => onSaveFailed.mock.calls.length >= tries + 2, 'both to be tried again');
    return { server, api, dataDir, projects, complained, whole, full };
  }
  afterEach(() => vi.restoreAllMocks());

  it('costs nobody a change while the server runs, also when everybody has left', async () => {
    const { server, api, dataDir, projects, complained } = await leftOnFullDisk();
    const [project, other] = projects;
    expect(server.unsavedCount()).toBe(0);
    // Whoever comes next finds the project as it was left, which no file could show them.
    const next = await connect(api, project, 'project').whenSynced();
    expect(next.map.get('title')).toBe('A film');
    await next.close();
    // Said once for each, however often it is tried.
    const said = complained.mock.calls.filter(([message]) => String(message).includes('could not persist'));
    expect(said).toHaveLength(2);

    // Room is made: it is written without anybody coming, and the project leaves memory.
    vi.restoreAllMocks();
    const snapshots = projects.map(({ id }) => join(dataDir, 'projects', id, 'project.snapshot'));
    await waitFor(() => snapshots.every((path) => existsSync(path)), 'both to be written');
    await server.close();
    expect(server.unsavedCount()).toBe(0);
    const again = await start({ dataDir });
    const reader = await connect(again.api, other, 'project').whenSynced();
    expect(reader.map.get('title')).toBe('A film');
  });

  it('is told of to the people in the project, to whoever comes meanwhile, and when it is over', async () => {
    const { api, projects } = await leftOnFullDisk();
    const [project, other] = projects;
    const stored = (client: { controls: { type: string; ok?: boolean }[] }) =>
      client.controls.filter(({ type }) => type === 'stored').map(({ ok }) => ok);
    // Two seconds are nothing to anybody; after that it is so for whoever comes.
    const early = await connect(api, project, 'project').whenSynced();
    await waitFor(() => stored(early).length > 0, 'the people in the project to be told');
    const late = await connect(api, project, 'project').whenSynced();
    expect(stored(late)).toEqual([false]);
    // Each document is on its own, and nobody has touched the comments.
    const review = await connect(api, other, 'review').whenSynced();
    expect(stored(review)).toEqual([]);

    vi.restoreAllMocks();
    await waitFor(() => stored(early).length > 1 && stored(late).length > 1, 'both to hear that it is over');
    expect([stored(early), stored(late)]).toEqual([
      [false, true],
      [false, true],
    ]);
    const after = await connect(api, project, 'project').whenSynced();
    expect(stored(after)).toEqual([]);
  });

  it('is counted for each document that could not be written by the end of the server', async () => {
    const { server, api, projects, whole, full } = await leftOnFullDisk();
    // One of them is not wanted any more, and there was room for the note that says so.
    const [{ id, token }] = projects;
    whole.mockImplementationOnce(async () => undefined);
    expect((await api.fetch(`/api/projects/${id}`, { method: 'DELETE', token })).status).toBe(204);
    whole.mockRejectedValue(full);
    await server.close();
    expect(server.unsavedCount()).toBe(1);
  });
});

describe('an address that leads somewhere once', () => {
  it('does so for this computer, the first time and for two minutes', async () => {
    const { server } = await start();
    const target = 'https://someone.example/app/#/connect?l=1&k=SECRET';
    const open = (url: string, headers: Record<string, string> = {}) =>
      fetch(url, { redirect: 'manual', headers });

    const url = server.openOnce(target);
    expect(url).toMatch(new RegExp(`^http://localhost:${server.port}/open/[A-Za-z0-9_-]{32}$`));
    // A request from outside learns nothing, and does not use the address up.
    expect((await open(url, { 'X-Forwarded-For': '203.0.113.9' })).status).toBe(404);
    expect((await open(url.replace('localhost', '127.0.0.1'))).status).toBe(404);
    const first = await open(url);
    expect(first.status).toBe(302);
    expect(first.headers.get('location')).toBe(target);
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(await first.text()).toBe('');
    const again = await open(url);
    expect(again.status).toBe(404);
    expect(await again.text()).not.toContain('SECRET');
    expect((await open(`http://localhost:${server.port}/open/`)).status).toBe(404);

    const late = server.openOnce(target);
    const now = Date.now;
    Date.now = () => now() + 2 * 60 * 1000 + 1;
    try {
      expect((await open(late)).status).toBe(404);
    } finally {
      Date.now = now;
    }
  });
});

describe('the environment', () => {
  const read = (env: Record<string, string>, cwd = '/srv/tandem') => optionsFromEnvironment(env, cwd);

  it('says the same as before when it says nothing', () => {
    expect(read({})).toMatchObject({
      dataDir: resolve('/srv/tandem/data'),
      port: 8787,
      hosts: ['0.0.0.0'],
      publicUrl: null,
      createKey: null,
      editorUrl: null,
      openCreate: true,
      trustProxy: false,
    });
    // Left out, so that the server falls back to what it always did.
    expect(read({}).corsOrigin).toBeUndefined();
    expect(read({}).editorDist).toBeUndefined();
    expect(read({}).siteDist).toBeUndefined();
  });

  it('carries every new option', () => {
    expect(
      read({
        HOST: '127.0.0.1, ::1',
        PUBLIC_URL: 'https://tandem.example.com',
        TANDEM_CREATE_KEY: KEY,
        EDITOR_URL: 'https://someone.example/app/',
        EDITOR_DIST: 'none',
        SITE_DIST: 'None',
        CORS_ORIGIN: 'none',
        DATA_DIR: 'elsewhere',
      }),
    ).toMatchObject({
      hosts: ['127.0.0.1', '::1'],
      publicUrl: 'https://tandem.example.com',
      createKey: KEY,
      editorUrl: 'https://someone.example/app/',
      editorDist: null,
      siteDist: null,
      corsOrigin: null,
      dataDir: resolve('/srv/tandem/elsewhere'),
    });
    expect(read({ EDITOR_DIST: '/srv/editor', CORS_ORIGIN: 'https://a.example' })).toMatchObject({
      editorDist: '/srv/editor',
      corsOrigin: 'https://a.example',
    });
  });

  it('names the setting that is wrong', () => {
    expect(() => read({ PORT: 'x' })).toThrow('PORT must be an integer ≥ 0, got "x"');
    expect(() => read({ TRUST_PROXY: 'maybe' })).toThrow('TRUST_PROXY must be true or false');
    expect(() => read({ HOST: ' , ' })).toThrow('HOST');
  });
});
