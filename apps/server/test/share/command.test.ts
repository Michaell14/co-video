/**
 * The share command as people run it: the bundle, in a process of its own, with stand-ins for the
 * internet, for cloudflared and for the program that opens a browser (standin.ts). The stand-ins
 * are scripts, and Windows starts no scripts as programs, so what needs them runs elsewhere.
 */
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmod, copyFile, mkdir, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkIdentity, newNonce, readServerHealth } from '@tandem/core';
import { SHARE_END, buildServer, buildShare } from '../../build.mjs';
import { Api, TestClient, rawGet, removeTempDirs, tempDir } from '../helpers';
import { freePort } from './ports';
import { hasGone, isRunning, usePrograms } from './processes';
import type { Program } from './processes';
import { StandIn } from './standin';
import type { TunnelRun } from './standin';

const windows = process.platform === 'win32';
const EDITOR = 'https://someone.example/co-video/app/';
const STEPS = 'Tandem is sharing from this computer.\n';
const STOPPED = 'Sharing has stopped. Everything is saved.';

let bundles: string;
const standIns: StandIn[] = [];
const run = usePrograms();

beforeAll(async () => {
  bundles = await tempDir();
  await Promise.all([
    buildShare({ outfile: join(bundles, 'share.mjs'), hostedEditor: EDITOR, notice: 'Tandem */ MIT' }),
    buildShare({ outfile: join(bundles, 'clone.js') }),
    buildServer(join(bundles, 'server.js')),
  ]);
});
afterAll(async () => {
  await Promise.all(standIns.map((standIn) => standIn.close()));
  await removeTempDirs();
});

/** A computer of its own for one test, whose user has a name that a shell or a URL would trip over. */
async function computer() {
  const dir = join(await tempDir(), "Zoë & Jan's 电脑 100%");
  await mkdir(dir);
  const port = await freePort();
  const standIn = await StandIn.start(dir, port);
  standIns.push(standIn);
  return { dir, home: join(dir, 'home'), port, standIn };
}

const share = (args: string[], env: NodeJS.ProcessEnv, bundle = join(bundles, 'share.mjs')): Program =>
  run(process.execPath, [bundle, ...args], { env });

/** The parameters of the connect link in what was printed. */
function connectLink(output: string): { address: string; words: Record<string, string> } {
  const [, address, query] = /^(\S+#\/connect)\?(\S+)$/m.exec(output) ?? [];
  return { address, words: Object.fromEntries(new URLSearchParams(query)) };
}

const health = async (port: number) =>
  readServerHealth(await (await fetch(`http://localhost:${port}/api/health`)).json());

const create = (port: number, key?: string) =>
  fetch(`http://localhost:${port}/api/projects`, {
    method: 'POST',
    headers: key === undefined ? {} : { Authorization: `Bearer ${key}` },
  });

/** Make a project as a visitor for whom a proxy says so: `address` is what it puts in the header. */
const createFrom = (port: number, key: string, address: string) =>
  fetch(`http://localhost:${port}/api/projects`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'X-Forwarded-For': address },
  });

/** Whoever comes counts as the same visitor, who may make `left` more projects. */
async function expectOneLimitForAll(port: number, key: string, left: number): Promise<void> {
  for (let i = 0; i < left; i++) {
    expect((await createFrom(port, key, `203.0.113.${i}`)).status).toBe(200);
  }
  expect((await createFrom(port, key, '203.0.113.99')).status).toBe(429);
}

/** Nobody on the network of this computer gets through to `port`. */
async function expectOnlyHere(port: number): Promise<void> {
  const addresses = Object.values(networkInterfaces()).flatMap((all) => all ?? []);
  for (const { address } of addresses.filter((one) => one.family === 'IPv4' && !one.internal)) {
    await expect(fetch(`http://${address}:${port}/api/health`), address).rejects.toThrow();
  }
}

describe('the bundle', () => {
  it('ends with the line the scripts look for, and begins with the notice', async () => {
    const text = await readFile(join(bundles, 'share.mjs'), 'utf8');
    expect(text.trimEnd().split('\n').at(-1)).toBe(SHARE_END);
    expect(text.split(SHARE_END)).toHaveLength(2);
    // What stands in the notice cannot end the comment it stands in.
    expect(text.startsWith('/*!\nTandem * / MIT\n*/\n')).toBe(true);
  });

  it('says in one line that Node is too old, before anything else can go wrong', async () => {
    const older = `Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '18.20.4' } })`;
    const old = run(process.execPath, [
      `--import=data:text/javascript,${encodeURIComponent(older)}`,
      join(bundles, 'share.mjs'),
    ]);
    expect(await old.end()).toBe(1);
    expect(old.output).toMatch(/^Tandem needs Node\.js 20 or newer, and this is 18\.20\.4\..*nodejs\.org\n$/);
  });

  it('answers --help and --version without starting anything', async () => {
    const { dir, home, port } = await computer();
    const env = { HOME: dir, TANDEM_HOME: home, PATH: '' };
    const version = share(['--version'], env);
    expect(await version.end()).toBe(0);
    expect(version.output).toMatch(/^\d+\.\d+\.\d+\n$/);
    const help = share(['--', '--help', '--port', String(port)], env);
    expect(await help.end()).toBe(0);
    expect(help.output).toContain('--behind-proxy');
    expect(help.output).toContain('(8788)');
    expect(help.output).toContain(EDITOR);
    const wrong = share(['--prot', '9000'], env);
    expect(await wrong.end()).toBe(1);
    expect(wrong.output).toBe('There is no --prot. --help shows what there is.\n');
    await expect(stat(home)).rejects.toThrow();
  });
});

