import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { newProject, noReloads } from './helpers';
import {
  answerLocal,
  button,
  clipboard,
  closeQuestion,
  connected,
  connectTo,
  dialog,
  freePort,
  invite,
  list,
  localAnswer,
  look,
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
  startTunnel,
  WEBSITE,
} from './own-servers';

/**
 * Every screen on the way from a project of one's own to one that friends work on, as a person meets
 * them, on the host's side and on the guest's: what it says, where the keyboard is, and what
 * becomes of it when something changes by itself.
 */
putAwayAfterEach();

const pill = (page: Page): Locator => page.locator('.conn');

/** The friend of a host who calls herself Mia, with the project open. */
async function friendOf(browser: Browser, owner: Page, role = 'editor') {
  await rename(owner, 'Mia');
  const link = await invite(owner, role);
  const friend = await somebody(browser);
  await friend.page.goto(link);
  await connected(friend.page);
  await settled(friend.page);
  return { ...friend, link };
}

test.describe('the Share dialog', () => {
  test('goes from the steps to a link in one movement, without a reload', async ({ browser }) => {
    const server = await startServer();
    const { page, context } = await somebody(browser);
    await newHostedProject(page);
    await settled(page);
    await button(page, 'Share').focus();
    await page.keyboard.press('Enter');

    // Nothing to share from yet: the steps, for the system there is, and for another when asked.
    const steps = dialog(page, 'Edit this with friends');
    await expect(steps).toContainText('Your friends open the project from your computer.');
    await expect(button(steps, 'Linux')).toHaveAttribute('aria-pressed', 'true');
    await expect(button(steps, 'Copy the line')).toBeFocused();
    await look(page, 'share-1-steps');
    await button(steps, 'Windows').click();
    await expect(steps.locator('.line__text')).toHaveText('irm https://tandem.example/share.ps1 | iex');
    await expect(steps).toContainText('type powershell, press Enter');
    await button(steps, 'Mac').click();
    await expect(steps).toContainText('type Terminal, press Return');
    await button(steps, 'Copy the line').click();
    expect(await clipboard(page)).toBe('curl -fsSL https://tandem.example/share.sh | sh');

    // What to do when it leads nowhere is there for whoever asks.
    await button(steps, 'Nothing happened?').click();
    await steps.getByLabel('Address of the page that opened').fill('https://tandem.example/');
    await button(steps, 'Connect').click();
    await expect(steps.getByRole('alert')).toContainText('It has #/connect in it.');
    await look(page, 'share-2-nothing-happened');
    // The guide in the editor has these very steps, and no more on what can go wrong with them.
    const more = steps.getByRole('link', { name: 'What can go wrong, and what to do' });
    await expect(more).toHaveAttribute('href', /\/docs\/GUIDE\.md#when-something-goes-wrong$/);
    await expect(more).toHaveAttribute('target', '_blank');

    // The page that opens is another tab, and connects there. This one hears of it by itself.
    await expect(steps.locator('.steps__live')).toHaveText(
      'Waiting for your computer. This window changes by itself.',
    );
    await button(steps, 'Copy the line').focus();
    const other = await context.newPage();
    await connectTo(other, server);
    await expect(other.getByText('Go back to the tab with your project')).toBeVisible();
    await look(other, 'connect-6-connected-other-tab');
    await other.close();
    await page.bringToFront();
    const there = dialog(page, 'Your computer is connected');
    await expect(there).toContainText('Only people with a link can open it.');
    await expect(there.getByRole('status')).toHaveText('Your computer is connected.');
    // The keyboard was on what is gone, and is on the first thing to do now.
    const name = there.getByLabel('Your name, as friends see it');
    await expect(name).toBeFocused();
    await look(page, 'share-3-ready');
    await page.keyboard.type('Mia');
    await page.keyboard.press('Enter');

    // Shared, and the link is there to be copied with the next press.
    const done = dialog(page, 'Share project');
    await expect(button(done, 'Copy link')).toBeFocused();
    const field = done.getByLabel('Share link');
    await expect(field).toHaveValue(/#\/p\/[\w-]+\?t=.*&by=Mia$/);
    await expect(done).toContainText(
      'Friends open it in Chrome or Edge on a computer. On a phone they can watch and comment. Nothing to install.',
    );
    await expect(done).toContainText('while the command window is open and the computer is awake');
    // One that names localhost, as every server in these tests does.
    await expect(done).toContainText('This link only works on this computer.');
    await look(page, 'share-4-shared');
    await page.keyboard.press('Enter');
    await expect(button(done, 'Copy again')).toBeFocused();
    // The one about the line may still be there.
    await expect(page.locator('.toast').last()).toHaveText('Link copied. Whoever has it can edit.');
    expect(await clipboard(page)).toContain('&by=Mia');
    expect(await list(page)).toHaveLength(1);
    // The dialog that was opened from the keyboard hands it back to its button in the new top bar.
    await page.keyboard.press('Escape');
    await expect(button(page, 'Share')).toBeFocused();

    // Whoever has a name is not asked for it again.
    await newHostedProject(page);
    await openShare(page);
    await expect(button(page, 'Share this project')).toBeFocused();
    await expect(page.getByLabel('Your name, as friends see it')).toHaveCount(0);
  });

  test('says when sharing does not run, how to start it, and that the friends need a new link', async ({
    browser,
  }) => {
    const first = await freePort();
    const server = await startServer(undefined, undefined, `http://localhost:${first}`);
    const { page: owner } = await somebody(browser);
    await connectTo(owner, server);
    await newHostedProject(owner);
    await openShare(owner);
    await shareThis(owner);
    await expect(owner.getByText('Your address has changed')).toHaveCount(0);
    await button(owner, 'Close').click();
    await expect(pill(owner)).toHaveText('All changes synced');

    await server.stop();
    await expect(pill(owner)).toHaveText('Not shared right now');
    await look(owner, 'pill-host');
    await pill(owner).hover();
    await expect(owner.getByRole('tooltip')).toContainText('your friends cannot reach this project');
    await expect(owner.locator('.toast', { hasText: 'Sharing is not running' })).toBeVisible();
    // It stays there to be read as well.
    await expect(owner.locator('.topbar').getByRole('status')).toHaveText('Not shared right now');
    await pill(owner).click();
    const off = dialog(owner, 'Sharing is not running');
    await expect(off.locator('.line__text')).toHaveText('curl -fsSL https://tandem.example/share.sh | sh');
    await expect(off).toContainText('Afterwards your friends need a new link. You get it here.');
    await expect(off.getByLabel('Share link')).toHaveCount(0);
    await expect(button(off, 'Copy the line')).toBeFocused();
    await look(owner, 'share-5-not-running');

    // Started again, it has another address. The dialog hears of both by itself.
    const second = await freePort();
    await startServer(server, server.port, `http://localhost:${second}`);
    const back = dialog(owner, 'Share project');
    await expect(back).toContainText('Your address has changed. Links you sent before no longer open.');
    await expect(button(back, 'Copy new link')).toBeFocused();
    // Said once, and by the dialog that is open.
    await expect(back.getByRole('status').first()).toHaveText('This project is shared.');
    await expect(owner.locator('.toast', { hasText: 'Connected again.' })).toHaveCount(0);
    await look(owner, 'share-6-address-changed');
    await owner.keyboard.press('Enter');
    await expect(back).not.toContainText('Your address has changed');
    expect(await clipboard(owner)).toContain(encodeURIComponent(`http://localhost:${second}`));
    await expect(button(back, 'Copy again')).toBeFocused();
  });

  test('left open, it hears of a new address, and shows no link that leads to the old one', async ({
    browser,
  }) => {
    const server = await startServer(undefined, undefined, 'https://first-lake.example');
    const { page } = await somebody(browser);
    // The tunnel of a program that goes on running: it is lost for a while, and then another one.
    let outside: string | null = 'https://first-lake.example';
    await page.route(`${server.address}/api/health`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), publicUrl: outside } });
    });
    await connectTo(page, server);
    await newHostedProject(page);
    await openShare(page);
    await shareThis(page);
    const open = dialog(page, 'Share project');
    const field = open.getByLabel('Share link');
    await button(open, 'Copy link').click();
    await expect(field).toHaveValue(/first-lake/);

    outside = null;
    await page.waitForTimeout(3500);
    outside = 'https://second-lake.example';
    await expect(open).toContainText('Your address has changed. Links you sent before no longer open.');
    await expect(field).toHaveValue('');
    await look(page, 'share-6-address-changed-while-open');
    await button(open, 'Copy new link').click();
    await expect(field).toHaveValue(/second-lake/);
    expect(await clipboard(page)).toContain('second-lake');
    await expect(open).not.toContainText('Your address has changed');
    await expect(button(open, 'Copy again')).toBeVisible();
  });

  test('with a project that is not shared yet, waits for the computer that was connected before', async ({
    browser,
  }) => {
    const server = await startServer();
    const { page } = await somebody(browser);
    await connectTo(page, server);
    await server.stop();
    await newHostedProject(page);
    await openShare(page);
    const off = dialog(page, 'Sharing is not running');
    await expect(off).toContainText('Waiting for your computer.');
    await expect(off).not.toContainText('Afterwards your friends need a new link');
    await startServer(server, server.port);
    await expect(dialog(page, 'Your computer is connected')).toBeVisible();
    await expect(page.getByLabel('Your name, as friends see it')).toBeFocused();
  });

  test('puts what the browser asks into words, and what to do after a no', async ({ browser }) => {
    const server = await startServer(undefined, undefined, undefined, WEBSITE);
    const { page } = await somebody(browser);
    await localAnswer(page, 'prompt');
    await page.goto(WEBSITE);
    await page.evaluate(
      ([base, serverId, key]) =>
        localStorage.setItem(
          'tandem.own-server.v1',
          JSON.stringify({ base, serverId, key, publicUrl: null }),
        ),
      [server.address, server.id, server.key],
    );
    await page.reload();
    await page.locator('.starter').first().click();
    await ready(page);
    await openShare(page);
    const before = dialog(page, 'Connect this browser to your computer');
    await expect(before).toContainText('Access other apps and services on this device');
    await look(page, 'share-7-ask');
    // Nothing raises the question but the press.
    expect(await page.evaluate(() => (window as any).__asked)).toBeUndefined();
    await button(before, 'Connect').focus();
    await page.keyboard.press('Enter');
    const asking = dialog(page, 'Your browser is asking');
    await expect(button(asking, 'Cancel')).toBeFocused();
    await look(page, 'share-8-asking');
    await page.keyboard.press('Enter');
    await expect(button(before, 'Connect')).toBeFocused();

    // Closed without an answer, there are two things it can be. The first to do is to try again.
    await page.keyboard.press('Enter');
    await expect(asking).toBeVisible();
    await closeQuestion(page);
    const unanswered = dialog(page, 'Not connected yet');
    await expect(unanswered.getByRole('listitem')).toHaveCount(2);
    await expect(button(unanswered, 'Try again')).toBeFocused();
    await look(page, 'share-12-unanswered');

    await page.keyboard.press('Enter');
    await expect(asking).toBeVisible();
    await answerLocal(page, 'denied');
    const no = dialog(page, 'The browser does not allow it yet');
    await expect(no.getByRole('listitem')).toHaveCount(3);
    await expect(no).toContainText('Switch on Apps on device.');
    await expect(button(no, 'Try again')).toBeFocused();
    await look(page, 'share-9-refused');
    // Allowed in the browser's own settings, it is noticed without a press as well.
    await answerLocal(page, 'granted');
    await expect(dialog(page, 'Your computer is connected')).toBeVisible();
  });

  for (const [role, label, says] of [
    [
      'editor',
      'Not connected: changes kept here',
      'You can go on editing. Your changes are kept in this browser',
    ],
    [
      'commenter',
      'Not connected · comment only',
      'You see the project as it was when you were last connected.',
    ],
  ] as const) {
    test(`tells a guest who is ${role} what holds while the host is away`, async ({ browser }) => {
      const port = await freePort();
      const server = await startServer(undefined, undefined, `http://localhost:${port}`);
      const way = await startTunnel(port, server.port);
      const owner = await shared(browser, server);
      const { page } = await friendOf(browser, owner, role);
      await openShare(page);
      if (role === 'editor')
        await expect(page.getByText('Shared from Mia’s computer. Friends can open it while')).toBeVisible();
      else await expect(page.getByText('You have comment-only access.')).toBeVisible();
      await look(page, `guest-${role}-shared`);
      await button(page, 'Close').click();

      await way.stop();
      await expect(pill(page)).toHaveText(label);
      await look(page, `pill-${role}`);
      await expect(page.locator('.toast', { hasText: 'Mia’s computer is not reachable.' })).toBeVisible();
      // The versions are out of reach, which is not to say that there are none.
      const versions = dialog(page, 'Version history');
      await page.evaluate(() => (window as any).tandem.ui.setState({ dialog: 'versions' }));
      await expect(versions).toContainText(
        'Mia’s computer cannot be reached right now. The versions are kept there.',
      );
      await expect(versions).not.toContainText('No versions yet');
      await look(page, `guest-${role}-versions`);
      await page.keyboard.press('Escape');
      await pill(page).click();
      const away = dialog(page, 'Mia’s computer is not reachable');
      await expect(away).toContainText(says);
      await expect(away).toContainText('If Mia has started sharing again since, ask for the new link');
      await expect(away.getByLabel('Share link')).toHaveCount(0);
      await look(page, `guest-${role}-away`);

      // The new link is pasted here, and everything goes on from there.
      const next = await freePort();
      await server.stop();
      const again = await startServer(server, server.port, `http://localhost:${next}`);
      await startTunnel(next, again.port);
      await connected(owner);
      await button(away, 'Paste a new link').click();
      const join = dialog(page, 'Join a project');
      await join.getByLabel('Share link').fill(await invite(owner, role));
      await page.keyboard.press('Enter');
      await connected(page);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(pill(page)).toHaveText(role === 'editor' ? 'All changes synced' : 'Comment-only access');
    });
  }

  test('does not send the owner to somebody else for a link', async ({ browser }) => {
    const [first, second] = [await startServer(), await startServer()];
    const owner = await shared(browser, first);
    await first.stop();
    const other = await owner.context().newPage();
    await other.goto(second.connect);
    await button(other, 'Connect').click();
    await button(other, 'Share from there').click();
    await expect(other.getByRole('heading', { name: 'Your computer is connected' })).toBeVisible();
    await other.close();
    await openShare(owner);
    const away = dialog(owner, 'The computer this project is on is not reachable');
    await expect(away).toContainText('You shared it from another computer, or from another sharing program');
    await expect(away).not.toContainText('ask for the new link');
    await expect(button(away, 'Paste a new link')).toHaveCount(0);
    await look(owner, 'share-13-owner-elsewhere');
    // What the dialog says to do leads back.
    const again = await startServer(first, first.port);
    await expect(dialog(owner, 'Share project')).toBeVisible();
    expect(again.id).toBe(first.id);
  });

  test('speaks of the computer, and not of a server, when that turns a link down', async ({ browser }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    const { page } = await friendOf(browser, owner);
    await page.route(`${server.address}/api/projects/**`, (route) =>
      route.request().method() === 'OPTIONS'
        ? route.continue()
        : route.fulfill({
            status: 401,
            json: { error: 'invalid token' },
            headers: { 'Access-Control-Allow-Origin': '*' },
          }),
    );
    await page.reload();
    await ready(page);
    await expect(pill(page)).toHaveText('Not syncing: link refused');
    await expect(page.locator('.toast')).toContainText('Mia’s computer no longer accepts your link');
    await pill(page).click();
    const refused = dialog(page, 'Share project');
    await expect(refused).toContainText('Mia’s computer did not accept this project’s link');
    await expect(refused).not.toContainText(/server/i);
    await look(page, 'share-10-refused-link');
    await page.unroute(`${server.address}/api/projects/**`);
    await button(refused, 'Try again').click();
    await expect(page.locator('.toast', { hasText: 'Mia’s computer accepted the link' })).toBeVisible();
    await expect(refused.getByLabel('Share link')).toBeVisible();
    await connected(page);
  });

  test('says why a page that came over plain HTTP reaches nobody', async ({ browser }) => {
    const server = await startServer();
    const owner = await shared(browser, server);
    const { page, context } = await friendOf(browser, owner);
    await context.addInitScript(() => delete (Crypto.prototype as any).subtle);
    await page.reload();
    await ready(page);
    await openShare(page);
    await expect(dialog(page, 'Share project')).toContainText(
      'only be reached from a page that came over HTTPS',
    );
    await look(page, 'share-11-insecure');
  });

  test('takes a key that is out of date for what it is', async ({ browser }) => {
    const server = await startServer();
    const { page } = await somebody(browser);
    await connectTo(page, server);
    await server.stop();
    await startServer({ ...server, key: 'n'.repeat(43) }, server.port);
    await newHostedProject(page);
    await openShare(page);
    await button(page, 'Share this project').click();
    await expect(page.locator('.toast', { hasText: 'Your computer has a new key' })).toBeVisible();
    await expect(button(page, 'Share this project')).toBeEnabled();
    expect((await list(page))[0].token).toBeNull();
  });
});

