import { expect, test } from '@playwright/test';
import {
  addTitle,
  cutWire,
  face,
  hasTitle,
  joins,
  mendWire,
  notice,
  noticed,
  owner,
  saysOffline,
  shot,
  status,
  watchNotices,
} from './people';

test.describe('a connection that goes', () => {
  test('is noticed without a word from the browser, and what was made meanwhile gets there', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    const bo = await joins(browser, ada.page, 'Bo');
    await expect(status(ada.page)).toHaveText('All changes synced');
    await watchNotices(ada.page);

    await cutWire(ada.page);
    await addTitle(ada.page, 'Made in the tunnel');
    // It has not reached anybody, and nothing says that it has.
    await expect(status(ada.page)).toHaveText('Syncing…');
    await ada.page.waitForTimeout(3000);
    await expect(status(ada.page)).toHaveText('Syncing…');
    await shot(ada.page, 'pill-syncing');

    // Some 25 seconds of silence are enough. The browser itself would take minutes.
    await expect(status(ada.page)).toHaveText('Reconnecting…', { timeout: 30_000 });
    expect(await noticed(ada.page)).toEqual([]);
    await expect(status(ada.page)).toHaveText('Offline — changes will sync');
    await expect(
      notice(
        ada.page,
        'The collaboration server cannot be reached right now. Your changes stay on this device and sync later.',
      ),
    ).toBeVisible();
    await expect(status(ada.page).getByRole('status')).toHaveText('Offline — changes will sync');
    await shot(ada.page, 'pill-offline');

    await mendWire(ada.page);
    await expect(status(ada.page)).toHaveText('All changes synced');
    await expect(notice(ada.page, 'Connected again. Your changes are synced.')).toBeVisible();
    await hasTitle(bo.page, 'Made in the tunnel');
    // Bo has not moved in all this time, and is seen again all the same.
    await expect(face(ada.page, 'Bo')).toBeEnabled();
    // One notice when it had gone for a while, and one when it was back.
    expect(await noticed(ada.page)).toHaveLength(2);
    expect([...ada.errors, ...bo.errors]).toEqual([]);
    await bo.leave();
    await ada.leave();
  });

  test('is asked after at once when the browser says the network has gone, for a viewer too', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    const vic = await joins(browser, ada.page, 'Vic', 'viewer');
    const cleo = await joins(browser, ada.page, 'Cleo', 'commenter');
    await expect(status(vic.page)).toHaveText('View-only access');
    await expect(status(cleo.page)).toHaveText('Comment-only access');
    const colour = (): Promise<string> => status(vic.page).evaluate((el) => getComputedStyle(el).color);
    const calm = await colour();

    // The network that went was another one: the connection goes on, and nothing is said.
    for (const { page } of [vic, cleo, ada]) {
      await watchNotices(page);
      await saysOffline(page);
    }
    await vic.page.waitForTimeout(6000);
    await expect(status(vic.page)).toHaveText('View-only access');
    await expect(status(ada.page)).toHaveText('All changes synced');

    for (const { page } of [vic, cleo]) await cutWire(page);
    // A comment is on its way like any change, though it travels on a line of its own. It is said at
    // once, and not only when the line of the project has been silent for a while.
    await cleo.page.evaluate(() => {
      const { review } = (window as any).tandem.session;
      review.add({ text: 'Louder', frame: 0, authorId: 'cleo', authorName: 'Cleo', authorColor: '#4dabf7' });
    });
    await expect(status(cleo.page)).toHaveText('Syncing… · comment only', { timeout: 1500 });
    for (const { page } of [vic, cleo]) await saysOffline(page);
    await expect(status(vic.page)).toHaveText('Reconnecting… · view only', { timeout: 8000 });
    await expect(status(vic.page)).toHaveText('Offline, showing the last state · view only');
    await expect(status(cleo.page)).toHaveText('Offline — comments will sync · comment only');
    await expect(
      notice(vic.page, 'You see the project as it was when you were last connected.'),
    ).toBeVisible();
    await expect(notice(cleo.page, 'Your comments stay on this device and sync later.')).toBeVisible();
    // Amber, as everything that keeps work or news from getting through.
    expect(await colour()).toBe(
      await vic.page.evaluate(() => {
        const probe = document.body.appendChild(document.createElement('i'));
        probe.style.color = 'var(--amber)';
        const { color } = getComputedStyle(probe);
        probe.remove();
        return color;
      }),
    );
    expect(await colour()).not.toBe(calm);
    await shot(vic.page, 'pill-viewer-offline');
    await shot(cleo.page, 'pill-commenter-offline');

    for (const { page } of [vic, cleo]) await mendWire(page);
    await expect(status(vic.page)).toHaveText('View-only access');
    await expect(status(cleo.page)).toHaveText('Comment-only access');
    await expect(notice(vic.page, /^Connected again\.$/)).toBeVisible();
    await expect(notice(cleo.page, 'Connected again. Your comments are synced.')).toBeVisible();
    expect(await noticed(vic.page)).toHaveLength(2);
    expect(await noticed(cleo.page)).toHaveLength(2);
    expect(await noticed(ada.page)).toEqual([]);
    for (const one of [vic, cleo, ada]) await one.leave();
  });

  test('is not made much of when it is back in a moment', async ({ browser }) => {
    const ada = await owner(browser);
    const bo = await joins(browser, ada.page, 'Bo');
    await watchNotices(ada.page);
    await ada.page.evaluate(() => {
      for (const p of (window as any).tandem.session.providers) p.ws.close();
    });
    await expect(status(ada.page)).toHaveText('Reconnecting…');
    await expect(status(ada.page)).toHaveText('All changes synced');
    await expect(face(ada.page, 'Bo')).toBeEnabled();
    await ada.page.waitForTimeout(6000);
    expect(await noticed(ada.page)).toEqual([]);
    await bo.leave();
    await ada.leave();
  });
});

