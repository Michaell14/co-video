/** Zooming in on a place in the picture and back: with the mouse, with the keyboard, and who else is there. */
import { expect, test, type Page } from '@playwright/test';
import type { Clip } from '../packages/core/src/index';
import {
  another,
  at,
  commit,
  inPage,
  lay,
  localProject,
  open,
  root,
  seek,
  select,
  toast,
} from './compound-stage';
import { importFixtures, menuEntry, newProject, noReloads, submenu, trackErrors } from './helpers';
import { steps } from './see-stage';

const zoom = (page: Page) => page.locator('.transport [data-zoom]');
const frame = (page: Page) => page.getByRole('slider', { name: 'Place to zoom in on' });
const line = (page: Page) => page.getByRole('group', { name: 'Zoom in' });
const film = async (page: Page, id = 'film'): Promise<Clip> => (await open(page)).clips[id];
const now = (page: Page) =>
  inPage(page, (t) => ({
    frame: Math.floor(t.session.player.getFrame()) as number,
    playing: t.session.player.getState().playing as boolean,
  }));
/** What of the film the frame is over: its left, its top and its width, as shares. */
async function over(page: Page): Promise<[number, number, number]> {
  const [box, all] = [
    (await frame(page).boundingBox())!,
    (await page.locator('.viewer__frame').boundingBox())!,
  ];
  return [(box.x - all.x) / all.width, (box.y - all.y) / all.height, box.width / all.width];
}
const near = (values: number[]) => values.map((v) => expect.closeTo(v, 1.7));
/** The size of a clip along its way, as [frame, times]. */
const sizes = async (page: Page, id = 'film') =>
  ((await film(page, id)).keyframes.scaleX ?? []).map(({ t, v }) => [t, Number(v.toFixed(2))]);

async function drag(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
  await page.mouse.move(...to);
  await page.mouse.up();
}

/** One film of ten seconds with nothing selected, and the playhead at one second. */
async function start(page: Page): Promise<void> {
  await localProject(page);
  await importFixtures(page, ['testsrc.mp4']);
  await lay(page, [{ id: 'film', type: 'video', track: 'v1', start: 0, duration: 300, file: 'testsrc.mp4' }]);
  await select(page, []);
  await seek(page, 30);
}

test('a frame is dragged onto a place, and the picture goes there and back', async ({ page }) => {
  const errors = trackErrors(page);
  await start(page);
  const before = await steps(page);
  await expect(zoom(page)).toHaveText(/^Zoom/);
  await zoom(page).click();
  // The clip it is about is selected, its handles give way, and the frame is over the middle half.
  await expect(frame(page)).toBeFocused();
  expect(await inPage(page, (t) => t.ui.getState().selection)).toEqual(['film']);
  await expect(page.locator('.gizmo')).toHaveCount(0);
  expect(await over(page)).toEqual(near([0.25, 0.25, 0.5]));
  await expect(line(page)).toContainText('Drag the frame onto what you want to see larger.');

  // Dragged from inside it moves, and stops at the edge of the film; a corner makes it smaller.
  await drag(page, await at(page, 0.5, 0.5), await at(page, 0.6, 0.45));
  expect(await over(page)).toEqual(near([0.35, 0.2, 0.5]));
  await drag(page, await at(page, 0.5, 0.5), await at(page, 0.1, 0.1));
  expect(await over(page)).toEqual(near([0, 0, 0.5]));
  await drag(page, await at(page, 0.5, 0.5), await at(page, 0.25, 0.25));
  expect(await over(page)).toEqual(near([0, 0, 0.25]));
  // A press beside it brings it there.
  await page.mouse.click(...(await at(page, 0.7, 0.6)));
  expect(await over(page)).toEqual(near([0.575, 0.475, 0.25]));
  await expect(frame(page)).toHaveAttribute('aria-valuetext', /^4 times as large, middle 70 %/);
  // Nothing has been done to the film so far.
  expect(await steps(page)).toBe(before);

  await line(page).getByRole('textbox', { name: 'How long' }).fill('1');
  await line(page).getByRole('button', { name: 'Zoom here' }).click();
  await expect(frame(page)).toHaveCount(0);
  await expect(toast(page, /^Zoomed in\./)).toBeVisible();
  expect(await steps(page)).toBe(before + 1);
  expect(await sizes(page)).toEqual([
    [30, 1],
    [60, 4],
  ]);
  // The way is shown once, and the playhead stays where it has arrived: there the button is the way back.
  await expect.poll(() => now(page)).toEqual({ frame: 60, playing: false });
  await expect(zoom(page)).toHaveText(/^Zoom back/);
  await seek(page, 150);
  await zoom(page).click();
  await expect(toast(page, 'Zoomed back out.')).toBeVisible();
  expect(await sizes(page)).toEqual([
    [30, 1],
    [60, 4],
    [150, 4],
    [180, 1],
  ]);
  await expect.poll(() => now(page)).toEqual({ frame: 180, playing: false });
  await expect(zoom(page)).toHaveText(/^Zoom/);
  await expect(zoom(page)).toHaveAccessibleName('Zoom');
  // Each is one step.
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  expect(await sizes(page)).toEqual([]);
  expect(errors.filter((e) => !e.includes('ERR_FAILED'))).toEqual([]);
});

