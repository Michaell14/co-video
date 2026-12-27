import { expect, test, type Browser, type Page } from '@playwright/test';
import { dockTab, newProject, noReloads } from './helpers';
import {
  answerLocal,
  button,
  clipboard,
  closeQuestion,
  connected,
  connectTo,
  dialog,
  freePort,
  hash,
  heading,
  HOSTED,
  idOf,
  invite,
  list,
  localAnswer,
  look,
  nameProject,
  newHostedProject,
  openShare,
  person,
  putAwayAfterEach,
  ready,
  rename,
  settled,
  shared,
  shareThis,
  somebody,
  startServer,
  startStranger,
  startTunnel,
  titles,
  WEBSITE,
} from './own-servers';

/**
 * The screens that are not the editor: where this browser is connected to the person's own computer,
 * what stands in the place of a project that cannot be opened, and what a phone and a browser that
 * nobody has tried the editor in are told.
 */
putAwayAfterEach();

const ASKS = 'Access other apps and services on this device';
/** A link whose parts are changed. `null` leaves one out. */
function changed(link: string, parts: Record<string, string | null>): string {
  const [page, query] = link.split('?');
  const params = new URLSearchParams(query);
  for (const [name, value] of Object.entries(parts)) {
    if (value === null) params.delete(name);
    else params.set(name, value);
  }
  return `${page}?${params}`;
}
const stored = (page: Page): Promise<any> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('tandem.own-server.v1') ?? 'null'));

