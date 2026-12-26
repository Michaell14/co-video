import { expect, test, type Locator, type Page } from '@playwright/test';
import { addTitle, hasTitle, joins, notice, owner, shot, status } from './people';

const panel = (page: Page): Locator => page.locator('section[aria-label="Comments"]');
const card = (page: Page, text: string): Locator => page.locator('.comment', { hasText: text });
const composer = (page: Page): Locator => page.getByRole('textbox', { name: 'Comment at the playhead' });
const answer = (page: Page): Locator => page.getByRole('textbox', { name: 'Reply' });
const act = (of: Locator, name: string): Locator => of.getByRole('button', { name });
const openComments = async (page: Page): Promise<void> => {
  await page.locator('.topbar').getByRole('button', { name: 'Comments' }).click();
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
    await act(panel(cleo.page), 'Close comments').click();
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
    await act(panel(ada.page), 'Resolved').click();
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
});
