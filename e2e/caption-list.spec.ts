/** All captions as a list in the right-hand column: read, corrected, split and joined there. */
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ID } from '../packages/core/src/index';
import {
  another,
  commit,
  group,
  inPage,
  lay,
  localProject,
  open,
  problems,
  said,
  seek,
  select,
  toast,
  watchToasts,
  where,
} from './compound-stage';
import { newProject, noReloads, timelineHeight, trackErrors } from './helpers';
import { addCaptions, captions, steps } from './see-stage';

const tab = (page: Page): Locator => page.getByRole('tab', { name: 'Captions', exact: true });
const lines = (page: Page): Locator => page.locator('.capt__line');
const line = (page: Page, id: ID): Locator => page.locator(`.capt__line[data-line="${id}"] textarea`);
const words = async (page: Page) => (await captions(page)).map((c) => c.text!.content);
/** Where the cursor is: the text of the line, with a bar in it. */
const cursor = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!(el instanceof HTMLTextAreaElement)) return '';
    return `${el.value.slice(0, el.selectionStart)}|${el.value.slice(el.selectionStart)}`;
  });
/** Put the cursor behind `text` in the line that has the keyboard. */
const behind = (page: Page, text: string): Promise<void> =>
  page.evaluate((text) => {
    const el = document.activeElement as HTMLTextAreaElement;
    const at = el.value.indexOf(text) + text.length;
    el.setSelectionRange(at, at);
  }, text);

test('the tab is there while there are captions where one cuts', async ({ page }) => {
  await localProject(page);
  await lay(page, [{ id: 'title', type: 'text', track: 'v1', start: 0, duration: 60 }]);
  await expect(page.getByRole('tab', { name: 'Comments' })).toBeVisible();
  await expect(tab(page)).toHaveCount(0);
  // Asked for all the same, it says what is missing.
  await inPage(page, (t) => t.cmd.showCaptions());
  await expect(toast(page, 'There are no captions yet. Drop an .srt or a .vtt file')).toBeVisible();

  const ids = await addCaptions(page, 3);
  await tab(page).click();
  await expect(lines(page)).toHaveCount(3);
  await expect(page.locator('.dock')).toHaveAttribute('aria-label', 'Captions');
  // The other workspaces have panels of their own, and back in this one the list is there again.
  await page
    .getByRole('radio', { name: 'Colour' })
    .or(page.getByRole('button', { name: 'Colour' }))
    .first()
    .click();
  await expect(tab(page)).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Colour' })).toHaveAttribute('aria-selected', 'true');
  await inPage(page, (t) => t.cmd.openWorkspace('edit'));
  await expect(lines(page)).toHaveCount(3);
  // The last caption goes, and the list with it. An undo brings both back.
  await commit(
    page,
    ids.map((id) => ({ op: 'removeClip' as const, id })),
  );
  await expect(tab(page)).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Inspector' })).toHaveAttribute('aria-selected', 'true');
  await inPage(page, (t) => t.cmd.undo());
  await expect(lines(page)).toHaveCount(3);
  // Inside a compound clip without captions there is nothing to list.
  await inPage(page, (t) => t.ui.getState().set({ dock: 'main' }));
  const { seq, pic } = await group(page, ['title'], 'Opening');
  await inPage(page, (t, id) => t.cmd.openCompound(id), pic);
  await expect.poll(async () => (await where(page)).looking).toBe(seq);
  await expect(tab(page)).toHaveCount(0);
});

