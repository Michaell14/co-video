/**
 * Sharing from start to finish with nothing but what the free site offers: somebody edits alone in
 * the hosted editor, starts the command it shows, connects, sends a link and works with friends.
 * Then the computer is switched off for a while, and comes back at another address.
 *
 * The site is the finished build and the command is the real one. What stands in for the internet
 * is in pages.ts (the site) and computer.ts (Cloudflare). Everybody here is new to Tandem.
 */
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Page,
} from '@playwright/test';
import {
  button,
  clipboard,
  coloursShown,
  connected,
  dialog,
  heading,
  kept,
  look,
  openShare,
  ready,
  titles,
} from '../own-servers';
import { source } from '../helpers';
import { watch } from '../watch';
import { builtSite, certificate, HOST, PORT, SITE } from './build';
import { Computer } from './computer';
import { startPages, type Pages } from './pages';

const EDITOR = `${SITE}app/`;
const WEBSITE = new URL(SITE).origin;
const SAMPLES = ['aurora.mp4', 'dusk.mp4', 'fractal.mp4', 'pulse.ogg'];

test.use({ storageState: { cookies: [], origins: [] } });

let pages: Pages;
test.beforeAll(async () => {
  pages = await startPages({ dir: builtSite(), host: HOST, port: PORT, certificate: certificate() });
});
test.afterAll(() => pages.close());

/** What a test has started and opened, to be put away when it is over, however it ends. */
const leave: (() => Promise<unknown>)[] = [];
test.afterEach(async () => {
  for (const go of leave.splice(0).reverse()) await go();
});

/** What anybody may be asked: who they are, and how they are. There is no link and no key in it. */
const ASKED_OF_ALL = ['/api/identity', '/api/health'];

/**
 * What the browsers write to their consoles in these tests although nothing is wrong. Whatever is
 * not named here is a fault.
 */
const EXCUSED: {
  why: string;
  what: RegExp;
  /** Whether it is about the right address. `denied`: this browser was told not to let the website reach programs. */
  at: (computer: Computer, said: string, denied: boolean) => boolean;
}[] = [
  {
    why:
      'Whether a computer takes a key is found out by asking it for a project with a name that it ' +
      'finds fault with, so that none is made (`takesKey` in the editor).',
    what: /^400$|status of 400 /,
    at: (computer, said) => computer.addresses.some((address) => said.includes(`${address}/api/projects`)),
  },
  {
    why:
      'The editor goes on asking for a computer that is switched off. Nothing answers at its port, and ' +
      'at the address its tunnel had Cloudflare answers with a page that no other site may read.',
    what: /ERR_CONNECTION_REFUSED|^530$|has been blocked by CORS policy: .*'Access-Control-Allow-Origin'|ERR_FAILED/,
    at: (computer, said) =>
      [...computer.silent].some((address) => ASKED_OF_ALL.some((path) => said.includes(address + path))),
  },
  {
    why:
      'A command that is just stopping says no more who it is: in a moment somebody else may have its ' +
      'address, and would be sent the links.',
    what: /^503$|status of 503 /,
    at: (computer, said) => [...computer.silent].some((address) => said.includes(`${address}/api/identity`)),
  },
  {
    why:
      'A browser that was told not to let the website reach programs on this computer says so at ' +
      'every request to one. The first is the press on Connect, which finds that out.',
    what: /Permission was denied for this request to access the `loopback` address space|ERR_FAILED/,
    at: (computer, said, denied) => denied && said.includes(`${computer.address}/api/identity`),
  },
];

interface Person {
  page: Page;
  context: BrowserContext;
  /** Everything their browser did that it should not have. */
  problems: string[];
  /** Where their browser has asked for something, the website aside. */
  asked: Set<string>;
  /** Set what the browser answers the website that asks for `permission`. */
  allow(permission: string, setting: 'granted' | 'denied' | 'prompt'): Promise<void>;
}

