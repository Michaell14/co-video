/**
 * The hosted editor, which has no server of its own, and the servers people run on their computers:
 * real ones, each with a data directory and a port of its own, and strangers that answer in their
 * place and write down what they are told.
 */
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from '@playwright/test';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join as joinPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { noReloads, trackErrors } from './helpers';

const EDITOR_PORT = Number(process.env.TANDEM_E2E_EDITOR_PORT ?? 5273);
export const HOSTED = `http://localhost:${Number(process.env.TANDEM_E2E_HOSTED_PORT ?? EDITOR_PORT + 100)}/`;
/**
 * The same editor under a name that is not this computer's, as far as the editor goes by it: there it
 * minds what the browser says about programs on this computer, as on the website. To Chromium every
 * name under `localhost` is this computer, so nothing is asked in earnest. See `localAnswer`.
 */
export const WEBSITE = HOSTED.replace('//localhost', '//editor.localhost');
const SERVER_DIR = joinPath(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'server');

/** What a test has started and opened, to be put away when it is over, however it ends. */
const leave: (() => Promise<unknown> | void)[] = [];
/** What pages of the hosted editor asked of the place they came from. */
const askedItself: string[] = [];

/** To be called once by every file that uses what is in here: it puts away what each test leaves. */
export function putAwayAfterEach(): void {
  test.afterEach(async () => {
    for (const go of leave.splice(0).reverse()) await go();
    expect(askedItself.splice(0)).toEqual([]);
  });
}

export function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createNetServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

export interface OwnServer {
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

/**
 * Somebody's own server. With `again`, the same one as before: on another port, or on the one named.
 * `outside` is the address other people reach it at, where that is not the one it has here, and
 * `editor` the address of the editor it lets in.
 */
export async function startServer(
  again?: OwnServer,
  port?: number,
  outside?: string,
  editor = HOSTED,
): Promise<OwnServer> {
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
      PUBLIC_URL: outside ?? address,
      TANDEM_CREATE_KEY: key,
      CORS_ORIGIN: new URL(editor).origin,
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
  const link = `${editor}#/connect?l=${at}&k=${key}&v=${id}`;
  return { address, port: at, id, key, dataDir, connect: link, stop };
}

const serverIdOf = (spki: Buffer): string =>
  createHash('sha256').update(spki).digest().subarray(0, 16).toString('base64url');

export interface Tunnel {
  address: string;
  stop(): Promise<void>;
}

/** What a tunnel does: whoever comes to `port` is led on to `to`, a port of this computer. */
export async function startTunnel(port: number, to: number): Promise<Tunnel> {
  const open = new Set<Socket>();
  const outside = createNetServer((visitor) => {
    const inside = connect(to, '127.0.0.1');
    for (const [socket, other] of [
      [visitor, inside],
      [inside, visitor],
    ]) {
      open.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => (open.delete(socket), other.destroy()));
    }
    visitor.pipe(inside).pipe(visitor);
  });
  await new Promise<void>((resolve, reject) => {
    outside.once('error', reject);
    outside.listen(port, '127.0.0.1', resolve);
  });
  const stop = (): Promise<void> =>
    new Promise((done) => {
      outside.close(() => done());
      for (const socket of open) socket.destroy();
    });
  leave.push(stop);
  return { address: `http://localhost:${port}`, stop };
}

