import { expect, test, type Page } from '@playwright/test';
import { MAIN, viewOf, type Clip } from '../packages/core/src/index';
import { importFixtures, newProject, noReloads, trackErrors } from './helpers';
import {
  at,
  cardOf,
  carry,
  clipOf,
  compounds,
  crumbs,
  entry,
  ghosts,
  gripOf,
  halves,
  joinedBy,
  laid,
  zoom,
} from './compound-lanes';
import {
  commit,
  inPage,
  lay,
  localProject,
  problems,
  root,
  said,
  seek,
  select,
  toast,
  watchToasts,
  where,
} from './compound-stage';

/**
 * Compound clips in the media pool: listed beside the files, opened, copied, renamed and deleted
 * from there, and carried to the timeline with the pointer, also to where they may not go.
 */

const heads = (page: Page): Promise<string[]> => page.locator('.pool__head h3').allTextContents();

/** The names of the compound clips in the pool, in the order they are shown. */
const listed = (page: Page): Promise<string[]> =>
  page.locator('.pool .compound .asset__name').allTextContents();

/** What the card says under the name: how often the compound clip is used. */
const uses = (page: Page, name: string) => cardOf(page, name).locator('.asset__meta');

/** The menu of a card, by a right-click on its picture. */
async function menuOf(page: Page, name: string): Promise<void> {
  await cardOf(page, name).click({ button: 'right', position: { x: 20, y: 20 } });
  await expect(page.getByRole('menu')).toBeVisible();
}

const entries = (page: Page): Promise<string[]> =>
  page.locator('[role="menu"] .menu-item__label').allTextContents();

/** A red film over 0–40 with a tone under it, made into the compound clip “Compound 1”. */
async function stage(page: Page): Promise<{ seq: string; pic: Clip; snd: Clip }> {
  await importFixtures(page, ['red.webm', 'tone.ogg']);
  await lay(page, [
    { id: 'film', type: 'video', track: 'v1', start: 0, duration: 40, file: 'red.webm' },
    { id: 'tone', type: 'audio', track: 'a1', start: 0, duration: 40, file: 'tone.ogg' },
  ]);
  await zoom(page, 6);
  await select(page, ['film', 'tone']);
  await page.keyboard.press('Alt+g');
  const { 'Compound 1': seq } = await compounds(page);
  const [pic, snd] = await halves(page, seq);
  await select(page, []);
  return { seq, pic, snd };
}

