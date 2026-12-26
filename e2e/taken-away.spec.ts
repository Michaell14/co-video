import { expect, test, type Locator, type Page } from '@playwright/test';
import { addTitle, hasTitle, joins, notice, noticed, owner, shot, watchNotices } from './people';

const clip = (page: Page, id: string): Locator => page.locator(`.clip[data-clip="${id}"]`);
const commit = (page: Page, edits: unknown[]): Promise<void> =>
  page.evaluate((edits) => (window as any).tandem.session.store.commit(edits), edits as any);
const select = (page: Page, ids: string[]): Promise<void> =>
  page.evaluate((ids) => (window as any).tandem.ui.getState().select(ids), ids);
/** Until `page` has heard what `name` has selected: only then can somebody tell that they took it. */
const seesSelection = (page: Page, name: string, id: string): Promise<unknown> =>
  page.waitForFunction(
    ({ name, id }) =>
      (window as any).tandem.session.peers
        .get()
        .some((p: any) => p.user.name === name && p.selection.includes(id)),
    { name, id },
  );

test.describe('what somebody else takes away', () => {
  test('ends the drag it was in, and says who did it', async ({ browser }) => {
    const ada = await owner(browser);
    const bo = await joins(browser, ada.page, 'Bo');
    const held = await addTitle(ada.page, 'Opening');
    const other = await addTitle(ada.page, 'Closing', 200);
    await hasTitle(bo.page, 'Closing');
    await watchNotices(bo.page);
    await watchNotices(ada.page);
    const { page } = bo;

    const box = (await clip(page, held).boundingBox())!;
    const start = (id: string): Promise<number> =>
      page.evaluate((id) => (window as any).tandem.session.store.get().clips[id]?.start, id);
    await page.mouse.move(box.x + 30, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 4 });
    await expect.poll(() => page.evaluate(() => !!(window as any).tandem.ui.getState().preview)).toBe(true);
    await seesSelection(ada.page, 'Bo', held);
    // Another clip goes: that is not what is held.
    await commit(ada.page, [{ op: 'updateClip', id: other, patch: { start: 260 } }]);
    await expect.poll(() => start(other)).toBe(260);
    expect(await page.evaluate(() => !!(window as any).tandem.ui.getState().preview)).toBe(true);

    await commit(ada.page, [{ op: 'removeClip', id: held }]);
    await expect(notice(page, 'Ada removed “Opening”.')).toBeVisible();
    await expect(clip(page, held)).toHaveCount(0);
    expect(await page.evaluate(() => !!(window as any).tandem.ui.getState().preview)).toBe(false);
    await shot(page, 'taken-while-dragging');
    // The pointer is still down. Moving it and letting go does nothing any more.
    await page.mouse.move(box.x + 160, box.y + box.height / 2, { steps: 4 });
    expect(await page.evaluate(() => !!(window as any).tandem.ui.getState().preview)).toBe(false);
    await page.mouse.up();
    await page.waitForTimeout(700);
    expect(await start(other)).toBe(260);
    // One notice, and no second one from the drag that ended.
    expect(await noticed(page)).toEqual(['Ada removed “Opening”.']);
    // Ada knows what she did.
    expect(await noticed(ada.page, 'removed')).toEqual([]);

    // Undone, it is back for both, and still selected here.
    await ada.page.evaluate(() => (window as any).tandem.cmd.undo());
    await ada.page.evaluate(() => (window as any).tandem.cmd.undo());
    await expect(clip(page, held)).toHaveAttribute('data-selected', 'true');
    for (const one of [ada, bo]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });

  test('is found again where it was put, by whoever had it selected, a viewer too', async ({ browser }) => {
    const ada = await owner(browser);
    const cleo = await joins(browser, ada.page, 'Cleo');
    const vic = await joins(browser, ada.page, 'Vic', 'viewer');
    const one = await addTitle(ada.page, 'Opening');
    const two = await addTitle(ada.page, 'Closing', 200);
    for (const { page } of [cleo, vic]) await hasTitle(page, 'Closing');
    await clip(cleo.page, one).click();
    await select(vic.page, [one, two]);
    await seesSelection(ada.page, 'Cleo', one);
    await seesSelection(ada.page, 'Vic', two);

    await select(ada.page, [one, two]);
    await ada.page.evaluate(() => (window as any).tandem.cmd.makeCompound());
    const put = notice(cleo.page, 'Ada put “Opening” inside “Compound 1”.');
    await expect(put).toBeVisible();
    await expect(notice(vic.page, 'Ada put 2 clips you had selected inside “Compound 1”.')).toBeVisible();
    await shot(cleo.page, 'taken-into-compound');
    await put.getByRole('button', { name: 'Show' }).click();
    await expect(cleo.page.getByRole('navigation', { name: 'Open compound clip' })).toContainText(
      'Compound 1',
    );
    await expect(clip(cleo.page, one)).toHaveAttribute('data-selected', 'true');
    for (const person of [ada, cleo, vic]) {
      expect(person.errors).toEqual([]);
      await person.leave();
    }
  });

  test('is said where a title was being typed into, once', async ({ browser }) => {
    const ada = await owner(browser);
    const bo = await joins(browser, ada.page, 'Bo');
    const id = await addTitle(ada.page, 'Opening');
    await hasTitle(bo.page, 'Opening');
    await watchNotices(bo.page);
    await bo.page.evaluate(() => (window as any).tandem.session.player.seek(10));
    await clip(bo.page, id).click();
    await bo.page.evaluate((id) => (window as any).tandem.cmd.editText(id), id);
    await expect(bo.page.getByRole('textbox', { name: 'Title text' })).toBeFocused();
    await seesSelection(ada.page, 'Bo', id);
    await commit(ada.page, [{ op: 'removeClip', id }]);
    await expect(notice(bo.page, 'Ada removed this title. Press Escape or click to go on.')).toBeVisible();
    await shot(bo.page, 'taken-while-typing');
    await bo.page.waitForTimeout(800);
    expect(await noticed(bo.page, 'removed')).toHaveLength(1);
    for (const one of [ada, bo]) await one.leave();
  });
});
