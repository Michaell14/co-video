import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { USER_COLORS } from '../packages/core/src/index';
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
    await expect(notice(ada.page, 'Nothing was restored')).toContainText(
      'could not be saved first. The disk is full.',
    );
    expect(await titles(ada.page)).toEqual(['Later work', 'Opening']);
    await expect(row).toBeVisible();

    // Nor when the server does not have the last of it yet: that would not be in the version.
    await ada.page.unroute('**/versions');
    await cutWire(ada.page);
    await addTitle(ada.page, 'Still on its way', 400);
    await ada.page.getByRole('textbox', { name: 'Version name' }).fill('Not all of it');
    await ada.page.keyboard.press('Enter');
    await expect(notice(ada.page, 'No version was saved')).toContainText('have not reached the server yet');
    await expect(ada.page.locator('.version', { hasText: 'Not all of it' })).toHaveCount(0);
    await restore();
    await expect(
      notice(ada.page, 'Nothing was restored: your last changes have not reached the server yet'),
    ).toBeVisible();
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

test.describe('a version restored while somebody was not connected', () => {
  test('is told to them when they are back, and what they had can be saved', async ({ browser }) => {
    test.setTimeout(120_000);
    const ada = await owner(browser);
    await addTitle(ada.page, 'Opening');
    const bo = await joins(browser, ada.page, 'Bo');
    await hasTitle(bo.page, 'Opening');
    await openVersions(ada.page);
    await ada.page.getByRole('textbox', { name: 'Version name' }).fill('Rough cut');
    await ada.page.keyboard.press('Enter');
    await expect(ada.page.locator('.version', { hasText: 'Rough cut' })).toBeVisible();
    await ada.page.keyboard.press('Escape');
    await addTitle(ada.page, 'Second', 200);
    await hasTitle(bo.page, 'Second');

    await cutWire(bo.page);
    await bo.page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const clip = (Object.values(store.get().clips) as any[]).find((c) => c.text.content === 'Second');
      store.commit([{ op: 'updateClip', id: clip.id, patch: { name: 'Made on a train' } }]);
    });
    await openVersions(ada.page);
    await ada.page
      .locator('.version', { hasText: 'Rough cut' })
      .getByRole('button', { name: 'Restore' })
      .click();
    await ada.page.getByRole('button', { name: 'Restore version' }).click();
    await expect.poll(() => titles(ada.page)).toEqual(['Opening']);
    // Longer than Ada's own word of it lasts.
    await ada.page.waitForTimeout(11_000);
    await mendWire(bo.page);
    const told = notice(
      bo.page,
      'Ada replaced the whole project while you were not connected. Changes you made offline may be missing.',
    );
    await expect(told).toBeVisible({ timeout: 45_000 });
    expect(await titles(bo.page)).toEqual(['Opening']);
    await shot(bo.page, 'restore-missed');
    // Nobody has touched the window: it is still there when somebody comes back to it.
    await bo.page.waitForTimeout(10_500);
    const file = bo.page.waitForEvent('download');
    await told.getByRole('button', { name: 'Save my copy' }).click();
    expect((await file).suggestedFilename()).toMatch(/ \(my copy\)\.tandem$/);
    expect(readFileSync(await (await file).path(), 'utf8')).toContain('Made on a train');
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

  test('come apart as well when it falls to a tab that has lost its connection', async ({ browser }) => {
    const ada = await owner(browser);
    const second = await ada.page.context().newPage();
    await second.goto(ada.page.url());
    await second.waitForFunction(() => (window as any).tandem?.session?.getMeta().synced);
    const bo = await joins(browser, ada.page, 'Bo');
    const client = (page: Page): Promise<number> =>
      page.evaluate(() => (window as any).tandem.session.doc.clientID);
    // Of two who have placed a clip it is moved by the one with the greater number, if that one is here.
    const [here, away] =
      (await client(ada.page)) < (await client(second)) ? [ada.page, second] : [second, ada.page];
    const place = (page: Page, op: 'addClip' | 'updateClip', id: string, start: number): Promise<void> =>
      page.evaluate(
        ({ op, id, start }) => {
          const { store } = (window as any).tandem.session;
          const [other] = Object.values(store.get().clips) as any[];
          store.commit([
            op === 'addClip' ? { op, clip: { ...other, id, start } } : { op, id, patch: { start } },
          ]);
        },
        { op, id, start },
      );
    const starts = (page: Page): Promise<number[]> =>
      page.evaluate(() =>
        (Object.values((window as any).tandem.session.store.get().clips) as any[]).map((c) => c.start).sort(),
      );
    await addTitle(here, 'Ada was here');
    await place(here, 'addClip', 'zzz', 300);
    await expect.poll(() => starts(away)).toEqual([0, 300]);
    await place(away, 'updateClip', 'zzz', 600);
    await expect.poll(() => starts(bo.page)).toEqual([0, 600]);

    await cutWire(away);
    await expect
      .poll(
        async () => {
          const gone = await client(away);
          return bo.page.evaluate(
            (gone) => (window as any).tandem.session.peers.get().some((p: any) => p.clientId === gone),
            gone,
          );
        },
        { timeout: 60_000 },
      )
      .toBe(false);
    await place(bo.page, 'addClip', 'aaa', 630);
    await expect(notice(here, /landed on another clip and was moved to V\d\./)).toBeVisible();
    for (const one of [ada, bo]) await one.leave();
  });
});