/** Somebody with a browser of their own. */
async function person(browser: Browser, computer: Computer): Promise<Person> {
  const context = await browser.newContext();
  leave.push(() => context.close());
  let denied = false;
  const { problems } = await watch(context, (what, at) =>
    EXCUSED.some((one) => one.what.test(what) && one.at(computer, `${what} ${at}`, denied)),
  );
  const asked = new Set<string>();
  const note = (url: string): void => {
    const { protocol, origin, host } = new URL(url);
    if (/^wss?:$/.test(protocol)) asked.add(`${protocol.replace('ws', 'http')}//${host}`);
    else if (origin !== WEBSITE && /^https?:$/.test(protocol)) asked.add(origin);
  };
  context.on('request', (request) => note(request.url()));
  context.on('page', (page) => page.on('websocket', (socket) => note(socket.url())));
  const page = await context.newPage();

  // Not `context.grantPermissions`: with that Chromium says no to all it does not name. The answers
  // hold for as long as the session is there that gave them.
  const own = await context.newCDPSession(page);
  const { targetInfo } = await own.send('Target.getTargetInfo');
  await own.detach();
  const all: CDPSession = await browser.newBrowserCDPSession();
  const allow: Person['allow'] = async (name, setting) => {
    if (name === 'loopback-network') denied = setting === 'denied';
    await all.send('Browser.setPermission', {
      permission: { name },
      setting,
      origin: WEBSITE,
      browserContextId: targetInfo.browserContextId,
    });
  };
  await allow('clipboard-read', 'granted');
  await allow('clipboard-write', 'granted');
  return { page, context, problems, asked, allow };
}

/** What the browser says when the page asks whether it may reach programs on this computer. */
const mayReachPrograms = (page: Page): Promise<string> =>
  page.evaluate(async () => (await navigator.permissions.query({ name: 'loopback-network' as any })).state);

/** From the website to a first project with the sample media in it. */
async function firstCut(page: Page, name: string): Promise<void> {
  await page.goto(SITE);
  await page.getByRole('link', { name: 'Open the editor' }).first().click();
  await expect(page.getByRole('region', { name: 'New here?' })).toBeVisible();
  await button(page, /^Landscape/).click();
  await ready(page);
  await button(page, 'Use sample videos').click();
  await expect(page.locator('.clip')).toHaveCount(5, { timeout: 60_000 });
  await page.getByLabel('Project name').fill(name);
  await page.getByLabel('Project name').press('Enter');
}

const seek = (page: Page, frame: number): Promise<void> =>
  page.evaluate((frame) => (window as any).tandem.cmd.seek(frame), frame);

/** Play the timeline, and see that the picture is there, the playhead moves and sound comes out. */
async function plays(page: Page): Promise<void> {
  // The sample fades in from black.
  await seek(page, 60);
  await expect.poll(() => page.evaluate(coloursShown), { timeout: 30_000 }).toBeGreaterThan(4);
  await button(page.locator('.transport'), 'Play').click();
  const came = await page.evaluate(async () => {
    const { player } = (window as any).tandem.session;
    const [until, came] = [performance.now() + 30_000, { frames: 0, sound: false }];
    for (let at = player.getFrame(); performance.now() < until; at = player.getFrame()) {
      if (came.frames > 30 && came.sound) break;
      // It has come to the end before everything was there.
      if (!player.getState().playing) {
        player.seek(60);
        player.play();
      }
      await new Promise((r) => setTimeout(r, 50));
      came.frames += Math.max(0, player.getFrame() - at);
      came.sound ||= Math.max(...player.levels().master) > 0.01;
    }
    return came;
  });
  expect(came).toEqual({ frames: expect.any(Number), sound: true });
  expect(came.frames).toBeGreaterThan(30);
  await button(page.locator('.transport'), 'Pause').click();
}

/** Put a title at the playhead, by the keyboard. */
async function writeTitle(page: Page, text: string): Promise<void> {
  await page.keyboard.press('t');
  await expect(page.getByRole('textbox', { name: 'Title text' })).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await expect.poll(() => titles(page)).toContain(text);
}

const whole = (page: Page): Promise<unknown> =>
  page.evaluate(() => JSON.parse(JSON.stringify((window as any).tandem.session.store.root())));
/** Both have the same project before them, to the last value. */
const same = (one: Page, other: Page): Promise<void> =>
  expect(async () => expect(await whole(one)).toEqual(await whole(other))).toPass({ timeout: 20_000 });

const pill = (page: Page) => page.locator('.conn');
const role = (page: Page): Promise<string> =>
  page.evaluate(() => (window as any).tandem.session.getMeta().role);
const about = (page: Page) => page.getByRole('region', { name: 'About this project' });

/** Everything of the project has gone to the computer it is shared from. */
const uploaded = (page: Page) =>
  page.waitForFunction(
    () => {
      const assets: any[] = Object.values((window as any).tandem.session.store.get().assets);
      return assets.length > 0 && assets.every((asset) => asset.uploaded);
    },
    undefined,
    { timeout: 60_000 },
  );