export interface Stranger {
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
export async function startStranger(port = 0): Promise<Stranger> {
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
export function expectOnlyQuestions(stranger: Stranger, ...secrets: string[]): void {
  for (const request of stranger.heard) {
    expect(request).toMatch(/^POST \/api\/identity /);
    for (const secret of secrets) expect(request).not.toContain(secret);
  }
}

/** Somebody with a browser of their own, on the hosted editor. */
export async function person(
  browser: Browser,
  options?: BrowserContextOptions,
): Promise<{ page: Page; context: BrowserContext; errors: string[] }> {
  const context = await browser.newContext(options);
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

/**
 * Have the browser say `state` when it is asked about programs on this computer, and go on to another
 * answer with `answerLocal`. The question itself is part of the browser and not of a page: a
 * test cannot see it, nor press Allow. Meanwhile requests to this computer wait, as they do for a
 * real question, and after a no they fail. They fail as well when it is closed without an answer
 * (`closeQuestion`), and the browser has none to give then.
 */
export async function localAnswer(page: Page, state: 'prompt' | 'granted' | 'denied'): Promise<void> {
  await page.addInitScript((state) => {
    const w = window as any;
    const status = Object.assign(new EventTarget(), { state: state as string, onchange: null });
    let waiting: { go: () => void; fail: (err: Error) => void }[] = [];
    w.__local = (next: string) => {
      status.state = next;
      status.dispatchEvent(new Event('change'));
      for (const { go } of waiting.splice(0)) go();
    };
    w.__close = () => {
      for (const { fail } of waiting.splice(0)) fail(new TypeError('Failed to fetch'));
    };
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = ((what: { name: string }) =>
      what.name === 'loopback-network' ? Promise.resolve(status) : query(what as any)) as any;
    const real = window.fetch;
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (/^http:\/\/localhost:/.test(url)) {
        const signal = init?.signal;
        while (status.state === 'prompt') {
          w.__asked = true;
          await new Promise<void>((resolve, reject) => {
            waiting.push({ go: resolve, fail: reject });
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        }
        if (status.state === 'denied') throw new TypeError('Failed to fetch');
      }
      return real(input, init);
    };
  }, state);
}

/** The person answers the browser's question, or changes the setting. */
export const answerLocal = (page: Page, state: 'granted' | 'denied'): Promise<void> =>
  page.evaluate((state) => (window as any).__local(state), state);

/** The person closes the question and gives no answer. A program that is not there looks the same. */
export const closeQuestion = (page: Page): Promise<void> => page.evaluate(() => (window as any).__close());

const SHOTS = process.env.TANDEM_SHOTS;

/**
 * Take a picture of a screen, for whoever works on it, into the folder TANDEM_SHOTS names. Without
 * that it does nothing. A window of a small laptop and one of an ordinary screen, or the phone it is.
 */
export async function look(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  const before = page.viewportSize()!;
  const sizes =
    before.width < 500
      ? [before]
      : [
          { width: 1366, height: 650 },
          { width: 1440, height: 900 },
        ];
  for (const size of sizes) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${name}-${size.width}.png` });
  }
  await page.setViewportSize(before);
}

/** Somebody whose browser lets a page use the clipboard, which a headless one is not asked about. */
export async function somebody(
  browser: Browser,
  options?: BrowserContextOptions,
): Promise<{ page: Page; context: BrowserContext }> {
  const { page, context } = await person(browser, options);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  return { page, context };
}
export const clipboard = (page: Page): Promise<string> => page.evaluate(() => navigator.clipboard.readText());

export const heading = (page: Page, name: string | RegExp): Locator =>
  page.getByRole('heading', { level: 1, name });
export const dialog = (page: Page, name: string | RegExp): Locator => page.getByRole('dialog', { name });
export const button = (within: Page | Locator, name: string | RegExp): Locator =>
  within.getByRole('button', { name, exact: typeof name === 'string' });
export const openShare = (page: Page): Promise<void> => button(page, 'Share').click();

/** Give the person at `page` a name, as they can in their profile. */
export const rename = (page: Page, name: string): Promise<void> =>
  page.evaluate((name) => (window as any).tandem.session.renameUser(name), name);
export const nameProject = (page: Page, name: string): Promise<void> =>
  page.evaluate((name) => (window as any).tandem.cmd.renameProject(name), name);

export const ready = (page: Page) => page.waitForFunction(() => !!(window as any).tandem?.session?.player);
export const connected = (page: Page) =>
  page.waitForFunction(() => {
    const { session } = (window as any).tandem ?? {};
    return session?.getMeta().status === 'connected' && session.getMeta().synced;
  });
export const meta = (page: Page): Promise<Record<string, any>> =>
  page.evaluate(() => {
    const { player: _player, user: _user, ...rest } = (window as any).tandem.session.getMeta();
    return rest;
  });
export const list = (page: Page): Promise<Record<string, any>[]> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('tandem.projects.v1') ?? '[]'));
export const idOf = (page: Page): Promise<string> => page.evaluate(() => (window as any).tandem.session.id);
export const hash = (page: Page): Promise<string> => page.evaluate(() => location.hash);
export const invite = (page: Page, role = 'editor'): Promise<string> =>
  page.evaluate((role) => (window as any).tandem.session.inviteLink(role), role);
export const tokenIn = (link: string): string => new URLSearchParams(link.split('?')[1]).get('t')!;

export const addTitle = (page: Page, content: string): Promise<void> =>
  page.evaluate((content) => void (window as any).tandem.cmd.addText({ content }), content);
export const titles = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (Object.values((window as any).tandem.session.store.get().clips) as any[])
      .flatMap((c) => (c.text ? [c.text.content] : []))
      .sort(),
  );

export async function newHostedProject(page: Page): Promise<void> {
  await page.goto(HOSTED);
  await page.locator('.starter').first().click();
  await ready(page);
  expect(await meta(page)).toMatchObject({ shared: false, role: 'owner' });
}

/** Connect the editor of `page` to a server the way its window says to: by its link. */
export async function connectTo(page: Page, server: OwnServer): Promise<void> {
  await page.goto(server.connect);
  // A server this browser has the key of already, at another address by now, takes no press.
  const known = await page.evaluate(() => localStorage.getItem('tandem.own-server.v1'));
  if (!known?.includes(server.id)) await button(page, 'Connect').click();
  await expect(heading(page, 'Your computer is connected')).toBeVisible();
  await expect.poll(() => hash(page)).toBe('#/connect');
  // The key is kept, and is nowhere in the address or in what goes back to.
  expect(await page.evaluate(() => localStorage.getItem('tandem.own-server.v1'))).toContain(server.key);
}

/** Share the open project, from the Share dialog of a connected editor. It is open again after that. */
export async function shareThis(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Share this project' }).click();
  await page.waitForFunction(() => (window as any).tandem?.session?.getMeta().shared);
  await connected(page);
  await expect(page.getByLabel('Share link')).toHaveValue(/#\/p\/[\w-]+\?t=/);
}

/** The owner's project, shared from their server, with one title in it. */
export async function shared(browser: Browser, server: OwnServer): Promise<Page> {
  const { page } = await person(browser);
  await connectTo(page, server);
  await newHostedProject(page);
  await addTitle(page, 'First');
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await shareThis(page);
  await page.keyboard.press('Escape');
  return page;
}

/** How many clearly different colours the viewer shows. Runs in the page. */
export async function coloursShown(): Promise<number> {
  const scope = await (window as any).tandem.session.player.readScope(64);
  const { data } = scope ?? { data: [] };
  const seen = new Set<string>();
  for (let i = 0; i < data.length; i += 4)
    seen.add([data[i] >> 6, data[i + 1] >> 6, data[i + 2] >> 6].join());
  return seen.size;
}

/** Let the project list and the databases of a page be written. */
export const settled = (page: Page): Promise<void> => page.waitForTimeout(1800);

/** The question before a project of this device is merged with what is on a server. */
export const question = (page: Page) => page.getByRole('alertdialog').or(page.getByRole('dialog'));

/** Which of the project's files are on this device. */
export const kept = (page: Page): Promise<boolean[]> =>
  page.evaluate(() => {
    const { session } = (window as any).tandem;
    return Object.keys(session.store.get().assets).map((id) => session.media.get(id).local);
  });

/**
 * Let go of the link to the project of `page`, as a person can: what is left of it is a project of
 * this device. The page is then on the home screen.
 */
export async function letGo(page: Page, id: string): Promise<void> {
  await page.goto(HOSTED);
  await page.evaluate((id) => {
    const all = JSON.parse(localStorage.getItem('tandem.projects.v1')!);
    const { server: _s, serverId: _v, role: _r, by: _b, ...mine } = all.find((p: any) => p.id === id);
    localStorage.setItem('tandem.projects.v1', JSON.stringify([{ ...mine, token: null }]));
  }, id);
  await page.reload();
}
