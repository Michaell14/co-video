/** An area of a picture is hidden: put there, laid where it belongs, and said where it is still seen. */
import { expect, test, type Page } from '@playwright/test';
import type { Clip, EffectInstance } from '../packages/core/src/index';
import {
  another,
  commit,
  frameBox,
  inPage,
  lay,
  localProject,
  open,
  problems,
  section,
  seek,
  select,
  toast,
  unfold,
  where,
} from './compound-stage';
import { importFixtures, menuEntry, newProject, noReloads, submenu, trackErrors } from './helpers';
import { setting, steps } from './see-stage';
import { onPhone } from './watch-stage';

type Share = [number, number];

const TITLE = 'Hidden areas';
const box = (page: Page) => page.getByRole('slider', { name: 'Hidden area in the picture' });
const hidden = (page: Page) => section(page, TITLE);
const press = (page: Page, name: string) => hidden(page).getByRole('button', { name, exact: true });
const clip = async (page: Page, id: string): Promise<Clip> => (await open(page)).clips[id];
const areas = async (page: Page, id: string): Promise<EffectInstance[]> =>
  (await clip(page, id)).effects.filter((e) => e.type === 'hideArea').reverse();
/** Where an area of a clip lies: its middle and its size. */
const lies = async (page: Page, id: string, n = 0) => {
  const { params } = (await areas(page, id))[n];
  return [params.x, params.y, params.w, params.h].map((v) => Number(Number(v).toFixed(2)));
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

const PIECES = [
  { id: 'one', type: 'video', track: 'v1', start: 0, duration: 60, file: 'testsrc.mp4' },
  { id: 'two', type: 'video', track: 'v1', start: 60, duration: 60, file: 'testsrc.mp4' },
] as const;

/** One recording in two clips that fill the frame, and nothing selected. */
async function fill(page: Page): Promise<void> {
  await importFixtures(page, ['testsrc.mp4']);
  await lay(page, [...PIECES]);
  await commit(
    page,
    PIECES.map(({ id }, i) => ({ op: 'updateClip', id, patch: { fit: 'cover', sourceIn: i * 2 } })),
  );
  await select(page, []);
  await seek(page, 20);
}
async function start(page: Page): Promise<void> {
  await localProject(page);
  await fill(page);
}

const onLane = (page: Page, id: string) => page.locator(`.clip[data-clip="${id}"]`);

test('from the menu of the clip: an area lies where it is dragged to, and a second beside it', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await start(page);
  await onLane(page, 'one').click({ button: 'right', position: { x: 30, y: 20 } });
  await submenu(page, 'Picture');
  await menuEntry(page, 'Hide an area').click();
  await expect(
    toast(page, 'Drag the area onto what nobody is to see. This area is hidden in the whole clip.'),
  ).toBeVisible();
  // Its section is open, and its handles are in the picture in place of those of the clip.
  await expect(press(page, 'Blocks')).toHaveAttribute('aria-pressed', 'true');
  await expect(box(page)).toBeVisible();
  await expect(page.locator('.gizmo .gizmo__handle')).toHaveCount(0);
  expect(await steps(page)).toBeGreaterThan(0);

  const [x, y, w, h] = await lies(page, 'one');
  await drag(page, [x, y], [0.3, 0.6]);
  expect(await lies(page, 'one')).toEqual([0.3, 0.6, w, h]);
  await drag(page, [0.3 + w / 2, 0.6 + h / 2], [0.3 + w / 2 + 0.1, 0.6 + h / 2 + 0.05]);
  const [, , wide, high] = await lies(page, 'one');
  expect([wide, high]).toEqual([Number((w + 0.1).toFixed(2)), Number((h + 0.05).toFixed(2))]);

  await press(page, 'Solid colour').click();
  await expect(setting(page, TITLE, 'How strong')).toHaveCount(0);
  await expect(setting(page, TITLE, 'Colour')).toBeVisible();

  await press(page, 'Hide another area').click();
  await expect.poll(async () => (await areas(page, 'one')).length).toBe(2);
  // Each has its handles when its turn comes, and the other is taken by a press on it in the picture.
  await expect(box(page)).toHaveCount(1);
  await page.locator('.boxhandles__other').click({ force: true });
  await expect(hidden(page).getByRole('button', { name: 'Area 1', exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(press(page, 'Solid colour')).toHaveAttribute('aria-pressed', 'true');

  // The timeline says it on the clip, and it is no effect among the others.
  await expect(onLane(page, 'one').locator('[data-chip="hides"]')).toBeVisible();
  await expect(onLane(page, 'two').locator('[data-chip="hides"]')).toHaveCount(0);
  await expect(section(page, 'Effects').locator('.fxitem')).toHaveCount(0);

  // Gone again with the bin of its row: the clip has its own handles back after the last.
  await hidden(page).getByRole('button', { name: 'Remove Area 1' }).click();
  await press(page, 'Remove the area').click();
  await expect(hidden(page)).toHaveCount(0);
  await expect(page.locator('.gizmo .gizmo__handle')).not.toHaveCount(0);
  expect(problems(errors)).toEqual([]);
});

test('with the keyboard alone, from the palette to an area that lies where it should', async ({ page }) => {
  await start(page);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('blur face');
  await expect(page.getByRole('option').first()).toContainText('Hide an area of the picture');
  await page.keyboard.press('Enter');
  await expect(press(page, 'Blocks')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(press(page, 'Solid colour')).toHaveAttribute('aria-pressed', 'true');

  for (let i = 0; i < 60 && !(await box(page).evaluate((e) => e === document.activeElement)); i++)
    await page.keyboard.press('Shift+Tab');
  await expect(box(page)).toBeFocused();
  const [x, y, w] = await lies(page, 'one');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('+');
  const now = await lies(page, 'one');
  expect(now[0]).toBeCloseTo(x - 0.01, 2);
  expect(now[1]).toBeCloseTo(y + 0.1, 2);
  expect(now[2]).toBeCloseTo(w * 1.1, 2);
  // Escape leaves the picture, and what was done stays.
  await page.keyboard.press('Escape');
  expect(await lies(page, 'one')).toEqual(now);
});

test('the other clips of the recording are named until they hide the same', async ({ page }) => {
  await start(page);
  await select(page, ['one']);
  await inPage(page, (t) => t.cmd.applyEffect('hideArea'));
  await expect(toast(page, /1 other clip of the same recording does not hide it\.$/)).toBeVisible();
  const said = hidden(page).locator('.hidden__else');
  await expect(said).toHaveText(/^1 other clip shows it\./);
  const before = await steps(page);
  await press(page, 'Hide it there too').click();
  await expect(toast(page, 'Hidden in 1 more clip.')).toBeVisible();
  await expect(said).toHaveCount(0);
  expect(await lies(page, 'two')).toEqual(await lies(page, 'one'));
  expect(await steps(page)).toBe(before + 1);

  const [x, y] = await lies(page, 'one');
  await drag(page, [x, y], [0.3, 0.5]);
  await expect(said).toHaveText(/^1 other clip hides it differently\./);
  await press(page, 'Make it the same').click();
  await expect(said).toHaveCount(0);
  expect((await lies(page, 'two'))[0]).toBe(0.3);
});

test('what does not hide it says so: the file itself, and the export', async ({ page }) => {
  await start(page);
  await select(page, ['two']);
  await seek(page, 70);
  await inPage(page, (t) => t.cmd.applyEffect('hideArea'));
  await expect(hidden(page).locator('.hidden__seen')).toContainText('the file itself still show it');

  await inPage(page, (t) => t.ui.getState().set({ dialog: 'export' }));
  const notice = page.getByRole('group', { name: TITLE });
  await expect(notice).toContainText('Something is hidden in 1 clip.');
  await expect(notice).toContainText('Look it through once before you export');
  // The clip before it shows the same recording.
  await expect(notice).toContainText('1 more clip shows the same recording with nothing hidden.');
  await expect(notice.getByRole('button')).toHaveText(['00:00:02:00', '00:00:00:00']);
  await notice.getByRole('button', { name: '00:00:02:00' }).click();
  await expect(notice).toHaveCount(0);
  expect((await where(page)).frame).toBe(60);

  await inPage(page, (t) => t.cmd.openSource(Object.keys(t.session.store.get().assets)[0]));
  await expect(page.locator('.source__bare')).toHaveText('Not hidden here');
  // To hide something more the film is wanted, and not the file.
  await inPage(page, (t) => t.cmd.applyEffect('hideArea'));
  await expect(page.locator('.source__bare')).toHaveCount(0);
  await expect(box(page)).toBeVisible();

  // With nothing hidden nothing is said of it.
  await inPage(page, (t) => t.session.store.undo());
  await inPage(page, (t) => t.session.store.undo());
  await inPage(page, (t) => t.ui.getState().set({ dialog: 'export' }));
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test('a place is hidden over all clips, titles too, where the range is marked', async ({ page }) => {
  await start(page);
  await inPage(page, (t) => t.session.player.setRange({ in: 30, out: 90 }));
  await page.keyboard.press('Control+k');
  await page.keyboard.type('hide text');
  await expect(page.getByRole('option').first()).toContainText('Hide a place over all clips, titles too');
  await page.keyboard.press('Enter');
  await expect(toast(page, /^This place of the film is hidden for 2 seconds\./)).toBeVisible();
  const layer = Object.values((await open(page)).clips).find((c) => c.type === 'adjustment')!;
  expect(layer).toMatchObject({ start: 30, duration: 60 });
  await expect(box(page)).toBeVisible();
  const [x, y] = await lies(page, layer.id);
  await drag(page, [x, y], [0.25, 0.7]);
  expect((await lies(page, layer.id)).slice(0, 2)).toEqual([0.25, 0.7]);
});

test('the mask and a hidden area of one clip: the one taken last has the handles', async ({ page }) => {
  await start(page);
  await select(page, ['one']);
  await unfold(page, 'Mask');
  await section(page, 'Mask').getByRole('button', { name: 'Ellipse' }).click();
  const mask = page.getByRole('slider', { name: 'Mask in the picture' });
  await expect(mask).toBeVisible();
  await inPage(page, (t) => t.cmd.applyEffect('hideArea'));
  await expect(box(page)).toBeVisible();
  await expect(mask).toHaveCount(0);
  await section(page, 'Mask').getByRole('button', { name: 'Take the mask instead' }).click();
  await expect(mask).toBeVisible();
  await expect(box(page)).toHaveCount(0);
  await hidden(page).getByRole('button', { name: 'Take the area instead' }).click();
  await expect(box(page)).toBeVisible();
  await expect(mask).toHaveCount(0);
});

test('somebody else takes the area away while it is dragged, and who may only watch has no handles', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await noReloads(page.context());
  await newProject(page);
  await fill(page);
  await select(page, ['one']);
  await inPage(page, (t) => t.cmd.applyEffect('hideArea'));
  await expect(box(page)).toBeVisible();

  const watching = await another(page, browser, 'viewer');
  await select(watching.page, ['one']);
  await seek(watching.page, 20);
  await unfold(watching.page, TITLE);
  await expect(press(watching.page, 'Blocks')).toHaveAttribute('aria-pressed', 'true');
  await expect(hidden(watching.page).locator('.section__body')).toHaveAttribute('inert', '');
  await expect(box(watching.page)).toHaveCount(0);
  expect(watching.errors).toEqual([]);
  await watching.context.close();

  // Whoever has the project has the files, and that is said where the links are made.
  await inPage(page, (t) => t.ui.getState().set({ dialog: 'share' }));
  await expect(page.locator('[data-hides]')).toContainText('gets the videos whole and can uncover it');
  // “It is gone” could be read as if the cover were.
  await expect(page.locator('[data-hides]')).toContainText('The exported film shows only what covers it.');
  await page.keyboard.press('Escape');

  const other = await another(page, browser);
  const [x, y] = await lies(page, 'one');
  await drag(page, [x, y], [0.3, 0.3], false);
  await expect.poll(async () => (await lies(other.page, 'one'))[0]).toBe(0.3);
  await commit(other.page, [{ op: 'updateClip', id: 'one', patch: { effects: [] } }]);
  await expect(box(page)).toHaveCount(0);
  await page.mouse.move(400, 300);
  await page.mouse.up();
  expect(await areas(page, 'one')).toEqual([]);
  expect(other.errors).toEqual([]);
  await other.context.close();
});

test('on a phone it is set by its rows', async ({ browser }) => {
  const { page, context, errors } = await onPhone(browser);
  await fill(page);
  await select(page, ['one']);
  await inPage(page, (t) => t.cmd.applyEffect('hideArea'));
  await expect(hidden(page)).toContainText('Centre X and Centre Y move the area.');
  await expect(box(page)).toHaveCount(0);
  for (const name of ['Blocks', 'Solid colour', 'Hide another area', 'Hide it there too']) {
    await press(page, name).scrollIntoViewIfNeeded();
    expect((await press(page, name).boundingBox())!.height, name).toBeGreaterThanOrEqual(36);
  }
  await setting(page, TITLE, 'Centre X').getByRole('textbox').fill('30');
  await page.keyboard.press('Enter');
  expect((await lies(page, 'one'))[0]).toBe(0.3);
  expect(problems(errors)).toEqual([]);
  await context.close();
});