/** Share the open project from the dialog that says that the computer is connected. Gives the link. */
async function shareAs(page: Page, name: string): Promise<string> {
  const ask = dialog(page, 'Your computer is connected');
  await ask.getByLabel('Your name, as friends see it').fill(name);
  await button(ask, 'Share this project').click();
  const shared = dialog(page, 'Share project');
  await expect(shared.getByLabel('Share link')).toHaveValue(/#\/p\//);
  await button(shared, 'Copy link').click();
  await expect(button(shared, 'Copy again')).toBeVisible();
  const link = await clipboard(page);
  await page.keyboard.press('Escape');
  await expect(pill(page)).toHaveText('All changes synced');
  return link;
}

test('a project made alone is shared, edited together, and goes on at the address of the next day', async ({
  browser,
}) => {
  const computer = await Computer.create('quiet-lake-1234', 'brave-moon-5678');
  leave.push(() => computer.close());
  const mia = await person(browser, computer);
  const ada = await person(browser, computer);
  const tom = await person(browser, computer);

  await test.step('Mia makes a first cut, alone', async () => {
    await firstCut(mia.page, 'Holiday film');
    await plays(mia.page);
    await expect(pill(mia.page)).toHaveText('Saved on this device');
  });

  let sharing = await test.step('she is shown one line, and her computer runs it', async () => {
    await openShare(mia.page);
    const steps = dialog(mia.page, 'Edit this with friends');
    await expect(steps.locator('.line__text')).toHaveText(`curl -fsSL ${SITE}share.sh | sh`);
    await expect(steps).toContainText('Waiting for your computer. This window changes by itself.');
    const sharing = await computer.share();
    expect(sharing.program.output).toContain(
      '1. A page has opened in your browser. Press Connect if it asks you to.',
    );
    return sharing;
  });

  const second = await test.step('she connects her browser in the page that opens', async () => {
    const second = await mia.context.newPage();
    await second.goto(sharing.opened);
    await expect(heading(second, 'Connect this browser to your computer')).toBeVisible();
    await expect(second.getByText('Access other apps and services on this device')).toBeVisible();
    // Whatever the page does by itself must not raise the browser's question.
    expect(await mayReachPrograms(second)).toBe('prompt');
    expect([...mia.asked]).toEqual([computer.address]);
    await look(second, 'hosted-1-connect');
    // Nobody can press Allow in a browser without a window. It is as if she had.
    await mia.allow('loopback-network', 'granted');
    await button(second, 'Connect').click();
    await expect(heading(second, 'Your computer is connected')).toBeVisible();
    await expect(second.getByText('Go back to the tab with your project')).toBeVisible();
    return second;
  });

  const link = await test.step('the tab with her project knows, and she shares it', async () => {
    await mia.page.bringToFront();
    const link = await shareAs(mia.page, 'Mia');
    const words = new URLSearchParams(link.split('?')[1]);
    expect(link.startsWith(`${EDITOR}#/p/`)).toBe(true);
    expect([...words.keys()]).toEqual(['t', 's', 'v', 'by']);
    expect(words.get('s')).toBe(sharing.address);
    expect(words.get('by')).toBe('Mia');
    await uploaded(mia.page);
    return link;
  });

  await test.step('Ada opens the link, and plays what she has not got yet', async () => {
    // Her line is slow: no file is through until this is called.
    const through = computer.internet.holdFiles();
    await ada.page.goto(link);
    await connected(ada.page);
    await expect(about(ada.page)).toContainText(
      'You are in Holiday film, shared by Mia. You can change everything, and everyone sees it at once.',
    );
    await about(ada.page).getByLabel('Your name').fill('Ada');
    await button(about(ada.page), 'Got it').click();
    await expect(button(mia.page, /^Follow Ada/)).toBeVisible();
    await expect(ada.page.locator('.clip')).toHaveCount(5);
    await plays(ada.page);

    // And one from the pool, by itself.
    await expect(ada.page.locator('.asset')).toHaveCount(SAMPLES.length);
    const asked: string[] = [];
    ada.page.on('request', (r) => asked.push(r.url()));
    await ada.page.getByRole('row', { name: 'fractal.mp4' }).dblclick();
    await expect(ada.page.locator('.source__name')).toHaveText('fractal.mp4');
    await expect.poll(() => source(ada.page), { timeout: 30_000 }).not.toBeNull();
    await ada.page.evaluate(() => (window as any).tandem.session.getMeta().monitor.play());
    await expect.poll(async () => (await source(ada.page))?.frame).toBeGreaterThan(30);
    // It came from Mia's computer, by the address and with the word of the link.
    const at = new RegExp(`^${sharing.address}/.*\\?t=`);
    expect(asked.filter((url) => at.test(url))).not.toEqual([]);
    await look(ada.page, 'hosted-2-friend');
    expect(await kept(ada.page)).toEqual(SAMPLES.map(() => false));
    through();
    await expect.poll(() => kept(ada.page), { timeout: 60_000 }).toEqual(SAMPLES.map(() => true));
    await ada.page.keyboard.press('Escape');
    await expect(ada.page.locator('.source')).toHaveCount(0);
  });

  await test.step('both edit, at the same time', async () => {
    const before = await mia.page.locator('.clip').count();
    await seek(mia.page, 60);
    await Promise.all([writeTitle(ada.page, 'From Ada'), mia.page.keyboard.press('s')]);
    await expect.poll(() => titles(mia.page)).toContain('From Ada');
    await expect.poll(() => mia.page.locator('.clip').count()).toBeGreaterThan(before + 1);
    await same(mia.page, ada.page);
  });

  await test.step('her computer is switched off, and both go on', async () => {
    await sharing.stop();
    expect(sharing.program.output.trimEnd()).toMatch(/Sharing has stopped\. Everything is saved\.$/);
    await expect(pill(mia.page)).toHaveText('Not shared right now');
    await expect(heading(second, 'Sharing is not running')).toBeVisible();
    await expect(pill(ada.page)).toHaveText('Not connected: changes kept here');
    await writeTitle(mia.page, 'Made at home');
    await writeTitle(ada.page, 'Made on the train');
    await look(ada.page, 'hosted-3-away');
    // She closes it, and opens it again without having heard from Mia.
    await expect
      .poll(() => ada.page.evaluate(() => (window as any).tandem.session.getMeta().notSaving))
      .toBe(null);
    await ada.page.waitForTimeout(1000);
    await ada.page.reload();
    await ready(ada.page);
    expect(await titles(ada.page)).toContain('Made on the train');
    await expect(pill(ada.page)).toHaveText('Not connected: changes kept here');
    await plays(ada.page);
    expect(await titles(mia.page)).not.toContain('Made on the train');
  });

  await test.step('the next day it has another address, and what each did comes together', async () => {
    sharing = await computer.share();
    expect(sharing.program.output).toContain(
      'Your address has changed. Links you sent before no longer work.',
    );
    await expect(pill(mia.page)).toHaveText('All changes synced');

    // The page that opens has nothing left to press but this.
    const today = await mia.context.newPage();
    await today.goto(sharing.opened);
    await expect(heading(today, 'Your computer is connected')).toBeVisible();
    await button(today, 'Copy new link to Holiday film').click();
    await expect(today.getByText('Link to “Holiday film” copied. Whoever has it can edit.')).toBeVisible();
    await look(today, 'hosted-4-next-day');
    const renewed = await clipboard(today);
    expect(new URLSearchParams(renewed.split('?')[1]).get('s')).toBe(sharing.address);

    await pill(ada.page).click();
    await button(dialog(ada.page, 'Mia’s computer is not reachable'), 'Paste a new link').click();
    await ada.page.getByLabel('Share link').fill(renewed);
    await button(dialog(ada.page, 'Join a project'), 'Join').click();
    await connected(ada.page);
    await expect(pill(ada.page)).toHaveText('All changes synced');
    await expect.poll(() => titles(mia.page)).toContain('Made on the train');
    await expect.poll(() => titles(ada.page)).toContain('Made at home');
    await same(mia.page, ada.page);
    expect([await role(mia.page), await role(ada.page)]).toEqual(['owner', 'editor']);
  });

  await test.step('Tom has a link to watch with, and cannot change a thing', async () => {
    await openShare(mia.page);
    const share = dialog(mia.page, 'Share project');
    await expect(share.locator('.person', { hasText: 'Mia (you)' })).toContainText('Owner');
    await share.getByText('Can view', { exact: true }).click();
    await button(share, 'Copy link').click();
    await expect(button(share, 'Copy again')).toBeVisible();
    const toWatch = await clipboard(mia.page);
    await mia.page.keyboard.press('Escape');

    await tom.page.goto(toWatch);
    await connected(tom.page);
    await expect(about(tom.page)).toContainText(
      'You can watch it being made. You cannot change it or comment.',
    );
    await plays(tom.page);
    await same(tom.page, mia.page);
    const before = await whole(mia.page);

    await tom.page.keyboard.press('t');
    await expect(tom.page.locator('.toast')).toContainText('view-only');
    await tom.page.keyboard.press('Control+a');
    await tom.page.keyboard.press('Delete');
    await expect(tom.page.getByLabel('Project name')).toHaveAttribute('readonly');
    await expect(button(tom.page, 'Import media')).toBeDisabled();
    // Nor does he get anywhere with an editor that lets him: Mia's computer does not take it.
    await tom.page.evaluate(() => {
      const { session } = (window as any).tandem;
      (window as any).__before = session;
      const clips = session.doc.getMap('clips');
      session.doc.transact(() => Array.from(clips.keys()).forEach((id) => clips.delete(id)));
    });
    await tom.page.waitForFunction(() => {
      const { session } = (window as any).tandem;
      return session && session !== (window as any).__before && session.getMeta().synced;
    });
    await same(tom.page, mia.page);
    expect(await whole(mia.page)).toEqual(before);
    expect(await role(tom.page)).toBe('viewer');
  });

  // Mia's browser goes to her own computer by the short way, and nobody else's is ever sent there.
  expect([...mia.asked]).toEqual([computer.address]);
  expect([...ada.asked]).toEqual(computer.addresses.slice(1));
  expect([...tom.asked]).toEqual([sharing.address]);
  // The website hears of no project and no key.
  expect(pages.requests.filter((request) => /[?&]\w|\/api\/|\/ws\//.test(request))).toEqual([]);
  expect({ mia: mia.problems, ada: ada.problems, tom: tom.problems }).toEqual({ mia: [], ada: [], tom: [] });
});

test('somebody whose browser refuses connects over the internet, today and tomorrow', async ({ browser }) => {
  const computer = await Computer.create('quiet-lake-1234', 'brave-moon-5678');
  leave.push(() => computer.close());
  const mia = await person(browser, computer);
  const ada = await person(browser, computer);
  await firstCut(mia.page, 'Holiday film');
  await mia.allow('loopback-network', 'denied');

  /** From the page that the command opens to a connected browser. */
  const connectOverInternet = async (page: Page, host: string): Promise<void> => {
    await button(page, 'Connect over the internet instead').click();
    await expect(page.locator('.screen__host')).toHaveText(host);
    // It has shown where to, and asked nobody there yet.
    expect([...mia.asked]).not.toContain(`https://${host}`);
    await button(page, `Connect to ${host}`).click();
    await expect(heading(page, 'Your computer is connected')).toBeVisible();
  };

  let sharing = await computer.share();
  await test.step('Mia is told how to allow it, and what else there is', async () => {
    const second = await mia.context.newPage();
    await second.goto(sharing.opened);
    await button(second, 'Connect').click();
    await expect(heading(second, 'The browser does not allow it yet')).toBeVisible();
    await expect(second.getByText('Your videos then go out and come back')).toBeVisible();
    await look(second, 'hosted-5-refused');
    await connectOverInternet(second, 'quiet-lake-1234.trycloudflare.com');
    await second.close();
  });

  await test.step('she shares, and works with Ada', async () => {
    await openShare(mia.page);
    const link = await shareAs(mia.page, 'Mia');
    expect(new URLSearchParams(link.split('?')[1]).get('s')).toBe(sharing.address);
    await uploaded(mia.page);
    await ada.page.goto(link);
    await connected(ada.page);
    await expect.poll(() => kept(ada.page), { timeout: 60_000 }).toEqual(SAMPLES.map(() => true));
    await button(about(ada.page), 'Got it').click();
    await Promise.all([writeTitle(ada.page, 'From Ada'), writeTitle(mia.page, 'From Mia')]);
    await same(mia.page, ada.page);
  });

  await test.step('tomorrow the way there is another one', async () => {
    await sharing.stop();
    // Nobody answers at the address she knows. Sharing may run at another one by now.
    await expect(pill(mia.page)).toHaveText('Not connected: changes kept here');
    await writeTitle(mia.page, 'Made at home');
    sharing = await computer.share();
    const today = await mia.context.newPage();
    await today.goto(sharing.opened);
    await look(today, 'hosted-6-next-day');
    await button(today, 'Connect').click();
    await expect(heading(today, 'The browser does not allow it yet')).toBeVisible();
    await connectOverInternet(today, 'brave-moon-5678.trycloudflare.com');
    await expect(pill(mia.page)).toHaveText('All changes synced');
    expect(await role(mia.page)).toBe('owner');

    await button(today, 'Copy new link to Holiday film').click();
    await expect(today.getByText('Link to “Holiday film” copied. Whoever has it can edit.')).toBeVisible();
    await ada.page.goto(await clipboard(today));
    await connected(ada.page);
    await expect.poll(() => titles(ada.page)).toContain('Made at home');
    await same(mia.page, ada.page);
  });

  expect([...ada.asked]).toEqual(computer.addresses.slice(1));
  expect(pages.requests.filter((request) => /[?&]\w|\/api\/|\/ws\//.test(request))).toEqual([]);
  expect({ mia: mia.problems, ada: ada.problems }).toEqual({ mia: [], ada: [] });
});