test.describe('connecting', () => {
  test('is one press, and shows what can be shared then', async ({ browser }) => {
    const server = await startServer();
    const { page, context } = await somebody(browser);
    await page.goto(server.connect);
    await expect(heading(page, 'Connect this browser to your computer')).toBeVisible();
    await expect(page.getByText(ASKS)).toBeVisible();
    await expect(page.getByText('Did a friend send you this page?')).toBeVisible();
    await look(page, 'connect-1-before');
    await button(page, 'Copy this address').click();
    expect(await clipboard(page)).toBe(server.connect);
    // Nothing is connected by looking at the page.
    expect(await stored(page)).toBeNull();

    await button(page, 'Connect').focus();
    await page.keyboard.press('Enter');
    await expect(heading(page, 'Your computer is connected')).toBeFocused();
    await expect(page.getByText('There are no projects in this browser.')).toBeVisible();
    await expect(button(page, 'Go to your projects')).toHaveCount(0);
    // The key is out of the address, and there is no way back to it by the arrow of the browser.
    await expect.poll(() => hash(page)).toBe('#/connect');
    await look(page, 'connect-2-no-projects');
    // Whoever made the projects in another browser takes the address there, which has the key.
    await button(page, 'Copy this address').click();
    const address = await clipboard(page);
    const { page: another } = await person(browser);
    await another.goto(address);
    await button(another, 'Connect').click();
    await expect(heading(another, 'Your computer is connected')).toBeVisible();

    // One of one's own, one that friends know, and one that is open next door.
    await button(page, 'Start a new project').click();
    await page.locator('.starter').first().click();
    await ready(page);
    await nameProject(page, 'Holiday');
    await settled(page);
    await page.goto(`${HOSTED}#/connect`);
    await expect(heading(page, 'Your computer is connected')).toBeVisible();
    await button(page, 'Share Holiday').click();
    await shareThis(page);
    await page.keyboard.press('Escape');
    await settled(page);
    await newHostedProject(page);
    await nameProject(page, 'Birthday');
    await settled(page);
    const second = await context.newPage();
    await second.goto(server.connect);
    // The computer is this browser's already, and nothing is asked: it goes on by itself.
    await expect(heading(second, 'Your computer is connected')).toBeVisible();
    const projects = second.locator('.sharing__project');
    await expect(projects).toHaveCount(2);
    await expect(projects.filter({ hasText: 'Birthday' })).toContainText('Open in another tab');
    await expect(second.getByText('Go back to the tab with your project')).toBeVisible();
    await look(second, 'connect-3-projects');
    await expect(second.getByText('A link from here lets people change everything.')).toBeVisible();
    await expect(button(second, 'Go to your projects')).toBeVisible();
    await expect(button(second, 'Start a new project')).toHaveCount(0);
    await button(second, 'Copy new link to Holiday').click();
    await expect(second.locator('.toast')).toContainText(
      'Link to “Holiday” copied. Whoever has it can edit.',
    );
    const link = await clipboard(second);
    // The project that is to be gone on with is one press away, unless it is open already.
    await expect(projects.filter({ hasText: 'Birthday' }).getByRole('button')).toHaveCount(0);
    await button(second, 'Open Holiday').click();
    await connected(second);
    await second.goto('about:blank');
    await second.goto(`${HOSTED}#/connect`);
    const { page: friend } = await person(browser);
    await friend.goto(link);
    await connected(friend);
    // On the friend's own list it is not something of theirs to share.
    await friend.goto(server.connect);
    await button(friend, 'Connect').click();
    await expect(heading(friend, 'Your computer is connected')).toBeVisible();
    // It is on the very computer that is connected now, so here it is.
    await expect(friend.locator('.sharing__project')).toHaveCount(1);
  });

  test('a new browser gets a project of one’s own back with a link that was sent', async ({ browser }) => {
    // The address in the link is an old one, where nobody has answered for long.
    const server = await startServer(undefined, undefined, 'https://quiet-lake.example');
    const owner = await shared(browser, server);
    const link = await invite(owner);
    expect(link).toContain('quiet-lake');
    const { page } = await person(browser);
    await page.route('https://quiet-lake.example/**', (route) => route.abort());
    await connectTo(page, server);
    await expect(page.getByText('Paste a link you sent to a friend, also an old one')).toBeVisible();
    await button(page, 'Paste a link').click();
    await page.keyboard.insertText(link);
    await page.keyboard.press('Enter');
    await connected(page);
    expect(await titles(page)).toEqual(['First']);
    await settled(page);
    await page.goto(`${HOSTED}#/connect`);
    await expect(page.locator('.sharing__project')).toHaveCount(1);
    await expect(heading(page, 'Your computer is connected')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Shared before' })).toBeVisible();
  });

  test('a computer that is reached over the internet is not said to have stopped sharing', async ({
    browser,
  }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    await settled(owner);
    const id = await idOf(owner);
    await owner.goto(HOSTED);
    await server.stop();
    // The same as if it had been connected at the address of its tunnel, which is another one now.
    const lake = 'https://quiet-lake.example';
    await owner.route(`${lake}/**`, (route) => route.abort());
    await owner.evaluate((lake) => {
      const move = (key: string, change: (value: any) => any): void =>
        localStorage.setItem(key, JSON.stringify(change(JSON.parse(localStorage.getItem(key)!))));
      move('tandem.own-server.v1', (own) => ({ ...own, base: lake }));
      move('tandem.projects.v1', (all) => all.map((p: any) => ({ ...p, server: lake })));
    }, lake);
    const title = 'Your computer cannot be reached';
    const advice = 'Then sharing may have a new address.';
    await owner.goto(`${HOSTED}#/connect`);
    await owner.reload();
    await expect(heading(owner, title)).toBeVisible();
    await expect(owner.getByText(advice)).toBeVisible();
    await look(owner, 'connect-21-out-of-reach');

    await owner.goto(`${HOSTED}#/p/${id}`);
    await ready(owner);
    const pill = owner.locator('.conn');
    await expect(pill).toHaveText('Not connected: changes kept here');
    await pill.click();
    await expect(dialog(owner, title)).toContainText(advice);
    await look(owner, 'share-14-out-of-reach');
    await owner.goto(HOSTED);
    await settled(owner);
    await owner.evaluate(async () => {
      for (const { name } of await indexedDB.databases()) indexedDB.deleteDatabase(name!);
    });
    await owner.goto(`${HOSTED}#/p/${id}`);
    await expect(heading(owner, title)).toBeVisible({ timeout: 40_000 });
    await expect(owner.getByText('Sharing is not running')).toHaveCount(0);
  });

  test('says each thing that can go wrong, and what to do then', async ({ browser }) => {
    const server = await startServer();
    const { page } = await somebody(browser);
    const press = async (link: string): Promise<void> => {
      // The same page with another link is told of it as anybody is who pastes one there.
      await page.goto(link);
      await button(page, 'Connect').click();
    };

    await page.goto(changed(server.connect, { v: null }));
    await expect(heading(page, 'This address is not complete')).toBeVisible();
    await look(page, 'connect-4-incomplete');

    await press(changed(server.connect, { l: String(await freePort()) }));
    await expect(heading(page, 'The sharing program does not answer')).toBeFocused();
    await expect(page.getByText('Is its window still open?')).toBeVisible();
    // A guest who was sent the wrong page has no such window, and is not to look for one.
    await expect(page.getByText('Did a friend send you this page?')).toBeVisible();
    await expect(button(page, 'Try again')).toBeVisible();
    await expect(page.locator('.line__text')).toHaveText('curl -fsSL https://tandem.example/share.sh | sh');
    await look(page, 'connect-5-nobody');

    // Something that is not Tandem answers on that port.
    const port = await freePort();
    await page.route(`http://localhost:${port}/**`, (route) =>
      route.fulfill({ status: 404, body: 'Not found', headers: { 'Access-Control-Allow-Origin': '*' } }),
    );
    await press(changed(server.connect, { l: String(port) }));
    await expect(page.getByText('Something else answers in its place')).toBeVisible();
    await expect(heading(page, 'The sharing program does not answer')).toBeVisible();

    // The server is there under an address that it does not know as its own.
    const way = await freePort();
    await startTunnel(way, server.port);
    await press(changed(server.connect, { l: String(way) }));
    await expect(page.locator('.screen')).toHaveAttribute('data-at', 'unaddressed');

    const stranger = await startStranger();
    await press(changed(server.connect, { l: new URL(stranger.address).port, s: 'https://lake.example' }));
    await expect(
      heading(page, 'This link does not belong to the sharing that runs on this computer'),
    ).toBeFocused();
    await expect(page.getByText('Nothing was sent and nothing was changed.')).toBeVisible();
    // Such a link may be somebody's try to have the projects sent to them.
    await expect(button(page, 'Connect over the internet instead')).toHaveCount(0);
    expect(stranger.heard.join()).not.toContain(server.key);
    await look(page, 'connect-7-other');

    await press(changed(server.connect, { k: 'n'.repeat(43) }));
    await expect(heading(page, 'This address is out of date')).toBeFocused();
    await look(page, 'connect-8-key');
    expect(await stored(page)).toBeNull();

    const { page: plain, context } = await person(browser);
    await context.addInitScript(() => delete (Crypto.prototype as any).subtle);
    await plain.goto(server.connect);
    await button(plain, 'Connect').click();
    await expect(heading(plain, 'This page cannot connect')).toBeVisible();
    await expect(plain.getByText('Open the address that begins with https.')).toBeVisible();
    await look(plain, 'connect-9-insecure');
  });

  test('waits for the answer to the browser’s question, and offers another way after a no', async ({
    browser,
  }) => {
    const server = await startServer(undefined, undefined, undefined, WEBSITE);
    const { page } = await somebody(browser);
    await localAnswer(page, 'prompt');
    const link = changed(server.connect, { s: 'https://quiet-lake.example' });
    await page.goto(link);
    await button(page, 'Connect').click();
    await expect(heading(page, 'Your browser is asking')).toBeFocused();
    await look(page, 'connect-10-asking');
    await button(page, 'Cancel').click();
    await expect(heading(page, 'Connect this browser to your computer')).toBeFocused();
    await button(page, 'Connect').click();
    await answerLocal(page, 'denied');
    await expect(heading(page, 'The browser does not allow it yet')).toBeFocused();
    await expect(page.getByText('Over the internet works as well.')).toBeVisible();
    await look(page, 'connect-11-refused');

    // The way over the internet shows where everything would go, before anything goes there.
    const asked: string[] = [];
    page.on('request', (r) => asked.push(r.url()));
    await button(page, 'Connect over the internet instead').click();
    await expect(page.locator('.screen__host')).toHaveText('quiet-lake.example');
    await expect(button(page, 'Connect to quiet-lake.example')).toBeVisible();
    // The window shows the whole address of this page, and that name is a part of it.
    await expect(page.getByText('Connect only if this name is in the address that')).toBeVisible();
    await look(page, 'connect-12-internet');
    expect(asked.filter((url) => url.includes('quiet-lake'))).toEqual([]);
    await button(page, 'Back').click();

    await button(page, 'Connect').click();
    await expect(heading(page, 'The browser does not allow it yet')).toBeVisible();
    await answerLocal(page, 'granted');
    await button(page, 'Try again').click();
    await expect(heading(page, 'Your computer is connected')).toBeFocused();
    expect((await stored(page)).base).toBe(server.address);
  });

  test('says what is needed when the question was closed, and goes on by itself once it is answered', async ({
    browser,
  }) => {
    const server = await startServer(undefined, undefined, undefined, WEBSITE);
    const { page } = await somebody(browser);
    await localAnswer(page, 'prompt');
    await page.goto(server.connect);
    await button(page, 'Connect').click();
    await expect(heading(page, 'Your browser is asking')).toBeFocused();
    await closeQuestion(page);
    // The program may be running or not: the page cannot know, and does not say.
    await expect(heading(page, 'Not connected yet')).toBeFocused();
    await expect(page.getByText('does not answer')).toHaveCount(0);
    await expect(page.locator('.steps__list li')).toHaveCount(2);
    await expect(page.locator('.steps__list')).toContainText('If the question is gone, press Try again.');
    await expect(page.getByText('Did a friend send you this page?')).toBeVisible();
    await look(page, 'connect-19-unanswered');
    await button(page, 'Try again').click();
    await expect(heading(page, 'Your browser is asking')).toBeFocused();
    await closeQuestion(page);
    await expect(heading(page, 'Not connected yet')).toBeFocused();
    await answerLocal(page, 'granted');
    await expect(heading(page, 'Your computer is connected')).toBeFocused();
  });

  test('goes over the internet in Safari, which lets no website reach this computer', async ({ browser }) => {
    const server = await startServer();
    const { page } = await somebody(browser, {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
    });
    await page.goto(changed(server.connect, { s: 'https://quiet-lake.example' }).replace(HOSTED, WEBSITE));
    await expect(page.getByText('Safari does not let a website talk to a program')).toBeVisible();
    await expect(button(page, 'Connect to quiet-lake.example')).toBeVisible();
    await expect(button(page, 'Connect')).toHaveCount(0);
    const bar = page.getByRole('region', { name: 'About this browser' });
    await expect(bar).toContainText('Safari also deletes what a website has stored after seven days');
    await look(page, 'connect-13-safari');
  });

  test('asks before it takes the place of another computer', async ({ browser }) => {
    const [first, second] = [await startServer(), await startServer()];
    const { page } = await somebody(browser);
    await connectTo(page, first);
    await page.goto(second.connect);
    await button(page, 'Connect').click();
    const question = page.getByRole('dialog');
    await expect(question).toContainText(`Share from this computer (port ${second.port}) from now on?`);
    await expect(question).toContainText(`This browser shares from this computer (port ${first.port}) now.`);
    await look(page, 'connect-14-replace');
    await button(question, 'Cancel').click();
    await expect(heading(page, 'Connect this browser to your computer')).toBeVisible();
    expect((await stored(page)).serverId).toBe(first.id);
    await button(page, 'Connect').click();
    await button(question, 'Share from there').click();
    await expect(heading(page, 'Your computer is connected')).toBeVisible();
    expect((await stored(page)).serverId).toBe(second.id);

    // One that keeps its projects somewhere else is another one, also at the same place: there are no
    // two names to tell them apart by then.
    await second.stop();
    const third = await startServer(undefined, second.port);
    await page.goto(third.connect);
    await button(page, 'Connect').click();
    await expect(question).toContainText('Share from this program from now on?');
    await expect(question).toContainText('It is not the sharing program this browser was connected to');
    await expect(question).not.toContainText(String(third.port));
    await look(page, 'connect-20-replace-same-place');
    await button(question, 'Share from this one').click();
    await expect(heading(page, 'Your computer is connected')).toBeVisible();
    expect((await stored(page)).serverId).toBe(third.id);
  });

  test('without a link the screen says how things stand, and hears of changes by itself', async ({
    browser,
  }) => {
    const { page, context } = await somebody(browser);
    await page.goto(`${HOSTED}#/connect`);
    await expect(heading(page, 'Edit with friends')).toBeVisible();
    await expect(page.getByText('Waiting for your computer. This window changes by itself.')).toBeVisible();
    await look(page, 'connect-15-steps');
    const server = await startServer();
    const other = await context.newPage();
    await connectTo(other, server);
    await other.close();
    await expect(heading(page, 'Your computer is connected')).toBeFocused();
    await server.stop();
    await page.reload();
    await expect(heading(page, 'Sharing is not running')).toBeVisible();
    await look(page, 'connect-16-away');
    const again = await startServer(server, server.port);
    await expect(heading(page, 'Your computer is connected')).toBeFocused();

    // The page the program opens is left open for days. It does not go on saying so.
    await again.stop();
    await expect(heading(page, 'Sharing is not running')).toBeFocused({ timeout: 20_000 });
    await startServer(server, server.port);
    await expect(heading(page, 'Your computer is connected')).toBeFocused();
  });

  test('the page that has just connected notices when sharing stops, and a no to the browser', async ({
    browser,
  }) => {
    const server = await startServer(undefined, undefined, undefined, WEBSITE);
    const { page } = await somebody(browser);
    await localAnswer(page, 'granted');
    await connectTo(page, server);
    await server.stop();
    // It looks again as soon as somebody comes back to it.
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(heading(page, 'Sharing is not running')).toBeFocused();
    await answerLocal(page, 'denied');
    await expect(heading(page, 'The browser does not allow it yet')).toBeFocused();
    await expect(button(page, 'Try again')).toBeVisible();
    await expect(page.getByText('Waiting for your computer')).toHaveCount(0);
    await answerLocal(page, 'granted');
    await startServer(server, server.port, undefined, WEBSITE);
    await expect(heading(page, 'Your computer is connected')).toBeFocused();
  });

  test('an editor with a server of its own takes the key of that server', async ({ page }) => {
    await noReloads(page);
    // A server that was started to share from, and says who may make projects there.
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { ok: true, name: 'tandem', version: '1', create: 'key' } }),
    );
    await page.goto('/#/connect');
    await expect(heading(page, 'One more step')).toBeVisible();
    await look(page, 'connect-17-key-needed');
    await page.goto(`/#/connect?k=${'k'.repeat(43)}`);
    // The page came from this very computer: the browser asks nothing.
    await expect(heading(page, 'Connect this browser to your computer')).toBeVisible();
    await expect(page.getByText(ASKS)).toHaveCount(0);
    await button(page, 'Connect').click();
    await expect(heading(page, 'Your computer is connected')).toBeFocused();
    await page.evaluate(() => localStorage.removeItem('tandem.own-server.v1'));
    await page.unroute('**/api/health');
    await page.reload();
    await expect(heading(page, 'Nothing to connect')).toBeVisible();
    await look(page, 'connect-18-nothing-to-do');
  });
});