test('with the mouse: a click goes there, and lines are split, joined and deleted', async ({ page }) => {
  const errors = trackErrors(page);
  await localProject(page);
  await timelineHeight(page, 240);
  const ids = await addCaptions(page, 4);
  await tab(page).click();
  await line(page, ids[2]).click();
  expect(await where(page)).toMatchObject({ frame: 120, selection: [ids[2]] });
  await expect(lines(page).nth(2)).toHaveAttribute('aria-current', 'true');
  await expect(lines(page).nth(2).locator('.capt__time')).toHaveText('0:04.0');
  // A click in the line one is in only moves the cursor. One on its time hears it from the beginning.
  await seek(page, 150);
  await line(page, ids[2]).click();
  expect((await where(page)).frame).toBe(150);
  await lines(page).nth(2).locator('.capt__time').click();
  expect((await where(page)).frame).toBe(120);

  const before = await steps(page);
  await behind(page, 'nobody says');
  const more = page.getByRole('button', { name: 'More for this caption' });
  await expect(more).toHaveCount(1);
  await more.click();
  await page.getByRole('menuitem', { name: 'Split at the cursor' }).click();
  expect(await words(page)).toEqual([
    'Good morning and welcome',
    'we walk up to the lake',
    'nobody says',
    'a word',
    'then it begins to rain',
  ]);
  expect(await steps(page)).toBe(before + 1);
  // One goes on where the words are, with the playhead there.
  expect(await cursor(page)).toBe('|a word');
  const [, , , second] = await captions(page);
  expect((await where(page)).frame).toBe(second.start);

  await more.click();
  await page.getByRole('menuitem', { name: 'Join to the one before' }).click();
  expect(await words(page)).toHaveLength(4);
  expect(await cursor(page)).toBe('nobody says| a word');
  await line(page, ids[0]).click();
  await more.click();
  await expect(page.getByRole('menuitem', { name: 'Join to the one before' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  expect(await words(page)).toHaveLength(3);
  expect(await cursor(page)).toBe('we walk up to the lake|');
  expect(problems(errors)).toEqual([]);
});

test('with the keyboard alone: found, corrected, split, joined and undone', async ({ page }) => {
  await localProject(page);
  const ids = await addCaptions(page, 4);
  await seek(page, 70);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('edit subtitles');
  await expect(page.getByRole('option').first()).toContainText('Show all captions as a list');
  await page.keyboard.press('Enter');
  // In the line of the caption at the playhead, which stays where it is.
  await expect(line(page, ids[1])).toBeFocused();
  expect((await where(page)).frame).toBe(70);

  // Typing is in the film at once, and a word is a step.
  const before = await steps(page);
  await behind(page, 'we walk');
  await page.keyboard.type(' slowly on');
  expect((await words(page))[1]).toBe('we walk slowly on up to the lake');
  expect(await steps(page)).toBe(before + 2);
  await page.keyboard.press('Control+z');
  expect(await cursor(page)).toBe('we walk slowly| up to the lake');
  await page.keyboard.press('Control+z');
  expect(await cursor(page)).toBe('we walk| up to the lake');
  await page.keyboard.press('Control+Shift+z');
  expect((await words(page))[1]).toBe('we walk slowly up to the lake');

  // Enter goes on to the next line, and the arrows go through all of it as through one text.
  await page.keyboard.press('Enter');
  expect(await cursor(page)).toBe('nobody says a word|');
  expect((await where(page)).selection).toEqual([ids[2]]);
  await page.keyboard.press('ArrowRight');
  expect(await cursor(page)).toBe('|then it begins to rain');
  await page.keyboard.press('ArrowLeft');
  expect(await cursor(page)).toBe('nobody says a word|');
  await page.keyboard.press('ArrowUp');
  await expect(line(page, ids[1])).toBeFocused();
  expect(await cursor(page)).toBe('we walk slowly up to the lake|');
  await page.keyboard.press('ArrowDown');
  expect(await cursor(page)).toBe('|nobody says a word');

  // Backspace at the start joins, and an undo parts them again, with the cursor where they part.
  await page.keyboard.press('Backspace');
  expect(await words(page)).toEqual([
    'Good morning and welcome',
    'we walk slowly up to the lake nobody says a word',
    'then it begins to rain',
  ]);
  expect(await cursor(page)).toBe('we walk slowly up to the lake| nobody says a word');
  await page.keyboard.press('Control+z');
  expect(await words(page)).toHaveLength(4);
  expect(await cursor(page)).toBe('we walk slowly up to the lake|');
  // Ctrl+Enter splits. Undone, the line it made is gone, and the cursor is where it was made.
  await behind(page, 'we walk slowly');
  await page.keyboard.press('Control+Enter');
  expect(await cursor(page)).toBe('|up to the lake');
  await page.keyboard.press('Control+z');
  expect(await words(page)).toHaveLength(4);
  expect(await cursor(page)).toBe('we walk slowly| up to the lake');
  // Delete at the end brings the next line up.
  await page.keyboard.press('End');
  await page.keyboard.press('Delete');
  expect((await words(page))[1]).toBe('we walk slowly up to the lake nobody says a word');
  await page.keyboard.press('Control+z');
  // Nothing to split at the end of a line, and it is said.
  await page.keyboard.press('End');
  await page.keyboard.press('Control+Enter');
  await expect(toast(page, 'Put the cursor between two words to make two captions.')).toBeVisible();
  // A line break stays in the caption.
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('at last');
  expect((await words(page))[1]).toBe('we walk slowly up to the lake\nat last');
  // Up and down go through the rows of a caption first.
  await page.keyboard.press('ArrowUp');
  await expect(line(page, ids[1])).toBeFocused();
  for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowUp');
  await expect(line(page, ids[0])).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(line(page, ids[1])).toBeFocused();
  // Escape leaves, and the keys are those of the film again.
  await page.keyboard.press('Escape');
  await expect(line(page, ids[1])).not.toBeFocused();
  await page.keyboard.press('Home');
  await expect.poll(async () => (await where(page)).frame).toBe(0);
});

test('a line without a word takes its caption out of the film', async ({ page }) => {
  await localProject(page);
  const ids = await addCaptions(page, 3);
  await tab(page).click();
  await line(page, ids[1]).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  // While one is still in it, it is there to be written anew.
  expect(await words(page)).toHaveLength(3);
  await page.keyboard.press('Enter');
  await expect(line(page, ids[2])).toBeFocused();
  expect(await words(page)).toHaveLength(2);
  await toast(page, 'The empty caption was removed.').getByRole('button', { name: 'Undo' }).click();
  expect(await words(page)).toHaveLength(3);
  // Backspace in an empty line goes on in the one before, whose time stays its own.
  await line(page, ids[2]).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  const now = await captions(page);
  expect(now.map((c) => c.id)).not.toContain(ids[2]);
  expect(now.find((c) => c.id === ids[1])).toMatchObject({ start: 60, duration: 60 });
});

test('the list goes along with the film, and not from under the hands of somebody who writes', async ({
  page,
}) => {
  await localProject(page);
  const ids = await addCaptions(page, 60);
  await tab(page).click();
  const at = page.locator('.capt__line[aria-current]');
  await seek(page, 45 * 60 + 5);
  await expect(at).toHaveAttribute('data-line', ids[45]);
  await expect(at).toBeInViewport();
  // A caption that is selected on the timeline is the one that Tab comes to.
  await select(page, [ids[10]]);
  await expect(line(page, ids[10])).toBeInViewport();
  await expect(line(page, ids[10])).toHaveAttribute('tabindex', '0');
  await expect(page.locator('.capt__text[tabindex="0"]')).toHaveCount(1);
  // While it plays, the caption that is heard is marked.
  await seek(page, 20 * 60 + 40);
  await inPage(page, (t) => t.session.player.play());
  await expect(at).toHaveAttribute('data-line', ids[21]);
  await inPage(page, (t) => t.session.player.pause());
  // With the keyboard in a line the list stands still.
  await line(page, ids[21]).click();
  await seek(page, 50 * 60);
  await expect(at).toHaveCount(0);
  await expect(line(page, ids[21])).toBeInViewport();
  // Left, it goes along again.
  await page.keyboard.press('Escape');
  await seek(page, 52 * 60);
  await expect(at).toHaveAttribute('data-line', ids[52]);
  await expect(at).toBeInViewport();
});

test('of two thousand captions only those that are seen are drawn, each at its place', async ({ page }) => {
  test.setTimeout(120_000);
  await localProject(page);
  const ids = await addCaptions(page, 2000);
  // Every third is longer than a row, by more than anybody would guess.
  await inPage(
    page,
    (t, ids) => {
      const { store } = t.session;
      const p = store.get();
      const long = 'wwwwwww mmmmmmm wwwwwww mmmmmmm wwwwwww mmmmmmm wwwwwww';
      store.commit(
        ids
          .filter((_: ID, i: number) => i % 3 === 0)
          .map((id: ID) => ({
            op: 'updateClip',
            id,
            patch: { text: { ...p.clips[id].text, content: long } },
          })),
      );
    },
    ids,
  );
  await seek(page, 1000 * 60 + 5);
  await tab(page).click();
  const drawn = () => lines(page).count();
  expect(await drawn()).toBeLessThan(60);
  await expect(line(page, ids[1000])).toBeInViewport();
  await expect(lines(page).first()).toHaveAttribute('aria-setsize', '2000');
  /** How far the lines on the screen are from standing one straight below the other. */
  const gaps = () =>
    lines(page).evaluateAll((all) => {
      const boxes = all.map((el) => el.getBoundingClientRect());
      return Math.max(...boxes.slice(1).map((box, i) => Math.abs(box.top - boxes[i].bottom)));
    });
  expect(await gaps()).toBeLessThan(1);
  const list = page.locator('.capt__list');
  await list.hover();
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -900);
  await expect(line(page, ids[1000])).not.toBeInViewport();
  // The one that Tab comes to is kept, wherever it is: from there on the lines are the ones seen.
  const seen = () =>
    list.evaluate((el) => {
      const view = el.getBoundingClientRect();
      const all = [...el.querySelectorAll('.capt__line')].map((row) => row.getBoundingClientRect());
      const inside = all.filter((box) => box.bottom > view.top && box.top < view.bottom);
      const worst = Math.max(...inside.slice(1).map((box, i) => Math.abs(box.top - inside[i].bottom)));
      return { worst, whole: inside[0].top <= view.top && inside[inside.length - 1].bottom >= view.bottom };
    });
  await expect.poll(async () => (await seen()).worst).toBeLessThan(1);
  expect((await seen()).whole).toBe(true);
  await list.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(line(page, ids[1999])).toBeInViewport();
  // A line that is written in stays where it is while one above it grows.
  await line(page, ids[1990]).click();
  const before = (await line(page, ids[1990]).boundingBox())!.y;
  await commit(page, [
    { op: 'updateClip', id: ids[1988], patch: { text: (await open(page)).clips[ids[1986]].text } },
  ]);
  await expect
    .poll(async () => Math.abs((await line(page, ids[1990]).boundingBox())!.y - before))
    .toBeLessThan(1);
  expect(await drawn()).toBeLessThan(60);
});

test('the list goes to the caption that is selected, on another long track too', async ({ page }) => {
  await localProject(page);
  await timelineHeight(page, 260);
  const file = (word: string) =>
    Array.from({ length: 60 }, (_, i) => {
      const at = (s: number) => `00:00:${String(s).padStart(2, '0')},000`;
      return `${i + 1}\n${at(i)} --> ${i === 59 ? '00:01:00,000' : at(i + 1)}\n${word} ${i}\n`;
    }).join('\n');
  await inPage(page, (t, text) => t.cmd.importSubtitles(text), file('One'));
  await inPage(page, (t, text) => t.cmd.importSubtitles(text), file('Two'));
  await tab(page).click();
  const p = await open(page);
  const saying = (words: string) => Object.values(p.clips).find((c) => c.text?.content === words)!.id;
  await seek(page, 90 * 30);
  for (const words of ['Two 50', 'One 40', 'Two 3']) {
    await select(page, [saying(words)]);
    await expect(line(page, saying(words))).toBeInViewport({ ratio: 1 });
  }
});

test('captions that overlap have a track of their own, and the list goes by the one that is selected', async ({
  page,
}) => {
  await localProject(page);
  await timelineHeight(page, 260);
  const text =
    '1\n00:00:00,000 --> 00:00:06,000\nHere\n\n2\n00:00:02,000 --> 00:00:04,000\nThere\n\n3\n00:00:06,000 --> 00:00:08,000\nEverywhere\n';
  await inPage(page, (t, text) => t.cmd.importSubtitles(text), text);
  await expect(tab(page)).toBeVisible();
  const p = await open(page);
  const two = Object.values(p.tracks).find((t) => t.name === 'Captions 2')!;
  const there = Object.values(p.clips).find((c) => c.trackId === two.id)!;
  await tab(page).click();
  const track = page.locator('.capt__head .select');
  await expect(track).toBeVisible();
  await select(page, [there.id]);
  await expect(track).toHaveText('V4 Captions 2');
  await expect(lines(page)).toHaveCount(1);
  await track.click();
  await page.getByRole('option', { name: 'V3 Captions', exact: true }).click();
  await expect(lines(page)).toHaveCount(2);
  // The menu of a track leads to its own.
  await page.getByRole('tab', { name: 'Inspector' }).click();
  await page.locator('.th', { hasText: 'Captions 2' }).click({ button: 'right', position: { x: 60, y: 10 } });
  await page.getByRole('menuitem', { name: 'Captions as a list' }).click();
  await expect(track).toHaveText('V4 Captions 2');
  await expect(line(page, there.id)).toBeFocused();
  // A locked track is read, and says so.
  await page.keyboard.press('Escape');
  await commit(page, [{ op: 'updateTrack', id: two.id, patch: { locked: true } }]);
  await expect(page.locator('.capt__locked')).toHaveText(
    'That track is locked. Unlock it to change its clips.',
  );
  await expect(line(page, there.id)).toHaveAttribute('readonly', '');
  await expect(page.getByRole('button', { name: 'More for this caption' })).toHaveCount(0);
});

test('in a small window the list lies over the inspector, and leads back to it', async ({ page }) => {
  await localProject(page);
  const ids = await addCaptions(page, 3);
  await select(page, [ids[1]]);
  await page.setViewportSize({ width: 600, height: 760 });
  await expect(page.getByRole('tab')).toHaveCount(4);
  await page.getByRole('tab', { name: 'Inspector' }).click();
  await page.getByRole('button', { name: 'Show all captions as a list' }).click();
  await expect(line(page, ids[1])).toBeFocused();
  await expect(page.getByRole('tab')).toHaveCount(4);
  await expect(page.getByRole('tab', { name: 'Inspector' })).toHaveAttribute('aria-selected', 'true');
  await page.locator('.capt__head').getByRole('button', { name: 'Inspector' }).click();
  await expect(page.getByLabel('Text content')).toBeVisible();
  // So does the tab that is lit already.
  await page.getByRole('button', { name: 'Show all captions as a list' }).click();
  await expect(lines(page)).toHaveCount(3);
  await page.getByRole('tab', { name: 'Inspector' }).click();
  await expect(page.getByLabel('Text content')).toBeVisible();
});

test('the menu of a caption leads to its line, and that of another title does not offer it', async ({
  page,
}) => {
  await localProject(page);
  await timelineHeight(page, 260);
  const ids = await addCaptions(page, 3);
  await lay(page, [{ id: 'title', type: 'text', track: 'v1', start: 0, duration: 60, content: 'A lake' }]);
  const words = async (id: ID) => {
    await page.locator(`.clip[data-clip="${id}"]`).click({ button: 'right', position: { x: 12, y: 12 } });
    await page.getByRole('menuitem', { name: 'Words' }).click();
    await expect(page.getByRole('menuitemradio', { name: 'Together' })).toBeVisible();
  };
  const entry = page.getByRole('menuitem', { name: 'All captions as a list' });
  await words('title');
  await expect(entry).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await words(ids[1]);
  await entry.click();
  await expect(line(page, ids[1])).toBeFocused();
});

test.describe('on a phone', () => {
  const UPRIGHT = { width: 390, height: 844 };
  test.use({ viewport: UPRIGHT, hasTouch: true, isMobile: true, contextOptions: { screen: UPRIGHT } });

  test('there is no list, nothing offers one, and the command says why', async ({ page }) => {
    await noReloads(page);
    await page.route('**/api/health', (route) => route.abort());
    await page.goto('/');
    await page.getByRole('button', { name: 'Look around anyway' }).tap();
    await page.locator('.starter').first().tap();
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    await watchToasts(page);
    const ids = await addCaptions(page, 3);
    await select(page, [ids[1]]);
    await page.getByRole('tab', { name: 'Inspector' }).tap();
    await expect(page.getByRole('switch', { name: 'All 3 captions' })).toBeVisible();
    await expect(tab(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Show all captions as a list' })).toHaveCount(0);
    await inPage(page, (t) => t.cmd.showCaptions());
    await expect(toast(page, 'The list of captions needs a larger screen.')).toBeVisible();
    await expect(lines(page)).toHaveCount(0);
  });
});

test('two people in one list', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await noReloads(page);
  await newProject(page);
  await watchToasts(page);
  const ids = await addCaptions(page, 4);
  const { page: other, context, errors } = await another(page, browser);
  await watchToasts(other);
  for (const p of [page, other]) await tab(p).click();
  // One writes at the end of a line while the other changes its beginning: the cursor stays in its words.
  await line(page, ids[1]).click();
  await behind(page, 'the lake');
  await inPage(
    other,
    (t, id) => {
      const { store } = t.session;
      const { text } = store.get().clips[id];
      store.commit([
        { op: 'updateClip', id, patch: { text: { ...text, content: `Later ${text.content}` } } },
      ]);
    },
    ids[1],
  );
  await expect.poll(() => cursor(page)).toBe('Later we walk up to the lake|');
  await page.keyboard.type(' again');
  await expect.poll(async () => (await words(other))[1]).toBe('Later we walk up to the lake again');
  // The other one splits a line above it. The keyboard stays where it is, in the same line.
  await line(other, ids[0]).click();
  await behind(other, 'Good morning');
  await other.keyboard.press('Control+Enter');
  await expect(lines(page)).toHaveCount(5);
  await expect(line(page, ids[1])).toBeFocused();
  // The line that is written in goes: it is said, and the next letters cut nothing.
  await commit(other, [{ op: 'removeClip', id: ids[1] }]);
  await expect(line(page, ids[1])).toHaveCount(0);
  await expect.poll(async () => (await said(page, 'removed this title.')).length).toBe(1);
  const before = await words(page);
  await page.keyboard.type('bcd');
  expect(await words(page)).toEqual(before);
  expect(problems(errors)).toEqual([]);
  await context.close();

  // Somebody who may only look reads it and goes through it.
  const guest = await another(page, browser, 'viewer');
  await tab(guest.page).click();
  await line(guest.page, ids[2]).click();
  await expect(line(guest.page, ids[2])).toHaveAttribute('readonly', '');
  expect((await where(guest.page)).frame).toBe(120);
  await guest.page.keyboard.press('Enter');
  await expect(line(guest.page, ids[3])).toBeFocused();
  await expect(guest.page.locator('.capt__keys')).toHaveCount(0);
  await guest.context.close();
});