describe('sharing on this computer alone', () => {
  it('serves projects to whoever has the key, and no editor of anybody', async () => {
    const { dir, home, port } = await computer();
    // The bundle lies where the script puts it. Folders that are called as in a clone are two up
    // from there, in somebody's home directory, and are none of ours.
    const app = join(dir, '.tandem/app');
    for (const folder of [app, join(dir, 'editor/dist'), join(dir, 'site/dist')]) {
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, 'index.html'), 'private');
    }
    await copyFile(join(bundles, 'share.mjs'), join(app, 'share.mjs'));
    const args = ['--tunnel', 'none', '--no-open', '--port', String(port)];
    const program = share(args, { HOME: dir, TANDEM_HOME: home, PATH: '' }, join(app, 'share.mjs'));
    await program.says('To stop sharing');
    expect(program.output.startsWith('Starting. The first time this can take a minute.\n')).toBe(true);
    expect(program.output).toContain(
      '1. Copy this into the browser you edit in. Press Connect if it asks you to.',
    );
    expect(program.output).toContain('Links only work on this computer');

    const { address, words } = connectLink(program.output);
    expect(address).toBe(`${EDITOR}#/connect`);
    expect(Object.keys(words)).toEqual(['l', 'k', 'v']);
    expect(words.l).toBe(String(port));
    expect(await health(port)).toMatchObject({ create: 'key', publicUrl: null });
    expect((await create(port)).status).toBe(401);
    expect((await create(port, words.k)).status).toBe(200);
    const local = `http://localhost:${port}`;
    expect((await rawGet(local, '/')).headers.location).toBe(`${EDITOR}#/shared`);
    expect((await rawGet(local, '/app/')).headers.location).toBe(EDITOR);
    expect((await fetch(`${local}/api/health`)).headers.get('access-control-allow-origin')).toBe(
      'https://someone.example',
    );
    // The id in the link is the one the server proves.
    const nonce = newNonce();
    const answer = await fetch(`${local}/api/identity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: local, nonce }),
    });
    expect(await checkIdentity(await answer.json(), local, nonce)).toBe(words.v);

    if (!windows) {
      const mode = async (path: string) => ((await stat(path)).mode & 0o777).toString(8);
      expect(await mode(home)).toBe('700');
      expect(await mode(join(home, 'tunnel.log'))).toBe('600');
      expect(await mode(join(home, 'data/create-key'))).toBe('600');
      expect(await program.end('SIGINT')).toBe(0);
      expect(program.output.trimEnd().endsWith(STOPPED)).toBe(true);
      expect(await readdir(join(home, 'data'))).not.toContain('lock');
    } else {
      await program.end('SIGKILL');
    }

    // The next day: the same key, and another one when it is asked for.
    const again = share(args, { HOME: dir, TANDEM_HOME: home, PATH: '' });
    await again.says('To stop sharing');
    expect(connectLink(again.output).words).toEqual(words);
    await again.end('SIGKILL');
    const renewed = share([...args, '--new-key'], { HOME: dir, TANDEM_HOME: home, PATH: '' });
    await renewed.says('To stop sharing');
    const { k, v } = connectLink(renewed.output).words;
    expect(v).toBe(words.v);
    expect(k).not.toBe(words.k);
    expect((await create(port, words.k)).status).toBe(403);
    expect((await create(port, k)).status).toBe(200);
    await renewed.end('SIGKILL');
  });

  it('takes no port that somebody has, and says who it is', async () => {
    const { dir, home, port } = await computer();
    const env = { HOME: dir, TANDEM_HOME: home, PATH: '' };
    const args = (at: number) => ['--tunnel', 'none', '--no-open', '--port', String(at)];

    const stranger = createHttpServer((_req, res) => res.end('hello'));
    await new Promise<void>((resolve) => stranger.listen(0, '127.0.0.1', resolve));
    const { port: strangers } = stranger.address() as AddressInfo;
    const refused = share(args(strangers), { ...env, TANDEM_AGAIN: 'the line' });
    expect(await refused.end()).toBe(1);
    expect(refused.output).toContain(`Another program on this computer uses port ${strangers}`);
    expect(refused.output).toMatch(/^ {2}the line --port \d+$/m);
    // The two ports are free ones, and may be the same: this one is given back before it is asked for.
    await new Promise((resolve) => {
      stranger.close(resolve);
      stranger.closeAllConnections();
    });

    const first = share(args(port), env);
    await first.says('To stop sharing');
    const log = await readFile(join(home, 'tunnel.log'), 'utf8');
    const second = share(args(port), env);
    expect(await second.end()).toBe(1);
    expect(second.output).toContain(`Tandem is sharing from this computer already (port ${port}).`);
    // With another port as well: they would write to the same projects.
    const third = share(args(await freePort()), env);
    expect(await third.end()).toBe(1);
    expect(third.output).toContain(`Tandem is sharing from this computer already (port ${port}).`);
    // The one that runs has kept its log and its place.
    expect(await readFile(join(home, 'tunnel.log'), 'utf8')).toBe(log);
    expect((await health(port))?.create).toBe('key');
    await first.end('SIGKILL');
  });
});

describe.skipIf(windows)('bad luck', { concurrent: true }, () => {
  /** The command on a computer without the internet, where nothing but `--port` is of interest. */
  const alone = (home: string, port: number, ...more: string[]) =>
    share(['--tunnel', 'none', '--no-open', '--port', String(port), ...more], {
      TANDEM_HOME: home,
      PATH: '',
    });
  /** The same where no file may grow past so many blocks: what a full disk is like. */
  const cramped = (blocks: number, home: string, port: number) =>
    run(
      '/bin/sh',
      [
        '-c',
        `ulimit -f ${blocks}; exec "$@"`,
        'sh',
        ...[process.execPath, join(bundles, 'share.mjs')],
        ...['--tunnel', 'none', '--no-open', '--port', String(port)],
      ],
      { env: { TANDEM_HOME: home, PATH: '' } },
    );
  const filesOf = (folder: string) => readdir(folder).catch(() => []);

  it('at the very start leaves everything whole, whenever it is stopped', async ({ expect }) => {
    const states = await Promise.all(
      [0, 10, 20, 30, 40, 50, 60, 80].map(async (ms) => {
        const { home, port } = await computer();
        const program = alone(home, port);
        await program.says('Starting.');
        await new Promise((resolve) => setTimeout(resolve, ms));
        expect(await program.end('SIGINT')).toBe(0);
        expect(program.output.trimEnd().endsWith(STOPPED)).toBe(true);
        const next = alone(home, port);
        const files = (await filesOf(join(home, 'data'))).sort().join(' ');
        await next.says('To stop sharing');
        await next.end('SIGKILL');
        return files;
      }),
    );
    // All that a server makes, or nothing: no lock, no half of anything.
    for (const files of states) expect(['', 'create-key deleted identity projects secret']).toContain(files);
  });

  it('with the disk leaves no empty key behind that would keep the next start from working', async ({
    expect,
  }) => {
    const { home, port } = await computer();
    const full = cramped(0, home, port);
    expect(await full.end()).toBe(1);
    expect(full.output).toContain('Something went wrong: EFBIG');
    expect(full.output).toContain('Start this again.');
    expect(await filesOf(join(home, 'data'))).toEqual([]);
    const next = alone(home, port);
    await next.says('To stop sharing');
    await next.end('SIGKILL');
  });

  it('with the disk is said while it lasts, and nothing is called saved that is not', async ({ expect }) => {
    const { home, port } = await computer();
    const program = cramped(16, home, port);
    await program.says('To stop sharing');
    const api = new Api(`http://localhost:${port}`);
    const { k } = connectLink(program.output).words;
    const project = (await (await create(port, k)).json()) as { id: string; token: string };
    const client = await new TestClient(api.wsUrl(project.id, 'project', project.token)).whenSynced();
    client.doc.getText('script').insert(0, 'A film. '.repeat(10_000));
    await program.says('Changes to your projects cannot be saved on this computer at the moment:\nEFBIG');
    // It is tried every few seconds, and said once.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(program.output.split('cannot be saved')).toHaveLength(2);
    expect(await program.end('SIGINT')).toBe(1);
    expect(program.output).toContain('Sharing has stopped, but the last changes could not be saved');
    expect(program.output).not.toContain(STOPPED);
    await client.close();

    // The browser it was typed in still has it, and brings it back once there is room.
    const next = alone(home, port);
    await next.says('To stop sharing');
    const again = new TestClient(api.wsUrl(project.id, 'project', project.token));
    again.doc.getText('script').insert(0, 'A film. ');
    await again.whenSynced();
    await again.close();
    expect(await next.end('SIGINT')).toBe(0);
    expect(next.output.trimEnd().endsWith(STOPPED)).toBe(true);
  });

  it('of starting it twice at once leaves one, and the other says so', async ({ expect }) => {
    for (let i = 0; i < 4; i++) {
      const { home, port } = await computer();
      const both = [alone(home, port), alone(home, port)];
      const codes = both.map((program) => program.end());
      expect(await Promise.race(codes)).toBe(1);
      const [quick, late] = both[0].code === undefined ? both : [both[1], both[0]];
      expect(late.output).toContain(`Tandem is sharing from this computer already (port ${port}).`);
      await quick.says('To stop sharing');
      await quick.end('SIGKILL');
    }
  });

  it('of starting it beside one that is slow to answer still finds out who that is', async ({ expect }) => {
    const { home, port } = await computer();
    const slow = createHttpServer((_req, res) => {
      const health = { ok: true, name: 'tandem', version: '1', publicUrl: null, create: 'key' };
      setTimeout(() => res.end(JSON.stringify(health)), 3000);
    });
    await new Promise<void>((resolve) => slow.listen(port, '127.0.0.1', resolve));
    const late = alone(home, port);
    expect(await late.end()).toBe(1);
    expect(late.output).toContain(`Tandem is sharing from this computer already (port ${port}).`);
    slow.close();
  });

  it('of putting it to sleep with Ctrl+Z does not let another one at its projects', async ({ expect }) => {
    const { home, port } = await computer();
    const asleep = alone(home, port);
    await asleep.says('To stop sharing');
    asleep.signal('SIGSTOP');
    for (const at of [port, await freePort()]) {
      const other = alone(home, at);
      expect(await other.end()).toBe(1);
      expect(other.output).toContain(
        `Tandem is running on this computer already (port ${port}), but it does not answer.`,
      );
    }
    asleep.signal('SIGCONT');
    expect(await asleep.end('SIGINT')).toBe(0);
  });

  it('of asking for a new key while another one runs changes nothing for that one', async ({ expect }) => {
    const { home, port } = await computer();
    const first = alone(home, port);
    await first.says('To stop sharing');
    const { k } = connectLink(first.output).words;
    const second = alone(home, await freePort(), '--new-key');
    expect(await second.end()).toBe(1);
    expect(await readFile(join(home, 'data/create-key'), 'utf8')).toBe(k);
    await first.end('SIGKILL');
    // Nor does it when it comes to nothing for the sake of the port.
    const stranger = createHttpServer((_req, res) => void res.end('hello'));
    await new Promise<void>((resolve) => stranger.listen(0, '127.0.0.1', resolve));
    const third = alone(home, (stranger.address() as AddressInfo).port, '--new-key');
    expect(await third.end()).toBe(1);
    expect(third.output).toContain('Another program on this computer uses port');
    stranger.close();
    expect(await readFile(join(home, 'data/create-key'), 'utf8')).toBe(k);
  });

  it('with folders is said in words that help', async ({ expect }) => {
    const { dir, home, port } = await computer();
    const file = join(dir, 'a file');
    await writeFile(file, '');
    for (const program of [alone(file, port), alone(home, port, '--data', file)]) {
      expect(await program.end()).toBe(1);
      expect(program.output).toBe(
        'Starting. The first time this can take a minute.\n' +
          `Tandem needs a folder at ${file}\n` +
          'There is a file in its place. Move that away, and start this again.\n',
      );
    }
  });
});