test.describe('a project that cannot be opened', () => {
  /** A link to a project of Mia's, over a way that can be cut, and somebody who never opened it. */
  async function linkFrom(browser: Browser, name: string | null) {
    const port = await freePort();
    const server = await startServer(undefined, undefined, `http://localhost:${port}`);
    const way = await startTunnel(port, server.port);
    const owner = await shared(browser, server);
    if (name) await rename(owner, name);
    return { server, port, way, owner, link: await invite(owner), guest: await somebody(browser) };
  }

  test('says whose computer it is on, helps to ask for a link, and opens by itself', async ({ browser }) => {
    const { server, port, way, link, guest } = await linkFrom(browser, 'Mia');
    await way.stop();
    const { page } = guest;
    await page.goto(link);
    await expect(heading(page, 'Mia’s computer is not reachable')).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText('Has Mia started sharing again since you got this link?')).toBeVisible();
    await look(page, 'gone-1-host-away');
    await button(page, 'Copy a message for Mia').click();
    await expect(page.locator('.toast')).toHaveText('Message copied. Send it to Mia.');
    expect(await clipboard(page)).toBe(
      'Your Tandem link does not open for me. Could you start sharing and send me a new link?',
    );
    await button(page, 'Paste a new link').click();
    await expect(dialog(page, 'Join a project').getByLabel('Share link')).toBeFocused();
    await page.keyboard.press('Escape');
    await startTunnel(port, server.port);
    await connected(page);
    await expect(page.locator('.screen')).toHaveCount(0);
  });

  test('without a name it speaks of the computer', async ({ browser }) => {
    const { way, link, guest } = await linkFrom(browser, null);
    await way.stop();
    await guest.page.goto(link);
    await expect(heading(guest.page, 'The computer this project is on is not reachable')).toBeVisible({
      timeout: 40_000,
    });
    await expect(button(guest.page, 'Copy a message')).toBeVisible();
    await look(guest.page, 'gone-2-host-away-unnamed');
  });

  test('says that a link is not complete, not for this page, or about another computer', async ({
    browser,
  }) => {
    const { link, guest, way } = await linkFrom(browser, 'Mia');
    const { page } = guest;
    await page.goto(link.replace(/\?.*$/, ''));
    await expect(heading(page, 'This link is not complete')).toBeVisible();
    await look(page, 'gone-3-incomplete');
    // The link is pasted right there.
    await button(page, 'Paste a link').click();
    await page.keyboard.insertText(link);
    await page.keyboard.press('Enter');
    await connected(page);

    const { page: plain, context } = await person(browser);
    await context.addInitScript(() => delete (Crypto.prototype as any).subtle);
    await plain.goto(link);
    await expect(plain.getByText('can only be opened on a page that came over HTTPS')).toBeVisible();
    await look(plain, 'gone-4-needs-https');

    // A friend who has the project on the list, and nothing of it on this device.
    const stranger = await startStranger();
    await page.goto(HOSTED);
    await page.evaluate(async () => {
      for (const { name } of await indexedDB.databases()) indexedDB.deleteDatabase(name!);
    });
    // Mia's computer is off, or the project would simply open from there.
    await way.stop();
    await page.goto(changed(link, { s: stranger.address, v: stranger.id }));
    await expect(heading(page, 'This project is not available')).toBeVisible({ timeout: 40_000 });
    await expect(page.locator('.screen')).toContainText(
      'This link leads to another computer than the one this project was shared from.',
    );
    await expect(button(page, 'Paste a new link')).toBeVisible();
    await look(page, 'gone-5-other-computer');
    expect(stranger.heard).toEqual([]);
  });

  test('on one’s own computer it says how to start sharing', async ({ browser }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    const id = await idOf(owner);
    const { page } = await somebody(browser);
    await connectTo(page, server);
    await page.goto(await invite(owner));
    await connected(page);
    await server.stop();
    await page.goto(HOSTED);
    await settled(page);
    await page.evaluate(async () => {
      for (const { name } of await indexedDB.databases()) indexedDB.deleteDatabase(name!);
    });
    await page.goto(`${HOSTED}#/p/${id}`);
    await expect(heading(page, 'Sharing is not running')).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText('This project is on your computer, and not in this browser.')).toBeVisible();
    await look(page, 'gone-6-own-away');
    await startServer(server, server.port);
    await connected(page);
  });
});

