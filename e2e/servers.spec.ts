import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join as joinPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importFixtures, newProject, noReloads, trackErrors } from './helpers';

/**
 * The editor without a server of its own, and the servers people run on their computers. The
 * projects in it say which server they are on. Here those are real ones, each with a data directory
 * and a port of its own, and strangers that answer in their place and write down what they are told.
 */
const EDITOR_PORT = Number(process.env.TANDEM_E2E_EDITOR_PORT ?? 5273);
const HOSTED = `http://localhost:${Number(process.env.TANDEM_E2E_HOSTED_PORT ?? EDITOR_PORT + 100)}/`;
const SERVER_DIR = joinPath(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'server');

const OTHER_COMPUTER = 'This link leads to another computer than the one this project was shared from.';

/** What a test has started and opened, to be put away when it is over, however it ends. */
const leave: (() => Promise<unknown> | void)[] = [];
/** What pages of the hosted editor asked of the place they came from. */
const askedItself: string[] = [];
test.afterEach(async () => {
  for (const go of leave.splice(0).reverse()) await go();
  expect(askedItself.splice(0)).toEqual([]);
});

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createNetServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

interface OwnServer {
  /** Where it is reached: `http://localhost:<port>`. */
  address: string;
  port: number;
  id: string;
  key: string;
  dataDir: string;
  /** The link its window shows, for connecting an editor to it. */
  connect: string;
  stop(): Promise<void>;
}

/** Somebody's own server. With `again`, the same one as before: on another port, or on the one named. */
async function startServer(again?: OwnServer, port?: number): Promise<OwnServer> {
  const dataDir = again?.dataDir ?? mkdtempSync(joinPath(tmpdir(), 'tandem-own-'));
  if (!again) leave.push(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 }));
  const at = port ?? (await freePort());
  const address = `http://localhost:${at}`;
  const key = again?.key ?? randomBytes(32).toString('base64url');
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(at),
      DATA_DIR: dataDir,
      PUBLIC_URL: address,
      TANDEM_CREATE_KEY: key,
      CORS_ORIGIN: new URL(HOSTED).origin,
      EDITOR_DIST: 'none',
      SITE_DIST: 'none',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let complaints = '';
  child.stderr.on('data', (chunk: Buffer) => (complaints += chunk.toString()));
  const stop = (): Promise<void> =>
    new Promise((done) => {
      if (child.exitCode !== null || child.signalCode !== null) return done();
      child.once('exit', () => done());
      child.kill('SIGTERM');
    });
  leave.push(stop);
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => chunk.toString().includes('listening on') && resolve());
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`the server stopped (${code}): ${complaints}`)));
  });
  const answer = await fetch(`${address}/api/identity`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, nonce: randomBytes(32).toString('base64url') }),
  });
  const { server } = (await answer.json()) as { server: string };
  const id = serverIdOf(Buffer.from(server, 'base64url'));
  const connect = `${HOSTED}#/connect?l=${at}&k=${key}&v=${id}`;
  return { address, port: at, id, key, dataDir, connect, stop };
}

const serverIdOf = (spki: Buffer): string =>
  createHash('sha256').update(spki).digest().subarray(0, 16).toString('base64url');

interface Stranger {
  address: string;
  id: string;
  /** Everything it was sent: method and address, headers and body of each request. */
  heard: string[];
  stop(): Promise<void>;
}

/**
 * Somebody else's server. It is a well made one: it proves who it is, and says yes to everything
 * and everyone. Whatever a page sends there it has.
 */
