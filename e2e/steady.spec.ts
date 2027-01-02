/** Taking the shaking out of a video, from the switch in the inspector to the part that was pulled out later. */
import { expect, test, type Page } from '@playwright/test';
import type { Clip } from '../packages/core/src/index';
import {
  another,
  commit,
  group,
  inPage,
  lay,
  open,
  problems,
  section,
  seek,
  select,
  toast,
  unfold,
  type Piece,
} from './compound-stage';
import { newProject, noReloads, trackErrors } from './helpers';
import { steps } from './see-stage';
import { film, importFilms, LONG, onPhone, withFilm } from './watch-stage';

const clip = async (page: Page, id: string): Promise<Clip> => (await open(page)).clips[id];
const panel = (page: Page) => section(page, 'Transform');
const toggle = (page: Page) => panel(page).getByRole('switch', { name: 'Steady picture' });
const thumb = (page: Page) => page.getByRole('slider', { name: 'Steady picture, how much' });
const much = (page: Page) => panel(page).locator(thumb(page));
/** What its thumb goes along. */
const track = (page: Page) => panel(page).locator('.slider', { has: thumb(page) });
const rest = (page: Page) => panel(page).getByRole('button', { name: 'Look at the rest' });
const onLane = (page: Page, id: string) => page.locator(`.clip[data-clip="${id}"]`);
const larger = (page: Page) =>
  panel(page).getByText(/^(Up to )?\d+% larger, so that its edges stay hidden\.$/);

/** The clip `a` shows so much of the film that shakes. */
const shown = (id: string, start: number, duration: number): Piece => ({
  ...{ id, type: 'video', track: 'v1', start, duration, file: 'shaky.webm' },
});
const steadied = (page: Page, id: string) =>
  expect.poll(async () => (await clip(page, id)).steady?.enabled ?? null, { timeout: 60_000 });
/** What is seen in the viewer, in a few hundred shades: the preview can be a coarser one after it has played. */
const picture = async (page: Page): Promise<number[]> => {
  const seen = (await page.locator('.viewer__frame canvas').first().screenshot()).toString('base64');
  return page.evaluate(async (png) => {
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    const small = Object.assign(document.createElement('canvas'), { width: 64, height: 36 });
    const g = small.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, 64, 36);
    return [...g.getImageData(0, 0, 64, 36).data].filter((_, i) => i % 4 !== 3);
  }, seen);
};
/** By how much the picture that is seen now is another one than `then`, of 255. */
const apart = async (page: Page, then: number[]): Promise<number> => {
  const now = await picture(page);
  return now.reduce((sum, v, i) => sum + Math.abs(v - then[i]), 0) / now.length;
};

test('the switch takes the shaking out, the slider says how much, and it is switched off and on at once', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);
  await withFilm(page, browser, 'shaky');
  await lay(page, [shown('a', 0, LONG)]);
  await seek(page, 20);
  await select(page, ['a']);
  await unfold(page, 'Transform');
  await expect(
    panel(page).getByText('Takes out the shaking of a camera held by hand. Pans stay.'),
  ).toBeVisible();
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
  await expect(much(page)).toHaveCount(0);
  // Until the first picture of the film is there the viewer is black, and black is nothing to compare with.
  await expect.poll(async () => Math.max(...(await picture(page)))).toBeGreaterThan(60);
  const shaking = await picture(page);
  const before = await steps(page);

  await toggle(page).click();
  await expect(panel(page).getByRole('progressbar', { name: 'Steadying…' })).toBeVisible();
  await steadied(page, 'a').toBe(true);
  await expect(toast(page, /^The shaking is taken out\. The picture is \d+% larger/)).toBeVisible();
  expect(await steps(page)).toBe(before + 1);
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
  await expect(larger(page)).toBeVisible();
  expect((await clip(page, 'a')).steady!.zoom).toBeGreaterThan(1.02);
  await expect.poll(() => apart(page, shaking)).toBeGreaterThan(8);

  // It is seen while it plays, and that is one press away.
  await toast(page, /^The shaking is taken out/)
    .getByRole('button', { name: 'Play' })
    .click();
  await expect.poll(() => inPage(page, (t) => t.session.player.getState().playing)).toBe(true);
  await inPage(page, (t) => t.session.player.pause());

  // The whole drag is one step, and nothing of it is written on the way.
  const s = (await track(page).boundingBox())!;
  await page.mouse.move(s.x + s.width - 7, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(s.x + s.width * 0.7, s.y + s.height / 2, { steps: 4 });
  expect((await clip(page, 'a')).steady!.strength).toBe(1);
  await page.mouse.move(s.x + s.width * 0.5, s.y + s.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await clip(page, 'a')).steady!.strength).toBeLessThan(0.7);
  expect(await steps(page)).toBe(before + 2);

  // Switched off and on again nothing is looked at a second time.
  const { path } = (await clip(page, 'a')).steady!;
  await toggle(page).click();
  await steadied(page, 'a').toBe(false);
  await expect(much(page)).toHaveCount(0);
  await seek(page, 20);
  await expect.poll(() => apart(page, shaking)).toBeLessThan(3);
  await toggle(page).click();
  expect(await clip(page, 'a')).toMatchObject({ steady: { enabled: true, path } });
  await inPage(page, (t) => t.cmd.undo());
  await inPage(page, (t) => t.cmd.undo());
  await inPage(page, (t) => t.cmd.undo());
  await inPage(page, (t) => t.cmd.undo());
  expect((await clip(page, 'a')).steady).toBeNull();
  expect(problems(errors)).toEqual([]);
});