test.describe('a phone', () => {
  const PHONE = {
    viewport: { width: 390, height: 664 },
    screen: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  };

  test('that cannot show video hands a link on, and opens nothing by itself', async ({ browser }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    await rename(owner, 'Mia');
    const link = await invite(owner);
    const { page, context } = await somebody(browser, PHONE);
    await context.addInitScript(() => {
      delete (window as any).VideoEncoder;
      (navigator as any).share = async (what: unknown) => void ((window as any).__sent = what);
    });
    const asked: string[] = [];
    page.on('request', (r) => r.url().startsWith(server.address) && asked.push(r.url()));
    await page.goto(link);
    await expect(heading(page, 'Open this on a computer')).toBeVisible();
    await expect(
      page.getByText(
        'Mia shared a video project with you. This browser cannot show it. Open the link in Chrome on this phone, or on a computer.',
      ),
    ).toBeVisible();
    await look(page, 'phone-1-project');
    await button(page, 'Send the link to myself').tap();
    expect(await page.evaluate(() => (window as any).__sent)).toEqual({ url: link });
    await button(page, 'Copy the link').tap();
    expect(await clipboard(page)).toBe(link);
    // One that has no way of its own to pass something on copies it.
    await page.evaluate(() => {
      (navigator as any).share = async () => Promise.reject(new DOMException('', 'NotAllowedError'));
    });
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await button(page, 'Send the link to myself').tap();
    await expect.poll(() => clipboard(page)).toBe(link);
    await page.evaluate(() => {
      (navigator as any).share = async (what: unknown) => void ((window as any).__sent = what);
    });
    expect(asked).toEqual([]);

    // What a friend sends by mistake is no use on a phone, and no key goes on from there.
    await page.goto(server.connect);
    await expect(heading(page, 'Tandem works on a computer')).toBeVisible();
    await button(page, 'Send this page to myself').tap();
    expect(await page.evaluate(() => (window as any).__sent)).toEqual({ url: HOSTED });
    await look(page, 'phone-2-home');

    // Whoever wants to look all the same can, and is not asked again in this tab.
    await page.goto(link);
    await button(page, 'Look at it here anyway').tap();
    await connected(page);
    await page.reload();
    await connected(page);
    expect(await list(page)).toHaveLength(1);
    // The picture is what there is to look at, and it has the width of the screen.
    const viewer = page.getByRole('region', { name: 'Viewer' });
    expect((await viewer.boundingBox())!.width).toBeGreaterThan(360);
    await expect(viewer.getByRole('button', { name: 'Play', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('region', { name: 'Library' })).toHaveCount(0);
    await look(page, 'phone-3-editor');
    // Comments are one of the tabs under it, and the picture stays.
    await dockTab(page, 'Comments').tap();
    const comments = page.getByRole('region', { name: 'Comments' });
    await expect(comments).toBeInViewport({ ratio: 1 });
    await look(page, 'phone-7-comments');
    await expect(viewer.getByRole('button', { name: 'Play', exact: true })).toBeInViewport({ ratio: 1 });
    expect(await page.locator('.shell__screen').evaluate((el) => el.scrollWidth)).toBe(390);
  });

  test('is not sent from one browser of an iPhone to another', async ({ browser }) => {
    const { page, context } = await somebody(browser, {
      ...PHONE,
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    });
    await context.addInitScript(() => delete (window as any).VideoEncoder);
    await page.goto(`${HOSTED}#/p/quiet-lake?t=key&by=Mia`);
    await expect(page.locator('.screen')).toContainText(
      'This browser cannot show it. Open the link on a computer.',
    );
  });

  test('that can show video is in the project at once, and finds it again', async ({ browser }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    const link = await invite(owner);
    const { page } = await somebody(browser, PHONE);
    // Without a project there is nothing for a phone here, and it is told what this is.
    await page.goto(HOSTED);
    await expect(heading(page, 'Tandem works on a computer')).toBeVisible();
    await page.goto(link);
    await connected(page);
    await expect(page.locator('.screen')).toHaveCount(0);
    await expect.poll(() => list(page).then((all) => all.length)).toBe(1);
    await page.goto(HOSTED);
    await expect(button(page, /^Join with a link/)).toBeVisible();
    await expect(heading(page, 'Tandem works on a computer')).toHaveCount(0);
  });

  test('finds joining first on the home screen, and has room for the dialogs', async ({ browser }) => {
    const { page } = await somebody(browser, PHONE);
    await page.goto(HOSTED);
    await button(page, 'Look around anyway').tap();
    const join = button(page, /^Join with a link/);
    const boxes = await page
      .locator('.home__side button')
      .evaluateAll((all) => all.map((b) => ({ text: b.textContent, y: b.getBoundingClientRect().y })));
    expect(boxes.sort((a, b) => a.y - b.y)[0].text).toMatch(/^Join with a link/);
    await look(page, 'phone-4-home');
    await join.tap();
    await expect(dialog(page, 'Join a project')).toBeVisible();
    const field = page.getByLabel('Share link').locator('..');
    expect((await field.boundingBox())!.height).toBeGreaterThanOrEqual(30);
    await look(page, 'phone-5-join');
    await button(page, 'Close').tap();
    await page.locator('.starter').first().tap();
    await ready(page);
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: 'share' }));
    await expect(dialog(page, 'Edit this with friends')).toContainText('open Tandem on a computer');
    await look(page, 'phone-6-share');
    const inside = await page.getByRole('dialog').boundingBox();
    expect(inside!.x).toBeGreaterThanOrEqual(0);
    expect(inside!.x + inside!.width).toBeLessThanOrEqual(390);
  });
});