async function startStranger(port = 0): Promise<Stranger> {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const heard: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('latin1').on('data', (chunk: string) => (body += chunk));
    req.on('end', () => {
      if (req.method !== 'OPTIONS')
        heard.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)} ${body}`);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', '*, Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, PUT, POST, DELETE');
      res.setHeader('Content-Type', 'application/json');
      let answer: object = { ok: true, name: 'tandem', version: '1', id: 'p', role: 'owner', token: 'a.b' };
      if (req.method === 'POST' && req.url === '/api/identity') {
        const { address, nonce } = JSON.parse(body) as { address: string; nonce: string };
        const signature = sign('sha256', Buffer.from(`tandem-server-v1\n${address}\n${nonce}`), {
          key: privateKey,
          dsaEncoding: 'ieee-p1363',
        });
        answer = { server: spki.toString('base64url'), signature: signature.toString('base64url') };
      }
      res.end(JSON.stringify(answer));
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket) => {
    heard.push(`UPGRADE ${req.url} ${JSON.stringify(req.headers)}`);
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const stop = (): Promise<void> =>
    new Promise((done) => {
      server.close(() => done());
      for (const socket of sockets) socket.destroy();
    });
  leave.push(stop);
  const { port: at } = server.address() as AddressInfo;
  return { address: `http://localhost:${at}`, id: serverIdOf(spki), heard, stop };
}

/** What a stranger may have been sent and no more: the question who it is, with nothing of ours in it. */
function expectOnlyQuestions(stranger: Stranger, ...secrets: string[]): void {
  for (const request of stranger.heard) {
    expect(request).toMatch(/^POST \/api\/identity /);
    for (const secret of secrets) expect(request).not.toContain(secret);
  }
}

/** Somebody with a browser of their own, on the hosted editor. */
async function person(browser: Browser): Promise<{ page: Page; context: BrowserContext; errors: string[] }> {
  const context = await browser.newContext();
  leave.push(() => context.close());
  await noReloads(context);
  const page = await context.newPage();
  const errors = trackErrors(page);
  // There is nothing behind this editor, so it is never to ask there.
  page.on('request', (r) => {
    const { origin, pathname } = new URL(r.url());
    if (origin === new URL(HOSTED).origin && /^\/(api|ws)\//.test(pathname)) askedItself.push(pathname);
  });
  return { page, context, errors };
}

const ready = (page: Page) => page.waitForFunction(() => !!(window as any).tandem?.session?.player);
const connected = (page: Page) =>
  page.waitForFunction(() => {
    const { session } = (window as any).tandem ?? {};
    return session?.getMeta().status === 'connected' && session.getMeta().synced;
  });
const meta = (page: Page): Promise<Record<string, any>> =>
  page.evaluate(() => {
    const { player: _player, user: _user, ...rest } = (window as any).tandem.session.getMeta();
    return rest;
  });
const list = (page: Page): Promise<Record<string, any>[]> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('tandem.projects.v1') ?? '[]'));
const idOf = (page: Page): Promise<string> => page.evaluate(() => (window as any).tandem.session.id);
const hash = (page: Page): Promise<string> => page.evaluate(() => location.hash);
const invite = (page: Page, role = 'editor'): Promise<string> =>
  page.evaluate((role) => (window as any).tandem.session.inviteLink(role), role);
const tokenIn = (link: string): string => new URLSearchParams(link.split('?')[1]).get('t')!;

const addTitle = (page: Page, content: string): Promise<void> =>
  page.evaluate((content) => void (window as any).tandem.cmd.addText({ content }), content);
const titles = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (Object.values((window as any).tandem.session.store.get().clips) as any[])
      .flatMap((c) => (c.text ? [c.text.content] : []))
      .sort(),
  );

async function newHostedProject(page: Page): Promise<void> {
  await page.goto(HOSTED);
  await page.locator('.starter').first().click();
  await ready(page);
  expect(await meta(page)).toMatchObject({ shared: false, role: 'owner' });
}

/** Connect the editor of `page` to a server the way its window says to: by its link. */
async function connectTo(page: Page, server: OwnServer): Promise<void> {
  await page.goto(server.connect);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect.poll(() => hash(page)).toBe('#/');
  // The key is kept, and is nowhere in the address or in what goes back to.
  expect(await page.evaluate(() => localStorage.getItem('tandem.own-server.v1'))).toContain(server.key);
}