test('it is done with the keyboard alone, and given up without a trace', async ({ page }) => {
  await start(page);
  const before = await steps(page);
  const look = async (text: string) => {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(text);
    await expect(page.getByRole('option').first()).toContainText('Zoom in on a place');
    await page.keyboard.press('Enter');
    await expect(frame(page)).toBeFocused();
  };
  await look('punch in');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  expect(await over(page)).toEqual(near([0.26, 0.35, 0.5]));
  await expect(frame(page)).toHaveAttribute('aria-valuetext', /middle 51 % from the left and 60 %/);
  // The arrow keys are the frame's, and the playhead is where it was.
  expect((await now(page)).frame).toBe(30);
  await page.keyboard.press('Escape');
  await expect(frame(page)).toHaveCount(0);
  expect(await steps(page)).toBe(before);
  // The first Escape is for the frame alone.
  expect(await inPage(page, (t) => t.ui.getState().selection)).toEqual(['film']);

  await look('magnify');
  for (let i = 0; i < 3; i++) await page.keyboard.press('-');
  await page.keyboard.press('+');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(frame(page)).toHaveCount(0);
  expect((await sizes(page)).at(-1)).toEqual([48, 2.42]);
  await expect.poll(() => now(page)).toEqual({ frame: 48, playing: false });
  // The keyboard is back at the button, which is the way out again.
  await expect(zoom(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(toast(page, /^Zoomed back out\./)).toBeVisible();
});

test('it is done at the moment one hears, too, while the film plays', async ({ page }) => {
  await start(page);
  await zoom(page).click();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Space');
  // The film is seen without the frame, and the line stays.
  await expect(frame(page)).toHaveCount(0);
  await expect(line(page)).toBeVisible();
  await expect.poll(async () => (await now(page)).frame).toBeGreaterThan(40);
  await page.keyboard.press('Space');
  await expect(frame(page)).toHaveAttribute('aria-valuetext', /middle 49 %/);
  // It is back, and takes the keyboard from no control that has it.
  await page.keyboard.press('Space');
  await expect(frame(page)).toHaveCount(0);
  const timecode = page.getByRole('textbox', { name: 'Current timecode' });
  await timecode.focus();
  await inPage(page, (t) => t.session.player.pause());
  await expect(frame(page)).toBeVisible();
  await expect(timecode).toBeFocused();
  await timecode.press('Escape');
  await inPage(page, (t) => t.cmd.seek(60));
  await page.keyboard.press('Space');
  await page.keyboard.press('Enter');
  await expect(line(page)).toHaveCount(0);
  const [[from], [to]] = await sizes(page);
  expect(from).toBeGreaterThanOrEqual(60);
  await expect.poll(() => now(page)).toEqual({ frame: to, playing: false });
});

test('it is off where there is nothing to zoom in on, and says so', async ({ page }) => {
  await start(page);
  const why = async (text: string) => {
    await expect(zoom(page)).toHaveAttribute('aria-disabled', 'true');
    await expect(zoom(page)).toHaveAttribute('aria-description', text);
  };
  await lay(page, [
    { id: 'late', type: 'video', track: 'v1', start: 400, duration: 90, file: 'testsrc.mp4' },
  ]);
  await select(page, []);
  await seek(page, 350);
  await why('There is no video or picture under the playhead.');
  await select(page, ['late']);
  await why('Put the playhead on the selected clip first.');
  await seek(page, 420);
  await expect(zoom(page)).not.toHaveAttribute('aria-disabled', 'true');

  // The frame waits while the playhead is somewhere else, and is back with it.
  await zoom(page).click();
  await seek(page, 350);
  await expect(frame(page)).toHaveCount(0);
  await expect(line(page)).toContainText('Put the playhead on the selected clip first.');
  await expect(line(page).getByRole('button', { name: 'Zoom here' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await seek(page, 430);
  await expect(frame(page)).toBeVisible();
  // So close to the end nothing comes of it, and the frame stays for another place.
  await seek(page, 489);
  await line(page).getByRole('button', { name: 'Zoom here' }).click();
  await expect(toast(page, 'Too little of the clip is left here for a zoom.')).toBeVisible();
  await expect(frame(page)).toBeVisible();
  // Another clip is selected, or another workspace opened: then it is over.
  await select(page, ['film']);
  await expect(line(page)).toHaveCount(0);

  const { trackId } = await film(page);
  await commit(page, [{ op: 'updateTrack', id: trackId, patch: { locked: true } }]);
  await seek(page, 60);
  await why('That track is locked. Unlock it to change its clips.');
});

test('it goes on over the cuts of a recording, or ends with the piece', async ({ page }) => {
  await start(page);
  await inPage(page, (t) => {
    t.ui.getState().select(['film']);
    t.cmd.seek(100);
    t.cmd.split();
    t.cmd.seek(30);
    t.ui.getState().select(['film']);
  });
  const pieces = async () =>
    Object.values((await root(page)).clips)
      .sort((a, b) => a.start - b.start)
      .map((c) => c.keyframes.scaleX?.map((k) => Number(k.v.toFixed(1))) ?? []);
  expect(await pieces()).toHaveLength(2);
  await zoom(page).click();
  const on = page.getByRole('switch', { name: 'Go on over the cuts' });
  await expect(on).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Enter');
  await expect(toast(page, 'Zoomed in, across 1 cut.')).toBeVisible();
  const [first, second] = await pieces();
  expect(first).toEqual([1, 2]);
  // The next piece goes on as large as this one ends.
  expect(second.at(-1)).toBe(2);
  await page.keyboard.press('Control+z');
  expect(await pieces()).toEqual([[], []]);
  await seek(page, 30);
  await zoom(page).click();
  await on.click();
  await line(page).getByRole('button', { name: 'Zoom here' }).click();
  await expect.poll(pieces).toEqual([[1, 2], []]);
});

test('no notice lies on its line in the smallest window', async ({ page }) => {
  await start(page);
  await zoom(page).click();
  await page.setViewportSize({ width: 640, height: 400 });
  await expect(line(page)).toBeVisible();
  const covered = async (): Promise<number> => {
    await inPage(page, (t) => t.cmd.copy());
    await expect(page.locator('.toast', { hasText: 'Copied' }).last()).toBeVisible();
    return page.evaluate(async () => {
      // A notice comes up from a little below its place: where it stands then is what counts.
      const coming = [...document.querySelectorAll('.toast')].flatMap((el) => el.getAnimations());
      await Promise.allSettled(coming.map((way) => way.finished));
      const line = document.querySelector('.zoombar')!.getBoundingClientRect();
      return [...document.querySelectorAll('.toast')]
        .map((el) => el.getBoundingClientRect())
        .filter((n) => n.height && n.left < line.right && n.right > line.left)
        .filter((n) => n.top < line.bottom && n.bottom > line.top).length;
    });
  };
  await expect.poll(covered).toBe(0);
});

test('the menu of a clip leads to it, for the clip that was asked', async ({ page }) => {
  await start(page);
  const picture = async () => {
    await page.locator('.clip[data-clip="film"]').click({ button: 'right' });
    return submenu(page, 'Picture');
  };
  let menu = await picture();
  await expect(menu.getByRole('menuitem', { name: 'Zoom back' })).toHaveAttribute(
    'aria-description',
    'The picture is not zoomed in here.',
  );
  await menuEntry(page, 'Zoom in…').click();
  await expect(frame(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await now(page)).frame).toBe(48);
  menu = await picture();
  await menu.getByRole('menuitem', { name: 'Zoom back' }).click();
  expect((await sizes(page)).at(-1)).toEqual([66, 1]);
  // Nobody sees what becomes of a clip the playhead is not on.
  await seek(page, 320);
  menu = await picture();
  for (const name of ['Zoom in…', 'Zoom back'])
    await expect(menu.getByRole('menuitem', { name })).toHaveAttribute(
      'aria-description',
      'Put the playhead on this clip first.',
    );
});

test('the frame holds while somebody else works, and is over when they delete the clip', async ({
  page,
  browser,
}) => {
  await noReloads(page);
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4']);
  await lay(page, [
    { id: 'film', type: 'video', track: 'v1', start: 0, duration: 300, file: 'testsrc.mp4' },
    { id: 'other', type: 'solid', track: 'v2', start: 200, duration: 60 },
  ]);
  await select(page, []);
  await seek(page, 30);
  const { page: friend, context } = await another(page, browser);
  await zoom(page).click();
  await page.keyboard.press('Shift+ArrowRight');
  await commit(friend, [{ op: 'updateClip', id: 'other', patch: { start: 220 } }]);
  await expect.poll(async () => (await open(page)).clips.other.start).toBe(220);
  expect(await over(page)).toEqual(near([0.35, 0.25, 0.5]));
  // The frame is this person's alone.
  await expect(line(friend)).toHaveCount(0);
  await commit(friend, [{ op: 'removeClip', id: 'film' }]);
  await expect(line(page)).toHaveCount(0);
  await expect(toast(page, /removed “/)).toBeVisible();
  await context.close();
});