test.describe('the browser', () => {
  test('without the parts that editing takes is said to be the wrong one, with the link to take along', async ({
    browser,
  }) => {
    const { page, context } = await somebody(browser);
    await context.addInitScript(() => delete (window as any).VideoEncoder);
    await page.goto(HOSTED);
    await expect(heading(page, 'This browser cannot edit video')).toBeVisible();
    await look(page, 'browser-1-cannot');
    await button(page, 'Copy the link').click();
    expect(await clipboard(page)).toBe(HOSTED);
    await button(page, 'Look at it here anyway').click();
    await expect(page.locator('.starter').first()).toBeVisible();
  });

  test('that nobody has tried is said to be untested, once', async ({ browser }) => {
    const { page } = await somebody(browser, {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:151.0) Gecko/20100101 Firefox/151.0',
    });
    await page.goto(HOSTED);
    const bar = page.getByRole('region', { name: 'About this browser' });
    await expect(bar).toContainText('Tandem is tested in Chrome and Edge only.');
    await expect(bar).not.toContainText('Safari');
    await look(page, 'browser-2-untested');
    await button(bar, 'Go on here').click();
    await expect(bar).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.starter').first()).toBeVisible();
    await expect(bar).toHaveCount(0);
  });

  test('is told apart from the address of a computer, which is not a link', async ({ browser }) => {
    const { page } = await somebody(browser);
    await page.goto(`${HOSTED}#/shared`);
    await expect(heading(page, 'Someone shares projects from here')).toBeVisible();
    await look(page, 'shared-screen');
    await button(page, 'Back to projects').click();
    await expect(page.locator('.starter').first()).toBeVisible();
  });
});