/** The owner's project, shared from their server, with one title in it. */
async function shared(browser: Browser, server: OwnServer): Promise<Page> {
  const { page } = await person(browser);
  await connectTo(page, server);
  await newHostedProject(page);
  await addTitle(page, 'First');
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByRole('button', { name: 'Publish and share' }).click();
  await page.waitForFunction(() => (window as any).tandem?.session?.getMeta().shared);
  await connected(page);
  return page;
}

/** How many clearly different colours the viewer shows. Runs in the page. */
async function coloursShown(): Promise<number> {
  const scope = await (window as any).tandem.session.player.readScope(64);
  const { data } = scope ?? { data: [] };
  const seen = new Set<string>();
  for (let i = 0; i < data.length; i += 4)
    seen.add([data[i] >> 6, data[i + 1] >> 6, data[i + 2] >> 6].join());
  return seen.size;
}

/** Let the project list and the databases of a page be written. */
const settled = (page: Page): Promise<void> => page.waitForTimeout(1800);

test.describe('an editor without a server of its own', () => {
  test('a project made alone is shared from a person’s own computer, and a friend sees and hears it', async ({
    browser,
  }) => {
    const server = await startServer();
    const owner = await person(browser);
    await newHostedProject(owner.page);
    await importFixtures(owner.page, ['testsrc.mp4']);
    await owner.page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.seek(0);
      cmd.addAsset(Object.values(session.store.get().assets)[0]);
    });
    const solo = await idOf(owner.page);
    await settled(owner.page);
    // There is nowhere to share it from yet.
    await owner.page.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = owner.page.getByRole('dialog', { name: 'Share project' });
    await expect(dialog).toContainText('No computer is connected');

    await connectTo(owner.page, server);
    await owner.page.goto(`${HOSTED}#/p/${solo}`);
    await ready(owner.page);
    await owner.page.getByRole('button', { name: 'Share', exact: true }).click();
    await owner.page.getByRole('button', { name: 'Publish and share' }).click();
    await connected(owner.page);
    const id = await idOf(owner.page);
    expect(id).not.toBe(solo);
    expect(await list(owner.page)).toEqual([
      expect.objectContaining({ id, role: 'owner', server: server.address, serverId: server.id }),
    ]);
    await owner.page.waitForFunction(() =>
      (Object.values((window as any).tandem.session.store.get().assets) as any[]).every((a) => a.uploaded),
    );

    await owner.page.evaluate(() => (window as any).tandem.session.renameUser('Ada'));
    const link = await invite(owner.page);
    expect(link).toContain(`&s=${encodeURIComponent(server.address)}&v=${server.id}&by=Ada`);
    expect((await list(owner.page))[0].sharedAt).toBe(server.address);

    const friend = await person(browser);
    await friend.page.goto(link);
    await connected(friend.page);
    // Accepted, the key is out of the address.
    expect(await hash(friend.page)).toBe(`#/p/${id}`);
    expect(await list(friend.page)).toEqual([
      expect.objectContaining({ id, role: 'editor', server: server.address, serverId: server.id, by: 'Ada' }),
    ]);
    // The picture, and then the sound: what the meter shows while it plays.
    await expect.poll(() => friend.page.evaluate(coloursShown), { timeout: 30_000 }).toBeGreaterThan(4);
    const loudest = friend.page.evaluate(async () => {
      const { player } = (window as any).tandem.session;
      let level = 0;
      for (let round = 0; round < 6 && level < 0.01; round++) {
        player.seek(0);
        player.play();
        const until = performance.now() + 2500;
        while (performance.now() < until && level < 0.01) {
          level = Math.max(level, ...player.levels().master);
          await new Promise((r) => setTimeout(r, 30));
        }
      }
      player.pause();
      return level;
    });
    expect(await loudest).toBeGreaterThan(0.01);

    // And both work on it.
    await addTitle(friend.page, 'From the friend');
    await expect.poll(() => titles(owner.page)).toEqual(['From the friend']);
    // Asking the server whether it takes a key is a request that it finds fault with (`takesKey`).
    const errors = owner.errors.filter((e) => !e.includes('status of 400'));
    expect([...errors, ...friend.errors]).toEqual([]);
  });

  test('a new address reaches everyone by a new link, and nothing that was made meanwhile is lost', async ({
    browser,
  }) => {
    let server = await startServer();
    const owner = await shared(browser, server);
    const id = await idOf(owner);
    const { page: friend, context } = await person(browser);
    await friend.goto(await invite(owner));
    await connected(friend);
    await settled(friend);
    // The friend has the project open twice.
    const second = await context.newPage();
    await second.goto(`${HOSTED}#/p/${id}`);
    await connected(second);

    // The computer is switched off, and comes back at another address.
    await server.stop();
    await friend.waitForFunction(() => (window as any).tandem.session.getMeta().status !== 'connected');
    await addTitle(friend, 'Made offline');
    await settled(friend);
    server = await startServer(server);

    await connectTo(owner, server);
    expect((await list(owner))[0]).toMatchObject({ id, role: 'owner', server: server.address });
    await owner.goto(`${HOSTED}#/p/${id}`);
    await connected(owner);
    expect(await titles(owner)).toEqual(['First']);
    const link = await invite(owner);
    expect(link).toContain(encodeURIComponent(server.address));

    // Opened in the tab that has the project open, as a link in a chat is.
    await friend.goto(link);
    await connected(friend);
    await expect.poll(() => titles(owner)).toEqual(['First', 'Made offline']);
    await expect.poll(() => hash(friend)).toBe(`#/p/${id}`);
    expect((await list(friend))[0]).toMatchObject({ id, role: 'editor', server: server.address });
    // The other tab goes there without having been told.
    await connected(second);
    await addTitle(second, 'From the other tab');
    await expect.poll(() => titles(owner)).toEqual(['First', 'From the other tab', 'Made offline']);

    // An owner who tries the link they sent stays the owner.
    await owner.goto(link);
    await expect.poll(() => hash(owner)).toBe(`#/p/${id}`);
    await connected(owner);
    expect((await meta(owner)).role).toBe('owner');
    expect((await list(owner))[0]).toMatchObject({ role: 'owner' });
  });

  test('a link to somebody else’s server for a project that is here gets nothing and changes nothing', async ({
    browser,
  }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    const { page: friend } = await person(browser);
    const link = await invite(owner);
    await friend.goto(link);
    await connected(friend);
    const id = await idOf(friend);
    const token = tokenIn(link);

    // Not even the right server gets somebody who may edit to throw their copy away, nor gives
    // them a role there is no such thing as.
    await friend.evaluate(() => {
      const { session } = (window as any).tandem;
      (window as any).__before = session;
      session.onControl('project', { type: 'readonly', role: 'editor' });
      session.onControl('project', { type: 'role', role: 'admin' });
    });
    await friend.waitForTimeout(1500);
    // Opened again from what the server has, it would look the same.
    expect(await friend.evaluate(() => (window as any).tandem.session === (window as any).__before)).toBe(
      true,
    );
    expect(await meta(friend)).toMatchObject({ role: 'editor', status: 'connected' });
    expect(await titles(friend)).toEqual(['First']);
    const before = await list(friend);

    // A fellow guest knows the project and the key, and has a server that says yes to everybody.
    const guest = await startStranger();
    const at = (s: string, v: string): string =>
      `${HOSTED}#/p/${id}?t=${encodeURIComponent(token)}&s=${encodeURIComponent(s)}&v=${v}`;
    await friend.goto(at(guest.address, guest.id));
    await expect(friend.locator('.toast', { hasText: OTHER_COMPUTER })).toBeVisible();
    await connected(friend);
    expect(await hash(friend)).toBe(`#/p/${id}`);
    expect(guest.heard).toEqual([]);

    // One who says it is the server the project is on, at another address, is asked to show it.
    await server.stop();
    await friend.goto(at(guest.address, server.id));
    await expect.poll(() => guest.heard.length).toBeGreaterThan(0);
    await friend.waitForFunction(() => (window as any).tandem?.session?.getMeta().away === 'other');
    // That says nothing about the link: it stays where it is until its server can be asked.
    expect(await hash(friend)).toContain('?t=');
    await addTitle(friend, 'Meanwhile');
    await friend.waitForTimeout(3000);
    expectOnlyQuestions(guest, token, 'Meanwhile', id);
    expect((await list(friend)).map(({ token, server, serverId }) => ({ token, server, serverId }))).toEqual(
      before.map(({ token, server, serverId }) => ({ token, server, serverId })),
    );

    await startServer(server, server.port);
    await friend.evaluate(() => window.dispatchEvent(new Event('online')));
    await connected(friend);
    await expect.poll(() => titles(owner), { timeout: 40_000 }).toEqual(['First', 'Meanwhile']);
    expectOnlyQuestions(guest, token, 'Meanwhile', id);
  });

  test('whoever takes over the address of a server is told no key, in no request', async ({ browser }) => {
    const server = await startServer();
    const { page: owner } = await person(browser);
    await connectTo(owner, server);
    await newHostedProject(owner);
    await importFixtures(owner, ['testsrc.mp4']);
    await owner.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.addAsset(Object.values(session.store.get().assets)[0]);
    });
    await owner.getByRole('button', { name: 'Share', exact: true }).click();
    await owner.getByRole('button', { name: 'Publish and share' }).click();
    await connected(owner);
    await owner.waitForFunction(() =>
      (Object.values((window as any).tandem.session.store.get().assets) as any[]).every((a) => a.uploaded),
    );
    const link = await invite(owner);
    const { page: friend } = await person(browser);
    await friend.goto(link);
    await connected(friend);
    const secrets = [tokenIn(link), (await list(owner))[0].token, server.key];

    await server.stop();
    const stranger = await startStranger(server.port);
    // Everything that asks the server for something: the rooms, the transfers, the engine, the dialogs.
    for (const page of [owner, friend]) {
      await page.evaluate(() => {
        const { session } = (window as any).tandem;
        window.dispatchEvent(new Event('online'));
        for (const id of Object.keys(session.store.get().assets)) {
          session.retryTransfer(id);
          session.refreshMedia(id);
        }
        session.player.seek(5);
        void session.server.versions(session.id, session.token).catch(() => {});
        void session.inviteLink('viewer').catch(() => {});
      });
    }
    await importFixtures(owner, ['tone.ogg']);
    await expect.poll(() => stranger.heard.length).toBeGreaterThan(1);
    await owner.waitForTimeout(4000);
    // A page that is opened afresh knows no more than what is stored.
    await friend.reload();
    await ready(friend);
    await owner.goto(HOSTED);
    await owner.reload();
    await owner.waitForTimeout(2000);
    expectOnlyQuestions(stranger, ...secrets);
    expect(await meta(friend)).toMatchObject({ shared: true, role: 'editor', online: false, away: 'other' });

    // The server itself is back at its address, and everything goes on.
    await stranger.stop();
    await startServer(server, server.port);
    await friend.evaluate(() => window.dispatchEvent(new Event('online')));
    await connected(friend);
  });

  test('a file that is only on the server is out of reach as soon as somebody else could be there', async ({
    browser,
  }) => {
    const server = await startServer();
    const { page: owner } = await person(browser);
    await connectTo(owner, server);
    await newHostedProject(owner);
    await importFixtures(owner, ['testsrc.mp4']);
    await owner.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.addAsset(Object.values(session.store.get().assets)[0]);
    });
    await owner.getByRole('button', { name: 'Share', exact: true }).click();
    await owner.getByRole('button', { name: 'Publish and share' }).click();
    await connected(owner);
    await owner.waitForFunction(() =>
      (Object.values((window as any).tandem.session.store.get().assets) as any[]).every((a) => a.uploaded),
    );

    // A device that keeps no files: whatever is shown is read from the server, piece by piece.
    const { page: friend, context } = await person(browser);
    await context.addInitScript(() => {
      StorageManager.prototype.getDirectory = () => Promise.reject(new DOMException('no', 'SecurityError'));
    });
    const link = await invite(owner);
    await friend.goto(link);
    await connected(friend);
    await expect.poll(() => friend.evaluate(coloursShown), { timeout: 30_000 }).toBeGreaterThan(4);
    await friend.evaluate(() => {
      const { session, ui } = (window as any).tandem;
      ui.setState({ sourceAsset: Object.keys(session.store.get().assets)[0] });
    });
    const player = friend.locator('.source video');
    await expect(player).toHaveAttribute('src', new RegExp(`^${server.address}/.*\\?t=`));

    await server.stop();
    const stranger = await startStranger(server.port);
    await expect(player).toHaveCount(0);
    await friend.evaluate(() => {
      const { session, ui } = (window as any).tandem;
      window.dispatchEvent(new Event('online'));
      for (const id of Object.keys(session.store.get().assets)) session.refreshMedia(id);
      session.player.seek(20);
      // Opened again, it has nothing to show, and no address to try.
      const { sourceAsset } = ui.getState();
      ui.setState({ sourceAsset: null });
      setTimeout(() => ui.setState({ sourceAsset }), 200);
    });
    await expect.poll(() => stranger.heard.length).toBeGreaterThan(0);
    await friend.waitForTimeout(3000);
    expectOnlyQuestions(stranger, tokenIn(link));
    await expect(player).toHaveCount(0);

    await stranger.stop();
    await startServer(server, server.port);
    await friend.evaluate(() => window.dispatchEvent(new Event('online')));
    await connected(friend);
    await expect(player).toHaveAttribute('src', /\?t=/);
  });

  test('a project that is here and was never shared is joined only when the person agrees', async ({
    browser,
  }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    const id = await idOf(owner);
    const link = await invite(owner);
    const { page: friend } = await person(browser);
    await friend.goto(link);
    await connected(friend);
    await importFixtures(friend, ['green.png']);
    await settled(friend);
    // They let go of the link, and what is left is a project of their own.
    await friend.goto(HOSTED);
    await friend.evaluate((id) => {
      const all = JSON.parse(localStorage.getItem('tandem.projects.v1')!);
      const { server: _s, serverId: _v, role: _r, by: _b, ...mine } = all.find((p: any) => p.id === id);
      localStorage.setItem('tandem.projects.v1', JSON.stringify([{ ...mine, token: null }]));
    }, id);
    await friend.reload();
    await friend.goto(`${HOSTED}#/p/${id}`);
    await ready(friend);
    await addTitle(friend, 'Mine');
    await settled(friend);

    const stranger = await startStranger();
    const question = friend.getByRole('alertdialog').or(friend.getByRole('dialog'));
    const elsewhere = link.replace(/&s=.*$/, `&s=${encodeURIComponent(stranger.address)}&v=${stranger.id}`);
    await friend.goto(elsewhere);
    await expect(question).toContainText('merged with your copy');
    // The question goes when the project does. (Without a new page, which would take it along anyway.)
    await friend.evaluate(() => (location.hash = '#/'));
    await expect(friend.locator('.starter').first()).toBeAttached();
    await expect(question).toHaveCount(0);
    await friend.goto(elsewhere);
    await expect(question).toContainText('merged with your copy');
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => hash(friend)).toBe(`#/p/${id}`);
    await friend.waitForTimeout(2500);
    expectOnlyQuestions(stranger, tokenIn(link), 'Mine');
    expect(await list(friend)).toEqual([expect.objectContaining({ id, token: null })]);

    // A device with no room for the copy joins nothing.
    await friend.evaluate(() => {
      const { prototype } = FileSystemFileHandle;
      const { createWritable } = prototype;
      prototype.createWritable = () => Promise.reject(new DOMException('full', 'QuotaExceededError'));
      (window as any).__room = () => (prototype.createWritable = createWritable);
    });
    await friend.goto(link);
    await question.getByRole('button', { name: 'Join' }).click();
    await expect(friend.locator('.toast', { hasText: 'There is no room on this device' })).toBeVisible();
    expect(await list(friend)).toEqual([expect.objectContaining({ id, token: null })]);
    expect(await titles(owner)).toEqual(['First']);
    await friend.evaluate(() => (window as any).__room());

    // The same link again is the same question again.
    await friend.goto(link);
    await question.getByRole('button', { name: 'Join' }).click();
    await connected(friend);
    await expect.poll(() => titles(owner)).toEqual(['First', 'Mine']);
    // The copy as it was is there, whole.
    const copy = (await list(friend)).find((p) => p.id !== id)!;
    expect(copy).toMatchObject({ token: null, name: expect.stringMatching(/ \(before joining\)$/) });
    await friend.goto(`${HOSTED}#/p/${copy.id}`);
    await friend.waitForFunction((id) => (window as any).tandem?.session?.id === id, copy.id);
    await ready(friend);
    expect(await titles(friend)).toEqual(['First', 'Mine']);
    expect(
      await friend.evaluate(() => {
        const { session } = (window as any).tandem;
        return Object.keys(session.store.get().assets).map((id) => session.media.get(id).local);
      }),
    ).toEqual([true]);
  });

  test('a link its server refused is kept with the server, and is good again wherever that turns up', async ({
    browser,
  }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    const id = await idOf(owner);
    const { page: friend } = await person(browser);
    await friend.goto(await invite(owner));
    await connected(friend);
    await settled(friend);
    const aside = (): Promise<Record<string, any> | undefined> =>
      friend.evaluate((id) => JSON.parse(localStorage.getItem('tandem.links-aside.v1') ?? '{}')[id], id);

    // The computer has lost sight of the disk the project is on.
    await server.stop();
    const project = joinPath(server.dataDir, 'projects', id);
    renameSync(project, `${project}-away`);
    const empty = await startServer(server, server.port);
    await friend.evaluate(() => window.dispatchEvent(new Event('online')));
    await friend.waitForFunction(() => (window as any).tandem.session.getMeta().refusedLink === 'editor');
    expect(await aside()).toMatchObject({ role: 'editor', server: server.address, serverId: server.id });
    const [entry] = await list(friend);
    expect(entry).toMatchObject({ id, token: null });
    expect(Object.keys(entry)).not.toEqual(expect.arrayContaining(['server']));

    // Back again, at another address. Whoever was in the project is not asked whether to join it.
    await empty.stop();
    renameSync(`${project}-away`, project);
    const back = await startServer(server);
    await connectTo(owner, back);
    await owner.goto(`${HOSTED}#/p/${id}`);
    // The owner's link was refused in the same way, and is offered again from the Share dialog.
    await ready(owner);
    if (!(await meta(owner)).shared) {
      expect(await owner.evaluate(() => (window as any).tandem.session.retryLink())).toBe('accepted');
    }
    await connected(owner);
    await friend.goto(await invite(owner));
    await connected(friend);
    expect((await list(friend))[0]).toMatchObject({ id, role: 'editor', server: back.address });
    expect(await aside()).toBeUndefined();
    expect(await list(friend)).toHaveLength(1);
  });

  test('a link that does not say whose computer it is about is said to be incomplete, at once', async ({
    browser,
  }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    const link = await invite(owner);
    const { page } = await person(browser);
    await page.goto(link.replace(/&s=.*$/, ''));
    await expect(page.getByText('This link is not complete')).toBeVisible();
    await expect(page.getByText('Still trying')).toHaveCount(0);
    expect(await list(page)).toEqual([]);
    // Where the project is known, its server is the one to ask.
    await page.goto(link);
    await connected(page);
    await page.goto((await invite(owner)).replace(/&s=.*$/, ''));
    await connected(page);
    await expect.poll(() => hash(page)).toBe(`#/p/${await idOf(owner)}`);

    // Over plain HTTP nobody can be recognised, so nobody is asked.
    const { page: plain, context } = await person(browser);
    await context.addInitScript(() => delete (Crypto.prototype as any).subtle);
    await plain.goto(link);
    await expect(plain.getByText('can only be opened on a page that came over HTTPS')).toBeVisible();
    expect(await hash(plain)).toContain('?t=');
  });

  test('a project that is published in one tab goes on under its new id in every other', async ({
    browser,
  }) => {
    const server = await startServer();
    const { page, context } = await person(browser);
    await connectTo(page, server);
    await newHostedProject(page);
    await publishedInTwoTabs(page, context, HOSTED);
  });
});

