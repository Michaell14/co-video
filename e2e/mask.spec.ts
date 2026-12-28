/** The mask of a clip, taken by its handles in the picture and set in its section of the inspector. */
import { expect, test, type Page } from '@playwright/test';
import type { Clip } from '../packages/core/src/index';
import {
  another,
  commit,
  frameBox,
  inPage,
  lay,
  localProject,
  open,
  section,
  seek,
  select,
  unfold,
  where,
} from './compound-stage';
import { importFixtures, newProject, noReloads } from './helpers';
import { setting, steps } from './see-stage';

type Share = [number, number];

const box = (page: Page) => page.getByRole('slider', { name: 'Mask in the picture' });
const grip = (page: Page, name: string) => page.locator(`.boxhandles [data-grip="${name}"]`);
/** The handles of the clip itself. */
const own = (page: Page) => page.locator('.gizmo .gizmo__handle');
const shape = (page: Page, name: string) => section(page, 'Mask').getByRole('button', { name, exact: true });
const clip = async (page: Page, id: string): Promise<Clip> => (await open(page)).clips[id];
/** Where the mask of a clip lies: its middle, its size and its turn. */
const lies = async (page: Page, id: string) => {
  const m = (await clip(page, id)).mask;
  return m && [m.x, m.y, m.w, m.h, m.rotation].map((v) => Number(v.toFixed(2)));
};

const MASK = {
  type: 'rect' as const,
  x: 0.5,
  y: 0.5,
  w: 0.5,
  h: 0.5,
  rotation: 0,
  feather: 0,
  radius: 0,
  invert: false,
};

/** Drag from one place of the film to another, both as shares of it, and let go unless told otherwise. */
async function drag(page: Page, from: Share, to: Share, letGo = true): Promise<void> {
  const f = await frameBox(page);
  const at = ([x, y]: Share): Share => [f.x + f.width * x, f.y + f.height * y];
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]));
  await page.mouse.move(...at(to));
  if (letGo) await page.mouse.up();
}

/** A film that fills the frame, with a title over it, and nothing selected. */
async function start(page: Page): Promise<void> {
  await localProject(page);
  await importFixtures(page, ['testsrc.mp4']);
  await lay(page, [
    { id: 'one', type: 'video', track: 'v1', start: 0, duration: 120, file: 'testsrc.mp4' },
    { id: 'two', type: 'video', track: 'v1', start: 120, duration: 120, file: 'testsrc.mp4' },
  ]);
  await commit(page, [
    { op: 'updateClip', id: 'one', patch: { fit: 'cover' } },
    { op: 'updateClip', id: 'two', patch: { fit: 'cover' } },
  ]);
  await select(page, []);
  await seek(page, 30);
}

/** The clip `one` with a rectangle in its middle, selected, and the section of the mask open. */
async function masked(page: Page): Promise<void> {
  await start(page);
  await commit(page, [{ op: 'updateClip', id: 'one', patch: { mask: MASK } }]);
  await select(page, ['one']);
  await unfold(page, 'Mask');
  await expect(box(page)).toBeVisible();
}

test('a mask is put on, moved, pulled and turned in the picture', async ({ page }) => {
  await start(page);
  await select(page, ['one']);
  await expect(own(page)).not.toHaveCount(0);
  await unfold(page, 'Mask');
  // No shape yet: the handles are still those of the clip.
  await expect(box(page)).toHaveCount(0);
  await expect(own(page)).not.toHaveCount(0);

  await shape(page, 'Rectangle').click();
  await expect(box(page)).toBeVisible();
  await expect(own(page)).toHaveCount(0);
  expect(await lies(page, 'one')).toEqual([0.5, 0.5, 0.6, 0.6, 0]);
  const before = await steps(page);

  await drag(page, [0.5, 0.45], [0.4, 0.35]);
  expect(await lies(page, 'one')).toEqual([0.4, 0.4, 0.6, 0.6, 0]);
  // By the lower right corner: the upper left one stays.
  await drag(page, [0.7, 0.7], [0.6, 0.5]);
  expect(await lies(page, 'one')).toEqual([0.35, 0.3, 0.5, 0.4, 0]);
  // By a side only that side goes.
  await drag(page, [0.6, 0.3], [0.7, 0.35]);
  expect(await lies(page, 'one')).toEqual([0.4, 0.3, 0.6, 0.4, 0]);
  expect(await steps(page)).toBe(before + 3);

  // From over the middle to the right of it is a quarter turn. With Shift it goes by steps of 15°.
  const f = await frameBox(page);
  const stem = (await grip(page, 'turn').boundingBox())!;
  await page.keyboard.down('Shift');
  await drag(
    page,
    [(stem.x + stem.width / 2 - f.x) / f.width, (stem.y + stem.height / 2 - f.y) / f.height],
    [0.8, 0.31],
  );
  await page.keyboard.up('Shift');
  expect(await lies(page, 'one')).toEqual([0.4, 0.3, 0.6, 0.4, 90]);
  await expect(setting(page, 'Mask', 'Rotation').getByRole('textbox')).toHaveValue('90.0');

  // Nothing of it has touched the clip, and every drag is taken back by itself.
  expect(await clip(page, 'one')).toMatchObject({ x: 0, y: 0, scaleX: 1, rotation: 0 });
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z');
  expect(await lies(page, 'one')).toEqual([0.5, 0.5, 0.6, 0.6, 0]);

  // With the section closed the clip is taken by its handles again.
  await section(page, 'Mask').locator('.section__head').click();
  await expect(box(page)).toHaveCount(0);
  await expect(own(page)).not.toHaveCount(0);
  await drag(page, [0.5, 0.5], [0.6, 0.6]);
  expect((await clip(page, 'one')).x).toBeCloseTo(0.1, 2);
});

