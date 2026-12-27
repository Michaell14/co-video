import { expect, test, type Locator, type Page } from '@playwright/test';
import { dockTab } from './helpers';
import { addTitle, hasTitle, joins, notice, owner, shot, status } from './people';

const panel = (page: Page): Locator => page.locator('section[aria-label="Comments"]');
const card = (page: Page, text: string): Locator => page.locator('.comment', { hasText: text });
const composer = (page: Page): Locator => page.getByRole('textbox', { name: 'Comment at the playhead' });
const answer = (page: Page): Locator => page.getByRole('textbox', { name: 'Reply' });
const act = (of: Locator, name: string): Locator => of.getByRole('button', { name });
const openComments = async (page: Page): Promise<void> => {
  await dockTab(page, 'Comments').click();
  await expect(panel(page)).toBeVisible();
};
const write = async (page: Page, text: string): Promise<void> => {
  await composer(page).fill(text);
  await composer(page).press('Enter');
  await expect(card(page, text)).toBeVisible();
};
const ids = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as any).tandem.session.review.get().map((c: any) => c.id));
const titles = (page: Page): Promise<number> =>
  page.evaluate(() => Object.keys((window as any).tandem.session.store.get().clips).length);

test.describe('comments', () => {
  test('a deleted comment comes back from its notice, and one that others answered is asked about', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    const cleo = await joins(browser, ada.page, 'Cleo', 'commenter');
    await openComments(ada.page);
    await openComments(cleo.page);
    await write(ada.page, 'Hold this shot');
    await write(ada.page, 'Too dark');
    await expect(card(cleo.page, 'Too dark')).toBeVisible();
    const before = await ids(ada.page);

    // With the keyboard: deleted at once, and one press brings it back under its own id.
    await act(card(ada.page, 'Hold this shot'), 'Delete').focus();
    await ada.page.keyboard.press('Enter');
    await expect(card(ada.page, 'Hold this shot')).toHaveCount(0);
    await expect(card(cleo.page, 'Hold this shot')).toHaveCount(0);
    const undo = notice(ada.page, 'Comment deleted.').getByRole('button', { name: 'Undo' });
    await undo.focus();
    await ada.page.keyboard.press('Enter');
    await expect(card(ada.page, 'Hold this shot')).toBeVisible();
    await expect(card(cleo.page, 'Hold this shot')).toBeVisible();
    expect((await ids(cleo.page)).sort()).toEqual([...before].sort());

    // Ctrl+Z means the same right after it, for a commenter as well, and never the timeline.
    await addTitle(ada.page, 'Opening');
    await hasTitle(cleo.page, 'Opening');
    await act(card(ada.page, 'Hold this shot'), 'Delete').click();
    await expect(card(ada.page, 'Hold this shot')).toHaveCount(0);
    await expect(notice(ada.page, 'Comment deleted.')).toBeVisible();
    await ada.page.keyboard.press('Control+z');
    await expect(card(ada.page, 'Hold this shot')).toBeVisible();
    // It is not deleted any more, and nobody is told that it is.
    await expect(notice(ada.page, 'Comment deleted.')).toHaveCount(0, { timeout: 2000 });
    await hasTitle(ada.page, 'Opening');
    await ada.page.keyboard.press('Control+z');
    await expect.poll(() => titles(ada.page)).toBe(0);
    await write(cleo.page, 'Louder');
    await act(card(cleo.page, 'Louder'), 'Delete').click();
    await expect(card(cleo.page, 'Louder')).toHaveCount(0);
    await cleo.page.keyboard.press('Control+z');
    await expect(card(ada.page, 'Louder')).toBeVisible();

    // Cleo has answered the other one: that is said first, and nothing happens on No.
    await act(card(cleo.page, 'Too dark'), 'Reply').click();
    await answer(cleo.page).fill('Try +0.5');
    await answer(cleo.page).press('Enter');
    await expect(card(ada.page, 'Too dark').locator('.comment__reply')).toContainText('Try +0.5');
    await act(card(ada.page, 'Too dark'), 'Delete').click();
    const question = ada.page.getByRole('dialog', { name: 'Delete this comment and its replies?' });
    await expect(question).toContainText(
      'Cleo replied to it. The replies are deleted as well, for everyone.',
    );
    await shot(ada.page, 'comment-delete-question');
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(card(ada.page, 'Too dark')).toBeVisible();
    await act(card(ada.page, 'Too dark'), 'Delete').click();
    await question.getByRole('button', { name: 'Delete comment' }).click();
    await expect(card(cleo.page, 'Too dark')).toHaveCount(0);
    await shot(ada.page, 'comment-deleted');
    await notice(ada.page, 'Comment and replies deleted.').getByRole('button', { name: 'Undo' }).click();
    for (const { page } of [ada, cleo])
      await expect(card(page, 'Too dark').locator('.comment__reply')).toContainText('Try +0.5');
    for (const one of [ada, cleo]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });

  test('what is being written stays, whoever resolves or deletes the comment meanwhile', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    const cleo = await joins(browser, ada.page, 'Cleo', 'commenter');
    await openComments(ada.page);
    await openComments(cleo.page);
    await write(ada.page, 'Too dark');
    await write(ada.page, 'Hold this shot');

    await act(card(cleo.page, 'Too dark'), 'Reply').click();
    await cleo.page.keyboard.type('Try +0.5 and');
    await act(card(ada.page, 'Too dark'), 'Resolve').click();
    await expect(card(ada.page, 'Too dark')).toHaveCount(0);
    await expect(card(cleo.page, 'Too dark').getByRole('status')).toHaveText(
      'Ada resolved this. You can still reply.',
    );
    // The box has kept the keyboard as well.
    await expect(answer(cleo.page)).toBeFocused();
    await cleo.page.keyboard.type(' warmer');
    await expect(answer(cleo.page)).toHaveValue('Try +0.5 and warmer');
    await shot(cleo.page, 'comment-resolved-meanwhile');

    // It outlives the panel, and a new comment that was begun as well.
    await composer(cleo.page).fill('And the next one');
    await dockTab(cleo.page, 'Inspector').click();
    await expect(panel(cleo.page)).toHaveCount(0);
    await openComments(cleo.page);
    await expect(answer(cleo.page)).toHaveValue('Try +0.5 and warmer');
    await expect(composer(cleo.page)).toHaveValue('And the next one');
    // Coming back with it, the box does not take the keyboard for itself.
    await expect(answer(cleo.page)).not.toBeFocused();

    // And the page being loaded again. Then it is sent, and the comment goes the way it went for the others.
    await expect(status(cleo.page)).toHaveText('Comment-only access');
    await cleo.page.reload();
    if (!(await panel(cleo.page).isVisible())) await openComments(cleo.page);
    await expect(answer(cleo.page)).toHaveValue('Try +0.5 and warmer');
    await expect(composer(cleo.page)).toHaveValue('And the next one');
    await answer(cleo.page).press('Enter');
    await expect(card(cleo.page, 'Too dark')).toHaveCount(0);
    await act(panel(ada.page), 'Show resolved').click();
    await expect(card(ada.page, 'Too dark').locator('.comment__reply')).toContainText('Try +0.5 and warmer');

    // The comment itself goes: the words are still there, and can be used.
    await act(card(cleo.page, 'Hold this shot'), 'Reply').click();
    await cleo.page.keyboard.type('Two seconds more');
    await act(card(ada.page, 'Hold this shot'), 'Delete').click();
    const lost = card(cleo.page, 'The comment you were replying to was deleted.');
    await expect(lost).toContainText('Two seconds more');
    await shot(cleo.page, 'comment-reply-lost');
    // Undone, it is a reply again.
    await notice(ada.page, 'Comment deleted.').getByRole('button', { name: 'Undo' }).click();
    await expect(lost).toHaveCount(0);
    await expect(answer(cleo.page)).toHaveValue('Two seconds more');
    await act(card(ada.page, 'Hold this shot'), 'Delete').click();
    await act(lost, 'Use as a new comment').click();
    await expect(lost).toHaveCount(0);
    await expect(composer(cleo.page)).toBeFocused();
    await expect(composer(cleo.page)).toHaveValue('And the next one\nTwo seconds more');
    for (const one of [ada, cleo]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });

  test('a reply that was given up is offered again, and one without a word leaves nothing', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    await openComments(ada.page);
    await write(ada.page, 'Too dark');
    const reply = act(card(ada.page, 'Too dark'), 'Reply');
    await reply.focus();
    await ada.page.keyboard.press('Enter');
    await ada.page.keyboard.type('Half a th');
    await ada.page.keyboard.press('Escape');
    const goOn = act(card(ada.page, 'Too dark'), 'Go on with your reply');
    await expect(goOn).toBeFocused();
    await ada.page.keyboard.press('Enter');
    await expect(answer(ada.page)).toBeFocused();
    await expect(answer(ada.page)).toHaveValue('Half a th');
    await answer(ada.page).fill('');
    await ada.page.keyboard.press('Enter');
    await expect(answer(ada.page)).toHaveCount(0);
    await expect(reply).toBeFocused();
    expect(
      await ada.page.evaluate(() => Object.keys(sessionStorage).filter((k) => /drafts/.test(k))),
    ).toEqual([]);
    await ada.leave();
  });

  test('are a tab in every workspace, whatever is selected, with a key that goes there and back', async ({
    browser,
  }) => {
    const ada = await owner(browser, 'Ada', { viewport: { width: 1440, height: 900 } });
    const { page } = ada;
    await addTitle(page, 'Opening');
    const where = async () => (await page.locator('.dock').boundingBox())!;
    const column = await where();
    await dockTab(page, 'Comments').click();
    await page.locator('.clip').click();
    await expect(panel(page)).toBeVisible();
    // They stand where the inspector does, and the clip that was selected meanwhile is there.
    await dockTab(page, 'Inspector').click();
    await expect(page.locator('.insp__title')).toHaveText('Title');
    expect(await where()).toEqual(column);

    // The key takes the keyboard along: to the field, and back to the clip.
    await page.keyboard.press('Shift+C');
    await expect(composer(page)).toBeFocused();
    await page.keyboard.type('Hold this');
    await expect(composer(page)).toHaveValue('Hold this');
    await page.keyboard.press('Escape');
    await expect(composer(page)).not.toBeFocused();
    await page.keyboard.press('Shift+C');
    await expect(page.locator('.insp__title')).toHaveText('Title');
    await page.keyboard.press('Shift+C');
    await page.keyboard.press('Escape');

    // What was begun comes along to every workspace and into every window.
    for (const [ws, name] of [
      ['Colour', 'Colour'],
      ['Audio', 'Mixer'],
      ['Edit', 'Inspector'],
    ]) {
      await page.locator('.topbar__center').getByRole('button', { name: ws }).click();
      await expect(composer(page)).toHaveValue('Hold this');
      await dockTab(page, name).click();
      await expect(composer(page)).toHaveCount(0);
      await dockTab(page, 'Comments').click();
      await expect(composer(page)).toHaveValue('Hold this');
    }
    for (const size of [
      { width: 911, height: 600 },
      { width: 620, height: 700 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(size);
      await expect(composer(page)).toBeInViewport({ ratio: 1 });
      await expect(composer(page)).toHaveValue('Hold this');
    }

    // The field grows with what is written, and beyond ten lines or so it scrolls.
    await expect(composer(page)).toBeVisible();
    const field = () => composer(page).evaluate((el) => [el.clientHeight, el.scrollHeight]);
    const [low] = await field();
    await composer(page).fill(Array.from({ length: 6 }, (_, i) => `Line ${i + 1}`).join('\n'));
    const [high, all] = await field();
    expect(high).toBeGreaterThan(low);
    expect(all).toBeLessThanOrEqual(high + 1);
    await composer(page).fill(Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join('\n'));
    const [most, long] = await field();
    expect(most).toBeLessThanOrEqual(240);
    expect(long).toBeGreaterThan(most);
    await expect(panel(page).getByRole('button', { name: 'Comment', exact: true })).toBeInViewport({
      ratio: 1,
    });
    expect(ada.errors).toEqual([]);
    await ada.leave();
  });

  test('that are new have a number at the tab, until they have been seen', async ({ browser }) => {
    const ada = await owner(browser);
    await openComments(ada.page);
    await write(ada.page, 'From before');
    const cleo = await joins(browser, ada.page, 'Cleo', 'commenter');
    const tab = (page: Page) => dockTab(page, 'Comments');
    const number = (page: Page) => tab(page).locator('.tab__count');
    // Whoever comes to a project finds what is there, and nothing of it is news.
    await expect(tab(cleo.page)).toHaveAccessibleName('Comments, 1 open');
    await expect(number(cleo.page)).not.toHaveAttribute('data-new');

    // One's own is no news, and one of somebody else is.
    await dockTab(ada.page, 'Inspector').click();
    await expect(tab(ada.page)).toHaveAccessibleName('Comments, 1 open');
    await openComments(cleo.page);
    await write(cleo.page, 'Too dark');
    await expect(tab(cleo.page)).toHaveAccessibleName('Comments, 2 open');
    await expect(tab(ada.page)).toHaveAccessibleName('Comments, 2 open, 1 new');
    await expect(number(ada.page)).toHaveText('1');
    await expect(number(ada.page)).toHaveAttribute('data-new');
    await shot(ada.page, 'comments-new-number');

    // Seen, the number goes, and the card says it was new for as long as the panel is open.
    await tab(ada.page).click();
    await expect(card(ada.page, 'Too dark').getByText('New', { exact: true })).toBeVisible();
    await expect(card(ada.page, 'From before').getByText('New', { exact: true })).toHaveCount(0);
    await expect(tab(ada.page)).toHaveAccessibleName('Comments, 2 open');
    await expect(card(ada.page, 'Too dark').getByText('New', { exact: true })).toBeVisible();
    await dockTab(ada.page, 'Inspector').click();
    await openComments(ada.page);
    await expect(card(ada.page, 'Too dark').getByText('New', { exact: true })).toHaveCount(0);

    // An answer makes it new again. Resolved, it is none any more.
    await dockTab(ada.page, 'Inspector').click();
    await act(card(cleo.page, 'From before'), 'Reply').click();
    await answer(cleo.page).fill('I think so too');
    await answer(cleo.page).press('Enter');
    await expect(tab(ada.page)).toHaveAccessibleName('Comments, 2 open, 1 new');
    await act(card(cleo.page, 'From before'), 'Resolve').click();
    await expect(tab(ada.page)).toHaveAccessibleName('Comments, 1 open');

    // It is kept on the device. What somebody wrote while she was away is new when she comes back, and
    // what she had seen is not.
    const url = ada.page.url();
    await ada.page.goto('about:blank');
    await write(cleo.page, 'And too loud');
    await ada.page.goto(url);
    await expect(tab(ada.page)).toHaveAccessibleName('Comments, 2 open, 1 new');
    for (const one of [ada, cleo]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });

  test('in a low window the button that sends is in the panel as well', async ({ browser }) => {
    const ada = await owner(browser);
    await openComments(ada.page);
    await write(ada.page, 'Too dark');
    const send = panel(ada.page).getByRole('button', { name: 'Comment', exact: true });
    for (const [width, height] of [
      [1366, 650],
      [1181, 438],
      [1181, 431],
      [900, 400],
    ]) {
      await ada.page.setViewportSize({ width, height });
      await expect
        .poll(async () => {
          const [all, button] = [await panel(ada.page).boundingBox(), await send.boundingBox()];
          return all!.y + all!.height - (button!.y + button!.height);
        }, `${width}×${height}`)
        .toBeGreaterThanOrEqual(4);
    }
    expect(ada.errors).toEqual([]);
    await ada.leave();
  });

  test('somebody who may only watch reads them, and has nothing to write in', async ({ browser }) => {
    const ada = await owner(browser);
    await openComments(ada.page);
    await write(ada.page, 'Too dark');
    const bo = await joins(browser, ada.page, 'Bo', 'viewer');
    await bo.page.keyboard.press('Shift+C');
    await expect(card(bo.page, 'Too dark')).toBeVisible();
    await expect(dockTab(bo.page, 'Comments')).toBeFocused();
    await expect(composer(bo.page)).toBeDisabled();
    await expect(composer(bo.page)).toHaveAttribute('placeholder', 'You have view-only access');
    for (const name of ['Reply', 'Resolve', 'Delete'])
      await expect(act(card(bo.page, 'Too dark'), name)).toHaveCount(0);
    for (const one of [ada, bo]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });
});