/** The colour of each face in the top bar of `page`, by its letters. */
const colors = (page: Page): Promise<Record<string, string>> =>
  page.evaluate(() =>
    Object.fromEntries(
      Array.from(document.querySelectorAll<HTMLElement>('.avatars .avatar'), (el) => [
        el.textContent!.trim(),
        el.style.background,
      ]),
    ),
  );

test('no two people have the same colour, and everybody sees the same ones', async ({ browser }) => {
  const ada = await owner(browser);
  const mine = (await colors(ada.page)).AD;
  const color: string = await ada.page.evaluate(() => (window as any).tandem.session.getMeta().user.color);
  const bo = await joins(browser, ada.page, 'Bo');
  const vic = await joins(browser, ada.page, 'Vic', 'viewer');
  const people = [ada, bo, vic];
  // Everybody says the same three, each of them another one, and Ada, who was first, has hers.
  const agree = async (): Promise<Record<string, string>> => {
    await expect
      .poll(async () => {
        const [first, ...rest] = await Promise.all(people.map(({ page }) => colors(page)));
        return (
          Object.keys(first).length === 3 &&
          new Set(Object.values(first)).size === 3 &&
          first.AD === mine &&
          rest.every((one) => Object.entries(first).every(([who, c]) => one[who] === c))
        );
      })
      .toBe(true);
    return colors(bo.page);
  };
  await agree();
  // They come to the project with the very colour that Ada has, as their browsers have kept it.
  for (const { page } of [bo, vic]) {
    await page.evaluate((color) => {
      const user = JSON.parse(localStorage.getItem('tandem.user.v1')!);
      localStorage.setItem('tandem.user.v1', JSON.stringify({ ...user, color }));
    }, color);
    await page.reload();
    await page.waitForFunction(() => (window as any).tandem?.session?.getMeta().synced);
  }
  const now = await agree();
  await shot(bo.page, 'people-colors');

  // One that is taken is not to be had, and what somebody writes has the colour they have now.
  await bo.page.locator('.avatar--me').click();
  const taken = bo.page.locator('.swatch-btn').nth(USER_COLORS.indexOf(color));
  await expect(taken).toHaveAttribute('aria-disabled', 'true');
  await taken.hover();
  await expect(bo.page.getByRole('tooltip')).toHaveText('Ada has this colour');
  await shot(bo.page, 'people-swatches');
  await taken.click({ force: true });
  await bo.page.getByRole('button', { name: 'Save' }).click();
  expect(await agree()).toEqual(now);
  // The colour that had to give way is still the one Bo goes by elsewhere.
  expect(await bo.page.evaluate(() => JSON.parse(localStorage.getItem('tandem.user.v1')!).name)).toBe('Bo');
  for (const one of people) {
    expect(one.errors).toEqual([]);
    await one.leave();
  }
});