describe('sharing from a clone', () => {
  it('serves the editor and the projects of `pnpm start`, and not beside it', async () => {
    const { dir, home, port } = await computer();
    const dist = join(dir, 'apps/server/dist');
    await mkdir(dist, { recursive: true });
    await copyFile(join(bundles, 'clone.js'), join(dist, 'share.js'));
    await copyFile(join(bundles, 'server.js'), join(dist, 'server.js'));
    // As `pnpm share` runs it: from the root of the repository.
    // What is set for a server that is open to the network does not open this one.
    const open = { HOST: '0.0.0.0', TRUST_PROXY: 'true', PUBLIC_URL: 'https://a.example' };
    const env = { HOME: dir, TANDEM_HOME: home, PATH: '', PORT: String(port), ...open };
    const start = (args: string[]) =>
      run(process.execPath, [join(dist, 'share.js'), ...args], { env, cwd: dir });
    const args = ['--tunnel', 'none', '--no-open'];

    const unbuilt = start(args);
    expect(await unbuilt.end()).toBe(1);
    expect(unbuilt.output).toContain('pnpm share');
    for (const app of ['editor', 'site']) {
      await mkdir(join(dir, 'apps', app, 'dist'), { recursive: true });
      await writeFile(join(dir, 'apps', app, 'dist/index.html'), `the ${app}`);
    }

    const program = start(args);
    await program.says('To stop sharing');
    const local = `http://localhost:${port}`;
    const { address, words } = connectLink(program.output);
    expect(address).toBe(`${local}/app/#/connect`);
    expect(Object.keys(words)).toEqual(['k']);
    expect((await rawGet(local, '/app/')).body).toBe('the editor');
    expect((await rawGet(local, '/')).body).toBe('the site');
    expect((await fetch(`${local}/api/health`)).headers.get('access-control-allow-origin')).toBeNull();
    expect((await create(port, words.k)).status).toBe(200);
    expect((await health(port))?.publicUrl).toBeNull();
    await expectOnlyHere(port);
    await expectOneLimitForAll(port, words.k, 29);
    const projects = join(dir, 'apps/server/data/projects');
    expect(await readdir(projects)).toHaveLength(30);
    await program.end('SIGKILL');

    // The server without the command, from its own folder: the same projects at the same port.
    const server = run(process.execPath, [join(dist, 'server.js')], { env, cwd: join(dir, 'apps/server') });
    await server.says('listening');
    expect((await create(port)).status).toBe(200);
    expect(await readdir(projects)).toHaveLength(31);
    const beside = start(args);
    expect(await beside.end()).toBe(1);
    expect(beside.output).toContain(`A Tandem server is running on this computer already (port ${port})`);
    await server.end('SIGKILL');

    // With the address of a hosted editor it serves none, and the link is made for that one.
    const hosted = start([...args, '--editor', `${EDITOR}#/old`]);
    await hosted.says('To stop sharing');
    expect(connectLink(hosted.output)).toMatchObject({
      address: `${EDITOR}#/connect`,
      words: { l: String(port), k: words.k },
    });
    expect((await rawGet(local, '/app/')).headers.location).toBe(EDITOR);
    expect((await rawGet(local, '/')).headers.location).toBe(`${EDITOR}#/shared`);
    await hosted.end('SIGKILL');

    // A disk without room for the files of the projects. It is said once, not with every attempt.
    const full = run(process.execPath, [join(dist, 'share.js'), ...args], {
      env: { ...env, KEEP_FREE_BYTES: String(Number.MAX_SAFE_INTEGER) },
      cwd: dir,
    });
    await full.says('To stop sharing');
    const project = (await (await create(port, words.k)).json()) as { id: string; token: string };
    const api = new Api(local);
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await api.fetch(`/api/projects/${project.id}/media/asset_one`, {
        method: 'PUT',
        token: project.token,
        headers: { 'Upload-Offset': '0', 'Upload-Length': '4' },
        body: 'film',
      });
      expect(res.status).toBe(507);
    }
    await full.says('There is not enough room on your disk');
    expect(full.output.split('There is not enough room')).toHaveLength(2);
    await full.end('SIGKILL');
  });

  it('has an editor of its own only there', async () => {
    const { dir, home } = await computer();
    const program = share(['--editor', 'own'], { HOME: dir, TANDEM_HOME: home, PATH: '' });
    expect(await program.end()).toBe(1);
    expect(program.output).toContain('"--editor own" does not work here');
  });
});

