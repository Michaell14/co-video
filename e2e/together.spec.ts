import { expect, test, type Page } from '@playwright/test';
import {
  addTitle,
  cutWire,
  hasTitle,
  joins,
  mendWire,
  notice,
  noticed,
  owner,
  shot,
  status,
  watchNotices,
} from './people';

const titles = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (Object.values((window as any).tandem.session.store.get().clips) as any[])
      .map((c) => c.text?.content as string)
      .sort(),
  );

const openVersions = (page: Page): Promise<void> =>
  page.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: 'versions' }));

test.describe('restoring a version with others in the project', () => {
  test('names them, keeps what is replaced as a version, and tells everybody who did it', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    const bo = await joins(browser, ada.page, 'Bo');
    const vic = await joins(browser, ada.page, 'Vic', 'viewer');
    await addTitle(ada.page, 'Opening');
    await hasTitle(bo.page, 'Opening');
    await openVersions(ada.page);
    await ada.page.getByRole('textbox', { name: 'Version name' }).fill('Rough cut');
    await ada.page.keyboard.press('Enter');
    await expect(ada.page.locator('.version', { hasText: 'Rough cut' })).toBeVisible();
    await ada.page.keyboard.press('Escape');
    // Bo goes on working, and has not been asked.
    await addTitle(bo.page, 'Work of an afternoon', 200);
    await hasTitle(ada.page, 'Work of an afternoon');
    for (const { page } of [ada, bo, vic]) await watchNotices(page);

    await openVersions(ada.page);
    await ada.page
      .locator('.version', { hasText: 'Rough cut' })
      .getByRole('button', { name: 'Restore' })
      .click();
    const question = ada.page.getByRole('dialog', { name: 'Restore “Rough cut”?' });
    await expect(question).toContainText('The project as it is now is saved as a version first');
    await expect(question).toContainText('Bo and Vic are here right now and will be told that it was you.');
    await shot(ada.page, 'restore-question');
    await question.getByRole('button', { name: 'Restore version' }).click();
    for (const { page } of [ada, bo, vic]) await expect.poll(() => titles(page)).toEqual(['Opening']);
    await expect(notice(ada.page, 'Restored “Rough cut”.')).toBeVisible();
    const told = notice(
      bo.page,
      'Ada restored “Rough cut”. The project as it was before is kept as a version.',
    );
    await expect(told).toBeVisible();
    await expect(notice(vic.page, 'Ada restored “Rough cut”.')).toBeVisible();
    await shot(bo.page, 'restore-told');

    // The way back is in the notice.
    await told.getByRole('button', { name: 'Versions' }).click();
    const kept = bo.page.locator('.version', { hasText: 'Before restoring “Rough cut”' });
    await expect(kept).toContainText('Ada');
    await shot(bo.page, 'restore-versions');
    await kept.getByRole('button', { name: 'Restore' }).click();
    await bo.page.getByRole('button', { name: 'Restore version' }).click();
    for (const { page } of [ada, bo, vic])
      await expect.poll(() => titles(page)).toEqual(['Opening', 'Work of an afternoon']);
    // Each was told of it once, and nobody of what they did themselves in the words for others.
    await ada.page.waitForTimeout(1500);
    expect(await noticed(ada.page, 'restored')).toHaveLength(1);
    expect(await noticed(bo.page, 'restored')).toHaveLength(1);
    expect(await noticed(vic.page, 'restored')).toHaveLength(2);
    for (const one of [ada, bo, vic]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });

  test('replaces nothing when what is there cannot be saved first', async ({ browser }) => {
    const ada = await owner(browser);
    await addTitle(ada.page, 'Opening');
    await expect(status(ada.page)).toHaveText('All changes synced');
    await openVersions(ada.page);
    await ada.page.getByRole('textbox', { name: 'Version name' }).fill('Rough cut');
    await ada.page.keyboard.press('Enter');
    const row = ada.page.locator('.version', { hasText: 'Rough cut' });
    await expect(row).toBeVisible();
    await addTitle(ada.page, 'Later work', 200);
    await ada.page.route('**/versions', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({
            status: 507,
            contentType: 'application/json',
            body: '{"error":"the disk is full"}',
          })
        : route.continue(),
    );
    const restore = async (): Promise<void> => {
      await row.getByRole('button', { name: 'Restore' }).click();
      await ada.page.getByRole('button', { name: 'Restore version' }).click();
    };
    await restore();
    await expect(notice(ada.page, 'Nothing was restored')).toContainText('the disk is full');
    expect(await titles(ada.page)).toEqual(['Later work', 'Opening']);
    await expect(row).toBeVisible();

    // Nor when the server does not have the last of it yet: that would not be in the version.
    await ada.page.unroute('**/versions');
    await cutWire(ada.page);
    await addTitle(ada.page, 'Still on its way', 400);
    await restore();
    await expect(notice(ada.page, 'your last changes have not reached the server yet')).toBeVisible();
    expect(await titles(ada.page)).toEqual(['Later work', 'Opening', 'Still on its way']);
    await mendWire(ada.page);
    await expect(status(ada.page)).toHaveText('All changes synced', { timeout: 40_000 });
    await restore();
    await expect.poll(() => titles(ada.page)).toEqual(['Opening']);
    // One step brings it all back.
    await ada.page.keyboard.press('Escape');
    await ada.page.evaluate(() => (window as any).tandem.cmd.undo());
    expect(await titles(ada.page)).toEqual(['Later work', 'Opening', 'Still on its way']);
    await ada.leave();
  });
});

test.describe('two clips that landed on one another', () => {
  test('are named to everybody who edits, with the way there', async ({ browser }) => {
    const ada = await owner(browser);
    const bo = await joins(browser, ada.page, 'Bo');
    const vic = await joins(browser, ada.page, 'Vic', 'viewer');
    for (const { page } of [ada, bo, vic]) await watchNotices(page);
    // Neither sees what the other does, and both use the same place.
    await cutWire(ada.page);
    await addTitle(ada.page, 'Ada was here');
    await addTitle(bo.page, 'Bo was here');
    await mendWire(ada.page);
    const text = /“(Ada|Bo) was here” landed on another clip and was moved to V\d\./;
    for (const { page } of [ada, bo]) await expect(notice(page, text)).toBeVisible({ timeout: 40_000 });
    expect(await noticed(bo.page, 'landed')).toEqual(await noticed(ada.page, 'landed'));
    expect(await noticed(vic.page, 'landed')).toEqual([]);

    const { page } = bo;
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ selection: [], scrollX: 5000 }));
    await shot(page, 'moved-notice');
    await notice(page, text).getByRole('button', { name: 'Show' }).click();
    const [said] = await noticed(page, 'landed');
    const shown = await page.evaluate(() => {
      const { session, ui } = (window as any).tandem;
      return ui.getState().selection.map((id: string) => session.store.get().clips[id].text.content);
    });
    expect(shown).toEqual([/“(.*) was here”/.exec(said)![1] + ' was here']);
    await expect(page.locator('.clip[data-selected="true"]')).toBeInViewport();
    for (const one of [ada, bo, vic]) await one.leave();
  });
});
