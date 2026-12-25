/**
 * The hosted build by itself, with nobody sharing anything: the website and its links, the editor
 * below it, its worker, a deploy, and an address that is not there.
 */
import { expect, test, type Page } from '@playwright/test';
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { watch } from '../watch';
import { builtSite, certificate, HOST, PORT, SITE } from './build';
import { startPages, type Pages } from './pages';

const EDITOR = `${SITE}app/`;

/**
 * The editor of this branch still takes `none` for the address of a server and looks for it. It
 * does not once it works with a server per project, and this goes away then.
 */
const notYet = (url: URL): boolean => url.pathname.endsWith('/none/api/health');

let pages: Pages;
test.beforeAll(async () => {
  pages = await startPages({
    dir: builtSite(),
    host: HOST,
    port: PORT,
    certificate: certificate(),
  });
});
test.afterAll(() => pages.close());
test.beforeEach(() => {
  pages.publish(builtSite());
  pages.requests.length = 0;
});

async function editorOpen(page: Page): Promise<void> {
  await expect(page.locator('.tl')).toBeVisible({ timeout: 30_000 });
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
}

/** The worker is in charge once its files are all there: only then can the network go. */
const workerInCharge = (page: Page) =>
  page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');

/** Asks as the page would. Node does not know the name the site has here, only browsers do. */
const ask = (page: Page, url: string): Promise<{ status: number; type: string | null; body: string }> =>
  page.evaluate(async (at) => {
    const answer = await fetch(at);
    return {
      status: answer.status,
      type: answer.headers.get('content-type'),
      body: await answer.text(),
    };
  }, url);

const caches = (page: Page): Promise<string[]> => page.evaluate(() => window.caches.keys());

/**
 * The build after this one, made in `dir`. All of its code has changed, so all of its files have
 * other names, and the old names are gone from the host.
 */
function nextBuild(dir: string, version: string, nextVersion: string): string {
  cpSync(builtSite(), dir, { recursive: true });
  const assets = join(dir, 'app/assets');
  const code = readdirSync(assets).filter((name) => name.endsWith('.js'));
  const renamed = (text: string): string =>
    code.reduce((done, name) => done.replaceAll(name, name.replace(/\.js$/, '-next.js')), text);
  for (const name of code) {
    writeFileSync(join(assets, renamed(name)), renamed(readFileSync(join(assets, name), 'utf8')));
    rmSync(join(assets, name));
  }
  const html = join(dir, 'app/index.html');
  writeFileSync(html, renamed(readFileSync(html, 'utf8')));
  const worker = join(dir, 'app/sw.js');
  writeFileSync(worker, renamed(readFileSync(worker, 'utf8')).replace(version, nextVersion));
  return dir;
}