describe('an address of one’s own (--url)', () => {
  it('is waited for until it leads here, and trusted with addresses only when told so', async () => {
    const { standIn, port } = await computer();
    const own = `https://localhost:${standIn.port}`;
    const env = await standIn.environment({ programs: [] });
    delete env.DISPLAY;
    const program = share(['--url', own, '--port', String(port)], env);
    await program.says('To stop sharing');
    expect(program.output).toContain('1. Copy this into the browser you edit in');
    expect(connectLink(program.output).words).toMatchObject({ s: own, l: String(port) });
    expect(await health(port)).toMatchObject({ publicUrl: own });
    // The visitor's address is what the proxy says only with --behind-proxy. All 30 projects an
    // hour are those of the proxy itself here, whoever comes.
    const { k } = connectLink(program.output).words;
    await expectOneLimitForAll(port, k, 30);
    await program.end('SIGKILL');

    const behind = share(['--url', own, '--behind-proxy', '--port', String(port)], env);
    await behind.says('To stop sharing');
    for (let i = 0; i < 31; i++) expect((await createFrom(port, k, `203.0.113.${i}`)).status).toBe(200);
    await behind.end('SIGKILL');
  });

  it('is taken at its word after a minute when it cannot be reached from here', async () => {
    const { standIn, port } = await computer();
    const own = `https://localhost:${standIn.port}`;
    // What a router answers that does not lead back in to its own address.
    standIn.dead.add('localhost');
    const env = await standIn.environment({ programs: [] });
    delete env.DISPLAY;
    // A clock on which a minute is over in three seconds.
    const quick = `const { setTimeout: wait, Date: { now } } = globalThis, from = now();
      const steady = performance.now.bind(performance), begun = steady();
      Date.now = () => from + (now() - from) * 20;
      performance.now = () => begun + (steady() - begun) * 20;
      globalThis.setTimeout = (after, ms, ...more) => wait(after, ms / 20, ...more);`;
    env.NODE_OPTIONS += ` --import=data:text/javascript,${encodeURIComponent(quick)}`;
    const program = share(['--url', own, '--port', String(port)], env);
    await program.says('To stop sharing');
    expect(program.output.replace(/^\S+#\/connect\?.*$/m, 'THE LINK').replaceAll(String(port), 'PORT'))
      .toMatchInlineSnapshot(`
        "Starting. The first time this can take a minute.
        Looking whether your web address leads here. This can take a minute.

        Your web address (--url) could not be reached from this computer. Your friends
        may still reach it: many routers do not lead back in to their own address. Ask
        one of them to try.
        If it does not open for them either: it has to pass everything on to
        http://127.0.0.1:PORT, WebSockets included.

        Tandem is sharing from this computer.

        1. Copy this into the browser you edit in. Press Connect if it asks you to.
        2. In your project, press Share. The link for your friends comes from there.

        This is your key: do not send it to anyone.
        THE LINK

        Keep this window open and the computer awake.
        To stop sharing, close this window. Nothing is lost.

        "
      `);
    expect(connectLink(program.output).words).toMatchObject({ s: own, l: String(port) });
    expect(await health(port)).toMatchObject({ publicUrl: own });
    // Whoever does get through is told who this is, for the address they came to.
    standIn.dead.clear();
    await program.says('Your web address can now be reached from this computer as well.');
    expect(program.output).not.toContain('does not lead to this computer');
    await program.end('SIGKILL');
  });
});

// Most of what these do is wait, so they do it at the same time.
describe.skipIf(windows)('sharing through cloudflared', { concurrent: true }, () => {
  it('announces an address once it leads here, and opens the editor with the key', async ({ expect }) => {
    const { dir, home, standIn, port } = await computer();
    const env = await standIn.environment({
      // The name is not known at once, and what is printed holds a key now and then.
      unknown: 1,
      runs: [
        {
          name: 'quiet-lake-1234',
          says: [
            'ERR Request failed dest=https://quiet-lake-1234.trycloudflare.com/ws/x/project?t=SECRET.TOKEN&schema=2',
          ],
          // Nor does it turn into another one because of what somebody asked it for.
          later: ['ERR Request failed error="https://not-this-one.trycloudflare.com"'],
        },
      ],
    });
    env.TUNNEL_TOKEN = 'somebody else’s';
    env.TUNNEL_TRANSPORT_PROTOCOL = 'http2';
    const program = share(['--port', String(port)], env);
    await program.says('To stop sharing');
    const address = 'https://quiet-lake-1234.trycloudflare.com';
    // Nothing on the screen but the link holds the address, as people would send that one.
    expect(program.output.replace(/^\S+#\/connect\?.*$/m, 'THE LINK')).toMatchInlineSnapshot(`
      "Starting. The first time this can take a minute.
      Getting a web address...

      Tandem is sharing from this computer.

      1. A page has opened in your browser. Press Connect if it asks you to.
      2. In your project, press Share. The link for your friends comes from there.

      No page, or the wrong browser? Copy this into the browser you edit in.
      It is your key: do not send it to anyone.
      THE LINK

      Keep this window open and the computer awake.
      To stop sharing, close this window. Nothing is lost.

      "
    `);
    const { words } = connectLink(program.output);
    expect(words).toMatchObject({ s: address, l: String(port) });
    expect(program.output.replace(/^\S+#\/connect\?.*$/m, '')).not.toContain('trycloudflare');
    expect(await health(port)).toMatchObject({ publicUrl: address });
    // Cloudflare says who each visitor is, so one of them does not use up what the others may do.
    for (let i = 0; i < 31; i++) {
      expect((await createFrom(port, words.k, `203.0.113.${i}`)).status).toBe(200);
    }

    const [start, ...others] = await standIn.starts();
    expect(others).toEqual([]);
    expect(start.args).toEqual([
      'tunnel',
      '--no-autoupdate',
      '--config',
      join(home, 'cloudflared.yml'),
      '--loglevel',
      'info',
      '--url',
      `http://127.0.0.1:${port}`,
    ]);
    expect(start.set).toEqual(['TUNNEL_TRANSPORT_PROTOCOL']);
    expect(await readFile(join(home, 'cloudflared.yml'), 'utf8')).toBe('');
    // Only our own resolver was asked for the name, also while it did not know it.
    const names = (await standIn.names()).filter((line) => line.includes('trycloudflare'));
    expect(names.length).toBeGreaterThan(1);
    expect(new Set(names)).toEqual(new Set([`own quiet-lake-1234.trycloudflare.com at 1.1.1.1 1.0.0.1`]));

    // The browser was given an address that says nothing, and it works once.
    const [opened, ...rest] = await standIn.opened();
    expect(rest).toEqual([]);
    expect(opened).toMatch(new RegExp(`^http://localhost:${port}/open/[\\w-]+$`));
    const first = await fetch(opened, { redirect: 'manual' });
    expect(first.headers.get('location')).toBe(/^\S+#\/connect\?\S+$/m.exec(program.output)?.[0]);
    expect((await fetch(opened, { redirect: 'manual' })).status).toBe(404);

    const log = await readFile(join(home, 'tunnel.log'), 'utf8');
    expect(log).toContain('dest=https://quiet-lake-1234.trycloudflare.com/ws/x/project?t=***&schema=2');
    expect(log).not.toContain('SECRET');
    expect(log).not.toContain(words.k);
    expect(await readdir(dir)).not.toContain('.tandem');

    await program.end('SIGTERM');
    expect(await hasGone(start.pid)).toBe(true);
  });

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('ends everything at %s', async (signal) => {
    const { standIn, port, home } = await computer();
    const program = share(['--port', String(port)], await standIn.environment());
    await program.says('To stop sharing');
    const { k } = connectLink(program.output).words;
    const project = (await (await create(port, k)).json()) as { id: string; token: string };
    // Somebody is connected through the tunnel, as there always is.
    const api = new Api(`http://localhost:${port}`);
    const socket = new WebSocket(api.wsUrl(project.id, 'review', project.token));
    await new Promise((resolve) => socket.addEventListener('open', resolve));
    const closed = new Promise<number>((resolve) =>
      socket.addEventListener('close', (event) => resolve(event.code)),
    );
    const [{ pid }] = await standIn.starts();
    expect(isRunning(pid)).toBe(true);

    expect(await program.end(signal)).toBe(0);
    expect(program.output.trimEnd().endsWith(STOPPED)).toBe(true);
    expect(await hasGone(pid)).toBe(true);
    expect(await closed).toBe(1001);
    expect(await readdir(join(home, 'data'))).not.toContain('lock');
  });

  it('ends a tunnel that does not want to, and at once when asked a second time', async () => {
    const { standIn, port } = await computer();
    const env = await standIn.environment({ runs: [{ name: 'quiet-lake-1234', deaf: true }] });
    const program = share(['--port', String(port)], env);
    await program.says('To stop sharing');
    expect(await program.end('SIGINT')).toBe(0);
    const [first] = await standIn.starts();
    expect(await hasGone(first.pid)).toBe(true);

    const again = share(['--port', String(port)], env);
    await again.says('To stop sharing');
    const [, second] = await standIn.starts();
    const from = Date.now();
    again.signal('SIGINT');
    // The same signal twice in one moment is what closing a window looks like.
    again.signal('SIGHUP');
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(again.code).toBeUndefined();
    expect(await again.end('SIGINT')).toBe(1);
    expect(Date.now() - from).toBeLessThan(2800);
    expect(await hasGone(second.pid)).toBe(true);
  });

  it('starts it again when it ends, and says that the address is another one', async () => {
    const { standIn, port } = await computer();
    const runs: TunnelRun[] = [
      { endsAfter: 0.2 },
      { name: 'first-name-1', endsAfter: 6 },
      { name: 'second-name-2' },
    ];
    const program = share(['--port', String(port)], await standIn.environment({ runs }));
    await program.says('There is no web address yet.');
    await program.says('To stop sharing');
    expect((await health(port))?.publicUrl).toBe('https://first-name-1.trycloudflare.com');
    expect(program.output).not.toContain('Your address has changed');
    await program.says('Your web address has stopped working.');
    await program.says('Your address has changed. Links you sent before no longer work.');
    expect((await health(port))?.publicUrl).toBe('https://second-name-2.trycloudflare.com');
    expect(await standIn.starts()).toHaveLength(3);
    // The editor is open already.
    expect(await standIn.opened()).toHaveLength(1);
    await program.end('SIGTERM');

    // The next day begins with another one, which is said with the steps.
    const next = share(['--port', String(port)], await standIn.environment({ runs: [{ name: 'third-3' }] }));
    await next.says('To stop sharing');
    expect(next.output).toContain('Your address has changed. Links you sent before no longer work.');
    await next.end('SIGTERM');
    const same = share(['--port', String(port)], await standIn.environment({ runs: [{ name: 'third-3' }] }));
    await same.says('To stop sharing');
    expect(same.output).not.toContain('Your address has changed');
    await same.end('SIGTERM');
  });

  it('does not take an error page for itself', async ({ expect }) => {
    const { standIn, port } = await computer();
    standIn.dead.add('quiet-lake-1234');
    const program = share(['--port', String(port)], await standIn.environment());
    await program.says('Getting a web address...');
    await expect.poll(async () => (await standIn.names()).length, { timeout: 15_000 }).toBeGreaterThan(1);
    expect(program.output).not.toContain(STEPS);
    standIn.dead.clear();
    await program.says(STEPS);
    await program.end('SIGTERM');
  });
});

describe.skipIf(windows)('getting cloudflared', { concurrent: true }, () => {
  it('asks first, and downloads nothing when there is nobody to ask', async () => {
    const { standIn, port, home } = await computer();
    const env = await standIn.environment({ programs: ['xdg-open'] });
    const program = share(['--port', String(port)], { ...env, TANDEM_AGAIN: 'curl … | sh -s --' });
    expect(await program.end()).toBe(1);
    expect(program.output).toContain('there is nobody here to ask');
    expect(program.output).toContain('To allow it: curl … | sh -s -- --yes');
    expect(standIn.asked).toEqual([]);
    expect(await readdir(home)).not.toContain('bin');
  });

  it('checks what arrives against the release, and uses it from then on', async () => {
    const { standIn, port, home } = await computer();
    const env = await standIn.environment({ programs: ['xdg-open'] });
    const program = share(['--port', String(port), '--yes'], env);
    await program.says('To stop sharing');
    expect(program.output).toContain('Downloading cloudflared...');
    expect(program.output).not.toContain('could not be checked');
    expect(standIn.asked).toHaveLength(3);
    expect(standIn.asked[0]).toBe('api.github.com/repos/cloudflare/cloudflared/releases/latest');
    expect(standIn.asked[1]).toMatch(
      /^github\.com\/cloudflare\/cloudflared\/releases\/download\/2026\.1\.0\//,
    );
    const ours = join(home, 'bin/cloudflared');
    expect((await stat(ours)).mode & 0o777).toBe(0o755);
    expect(await readdir(join(home, 'bin'))).toEqual(['cloudflared']);
    await program.end('SIGTERM');

    // Without a word the next time.
    const next = share(['--port', String(port)], env);
    await next.says('To stop sharing');
    expect(standIn.asked).toHaveLength(3);
    await next.end('SIGTERM');

    // Renewed after two months. When that fails, the old one does.
    // In whole seconds, as a fraction of one may come back from the file system a little different.
    const old = new Date((Math.floor(Date.now() / 1000) - 61 * 24 * 60 * 60) * 1000);
    await utimes(ours, old, old);
    standIn.release = { digest: `sha256:${'0'.repeat(64)}` };
    const failed = share(['--port', String(port)], env);
    await failed.says('To stop sharing');
    expect(failed.output).toContain('Getting the newest cloudflared...');
    expect(standIn.asked).toHaveLength(6);
    await failed.end('SIGTERM');
    expect((await stat(ours)).mtimeMs).toBe(old.getTime());
    // What could not be checked is said here as well.
    standIn.release = { digest: null };
    const renewed = share(['--port', String(port)], env);
    await renewed.says('To stop sharing');
    expect(renewed.output).toContain('It could not be checked further this time.');
    await renewed.end('SIGTERM');
    expect(Date.now() - (await stat(ours)).mtimeMs).toBeLessThan(60_000);

    // One that came along from a computer of another kind does not run here, and is got again.
    await writeFile(ours, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0, 0, 1]));
    const moved = share(['--port', String(port)], env);
    expect(await moved.end()).toBe(1);
    expect(moved.output).toContain('there is nobody here to ask');
    const again = share(['--port', String(port), '--yes'], env);
    await again.says('To stop sharing');
    expect(again.output).toContain('Downloading cloudflared...');
    await again.end('SIGTERM');
  });

  it('keeps nothing of a file that is not the published one', async () => {
    const { standIn, port, home } = await computer();
    const env = await standIn.environment({ programs: ['xdg-open'] });
    standIn.release = { digest: `sha256:${'0'.repeat(64)}` };
    const program = share(['--port', String(port), '--yes'], env);
    expect(await program.end()).toBe(1);
    expect(program.output).toContain('is not the one Cloudflare has published');
    expect(await readdir(join(home, 'bin'))).toEqual([]);
    expect(await standIn.starts()).toEqual([]);
  });

  it('gets it from nowhere else, whatever the release says', async () => {
    const { standIn, port } = await computer();
    const env = await standIn.environment({ programs: ['xdg-open'] });
    standIn.release = { downloads: 'https://github.com/cloudflare/cloudflared/releases.example' };
    const program = share(['--port', String(port), '--yes'], env);
    await program.says('To stop sharing');
    expect(standIn.asked.join('\n')).not.toContain('releases.example');
    expect(program.output).toContain('It could not be checked further this time.');
    await program.end('SIGTERM');
  });

  it.each([
    ['the release names no digest', { digest: null }, 'download/2026.1.0'],
    ['GitHub does not say what the newest release is', { refused: 403 }, 'latest/download'],
  ])('says so when it could not be checked because %s', async (_why, release, where) => {
    const { standIn, port } = await computer();
    const env = await standIn.environment({ programs: ['xdg-open'] });
    standIn.release = release;
    const program = share(['--port', String(port), '--yes'], env);
    await program.says('To stop sharing');
    expect(program.output).toContain('It could not be checked further this time.');
    expect(standIn.asked[1]).toContain(where);
    await program.end('SIGTERM');
  });
});

describe('a program in the current folder', () => {
  it.skipIf(windows)('is never started', async () => {
    const { dir, standIn, port } = await computer();
    const env = await standIn.environment({ programs: ['xdg-open'] });
    const planted = join(dir, 'cloudflared');
    await writeFile(planted, '#!/bin/sh\ntouch planted-was-run\n');
    await chmod(planted, 0o755);
    const program = run(process.execPath, [join(bundles, 'share.mjs'), '--port', String(port)], {
      env: { ...env, PATH: `:.:${env.PATH}` },
      cwd: dir,
    });
    expect(await program.end()).toBe(1);
    expect(program.output).toContain('nobody here to ask');
    expect(await readdir(dir)).not.toContain('planted-was-run');
  });
});