test('with the keyboard alone, and a clip that is pulled out says that a part is left', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);
  await withFilm(page, browser, 'shaky');
  await lay(page, [shown('a', 0, 20)]);
  await seek(page, 5);
  await select(page, ['a']);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('stabilise');
  await expect(page.getByRole('option').first()).toContainText('Take the shaking out of the selected videos');
  await page.keyboard.press('Enter');
  await steadied(page, 'a').toBe(true);
  // The row it is in was opened, and the keyboard is on the switch.
  await expect(toggle(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(much(page)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await clip(page, 'a')).steady!.strength).toBeCloseTo(0.99, 3);
  await expect(onLane(page, 'a').locator('[data-chip="check"]')).toHaveCount(0);

  await commit(page, [{ op: 'updateClip', id: 'a', patch: { duration: LONG } }]);
  await expect(panel(page).getByText('A part of it is not steadied yet.')).toBeVisible();
  await expect(onLane(page, 'a').locator('[data-chip="check"]')).toBeVisible();
  await expect(onLane(page, 'a')).toHaveAttribute('aria-label', /a part of it is not steadied yet/);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(rest(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rest(page)).toHaveCount(0);
  await expect(panel(page).getByRole('progressbar')).toHaveCount(0, { timeout: 60_000 });
  await expect(larger(page)).toBeVisible();
  await expect(onLane(page, 'a').locator('[data-chip="check"]')).toHaveCount(0);
  await expect(onLane(page, 'a')).not.toHaveAttribute('aria-label', /not steadied/);
  // How much was set stays, and the keyboard is in the row still.
  expect((await clip(page, 'a')).steady!.strength).toBeCloseTo(0.99, 3);
  await expect(toggle(page)).toBeFocused();

  // Asked for once more there is nothing to do, and that is said.
  await page.keyboard.press('Control+k');
  await page.keyboard.type('stabilise');
  await page.keyboard.press('Enter');
  await expect(toast(page, 'It is steady already.')).toBeVisible();
  expect(problems(errors)).toEqual([]);
});

test('several clips, of which one is steady; Stop; and a compound clip says where it is done', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  const errors = trackErrors(page);
  await withFilm(page, browser, 'shaky');
  await lay(page, [shown('a', 0, 40), shown('b', 40, LONG)]);
  await select(page, ['a']);
  await unfold(page, 'Transform');
  await toggle(page).click();
  await steadied(page, 'a').toBe(true);
  const one = (await clip(page, 'a')).steady;

  await select(page, ['a', 'b']);
  await expect(toggle(page)).toHaveAttribute('data-mixed', '');
  const before = await steps(page);
  await toggle(page).click();
  await panel(page).getByRole('button', { name: 'Stop' }).click();
  await expect(toast(page, 'Stopped. Nothing was changed.')).toBeVisible();
  expect((await clip(page, 'b')).steady).toBeNull();
  expect(await steps(page)).toBe(before);

  await toggle(page).click();
  await steadied(page, 'b').toBe(true);
  // What was found out before was not looked at again.
  expect((await clip(page, 'a')).steady).toEqual(one);
  expect(await steps(page)).toBe(before + 1);
  await expect(toggle(page)).not.toHaveAttribute('data-mixed', '');
  await expect(larger(page)).toHaveText(/^Up to/);
  await toggle(page).click();
  await steadied(page, 'a').toBe(false);
  await steadied(page, 'b').toBe(false);
  expect(await steps(page)).toBe(before + 2);

  const made = await group(page, ['a', 'b'], 'Both');
  await select(page, [made.pic]);
  const off = panel(page).getByRole('group', { name: 'Steady picture' });
  await expect(off).toHaveAttribute('aria-disabled', 'true');
  await expect(off).toHaveAccessibleDescription('Open the compound clip to steady the clips inside.');
  expect(problems(errors)).toEqual([]);
});

test('somebody takes the clip away meanwhile, and whoever may only watch sees it steady', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  await noReloads(page.context());
  await newProject(page);
  await importFilms(page, [await film(browser, 'shaky')]);
  await lay(page, [shown('a', 0, 60), shown('b', 60, 60)]);
  const other = await another(page, browser);
  await select(page, ['a', 'b']);
  await unfold(page, 'Transform');
  await toggle(page).click();
  await expect(panel(page).getByRole('progressbar')).toBeVisible();
  await commit(other.page, [{ op: 'removeClip', id: 'a' }]);
  await steadied(page, 'b').toBe(true);
  await steadied(other.page, 'b').toBe(true);
  expect(Object.keys((await open(page)).clips)).toEqual(['b']);
  expect(other.errors).toEqual([]);
  await other.context.close();

  const watching = await another(page, browser, 'viewer');
  await steadied(watching.page, 'b').toBe(true);
  await select(watching.page, ['b']);
  await unfold(watching.page, 'Transform');
  await expect(toggle(watching.page)).toHaveAttribute('aria-checked', 'true');
  await expect(section(watching.page, 'Transform').locator('.section__body')).toHaveAttribute('inert', '');
  expect(watching.errors).toEqual([]);
  await watching.context.close();
});

test('on a phone', async ({ browser }) => {
  test.setTimeout(120_000);
  const { page, context, errors } = await onPhone(browser);
  await importFilms(page, [await film(browser, 'shaky')]);
  await lay(page, [shown('a', 0, 60)]);
  await select(page, ['a']);
  await inPage(page, (t) => t.cmd.showRow('steady'));
  await toggle(page).tap();
  await steadied(page, 'a').toBe(true);
  await expect(larger(page)).toBeVisible();
  await expect(much(page)).toBeVisible();
  const all = (await section(page, 'Transform').boundingBox())!;
  const slider = (await track(page).boundingBox())!;
  expect(slider.width).toBeGreaterThan(80);
  expect(slider.x + slider.width).toBeLessThanOrEqual(all.x + all.width);
  expect(problems(errors)).toEqual([]);
  await context.close();
});