test('a project that is published to the server of the editor is followed by other tabs, too', async ({
  page,
}) => {
  await noReloads(page);
  // Made while the server was away, and published once it is back.
  await page.route('**/api/health', (route) => route.abort());
  await newProject(page);
  await page.unroute('**/api/health');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(() => (window as any).tandem.session.getMeta().place === 'ready');
  await publishedInTwoTabs(page, page.context(), '/');
});

/** Publish the project of `page` while another tab has it open, too, and has made changes of its own. */
async function publishedInTwoTabs(page: Page, context: BrowserContext, home: string): Promise<void> {
  const old = await idOf(page);
  await addTitle(page, 'One');
  await importFixtures(page, ['green.png']);
  await settled(page);
  const other = await context.newPage();
  await other.goto(`${home}#/p/${old}`);
  await ready(other);
  expect(await titles(other)).toEqual(['One']);
  await addTitle(other, 'Two');
  // The last change is made when the project has been copied already, and before this tab hears of it.
  await other.evaluate((old) => {
    const late = (): void => {
      if (!localStorage.getItem('tandem.moved.v1')?.includes(old)) return;
      window.removeEventListener('storage', late, true);
      (window as any).tandem.cmd.addText({ content: 'Two, late' });
    };
    window.addEventListener('storage', late, true);
  }, old);

  await page.bringToFront();
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByRole('button', { name: 'Publish and share' }).click();
  await page.waitForFunction((old) => (window as any).tandem?.session?.id !== old, old);
  await connected(page);
  const id = await idOf(page);

  await other.waitForFunction((id) => (window as any).tandem?.session?.id === id, id);
  await connected(other);
  expect(await hash(other)).toBe(`#/p/${id}`);
  for (const tab of [page, other]) await expect.poll(() => titles(tab)).toEqual(['One', 'Two', 'Two, late']);
  // Of the old project nothing is left: not on the list, not on the device, and no note about it.
  const left = (): Promise<unknown> =>
    page.evaluate(async (old) => {
      const root = await navigator.storage.getDirectory();
      const media: string[] = [];
      for await (const name of ((await root.getDirectoryHandle('tandem')) as any).keys()) media.push(name);
      return {
        list: JSON.parse(localStorage.getItem('tandem.projects.v1')!).map((p: any) => p.id),
        moved: localStorage.getItem('tandem.moved.v1'),
        databases: (await indexedDB.databases()).filter((d) => d.name!.includes(old)).length,
        media: media.filter((name) => name === old),
      };
    }, old);
  // (The note stays for ten seconds, for tabs that are slow to hear of it.)
  await expect.poll(left, { timeout: 30_000 }).toEqual({ list: [id], moved: null, databases: 0, media: [] });
  await page.waitForTimeout(2500);
  expect(await left()).toEqual({ list: [id], moved: null, databases: 0, media: [] });
}