test('a press changes nothing, and Escape gives a drag up', async ({ page }) => {
  await masked(page);
  const before = await steps(page);
  await drag(page, [0.5, 0.5], [0.5, 0.5]);
  // Nor does one with a hand that trembles.
  await drag(page, [0.75, 0.75], [0.752, 0.753]);
  expect(await steps(page)).toBe(before);

  await drag(page, [0.5, 0.5], [0.3, 0.3], false);
  expect(await lies(page, 'one')).toEqual([0.3, 0.3, 0.5, 0.5, 0]);
  await page.keyboard.press('Escape');
  await page.mouse.move(20, 20);
  await page.mouse.up();
  expect(await lies(page, 'one')).toEqual([0.5, 0.5, 0.5, 0.5, 0]);
  expect(await steps(page)).toBe(before);
  await expect(box(page)).toBeVisible();

  // Beside the mask there is the picture. Dragging there does not take the clip along.
  await drag(page, [0.1, 0.1], [0.2, 0.2]);
  expect(await clip(page, 'one')).toMatchObject({ x: 0, y: 0 });
  await expect(box(page)).toBeVisible();
});

test('it follows the pointer on a clip that is turned, mirrored and smaller', async ({ page }) => {
  await masked(page);
  await commit(page, [
    {
      op: 'updateClip',
      id: 'one',
      patch: { x: 0.1, y: -0.05, scaleX: 0.7, scaleY: 0.9, rotation: 30, flipH: true, cropL: 0.1 },
    },
  ]);
  const middle = async (name: string): Promise<Share> => {
    const [b, f] = [(await grip(page, name).boundingBox())!, await frameBox(page)];
    return [(b.x + b.width / 2 - f.x) / f.width, (b.y + b.height / 2 - f.y) / f.height];
  };
  for (const [from, by] of [
    ['1 1', [0.05, 0.04]],
    ['-1 0', [-0.03, 0]],
    ['move', [0.06, -0.05]],
  ] as [string, Share][]) {
    const other = from === '1 1' ? await middle('-1 -1') : null;
    const at = await middle(from);
    await drag(page, at, [at[0] + by[0], at[1] + by[1]]);
    const now = await middle(from);
    if (from !== '-1 0') {
      expect(now[0]).toBeCloseTo(at[0] + by[0], 2);
      expect(now[1]).toBeCloseTo(at[1] + by[1], 2);
    }
    if (other)
      expect((await middle('-1 -1')).map((v) => v.toFixed(2))).toEqual(other.map((v) => v.toFixed(2)));
  }
});

test('with the keyboard alone: from the palette to a mask that lies where it should', async ({ page }) => {
  await start(page);
  await select(page, ['one']);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('spotlight');
  await expect(page.getByRole('option').first()).toContainText('Mask the selected clips');
  await page.keyboard.press('Enter');
  await expect(shape(page, 'None')).toBeFocused();
  // The shapes are one stop of Tab, with the arrow keys inside.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(shape(page, 'Ellipse')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => lies(page, 'one')).toEqual([0.5, 0.5, 0.6, 0.6, 0]);
  await expect(box(page)).toBeVisible();

  // It stands in the order of the page, before the inspector.
  for (let i = 0; i < 40 && !(await box(page).evaluate((e) => e === document.activeElement)); i++)
    await page.keyboard.press('Shift+Tab');
  await expect(box(page)).toBeFocused();
  const before = await steps(page);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('+');
  expect(await lies(page, 'one')).toEqual([0.48, 0.4, 0.66, 0.66, 0]);
  await expect(box(page)).toHaveAttribute(
    'aria-valuetext',
    'Middle 48 % from the left and 40 % from the top, 66 % wide and 66 % high',
  );
  // All that was pressed in one go is one step, and the playhead has stayed.
  expect(await steps(page)).toBe(before + 1);
  expect((await where(page)).frame).toBe(30);
});

