/**
 * The hosted build by itself, with nobody sharing anything: the website and its links, the editor
 * below it, its worker, a deploy, and an address that is not there.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { watch } from '../watch';
import { builtSite, certificate, HOST, PORT, SITE } from './build';
import { startPages, type Pages } from './pages';

const EDITOR = `${SITE}app/`;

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
  const { problems } = await watch(context);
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

test('the editor does not open inside of another page, only a link to it does', async ({ page, context }) => {
  const { problems } = await watch(context);
  // Any other site: its page is made up here, and is asked for nowhere.
  await context.route('https://elsewhere.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: `<iframe src="${EDITOR}#/" width="900" height="600">` }),
  );
  await page.goto('https://elsewhere.test/');
  const inside = page.frameLocator('iframe');
  await expect(inside.getByText('Tandem opens in a tab of its own')).toBeVisible();
  await expect(inside.locator('.home, .home__hero, .tl')).toHaveCount(0);
  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    inside.getByRole('link', { name: 'Open Tandem' }).click(),
  ]);
  await expect(tab.locator('.home__hero')).toBeVisible();
  expect(tab.url()).toBe(`${EDITOR}#/`);
  expect(problems).toEqual([]);
});

/** Whether all of a line that types itself is to be seen, and how long its typing takes at most. */
const typed = (line: Locator): Promise<{ all: boolean; ms: number }> =>
  line.evaluate((el) => {
    // An `inset` whose second value, the right edge, takes nothing away.
    const all = /^(none|inset\(0px (-|calc\(0% - ).*)$/.test(getComputedStyle(el).clipPath);
    const ends = el.getAnimations().map((one) => Number(one.effect!.getComputedTiming().endTime));
    return { all, ms: Math.max(0, ...ends) };
  });

test('the website’s button for friends leads to the line of the visitor’s system', async ({
  page,
  context,
}) => {
  const { problems } = await watch(context);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(SITE).origin });
  // Whoever wants no motion sees the line at once, and is not taken there by a long scroll.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Windows' } });
  });
  await page.goto(SITE);
  // By the keyboard alone, and before the lower part of the page has been made.
  await page.getByRole('link', { name: 'Edit with friends' }).focus();
  await page.keyboard.press('Enter');
  const block = page.getByRole('region', { name: 'Edit with friends' });
  await expect(block.getByRole('heading')).toBeInViewport();
  await expect(block.getByRole('link', { name: 'Read the guide' })).toHaveAttribute(
    'href',
    /GUIDE\.md#edit-with-friends$/,
  );
  await expect(page.getByRole('banner').getByRole('link', { name: 'Guide' })).toHaveAttribute(
    'href',
    /GUIDE\.md$/,
  );
  const line = block.locator('.term__typed');
  await expect(line).toHaveText(`irm ${SITE}share.ps1 | iex`);
  await expect.poll(async () => (await typed(line)).all).toBe(true);
  expect((await typed(line)).ms).toBeLessThan(1);
  await expect(block).toContainText('type powershell, press Enter');

  // On from there: the editor, then the systems, which are one stop with the arrows in it.
  await page.keyboard.press('Tab');
  await expect(block.getByRole('link', { name: 'Open the editor' })).toBeFocused();
  await page.keyboard.press('Tab');
  const systems = block.getByRole('group', { name: 'Your computer' });
  await expect(systems.getByRole('radio', { name: 'Windows' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(systems.getByRole('radio', { name: 'Mac' })).toBeChecked();
  await expect(line).toHaveText(`curl -fsSL ${SITE}share.sh | sh`);
  await expect(block).toContainText('type Terminal, press Return');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(block.getByRole('button', { name: 'Copied' })).toBeFocused();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`curl -fsSL ${SITE}share.sh | sh`);

  // What the lines fetch is there.
  for (const script of ['share.ps1', 'share.sh', 'share.mjs']) {
    expect((await ask(page, SITE + script)).status, script).toBe(200);
  }

  // Where the clipboard is out of reach the line is selected, for the usual keys.
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('not allowed'));
  });
  await expect(block.getByRole('button', { name: 'Copy' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(block.getByRole('button', { name: 'Selected' })).toBeVisible();
  expect(await page.evaluate(() => getSelection()!.toString().trim())).toBe(
    `curl -fsSL ${SITE}share.sh | sh`,
  );
  expect(problems).toEqual([]);
});

test('the website’s line types itself, and is all there when another system is chosen', async ({ page }) => {
  await page.goto(`${SITE}#together`);
  const line = page.locator('#together .term__typed');
  await expect(line).toBeInViewport();
  await expect.poll(async () => (await typed(line)).ms).toBeGreaterThan(1000);
  await expect.poll(async () => (await typed(line)).all).toBe(true);
  await page.locator('#together').getByText('Windows').click();
  await expect(line).toHaveText(/^irm /);
  expect(await typed(line)).toEqual({ all: true, ms: 0 });
  // On the narrowest phones nothing is cut off, and nothing lies on anything else.
  await page.setViewportSize({ width: 320, height: 640 });
  for (const on of [page.locator('html'), page.locator('#together .term__body')]) {
    expect(await on.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  const boxes = await Promise.all(
    ['Linux', 'Copy'].map((text) => page.locator('#together .term__bar').getByText(text).boundingBox()),
  );
  const [linux, copy] = boxes.map((box) => box!);
  expect(linux!.x + linux!.width <= copy!.x || linux!.y + linux!.height <= copy!.y).toBe(true);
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
  const { problems, offline } = await watch(context);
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
  const { problems } = await watch(context);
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
