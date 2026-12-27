import { expect, test, type Browser, type Page } from '@playwright/test';
import { importFixtures, newProject, noReloads } from './helpers';

/**
 * An export by someone whose device does not have the files of the project: they are read from the
 * server, and the connection to it can be lost.
 */

const MEDIA = '**/api/projects/*/media/*';

/**
 * A second person in a shared project of a video with sound and a still, twelve frames each. Their
 * device has no room for the files, so all that is ever read of them comes from the server.
 */
async function guest(page: Page, browser: Browser): Promise<Page> {
  await noReloads(page);
  await newProject(page);
  const { online, shared } = await page.evaluate(() => {
    const { online, shared } = (window as any).tandem.session.getMeta();
    return { online, shared };
  });
  test.skip(!online || !shared, 'no collaboration server, or it is not taking new projects');
  await importFixtures(page, ['testsrc.mp4', 'green.png']);
  await page.evaluate(() => {
    const { session, cmd } = (window as any).tandem;
    session.store.commit([{ op: 'settings', patch: { width: 320, height: 180 } }]);
    for (const asset of Object.values(session.store.get().assets)) cmd.addAsset(asset);
    const clips = Object.values(session.store.get().clips) as any[];
    session.store.commit(
      clips.map(({ id, type }) => ({
        op: 'updateClip',
        id,
        patch: { start: type === 'image' ? 12 : 0, duration: 12 },
      })),
    );
  });
  await page.waitForFunction(
    () =>
      (Object.values((window as any).tandem.session.store.get().assets) as any[]).every((a) => a.uploaded),
    undefined,
    { timeout: 30_000 },
  );
  const link: string = await page.evaluate(() => (window as any).tandem.session.inviteLink('editor'));

  const context = await browser.newContext({ acceptDownloads: true });
  await context.addInitScript(() => {
    FileSystemFileHandle.prototype.createWritable = () =>
      Promise.reject(new DOMException('No room for this file.', 'QuotaExceededError'));
  });
  const theirs = await context.newPage();
  await noReloads(theirs);
  await theirs.goto(link);
  await theirs.waitForFunction(() => {
    const session = (window as any).tandem?.session;
    if (!session?.player || !session.getMeta().synced) return false;
    const { assets, clips } = session.store.get();
    return Object.keys(clips).length === 3 && (Object.values(assets) as any[]).every((a) => a.uploaded);
  });
  return theirs;
}

const openExport = (page: Page): Promise<void> =>
  page.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: 'export' }));
const exportButton = (page: Page) => page.locator('.dialog__foot .btn--primary');
const problems = (page: Page) => page.locator('.exp__problems li > span:first-child');

/** What is said of the picture and the sound of the video, and of the still. */
const UNREACHABLE = ['testsrc.mp4', 'testsrc.mp4', 'green.png'].map(
  (name) =>
    `“${name}” is not on this device and there is no connection to the server, so it is missing from the export.`,
);