test('a mask moves: a diamond, and the next place is one more', async ({ page }) => {
  await masked(page);
  const diamond = setting(page, 'Mask', 'Centre X').getByRole('button', { name: /keyframe for Centre X/ });
  await diamond.click();
  await seek(page, 60);
  await drag(page, [0.5, 0.5], [0.7, 0.5]);
  const { keyframes, mask } = await clip(page, 'one');
  expect(keyframes['mask:x']?.map(({ t, v }) => [t, Number(v.toFixed(2))])).toEqual([
    [30, 0.5],
    [60, 0.7],
  ]);
  // What has no diamond stays the same throughout.
  expect(Object.keys(keyframes)).toEqual(['mask:x']);
  expect(mask!.y).toBe(0.5);
  // Half way it is seen half way, and the row says so.
  await seek(page, 45);
  await expect(setting(page, 'Mask', 'Centre X').getByRole('textbox')).toHaveValue('60');
  await expect(box(page)).toHaveAttribute('aria-valuenow', '60');
});

test('several clips at once: only those with a mask, and no handles', async ({ page }) => {
  await masked(page);
  await select(page, ['one', 'two']);
  await expect(box(page)).toHaveCount(0);
  await expect(section(page, 'Mask').locator('[aria-pressed="true"]')).toHaveCount(0);
  await expect(section(page, 'Mask').getByText('Drag the mask in the picture.')).toHaveCount(0);
  await setting(page, 'Mask', 'Feather').getByRole('textbox').fill('20');
  await page.keyboard.press('Enter');
  expect((await clip(page, 'one')).mask!.feather).toBeCloseTo(0.2);
  expect((await clip(page, 'two')).mask).toBeNull();
  await shape(page, 'Ellipse').click();
  expect((await clip(page, 'one')).mask).toMatchObject({ type: 'ellipse', w: 0.5 });
  expect((await clip(page, 'two')).mask).toMatchObject({ type: 'ellipse', w: 0.6 });
});

test('somebody else changes the clip or takes it away while the mask is dragged', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await noReloads(page.context());
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4']);
  await lay(page, [{ id: 'one', type: 'video', track: 'v1', start: 0, duration: 120, file: 'testsrc.mp4' }]);
  await commit(page, [{ op: 'updateClip', id: 'one', patch: { fit: 'cover', mask: MASK } }]);
  await select(page, ['one']);
  await seek(page, 30);
  await unfold(page, 'Mask');
  const { page: seen, context, errors } = await another(page, browser);

  await drag(page, [0.5, 0.5], [0.4, 0.4], false);
  // They make it wider meanwhile. The hand goes on, and writes only what it moves.
  await commit(seen, [{ op: 'updateClip', id: 'one', patch: { mask: { ...MASK, x: 0.4, y: 0.4, w: 0.8 } } }]);
  await expect.poll(async () => (await clip(page, 'one')).mask?.w).toBe(0.8);
  const f = await frameBox(page);
  await page.mouse.move(f.x + f.width * 0.3, f.y + f.height * 0.3);
  await page.mouse.up();
  await expect.poll(() => lies(seen, 'one')).toEqual([0.3, 0.3, 0.8, 0.5, 0]);

  await drag(page, [0.3, 0.3], [0.4, 0.4], false);
  await select(seen, ['one']);
  await seen.keyboard.press('Delete');
  await expect(box(page)).toHaveCount(0);
  await page.mouse.move(400, 300);
  await page.mouse.up();
  expect((await open(page)).clips.one).toBeUndefined();
  expect(errors).toEqual([]);
  await context.close();
});

test('who may only watch sees the mask and has no handles, and nobody has while it plays', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await noReloads(page.context());
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4']);
  await lay(page, [{ id: 'one', type: 'video', track: 'v1', start: 0, duration: 240, file: 'testsrc.mp4' }]);
  await commit(page, [{ op: 'updateClip', id: 'one', patch: { fit: 'cover', mask: MASK } }]);
  await select(page, ['one']);
  await seek(page, 10);
  await unfold(page, 'Mask');
  await expect(box(page)).toBeVisible();
  await inPage(page, (t) => t.cmd.togglePlay());
  await expect(box(page)).toHaveCount(0);
  await inPage(page, (t) => t.cmd.togglePlay());
  await expect(box(page)).toBeVisible();

  const { page: seen, context, errors } = await another(page, browser, 'viewer');
  await select(seen, ['one']);
  await seek(seen, 10);
  await unfold(seen, 'Mask');
  // It reads how the mask is set, and cannot set it.
  await expect(shape(seen, 'Rectangle')).toHaveAttribute('aria-pressed', 'true');
  await expect(section(seen, 'Mask').locator('.section__body')).toHaveAttribute('inert', '');
  await expect(box(seen)).toHaveCount(0);
  expect(errors).toEqual([]);
  await context.close();
});