test.describe('somebody who is away for a moment', () => {
  test('keeps their face in the row, faded, and is followed on when they are back', async ({ browser }) => {
    const ada = await owner(browser);
    const bo = await joins(browser, ada.page, 'Bo');
    const chip = ada.page.locator('.following');
    const left = ada.page.getByRole('img', { name: 'Bo is not connected right now' });
    const frame = (): Promise<number> =>
      ada.page.evaluate(() => (window as any).tandem.session.player.getFrame());
    await addTitle(bo.page, 'Opening');
    await hasTitle(ada.page, 'Opening');
    await face(ada.page, 'Bo').click();
    await expect(chip).toHaveText('Following Bo');

    // Bo loads the page again, and comes back as another connection.
    await bo.page.evaluate(() => (window as any).tandem.cmd.seek(40));
    await expect.poll(frame).toBe(40);
    const before = await ada.page.evaluate(() => (window as any).tandem.ui.getState().following);
    await bo.page.goto('about:blank');
    await expect(left).toBeVisible();
    await expect(left).toHaveCSS('opacity', '0.4');
    await expect(chip).toHaveText('Bo is reconnecting…');
    await shot(ada.page, 'follow-waiting');
    await bo.page.goBack();
    await expect(chip).toHaveText('Following Bo');
    await expect(left).toHaveCount(0);
    expect(await ada.page.evaluate(() => (window as any).tandem.ui.getState().following)).not.toBe(before);
    await bo.page.waitForFunction(() => (window as any).tandem?.session?.getMeta().synced);
    await bo.page.evaluate(() => (window as any).tandem.cmd.seek(70));
    await expect.poll(frame).toBe(70);

    // With their own connection gone, nobody is said to have left.
    await cutWire(ada.page);
    await saysOffline(ada.page);
    await expect(chip).toHaveText('Following Bo once you are connected');
    await mendWire(ada.page);
    await expect(chip).toHaveText('Following Bo');
    await bo.page.evaluate(() => (window as any).tandem.cmd.seek(20));
    await expect.poll(frame).toBe(20);

    // Bo goes for good. The face goes first, and the waiting ends with a word.
    await watchNotices(ada.page);
    await bo.leave();
    await expect(left).toBeVisible();
    await expect(left).toHaveCount(0);
    await expect(chip).toHaveText('Bo is reconnecting…');
    await expect(notice(ada.page, 'Stopped following Bo, who has left.')).toBeVisible({ timeout: 30_000 });
    await expect(chip).toHaveCount(0);
    expect(await noticed(ada.page)).toHaveLength(1);
    expect(ada.errors).toEqual([]);
    await ada.leave();
  });
});