test.describe('the Share dialog of an editor with a server of its own', () => {
  /** Have the server say `health` of itself, or nothing at all. */
  const says = (page: Page, health: object | null): Promise<unknown> =>
    page.route('**/api/health', (route) =>
      health ? route.fulfill({ json: { ok: true, name: 'tandem', version: '1', ...health } }) : route.abort(),
    );

  test('publishes in the words it always had, and has the link ready after that', async ({ page }) => {
    await noReloads(page);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await says(page, null);
    await newProject(page);
    await page.unroute('**/api/health');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await openShare(page);
    await expect(button(dialog(page, 'Share project'), 'Publish and share')).toBeFocused();
    await look(page, 'home-1-publish');
    await page.keyboard.press('Enter');
    const share = dialog(page, 'Share project');
    await expect(button(share, 'Copy link')).toBeFocused();
    await expect(share.getByLabel('Share link')).toHaveValue(/#\/p\/[\w-]+\?t=/);
    // From localhost the link leads to nobody but this computer.
    await expect(share).toContainText('This link only works on this computer.');
    await expect(share.locator('.line__text')).toHaveText('pnpm share');
    await look(page, 'home-2-shared');
    // What stands there is not on a computer that somebody has to keep awake.
    await expect(share).not.toContainText('command window is open and the computer is awake');
  });

  test('says who can share from a server that wants its key, and what to do on its own computer', async ({
    page,
    browser,
  }) => {
    await noReloads(page);
    await says(page, { create: 'key' });
    await newProject(page);
    await openShare(page);
    await expect(dialog(page, 'Share project')).toContainText(
      'To share from here, open the link the command window shows.',
    );
    await look(page, 'home-3-key-here');

    const { page: away } = await somebody(browser);
    await says(away, { create: 'key' });
    await away.goto(page.url().replace('//localhost', '//friend.localhost').replace(/#.*/, ''));
    await away.locator('.starter').first().click();
    await ready(away);
    await openShare(away);
    await expect(dialog(away, 'Share project')).toContainText(
      'Only the host can share new projects from here.',
    );
    await look(away, 'home-4-key-elsewhere');
    // It may as well not be there at all.
    await away.unroute('**/api/health');
    await says(away, null);
    await away.reload();
    await ready(away);
    await openShare(away);
    await expect(dialog(away, 'Share project')).toContainText('No collaboration server found');
    await look(away, 'home-5-no-server');
  });

  test('tells whoever shares from it that it has stopped, and what is new when it is back', async ({
    page,
  }) => {
    await noReloads(page);
    // The rooms of the project go by a way that can be cut.
    let cut = false;
    const rooms: { close(): Promise<void> }[] = [];
    await page.routeWebSocket(/\/ws\//, (room) => {
      if (cut) return void room.close();
      room.connectToServer();
      rooms.push(room);
    });
    await newProject(page);
    // This browser holds the key of the server, as after a press on Connect: its person runs it.
    const keep = (): Promise<void> =>
      page.evaluate(() =>
        localStorage.setItem(
          'tandem.own-server.v1',
          JSON.stringify({ base: '', serverId: '', key: 'k'.repeat(43), publicUrl: null }),
        ),
      );
    await keep();
    let outside = 'https://first-lake.example';
    await says(page, { create: 'key', publicUrl: outside });
    await page.reload();
    await connected(page);
    await openShare(page);
    await button(page, 'Copy link').click();
    const field = page.getByLabel('Share link');
    await expect(field).toHaveValue(/^https:\/\/first-lake\.example\/#\/p\//);
    await expect(dialog(page, 'Share project')).toContainText('while the command window is open');
    await expect(page.getByText('Your address has changed')).toHaveCount(0);

    cut = true;
    await says(page, null);
    for (const room of rooms) await room.close();
    const off = dialog(page, 'Sharing is not running');
    await expect(off.locator('.line__text')).toHaveText('pnpm share', { timeout: 60_000 });
    await look(page, 'home-6-not-running');
    outside = 'https://second-lake.example';
    await page.unroute('**/api/health');
    await says(page, { create: 'key', publicUrl: outside });
    cut = false;
    await expect(page.getByText('Your address has changed.')).toBeVisible({ timeout: 60_000 });
    await button(page, 'Copy new link').click();
    await expect(field).toHaveValue(/^https:\/\/second-lake\.example\/#\/p\//);
  });

  test('never shows what a browser says of a request without an answer', async ({ page }) => {
    await noReloads(page);
    await newProject(page);
    await page.route('**/api/**', (route) => route.abort());
    await openShare(page);
    await button(page, 'Copy link').click();
    await expect(page.locator('.toast')).toContainText(
      'The collaboration server cannot be reached right now.',
    );
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: 'versions' }));
    await page.getByLabel('Version name').fill('Rough cut');
    await page.keyboard.press('Enter');
    await expect(page.locator('.toast', { hasText: 'cannot be reached' })).toHaveCount(2);
    await expect(page.locator('.toast', { hasText: 'Failed to fetch' })).toHaveCount(0);
  });
});
