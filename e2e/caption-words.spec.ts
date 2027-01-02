/** The words of captions as they are spoken: together, lit up, in a box or one by one. */
import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_TEXT } from '../packages/core/src/index';
import { another, inPage, lay, localProject, root, seek, select, toast } from './compound-stage';
import { newProject, noReloads, timelineHeight } from './helpers';
import { addCaptions, captions, setting, steps } from './see-stage';

const way = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Words' }).getByRole('button', { name, exact: true });
const styles = async (page: Page) => (await captions(page)).map((c) => c.text!.spoken.style);
const colors = async (page: Page) => (await captions(page)).map((c) => c.text!.spoken.color);
const NOTE = 'The words follow their length, not the voice.';

test('a press on a sample shows the words that way in all captions, in a colour one chooses', async ({
  page,
}) => {
  await localProject(page);
  await timelineHeight(page, 200);
  const ids = await addCaptions(page, 3);
  await select(page, [ids[1]]);
  await seek(page, 90);
  await expect(way(page, 'Together')).toHaveAttribute('aria-pressed', 'true');
  // Nothing is said of colours and times that nobody sees.
  await expect(setting(page, 'Text', 'Word colour')).toHaveCount(0);
  await expect(page.getByText(NOTE)).toHaveCount(0);

  const picture = () => page.locator('.viewer__frame').screenshot();
  const whole = await picture();
  const before = await steps(page);
  await way(page, 'Light up').click();
  await expect(way(page, 'Light up')).toHaveAttribute('aria-pressed', 'true');
  expect(await styles(page)).toEqual(['light', 'light', 'light']);
  expect(await steps(page)).toBe(before + 1);
  await expect.poll(async () => (await picture()).equals(whole)).toBe(false);
  await expect(page.getByText(NOTE)).toBeVisible();

  // The colour is that of the word, or of its box, and one step in all of them.
  const hex = setting(page, 'Text', 'Word colour').locator('.mono');
  await hex.fill('#ff8800');
  await hex.press('Enter');
  expect(await colors(page)).toEqual(['#ff8800', '#ff8800', '#ff8800']);
  expect(await steps(page)).toBe(before + 2);
  await way(page, 'Boxed').click();
  await expect(setting(page, 'Text', 'Box colour').locator('.mono')).toHaveValue('#FF8800');

  // With the switch off it is this one alone, and what they differ in is said.
  await page.getByRole('switch', { name: 'All 3 captions' }).click();
  await way(page, 'One by one').click();
  expect(await styles(page)).toEqual(['box', 'one', 'box']);
  await page.getByRole('switch', { name: 'All 3 captions' }).click();
  for (const name of ['Together', 'Light up', 'Boxed', 'One by one'])
    await expect(way(page, name)).toHaveAttribute('aria-pressed', 'false');

  // One whose words have their times follows the voice, and the note is gone.
  await page.getByRole('switch', { name: 'All 3 captions' }).click();
  await inPage(
    page,
    (t, id) => {
      const { store } = t.session;
      const { text } = store.get().clips[id];
      const words = (text.content as string).split(' ').map((word, i) => [i * 5, word]);
      store.commit([{ op: 'updateClip', id, patch: { text: { ...text, words } } }]);
    },
    ids[1],
  );
  await expect(page.getByText(NOTE)).toHaveCount(0);
  await way(page, 'Together').click();
  await expect(setting(page, 'Text', 'Box colour')).toHaveCount(0);
});

test('found by what people call it, and set with the keyboard alone', async ({ page }) => {
  await localProject(page);
  await addCaptions(page, 2);
  await seek(page, 10);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('karaoke');
  await expect(page.getByRole('option').first()).toContainText('Show the words as they are spoken');
  await page.keyboard.press('Enter');
  // Nothing was selected: it is the caption at the playhead, with the keyboard in the samples.
  await expect(way(page, 'Together')).toBeFocused();
  // The samples are one stop, and the arrows go from one to the next.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  expect(await styles(page)).toEqual(['box', 'box']);
  await expect(way(page, 'Boxed')).toBeFocused();
});

test('in the menu of a title, for the ones that are selected, and it says what it is for', async ({
  page,
}) => {
  await localProject(page);
  await timelineHeight(page, 260);
  const ids = await addCaptions(page, 3);
  await lay(page, [{ id: 'title', type: 'text', track: 'v1', start: 0, duration: 60, content: 'A lake' }]);
  const words = async (id: string) => {
    await page.locator(`.clip[data-clip="${id}"]`).click({ button: 'right', position: { x: 12, y: 12 } });
    await page.getByRole('menuitem', { name: 'Words' }).click();
  };
  await words(ids[0]);
  await expect(page.locator('.popover--sub')).toContainText('All 3 captions');
  await expect(page.getByRole('menuitemradio', { name: 'Together' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitemradio', { name: 'Light up' }).click();
  expect(await styles(page)).toEqual(['light', 'light', 'light']);
  await expect(
    toast(page, 'Each word lights up as it is said, in 3 captions. The words are timed by their length'),
  ).toBeVisible();
  // Several selected: these, and no others.
  await select(page, ['title', ids[0]]);
  await words('title');
  await expect(page.locator('.popover--sub')).not.toContainText('captions');
  await page.getByRole('menuitemradio', { name: 'Boxed' }).click();
  expect(await styles(page)).toEqual(['box', 'light', 'light']);
  expect((await root(page)).clips.title.text!.spoken.style).toBe('box');
  await expect(toast(page, 'Each word gets a box as it is said, in 1 caption and 1 title.')).toBeVisible();
  // Back as it was, a title keeps no colour of its own.
  await words('title');
  await page.getByRole('menuitemradio', { name: 'Together' }).click();
  expect((await root(page)).clips.title.text!.spoken).toEqual(DEFAULT_TEXT.spoken);
});

test('two people see the same, and one of them may only look', async ({ page, browser }) => {
  test.setTimeout(90_000);
  await noReloads(page);
  await newProject(page);
  const ids = await addCaptions(page, 2);
  const { page: other, context } = await another(page, browser, 'viewer');
  await select(other, [ids[0]]);
  await select(page, [ids[0]]);
  await way(page, 'Light up').click();
  await expect(way(other, 'Light up')).toHaveAttribute('aria-pressed', 'true');
  await expect(other.locator('.section__body[inert]').filter({ has: way(other, 'Light up') })).toHaveCount(1);
  await context.close();
});