test('the home screen says what holds for this device, in the words of this editor', async ({
  browser,
  page,
}) => {
  const server = await startServer();
  const { page: mine, context } = await somebody(browser);
  await context.addInitScript(() => {
    const { storage } = navigator;
    const real = storage.persist.bind(storage);
    storage.persist = () => ((window as any).__kept = ((window as any).__kept ?? 0) + 1) && real();
  });
  await mine.goto(HOSTED);
  const status = mine.locator('.home__status');
  await expect(status).toHaveText('Projects stay on this device');
  await expect(mine.getByText('It stays in this browser until you share it.')).toBeVisible();
  await look(mine, 'home-hosted');
  // The browser is asked to keep what is made here from the first project on.
  await mine.locator('.starter').first().click();
  await ready(mine);
  expect(await mine.evaluate(() => (window as any).__kept)).toBeGreaterThan(0);
  await connectTo(mine, server);
  await mine.goto(HOSTED);
  await expect(status).toHaveText('Your computer is connected');
  await look(mine, 'home-hosted-connected');

  await noReloads(page);
  await newProject(page);
  await openShare(page);
  await expect(dialog(page, 'Share project')).toBeVisible();
  await page.goto('/');
  await expect(page.locator('.home__status')).toHaveText('Collaboration server connected');
  await expect(page.getByText('everything syncs live')).toBeVisible();
});