test.describe('export without a connection to the server', () => {
  test('the look at the media ends, names the files and the connection, and clears when that is back', async ({
    page,
    browser,
  }) => {
    const theirs = await guest(page, browser);
    await theirs.context().setOffline(true);
    await openExport(theirs);
    await exportButton(theirs).click();
    await expect(exportButton(theirs)).toHaveText('Checking media…');
    await expect(exportButton(theirs)).toHaveText('Export anyway');
    await expect(problems(theirs)).toHaveText(UNREACHABLE);

    // The dialog finds out by itself that the connection is back.
    await theirs.context().setOffline(false);
    await expect(problems(theirs)).toHaveCount(0);
    await expect(exportButton(theirs)).toHaveText('Export');
    await exportButton(theirs).click();
    await expect(theirs.getByText('Export complete')).toBeVisible({ timeout: 30_000 });
    await theirs.context().close();
  });

  test('exporting anyway leaves out what the server has, and does not wait for it', async ({
    page,
    browser,
  }) => {
    const theirs = await guest(page, browser);
    // Everything but the media still goes through, and the session does not count as offline.
    await theirs.context().route(MEDIA, (route) => route.abort('internetdisconnected'));
    await openExport(theirs);
    await expect(exportButton(theirs)).toHaveText('Export anyway');
    await exportButton(theirs).click();
    await expect(theirs.getByText('Exported with gaps')).toBeVisible({ timeout: 60_000 });
    await expect(problems(theirs)).toHaveText(UNREACHABLE);
    await theirs.context().close();
  });

  test('sound is given up on when the connection is lost after the look at the media, and can be cancelled before', async ({
    page,
    browser,
  }) => {
    const theirs = await guest(page, browser);
    // The connection is there for the look at the media, and gone for as long as an export runs.
    let lost = 0;
    const running = theirs.locator('.exp__run');
    await theirs.context().route(MEDIA, async (route) => {
      if (!(await running.count())) return route.fallback();
      lost++;
      return route.abort('internetdisconnected');
    });
    await openExport(theirs);
    await theirs.locator('.exp__preset', { hasText: 'Audio only' }).click();
    await exportButton(theirs).click();
    await expect.poll(() => lost, { timeout: 30_000 }).toBeGreaterThan(0);
    await theirs.getByRole('button', { name: 'Cancel export' }).click();
    await expect(running).toHaveCount(0, { timeout: 2000 });

    await expect(exportButton(theirs)).toHaveText('Export');
    await exportButton(theirs).click();
    await expect(theirs.getByText('Exported with gaps')).toBeVisible({ timeout: 30_000 });
    await expect(problems(theirs)).toHaveText(UNREACHABLE.slice(0, 1));
    await theirs.context().close();
  });

  test('a file that somebody takes out of the project meanwhile is in the film as it was', async ({
    page,
    browser,
  }) => {
    const theirs = await guest(page, browser);
    // The still comes long after the video, so that nobody has asked for it when it goes.
    await theirs.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const still = (Object.values(store.get().clips) as any[]).find((c) => c.type === 'image');
      store.commit([{ op: 'updateClip', id: still.id, patch: { start: 300 } }]);
    });
    const assets = (on: Page): Promise<number> =>
      on.evaluate(() => Object.keys((window as any).tandem.session.store.get().assets).length);
    const running = theirs.locator('.exp__run');
    let gone = false;
    await theirs.context().route(MEDIA, async (route) => {
      while (!gone && (await running.count())) await new Promise((resolve) => setTimeout(resolve, 50));
      await route.fallback();
    });
    await openExport(theirs);
    await exportButton(theirs).click();
    await expect(running).toBeVisible();
    await page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const { assets, clips } = store.get();
      const still = (Object.values(assets) as any[]).find((a) => a.kind === 'image');
      const clip = (Object.values(clips) as any[]).find((c) => c.assetId === still.id);
      store.commit([
        { op: 'removeClip', id: clip.id },
        { op: 'removeAsset', id: still.id },
      ]);
    });
    await expect.poll(() => assets(theirs)).toBe(1);
    gone = true;
    await expect(theirs.locator('.exp__done')).toBeVisible({ timeout: 60_000 });
    await expect(theirs.getByText('Export complete')).toBeVisible();
    await theirs.context().close();
  });

  test('a slow connection is waited for', async ({ page, browser }) => {
    const theirs = await guest(page, browser);
    // Each request takes longer to be answered than one that fails is made again.
    let slow = true;
    let held = 0;
    await theirs.context().route(MEDIA, async (route) => {
      if (route.request().headers().range) held++;
      for (let i = 0; i < 90 && slow; i++) await new Promise((resolve) => setTimeout(resolve, 100));
      await route.fallback();
    });
    await openExport(theirs);
    await exportButton(theirs).click();
    await expect(exportButton(theirs)).toHaveText('Checking media…');
    // Nothing is found, so the export that was asked for goes ahead.
    await expect(theirs.locator('.exp__run')).toBeVisible({ timeout: 60_000 });
    slow = false;
    expect(held).toBeGreaterThan(0);
    await expect(theirs.getByText('Export complete')).toBeVisible({ timeout: 30_000 });
    await theirs.context().close();
  });
});