test.describe('compound clips in the media pool', () => {
  test.beforeEach(({ page }) => noReloads(page));

  test('are a section of their own as soon as there is one, with their picture, length and uses, and found by name', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await importFixtures(page, ['red.webm', 'tone.ogg']);
    // Without a compound clip the pool is the files and nothing else.
    expect(await heads(page)).toEqual([]);
    const kind = page.locator('.pool .chips .chip', { hasText: 'Compound' });
    await expect(kind).toHaveCount(0);

    await lay(page, [
      { id: 'film', type: 'video', track: 'v1', start: 0, duration: 45, file: 'red.webm' },
      { id: 'tone', type: 'audio', track: 'a1', start: 0, duration: 45, file: 'tone.ogg' },
    ]);
    await select(page, ['film', 'tone']);
    await page.keyboard.press('Alt+g');
    await expect.poll(() => heads(page)).toEqual(['Compound clips', 'Files']);
    const card = cardOf(page, 'Compound 1');
    await expect(card).toBeVisible();
    await expect(card.locator('.asset__dur')).toHaveText('0:01');
    await expect(uses(page, 'Compound 1')).toHaveText('Used once');
    // The poster of the film that is in it.
    const poster = await page.locator('.pool .asset[aria-label="red.webm"] img').getAttribute('src');
    await expect(card.locator('img')).toHaveAttribute('src', poster!);
    // The files are only on a timeline inside now, and read as used all the same.
    await expect(page.locator('.pool .asset[aria-label="red.webm"] .asset__used')).toBeVisible();
    await expect(page.locator('.pool .asset[aria-label="tone.ogg"] .asset__used')).toBeVisible();

    // The kinds: compound clips alone, or files of one kind without them.
    await expect(kind).toHaveText('Compound1');
    await kind.click();
    await expect(page.locator('.pool .asset')).toHaveCount(0);
    await expect(card).toBeVisible();
    await page.locator('.pool .chips .chip', { hasText: 'Video' }).click();
    await expect(card).toHaveCount(0);
    await expect.poll(() => heads(page)).toEqual([]);
    await page.locator('.pool .chips .chip', { hasText: 'All' }).click();
    // Searched by name, among the files.
    const search = page.getByRole('textbox', { name: 'Search media' });
    await search.fill('compo');
    await expect(card).toBeVisible();
    await expect(page.locator('.pool .asset')).toHaveCount(0);
    await search.fill('tone');
    await expect(card).toHaveCount(0);
    await expect(page.locator('.pool .asset')).toHaveCount(1);
    await search.fill('');
    expect(problems(errors)).toEqual([]);
  });

  test('are opened, placed, copied, renamed and deleted from their card, by pointer and by key', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic, snd } = await stage(page);

    // A double-click opens it, by itself and not through a clip: nothing of it is shaded.
    await cardOf(page, 'Compound 1').dblclick({ position: { x: 20, y: 20 } });
    await expect(page.locator('.crumbs')).toBeVisible();
    expect(await where(page)).toMatchObject({ looking: seq, path: [seq] });
    await expect(page.locator('.tl__shade')).toHaveCount(0);
    await expect(cardOf(page, 'Compound 1').locator('.compound__open')).toBeVisible();
    await menuOf(page, 'Compound 1');
    expect(await entries(page)).not.toContain('Open');
    await page.keyboard.press('Escape');
    await page.keyboard.press('u');
    expect((await where(page)).looking).toBe(MAIN);
    await expect(cardOf(page, 'Compound 1').locator('.compound__open')).toHaveCount(0);

    // The menu, and the clip it puts down where the playhead is.
    await menuOf(page, 'Compound 1');
    await expect
      .poll(() => entries(page))
      .toEqual(['Open', 'Add at the playhead', 'Rename…', 'Duplicate', 'Delete…']);
    await seek(page, 40);
    await entry(page, 'Add at the playhead').click();
    await expect
      .poll(() => laid(page))
      .toEqual([
        'compound audio@0+40',
        'compound audio@40+40',
        'compound video@0+40',
        'compound video@40+40',
      ]);
    await expect(uses(page, 'Compound 1')).toHaveText('Used 2 times');

    // A copy of it is a compound clip of its own, pointed at in the pool, that nothing shows yet.
    await menuOf(page, 'Compound 1');
    await entry(page, 'Duplicate').click();
    const copy = cardOf(page, 'Compound 1 copy');
    await expect(copy).toBeVisible();
    await expect(copy).toHaveAttribute('aria-selected', 'true');
    await expect(uses(page, 'Compound 1 copy')).toHaveText('Unused');
    await expect(uses(page, 'Compound 1')).toHaveText('Used 2 times');
    const { 'Compound 1 copy': second } = await compounds(page);
    expect(await laid(page, second)).toEqual(['audio@0+40', 'video@0+40']);

    // Renamed: every clip that goes by its name has the new one.
    await menuOf(page, 'Compound 1');
    await entry(page, 'Rename…').click();
    await expect(page.getByRole('textbox', { name: 'Name of the compound clip' })).toBeFocused();
    await page.keyboard.type('Harbour');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect(cardOf(page, 'Harbour')).toBeVisible();
    await expect(clipOf(page, pic.id).locator('.clip__name')).toHaveText('Harbour');
    await expect(clipOf(page, snd.id).locator('.clip__name')).toHaveText('Harbour');

    // With the keyboard: Enter opens the card, Delete deletes one that nothing shows, at once.
    await copy.click({ position: { x: 20, y: 20 } });
    await copy.focus();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await where(page)).looking).toBe(second);
    await page.keyboard.press('u');
    await copy.focus();
    await page.keyboard.press('Delete');
    await expect(copy).toHaveCount(0);
    await expect.poll(() => listed(page)).toEqual(['Harbour']);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // The clips on the timeline were not what the key was for.
    expect(await laid(page)).toHaveLength(4);

    // One that is shown asks first, and says how much goes with it.
    await menuOf(page, 'Harbour');
    await entry(page, 'Delete…').click();
    const question = page.getByRole('dialog', { name: 'Delete “Harbour”?' });
    await expect(question).toContainText('2 clips show this compound clip. They are removed with it.');
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toHaveCount(0);
    expect(await laid(page)).toHaveLength(4);
    await menuOf(page, 'Harbour');
    await entry(page, 'Delete…').click();
    await question.getByRole('button', { name: 'Delete compound clip' }).click();
    await expect(cardOf(page, 'Harbour')).toHaveCount(0);
    expect(await laid(page)).toEqual([]);
    await expect.poll(() => heads(page)).toEqual([]);
    await expect(page.locator('.pool .asset[aria-label="red.webm"] .asset__used')).toHaveCount(0);
    // One step back brings it all back, the clips and what was inside them.
    await page.keyboard.press('Control+z');
    await expect(cardOf(page, 'Harbour')).toBeVisible();
    expect(await laid(page)).toHaveLength(4);
    expect(problems(errors)).toEqual([]);
  });

  test('that nothing shows are deleted all at once, those inside them as well', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq } = await stage(page);
    const sweep = page.getByRole('button', { name: 'Delete unused compound clips' });
    await expect(sweep).toHaveCount(0);
    // One inside another, and a copy of the first: taken off the timeline, two of them hang together.
    await inPage(page, (t) => t.cmd.selectAll());
    await page.keyboard.press('Alt+g');
    const { 'Compound 2': outer } = await compounds(page);
    await expect(uses(page, 'Compound 1')).toHaveText('Used once');
    await inPage(page, (t, seq) => void t.cmd.duplicateSequence(seq), seq);
    await expect(sweep).toBeVisible();
    const kept = (await compounds(page))['Compound 1 copy'];
    await seek(page, 60);
    await inPage(page, (t, seq) => t.cmd.addCompound(seq), kept);
    await expect(sweep).toHaveCount(0);
    for (const half of await halves(page, outer)) await commit(page, [{ op: 'removeClip', id: half.id }]);
    await expect(uses(page, 'Compound 1')).toHaveText('Unused');
    await expect(uses(page, 'Compound 2')).toHaveText('Unused');
    // One that is open is not deleted, nor what is inside it: with those two alone there is
    // nothing to offer. Out of it again there is.
    await inPage(page, (t, seq) => t.cmd.openSequence(seq), outer);
    await expect(sweep).toHaveCount(0);
    await page.keyboard.press('u');
    await expect(sweep).toBeVisible();
    // Deleting the one inside takes a clip out of the other, so it is asked about; the other is not.
    await menuOf(page, 'Compound 1');
    await expect(entry(page, 'Delete…')).toBeVisible();
    await page.keyboard.press('Escape');
    await menuOf(page, 'Compound 2');
    await expect(entry(page, /^Delete$/)).toBeVisible();
    await page.keyboard.press('Escape');
    await sweep.focus();
    await page.keyboard.press('Enter');
    await expect(toast(page, 'Deleted 2 unused compound clips.')).toBeVisible();
    await expect.poll(() => listed(page)).toEqual(['Compound 1 copy']);
    await expect(sweep).toHaveCount(0);
    // The button is gone with what it was for; the keyboard goes on in the pool.
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.pool'))).toBe(true);
    // The kind that was picked goes with the last of its compound clips, and the files are shown.
    await page.locator('.pool .chips .chip', { hasText: 'Compound' }).click();
    for (const half of await halves(page, kept)) await commit(page, [{ op: 'removeClip', id: half.id }]);
    await sweep.click();
    await expect(page.locator('.pool .asset')).toHaveCount(2);
    await expect(page.locator('.pool .chips .chip', { hasText: 'All' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(problems(errors)).toEqual([]);
  });

  test('are in use for as long as a clip that has lost its track shows one', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic, snd } = await stage(page);
    const sweep = page.getByRole('button', { name: 'Delete unused compound clips' });
    // Its picture alone is left, and then its track goes: as when two people work on it at once.
    await commit(page, [
      { op: 'updateClip', id: pic.id, patch: { linkId: null } },
      { op: 'removeClip', id: snd.id },
    ]);
    await commit(page, [{ op: 'removeTrack', id: pic.trackId }]);
    await expect(page.locator('.tl__lost')).toHaveText(/A clip has lost its track/);
    await expect(uses(page, 'Compound 1')).toHaveText('Used once');
    await expect(sweep).toHaveCount(0);
    await inPage(page, (t) => t.cmd.deleteUnusedSequences());
    await expect(toast(page, 'No compound clip is unused.')).toBeVisible();
    // Deleting it asks first. Told no, the clip can be restored and shows what it did.
    await menuOf(page, 'Compound 1');
    await entry(page, 'Delete…').click();
    await expect(page.getByRole('dialog')).toContainText('1 clip shows this compound clip.');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Restore to a new track' }).click();
    await expect.poll(async () => (await root(page)).clips[pic.id]?.seqId).toBe(seq);
    await expect(uses(page, 'Compound 1')).toHaveText('Used once');

    // Thrown away instead, nothing uses it.
    await commit(page, [{ op: 'removeTrack', id: (await root(page)).clips[pic.id].trackId }]);
    await page.locator('.tl__lost').getByRole('button', { name: 'Discard' }).click();
    await expect(uses(page, 'Compound 1')).toHaveText('Unused');
    await expect(sweep).toBeVisible();
    expect(problems(errors)).toEqual([]);
  });

  test('fold away under their heading, which is remembered, and an imported file is brought into view', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq } = await stage(page);
    await inPage(
      page,
      (t, seq) => {
        for (let i = 0; i < 24; i++) t.cmd.duplicateSequence(seq);
      },
      seq,
    );
    await expect(page.locator('.pool .compound')).toHaveCount(25);
    /** Whether a card is to be seen in the part of the panel that shows. */
    const inView = (card: string) =>
      page.locator(card).evaluate((el) => {
        let box = el.getBoundingClientRect();
        const { top, bottom } = box;
        for (let up = el.parentElement; up; up = up.parentElement) {
          if (getComputedStyle(up).overflowY === 'visible') continue;
          box = up.getBoundingClientRect();
          if (top < box.top - 1 || bottom > box.bottom + 1) return false;
        }
        return true;
      });
    const card = (name: string) => `.pool .asset[aria-label="${name}"]`;
    expect(await inView(card('red.webm'))).toBe(false);
    // Every file that is held up from here on: a card is so for a moment only.
    await page.evaluate(() => {
      const held = new Set<string>();
      Object.assign(window, { held });
      new MutationObserver(() => {
        for (const el of document.querySelectorAll('.pool .asset[data-revealed]'))
          held.add(el.getAttribute('aria-label') ?? '');
      }).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    const held = () => page.evaluate(() => [...(window as any).held] as string[]);
    await importFixtures(page, ['testsrc.mp4']);
    await expect(page.locator(card('testsrc.mp4'))).toBeVisible();
    await expect.poll(() => inView(card('testsrc.mp4'))).toBe(true);
    // It is new, which is to be seen: only a file that was asked after is held up besides.
    expect(await held()).toEqual([]);
    await inPage(page, (t) => {
      const { assets } = t.session.store.get();
      t.ui.getState().set({ revealAsset: { id: Object.keys(assets)[0], mark: true } });
    });
    await expect.poll(held).toHaveLength(1);

    // Folded, the files are all there is to scroll through.
    const fold = page.getByRole('button', { name: /^Compound clips/ });
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await fold.click();
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold).toHaveText('Compound clips25');
    await expect(page.locator('.pool .compound')).toHaveCount(0);
    expect(await heads(page)).toEqual(['Compound clips25', 'Files']);
    await expect.poll(() => inView(card('red.webm'))).toBe(true);
    // Looked for by their kind or by name, they are found all the same.
    await page.locator('.pool .chips .chip', { hasText: 'Compound' }).click();
    await expect(page.locator('.pool .compound')).toHaveCount(25);
    await expect(fold).toHaveCount(0);
    await page.locator('.pool .chips .chip', { hasText: 'All' }).click();
    const search = page.getByRole('textbox', { name: 'Search media' });
    await search.fill('compound 1');
    await expect(page.locator('.pool .compound')).toHaveCount(25);
    // A copy that is made while they are folded is shown, with the others.
    await menuOf(page, 'Compound 1');
    await entry(page, 'Duplicate').click();
    await expect(page.locator('.pool .compound')).toHaveCount(26);
    await expect(page.locator('.pool .compound[data-revealed]')).toHaveCount(1);
    await expect(search).toHaveValue('');
    await expect(fold).toHaveAttribute('aria-expanded', 'true');

    // The next visit finds them as they were left.
    await fold.press('Enter');
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    // Preferences are written down a moment after the last change: until then there may be none.
    await expect
      .poll(() =>
        page.evaluate(() => JSON.parse(localStorage.getItem('tandem.ui.v1') ?? '{}').compoundsFolded),
      )
      .toBe(true);
    await page.reload();
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.pool .compound')).toHaveCount(0);
    await expect(page.locator('.pool .asset')).toHaveCount(3);
    expect(problems(errors)).toEqual([]);
  });

  test('lose the clips of a file that is removed, and it is said which of them did', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await stage(page);
    const removal = async (name: string) => {
      await page.locator(`.pool .asset[aria-label="${name}"]`).click({ button: 'right' });
      await entry(page, 'Remove (and its clips)').click();
    };
    // The film is inside the compound clip and nowhere else.
    await removal('red.webm');
    await expect(toast(page, 'Removed “red.webm” and its clips in Compound 1.')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator('.pool .asset')).toHaveCount(2);

    // On the open timeline as well, and in two compound clips.
    const film = (await root(page)).assets;
    const red = Object.values(film).find((a) => a.name === 'red.webm')!.id;
    await lay(page, [
      { id: 'own', type: 'video', track: 'v1', start: 100, duration: 20, file: 'red.webm' },
      { id: 'second', type: 'video', track: 'v1', start: 200, duration: 20, file: 'red.webm' },
    ]);
    await select(page, ['second']);
    await page.keyboard.press('Alt+g');
    await select(page, []);
    // With the Delete key, which asks first.
    await page.locator('.pool .asset[aria-label="red.webm"]').click();
    await page.keyboard.press('Delete');
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await expect(
      toast(page, 'Removed “red.webm” and its clips, also in Compound 1 and Compound 2.'),
    ).toBeVisible();
    expect((await root(page)).assets[red]).toBeUndefined();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator('.pool .asset')).toHaveCount(2);

    // From inside, the main timeline is one of those that cannot be seen.
    const { 'Compound 2': second } = await compounds(page);
    await inPage(page, (t, seq) => t.cmd.openSequence(seq), second);
    await removal('red.webm');
    await expect(
      toast(page, 'Removed “red.webm” and its clips, also in the main timeline and Compound 1.'),
    ).toBeVisible();
    // What only the open timeline loses is there to be seen.
    await inPage(page, (t) => t.cmd.backToParent());
    const before = (await said(page, 'Removed')).length;
    await lay(page, [{ id: 'beep', type: 'audio', track: 'a1', start: 300, duration: 20, file: 'tone.ogg' }]);
    await commit(page, [{ op: 'removeClip', id: 'tone' }]);
    await removal('tone.ogg');
    await expect(page.locator('.pool .asset')).toHaveCount(0);
    expect(await said(page, 'Removed')).toHaveLength(before);
    expect(problems(errors)).toEqual([]);
  });

  test('that someone deletes while another name is typed for it is said to be gone', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq } = await stage(page);
    await cardOf(page, 'Compound 1').focus();
    await page.keyboard.press('Shift+F10');
    await entry(page, 'Rename…').press('Enter');
    await expect(page.getByLabel('Name of the compound clip')).toBeFocused();
    await commit(page, [
      ...(await halves(page, seq)).map(({ id }) => ({ op: 'removeClip' as const, id })),
      { op: 'removeSequence', id: seq },
    ]);
    await expect(cardOf(page, 'Compound 1')).toHaveCount(0);
    await page.keyboard.type('Harbour');
    await page.keyboard.press('Enter');
    await expect(toast(page, '“Compound 1” no longer exists.')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await compounds(page)).toEqual({});
    expect(problems(errors)).toEqual([]);
  });

  test('with a long name written from right to left keep the beginning of it, wherever it is cut', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq } = await stage(page);
    const name = 'ראיון עם שומר המגדלור, מצלמה שנייה, אחרי תיקון צבע ולפני הקריינות';
    await inPage(page, (t, a) => t.cmd.renameSequence(a.seq, a.name), { seq, name });
    await zoom(page, 3);
    /** Whether the name is cut, and its first letter is seen all the same. */
    const cutAtItsEnd = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => {
          const letter = document.createRange();
          letter.setStart(el.firstChild!, 0);
          letter.setEnd(el.firstChild!, 1);
          const [at, box] = [letter.getBoundingClientRect(), el.getBoundingClientRect()];
          return el.scrollWidth > el.clientWidth && at.left >= box.left - 0.5 && at.right <= box.right + 0.5;
        });
    expect(await cutAtItsEnd('.compound .asset__name span')).toBe(true);
    expect(await cutAtItsEnd('.clip .clip__name')).toBe(true);
    await inPage(page, (t, seq) => t.cmd.openSequence(seq), seq);
    await expect(page.locator('.crumb--current .crumb__name')).toHaveText(name);
    expect(await cutAtItsEnd('.crumb--current .crumb__name')).toBe(true);
    expect(problems(errors)).toEqual([]);
  });

  test('are carried to the timeline as a picture with its sound, which snaps like a file and lands where it showed', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq } = await stage(page);
    const grip = await gripOf(cardOf(page, 'Compound 1'));
    // Both halves show where they would land, on the lane under the pointer and on a sound lane.
    await carry(page, grip, await at(page, 90, 'v1'));
    await expect.poll(() => ghosts(page)).toEqual(['audio@90+40', 'video@90+40']);
    await expect(page.locator('.drag-ghost')).toHaveText('Compound 1');
    // A few pixels from the end of the clip that is there, it takes that for its start.
    const near = await at(page, 41, 'v1');
    await page.mouse.move(near.x, near.y, { steps: 4 });
    await expect.poll(() => ghosts(page)).toEqual(['audio@40+40', 'video@40+40']);
    await page.mouse.up();
    await expect(page.locator('.drag-ghost')).toHaveCount(0);
    expect(await laid(page)).toEqual([
      'compound audio@0+40',
      'compound audio@40+40',
      'compound video@0+40',
      'compound video@40+40',
    ]);
    // The new pair is linked and selected, and one step of undo takes it away.
    const added = (await halves(page, seq)).filter((c) => c.start === 40);
    expect(added[0].linkId).toBeTruthy();
    expect(added[0].linkId).toBe(added[1].linkId);
    expect((await where(page)).selection).toEqual(added.map((c) => c.id).sort());
    await page.keyboard.press('Control+z');
    expect(await laid(page)).toEqual(['compound audio@0+40', 'compound video@0+40']);

    // Escape gives a drag up, and nothing is left of what it showed.
    await carry(page, grip, await at(page, 90, 'v1'));
    await expect.poll(() => ghosts(page)).toHaveLength(2);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect.poll(() => ghosts(page)).toEqual([]);
    expect(await laid(page)).toEqual(['compound audio@0+40', 'compound video@0+40']);

    // At the very start what is there makes way, and a marker on it goes along.
    await inPage(page, (t) => t.cmd.addMarker(20));
    const marker = async () => Object.values((await root(page)).markers).map((marker) => marker.frame);
    const start = await at(page, 0, 'v1');
    await carry(page, grip, start);
    await page.mouse.move(start.x + 1, start.y, { steps: 2 });
    await page.mouse.up();
    expect(await laid(page)).toEqual([
      'compound audio@0+40',
      'compound audio@40+40',
      'compound video@0+40',
      'compound video@40+40',
    ]);
    expect(await marker()).toEqual([60]);
    await page.keyboard.press('Control+z');
    expect(await marker()).toEqual([20]);

    // In the middle of a clip it does so with Ctrl.
    const middle = await at(page, 20, 'v1');
    await carry(page, grip, middle);
    await page.keyboard.down('Control');
    await page.mouse.move(middle.x + 1, middle.y, { steps: 2 });
    await page.mouse.up();
    await page.keyboard.up('Control');
    expect(await laid(page)).toEqual([
      'compound audio@0+20',
      'compound audio@20+40',
      'compound audio@60+20',
      'compound video@0+20',
      'compound video@20+40',
      'compound video@60+20',
    ]);
    expect(await marker()).toEqual([60]);
    expect(problems(errors)).toEqual([]);
  });

  test('are turned down where they cannot go, while they are held there and in words when they are let go', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic } = await stage(page);
    const carried = page.locator('.drag-ghost');
    const cursor = () => page.evaluate(() => document.body.style.cursor);

    // Into itself.
    await clipOf(page, pic.id).dblclick({ position: { x: 30, y: 34 } });
    await expect.poll(() => crumbs(page)).toEqual(['Main timeline', 'Compound 1']);
    await carry(page, await gripOf(cardOf(page, 'Compound 1')), await at(page, 60, 'v1'));
    await expect(carried).toHaveAttribute('data-refused', 'true');
    expect(await cursor()).toBe('no-drop');
    expect(await ghosts(page)).toEqual([]);
    // Away from the lanes nothing is refused: there is nothing to land on.
    await page.mouse.move(700, 200, { steps: 4 });
    await expect(carried).not.toHaveAttribute('data-refused', 'true');
    expect(await cursor()).toBe('grabbing');
    const lane = await at(page, 60, 'v1');
    await page.mouse.move(lane.x, lane.y, { steps: 4 });
    await expect(carried).toHaveAttribute('data-refused', 'true');
    expect(await said(page, 'inside itself')).toEqual([]);
    await page.mouse.up();
    await expect(toast(page, 'A compound clip cannot be placed inside itself.')).toBeVisible();
    expect(await cursor()).toBe('');
    expect(await laid(page, seq)).toEqual(['audio@0+40', 'video@0+40']);
    await page.keyboard.press('u');

    // On a locked track, which it names; the lane beside it takes it.
    const p = await root(page);
    const v1 = p.clips[pic.id].trackId;
    await commit(page, [{ op: 'updateTrack', id: v1, patch: { locked: true } }]);
    await carry(page, await gripOf(cardOf(page, 'Compound 1')), await at(page, 60, 'v1'));
    await expect(carried).toHaveAttribute('data-refused', 'true');
    await page.mouse.up();
    await expect(toast(page, 'Unlock V1 first.')).toBeVisible();
    await commit(page, [{ op: 'updateTrack', id: v1, patch: { locked: false } }]);
    expect(await laid(page)).toEqual(['compound audio@0+40', 'compound video@0+40']);

    // A file held over a compound clip with Alt has no file's place to take.
    const file = await gripOf(page.locator('.pool .asset[aria-label="red.webm"]'));
    const over = await at(page, 20, 'v1');
    await carry(page, file, over);
    await expect.poll(async () => (await ghosts(page)).length).toBeGreaterThan(0);
    await expect(carried).not.toHaveAttribute('data-refused', 'true');
    await page.keyboard.down('Alt');
    await expect(carried).toHaveAttribute('data-refused', 'true');
    await expect(page.getByText('Replace', { exact: true })).toHaveCount(0);
    expect(await ghosts(page)).toEqual([]);
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await expect(toast(page, 'This clip has no media to replace.')).toBeVisible();
    expect((await root(page)).clips[pic.id].seqId).toBe(seq);
    expect(await laid(page)).toEqual(['compound audio@0+40', 'compound video@0+40']);
    expect(problems(errors)).toEqual([]);
  });

  test('can be opened by someone who only views the project, who is offered nothing that changes it', async ({
    page,
    browser,
  }) => {
    const errors = trackErrors(page);
    await newProject(page);
    const meta = await inPage(page, (t) => t.session.getMeta() as { online: boolean; shared: boolean });
    test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
    await watchToasts(page);
    const { seq, pic } = await stage(page);
    const { page: b, close } = await joinedBy(page, browser, 'viewer', pic.id);
    const errorsB = trackErrors(b);
    // What would change the project says in the menu of a file why it cannot be chosen, and does nothing.
    const why = 'You have view-only access to this project.';
    const offered = () =>
      b.locator('[role=menuitem]:not([aria-disabled=true]) .menu-item__label').allTextContents();
    await b.locator('.pool .asset[aria-label="red.webm"]').click({ button: 'right' });
    for (const name of ['Add to timeline', 'Replace media…', 'Remove (and its clips)'])
      await expect(entry(b, name)).toHaveAttribute('aria-description', why);
    expect((await offered()).filter((name) => !/proxy/.test(name))).toEqual(['Open in source monitor']);
    await entry(b, 'Remove (and its clips)').click({ force: true });
    await expect(b.getByRole('menu')).toHaveCount(1);
    await b.keyboard.press('Escape');
    expect(await said(b, 'Removed')).toEqual([]);
    await expect(b.locator('.pool .asset')).toHaveCount(2);
    await menuOf(b, 'Compound 1');
    await expect(entry(b, 'Duplicate')).toHaveAttribute('aria-description', why);
    expect(await offered()).toEqual(['Open']);
    await entry(b, 'Open').click();
    await expect.poll(async () => (await where(b)).looking).toBe(seq);
    await expect.poll(() => crumbs(b)).toEqual(['Main timeline', 'Compound 1']);
    await b.keyboard.press('u');
    expect((await where(b)).looking).toBe(MAIN);
    await expect(cardOf(b, 'Compound 1').getByRole('button')).toHaveCount(0);
    // Renamed by the owner, it is by its new name here a moment later.
    await inPage(page, (t, seq) => t.cmd.renameSequence(seq, 'Harbour'), seq);
    await expect(cardOf(b, 'Harbour')).toBeVisible();
    expect(Object.keys(viewOf(await root(b), seq).clips).sort()).toEqual(['film', 'tone']);
    // Of one that is empty they are told the way back, and not to put something in it.
    await commit(page, [
      { op: 'removeClip', id: 'film' },
      { op: 'removeClip', id: 'tone' },
    ]);
    await menuOf(b, 'Harbour');
    await entry(b, 'Open').click();
    await expect(b.locator('.tl__hint')).toHaveText('This compound clip is emptyPress U to go back.');
    await cardOf(page, 'Harbour').dblclick();
    await expect(page.locator('.tl__hint')).toHaveText(
      'This compound clip is emptyDrag media here to fill it — or press U to go back.',
    );
    expect(errors).toEqual([]);
    expect(errorsB).toEqual([]);
    await close();
  });
});