test('the website stands below its path, and every link on it leads somewhere', async ({ page, context }) => {
  const { problems } = await watch(context, notYet);
  await page.goto(SITE);
  await expect(page).toHaveTitle(/Tandem/);
  // The lower part of the page is made when it is reached.
  await page.keyboard.press('End');
  await expect(page.locator('footer')).toBeAttached();
  await page.locator('footer').scrollIntoViewIfNeeded();

  const links = await page
    .locator('a[href]')
    .evaluateAll((all) =>
      all.map((a) => ({ text: a.textContent!.trim(), href: (a as HTMLAnchorElement).href })),
    );
  expect(links.length).toBeGreaterThan(10);
  for (const { text, href } of links) {
    const url = new URL(href);
    if (url.origin !== new URL(SITE).origin) {
      // Not asked: a test reaches nothing outside this computer.
      expect(href, text).toMatch(/^https:\/\/github\.com\/michaell14\/co-video(\/|$)/i);
    } else if (url.hash) {
      expect(href.startsWith(`${SITE}#`), `${text}: ${href}`).toBe(true);
      await expect(page.locator(`[id="${url.hash.slice(1)}"]`), `${text}: ${href}`).toBeAttached();
    } else {
      expect((await ask(page, href)).status, `${text}: ${href}`).toBe(200);
    }
  }

  // Whoever makes a preview of a link asks for the picture by the address that stands there.
  for (const at of [SITE, EDITOR]) {
    const html = (await ask(page, at)).body;
    const pictures = [
      ...html.matchAll(/<meta (?:property|name)="(?:og|twitter):image" content="([^"]+)"/g),
    ].map((m) => m[1]!);
    expect(pictures.length, at).toBeGreaterThan(0);
    for (const picture of pictures) {
      expect(picture).toBe(`${SITE}og.jpg`);
      expect(await ask(page, picture)).toMatchObject({ status: 200, type: 'image/jpeg' });
    }
  }

  await page.keyboard.press('Home');
  await page.getByRole('link', { name: 'Open the editor' }).first().click();
  await expect(page.locator('.home__hero')).toBeVisible();
  expect(page.url().replace(/#.*$/, '')).toBe(EDITOR);
  expect(problems).toEqual([]);
});

test('the editor’s policy comes with the page and holds', async ({ page }) => {
  const answer = await page.goto(EDITOR);
  // There is no header it could come from.
  expect(answer!.headers()['content-security-policy']).toBeUndefined();
  const first = await page.evaluate(() => document.head.firstElementChild!.outerHTML);
  expect(first).toContain('http-equiv="Content-Security-Policy"');
  // A script somebody managed to write into the page does not run.
  const ran = await page.evaluate(async () => {
    const script = document.createElement('script');
    script.textContent = 'window.injected = true';
    document.body.append(script);
    await new Promise((r) => setTimeout(r, 50));
    return 'injected' in window;
  });
  expect(ran).toBe(false);
});

test('the editor works by itself, under its policy, and opens again with no network', async ({
  page,
  context,
}) => {
  const { problems, offline } = await watch(context, notYet);
  await page.goto(EDITOR);
  await page.locator('.starter').first().click();
  await editorOpen(page);
  await page.evaluate(() => void (window as any).tandem.cmd.loadSample());
  await expect(page.locator('.clip')).toHaveCount(5, { timeout: 60_000 });
  const played = await page.evaluate(async () => {
    const { player } = (window as any).tandem.session;
    const from = player.getFrame();
    player.play();
    await new Promise((r) => setTimeout(r, 1500));
    player.pause();
    return player.getFrame() - from;
  });
  expect(played).toBeGreaterThan(10);

  await workerInCharge(page);
  expect(await caches(page)).toEqual([expect.stringMatching(/^tandem-\/co-video\/app\/-[0-9a-f]{12}$/)]);
  const project = page.url();
  // The browser's own cache lets go of everything after ten minutes: only the worker's counts.
  await (await context.newCDPSession(page)).send('Network.clearBrowserCache');
  await offline(true);
  await page.goto(EDITOR);
  await expect(page.locator('.home__hero')).toBeVisible();
  await page.goto(project);
  await editorOpen(page);
  await expect(page.locator('.clip')).toHaveCount(5);
  await offline(false);
  expect(problems).toEqual([]);
});

test('a page that the worker missed as it started gets into its care all the same', async ({
  page,
  context,
}) => {
  await page.goto(EDITOR);
  await workerInCharge(page);
  // Loaded past the worker, as the browser does it for Shift and Reload: the page is in the state of
  // one that was being loaded while the worker started, which cannot be timed.
  const devtools = await context.newCDPSession(page);
  await Promise.all([page.waitForEvent('load'), devtools.send('Page.reload', { ignoreCache: true })]);
  await workerInCharge(page);
});

test('a deploy reaches somebody who was here a moment ago, and leaves other editors’ caches alone', async ({
  page,
  context,
}, info) => {
  const { problems } = await watch(context, notYet);
  await page.goto(EDITOR);
  await expect(page.locator('.home__hero')).toBeVisible();
  await workerInCharge(page);
  const [before] = await caches(page);
  // What an editor from before the path was part of the name has left here, and one of another
  // project page of the same account.
  await page.evaluate(async (editor) => {
    const mine = await window.caches.open('tandem-0123456789ab');
    await mine.put(editor, new Response('from long ago', { headers: { 'content-type': 'text/html' } }));
    const other = await window.caches.open('tandem-ba9876543210');
    await other.put(new URL('/other/app/', editor).href, new Response('another editor'));
  }, EDITOR);

  const version = before!.slice(-12);
  const next = nextBuild(info.outputPath('next'), version, '0123456789ab');
  pages.publish(next);

  // Opened again within the ten minutes in which the browser may keep the page from before.
  await page.goto('about:blank');
  await page.goto(EDITOR);
  await expect(page.locator('.home__hero')).toBeVisible();
  expect(await page.evaluate(() => document.querySelector<HTMLScriptElement>('script[src]')!.src)).toMatch(
    /-next\.js$/,
  );
  await expect
    .poll(() => caches(page).then((names) => names.sort()))
    .toEqual(['tandem-/co-video/app/-0123456789ab', 'tandem-ba9876543210']);
  await page.reload();
  await expect(page.locator('.home__hero')).toBeVisible();
  expect(problems).toEqual([]);
});

test('a visit that breaks off right after a deploy leaves the copy for offline as it was', async ({
  page,
  context,
}, info) => {
  await page.goto(EDITOR);
  await expect(page.locator('.home__hero')).toBeVisible();
  await workerInCharge(page);
  const [before] = await caches(page);

  // The page of the next build arrives, and nothing after it: the network went away in between.
  const next = nextBuild(info.outputPath('next'), before!.slice(-12), '0123456789ab');
  rmSync(join(next, 'app/assets'), { recursive: true });
  pages.publish(next);
  await page.goto('about:blank');
  const missed = page.waitForResponse((answer) => /-next\.js$/.test(answer.url()));
  await page.goto(EDITOR);
  expect((await missed).status()).toBe(404);
  await expect(page.locator('.home__hero')).toHaveCount(0);

  await (await context.newCDPSession(page)).send('Network.clearBrowserCache');
  await context.setOffline(true);
  await page.goto(EDITOR);
  await expect(page.locator('.home__hero')).toBeVisible();
});

test('an address that is not there says so, and leads back', async ({ page }) => {
  for (const missing of ['app/some/where', 'nothing-here']) {
    expect((await page.goto(SITE + missing))!.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'There is nothing at this address' })).toBeVisible();
    await page.getByRole('link', { name: 'Open the editor' }).click();
    await expect(page.locator('.home__hero')).toBeVisible();
    expect(page.url().replace(/#.*$/, '')).toBe(EDITOR);
  }
  await page.goto(`${SITE}nothing-here`);
  await page.getByRole('link', { name: 'About Tandem' }).click();
  await expect(page).toHaveTitle(/open-source multiplayer video editor/);
});
