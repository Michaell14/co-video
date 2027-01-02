/** Something follows a face through a video: a title beside it, and an area that hides it. */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { animated, doubtsOf, fxPath, type Clip } from '../packages/core/src/index';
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
import { menuEntry, newProject, noReloads, trackErrors } from './helpers';
import { steps } from './see-stage';
import { FACE_SIZE, faceAt, film, HIDDEN, importFilms, LONG, onPhone } from './watch-stage';

type Share = [number, number];

const clip = async (page: Page, id: string): Promise<Clip> => (await open(page)).clips[id];
const box = (page: Page) => page.getByRole('slider', { name: 'Box round what is followed' });
const bar = (page: Page) => page.getByRole('group', { name: 'Follow something' });
const check = (page: Page) => page.getByRole('group', { name: 'Places to check' });
const button = (page: Page, title: string, name: string) =>
  section(page, title).getByRole('button', { name, exact: true });
const onLane = (page: Page, id: string) => page.locator(`.clip[data-clip="${id}"]`);

/** The face from the first frame on, and a title over it that lasts as long. */
async function start(page: Page, browser: Browser): Promise<void> {
  await importFilms(page, [await film(browser, 'face')]);
  await lay(page, [
    { id: 'face', type: 'video', track: 'v1', start: 0, duration: LONG, file: 'face.webm' },
    {
      ...{ id: 'name', type: 'text', track: 'v2', start: 0, duration: LONG, content: 'Ada' },
      more: { x: faceAt(5)[0] - 0.5, y: faceAt(5)[1] - 0.5 - 0.22 },
    },
  ]);
  await seek(page, 5);
}
/** The same with an area that lies on the face at frame 5. */
async function covered(page: Page, browser: Browser): Promise<void> {
  await start(page, browser);
  await select(page, ['face']);
  await inPage(page, (t) => t.cmd.applyEffect('hideArea'));
  const { effects } = await clip(page, 'face');
  const [x, y] = faceAt(5);
  const params = { ...effects[0].params, x, y, w: FACE_SIZE.w + 0.03, h: FACE_SIZE.h + 0.04 };
  await commit(page, [
    { op: 'updateClip', id: 'face', patch: { effects: [{ ...effects[0], params }] } },
    { op: 'updateClip', id: 'name', patch: { enabled: false } },
  ]);
}

/** Draw the box round the face as it is at frame `t`. */
async function roundFace(page: Page, t: number): Promise<void> {
  const f = await frameBox(page);
  const [x, y] = faceAt(t);
  const at = (i: -1 | 1): Share => [
    f.x + f.width * (x + (i * FACE_SIZE.w) / 2),
    f.y + f.height * (y + (i * FACE_SIZE.h) / 2),
  ];
  await page.mouse.move(...at(-1));
  await page.mouse.down();
  await page.mouse.move(f.x + f.width * x, f.y + f.height * y);
  await page.mouse.move(...at(1));
  await page.mouse.up();
}

/** How far the title is off its place beside the face, at the most and in shares of the film. */
function offFace(c: Clip, frames: number[]): number {
  const from = [c.x, c.y];
  const then = faceAt(5);
  return Math.max(
    ...frames.map((t) => {
      const [x, y] = faceAt(t);
      return Math.hypot(
        animated(c, 'x', t, from[0]) - (then[0] - 0.5) - (x - then[0]),
        animated(c, 'y', t, from[1]) - (then[1] - 0.72) - (y - then[1]),
      );
    }),
  );
}
const SEEN = [0, 15, 30, 45, 62, 80, 100, 119];
const followed = (page: Page, id: string, path: string) =>
  expect.poll(async () => (await clip(page, id)).keyframes[path]?.length ?? 0, { timeout: 60_000 });

test('a title is put beside a face, and goes along with it from a box that is drawn', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);
  await localProject(page);
  await start(page, browser);
  await onLane(page, 'name').click({ button: 'right', position: { x: 60, y: 20 } });
  await menuEntry(page, 'Follow something…').click();
  await expect(bar(page)).toContainText('Put the box round what the title is to stay with');
  await expect(box(page)).toBeFocused();
  // The handles of the title are away, so that a press beside the box is for the box.
  await expect(page.locator('.gizmo .gizmo__handle')).toHaveCount(0);

  await roundFace(page, 5);
  const before = await steps(page);
  await bar(page)
    .getByRole('button', { name: /^Follow/ })
    .click();
  await expect(box(page)).toHaveCount(0);
  await followed(page, 'name', 'x').toBeGreaterThan(2);
  await expect(
    toast(page, 'It follows to the end of the clip. Where it was hidden, its way is guessed.'),
  ).toBeVisible();
  const c = await clip(page, 'name');
  expect(offFace(c, SEEN)).toBeLessThan(0.012);
  expect(c.keyframes.scaleX).toBeUndefined();
  expect(await steps(page)).toBe(before + 1);

  // Behind the post its way is guessed: that is marked on the clip, and said where it is gone to.
  const [doubt] = doubtsOf(c);
  expect(Math.abs(doubt.from - HIDDEN[0])).toBeLessThan(5);
  expect(Math.abs(doubt.to - HIDDEN[1])).toBeLessThan(5);
  await expect(onLane(page, 'name').locator('[data-chip="check"]')).toBeVisible();
  await expect(onLane(page, 'name').locator('.clip__doubt')).toHaveCount(1);
  await toast(page, 'its way is guessed').getByRole('button', { name: 'Go there' }).click();
  expect((await where(page)).frame).toBe(doubt.from);
  await expect(check(page)).toContainText('so its way is guessed. If it is off, put the title');
  await check(page).getByRole('button', { name: 'It is right here' }).click();
  await expect(check(page)).toHaveCount(0);
  await expect(onLane(page, 'name').locator('[data-chip="check"]')).toHaveCount(0);
  expect((await clip(page, 'name')).keyframes.x).toEqual(c.keyframes.x);

  // Undo brings what was said back, and then the title to where it stood.
  await page.keyboard.press('Control+z');
  await expect(check(page)).toBeVisible();
  await page.keyboard.press('Control+z');
  expect((await clip(page, 'name')).keyframes).toEqual({});
  expect(problems(errors)).toEqual([]);
});

test('with the keyboard alone, from the palette to the places that are to be checked', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);
  await localProject(page);
  await start(page, browser);
  await select(page, ['name']);
  const ask = async (words: string): Promise<void> => {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(words);
    await expect(page.getByRole('option').first()).toBeVisible();
    await page.keyboard.press('Enter');
  };
  await ask('motion tracking');
  await expect(box(page)).toBeFocused();
  // Escape gives up, and nothing was done.
  const before = await steps(page);
  await page.keyboard.press('Escape');
  await expect(box(page)).toHaveCount(0);
  await ask('motion tracking');
  await expect(box(page)).toBeFocused();
  // It begins in the middle of the film, and the face is on the left.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  for (let i = 0; i < 2; i++) await page.keyboard.press('-');
  await expect(box(page)).toHaveAttribute(
    'aria-valuetext',
    /^Middle 23 % from the left and 50 % from the top/,
  );
  await page.keyboard.press('Enter');
  await followed(page, 'name', 'x').toBeGreaterThan(2);
  expect(await steps(page)).toBe(before + 1);
  expect(offFace(await clip(page, 'name'), SEEN)).toBeLessThan(0.02);

  await seek(page, 0);
  await ask('lost track');
  const [doubt] = doubtsOf(await clip(page, 'name'));
  await expect.poll(async () => (await where(page)).frame).toBe(doubt.from);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(check(page).getByRole('button', { name: 'It is right here' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(check(page)).toHaveCount(0);
  // The button went with the last place. The keyboard is where it began, and the way can be taken off again.
  await expect(button(page, 'Transform', 'Follow something…')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  expect((await clip(page, 'name')).keyframes).toEqual({});
  await ask('lost track');
  await expect(toast(page, 'There is nothing to check')).toBeVisible();
  expect(problems(errors)).toEqual([]);
});

test('an area goes with the face it hides, and the export says where to look first', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);
  await localProject(page);
  await covered(page, browser);
  await button(page, 'Hidden areas', 'Follow what it covers').click();
  const fx = (await clip(page, 'face')).effects[0].id;
  await followed(page, 'face', fxPath(fx, 'x')).toBeGreaterThan(2);
  await expect(toast(page, 'Look the clip through before you export it.')).toBeVisible();
  const c = await clip(page, 'face');
  for (const t of SEEN) {
    const [x, y] = faceAt(t);
    const at = [animated(c, fxPath(fx, 'x'), t, 0), animated(c, fxPath(fx, 'y'), t, 0)];
    expect(Math.hypot(at[0] - x, at[1] - y), `frame ${t}`).toBeLessThan(0.02);
  }
  await expect(onLane(page, 'face').locator('[data-chip="check"]')).toBeVisible();
  await expect(onLane(page, 'face')).toHaveAttribute('aria-label', /its way is to be checked in 1 place/);

  const [doubt] = doubtsOf(c);
  await inPage(page, (t) => t.ui.getState().set({ dialog: 'export' }));
  const notice = page.getByRole('group', { name: 'Hidden areas' });
  await expect(notice).toContainText('Look here first.');
  await notice.getByRole('button').first().click();
  await expect.poll(async () => (await where(page)).frame).toBe(doubt.from);
  expect(problems(errors)).toEqual([]);
});

test('where it is lost it is said, and it is gone on with from there', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);
  await localProject(page);
  await covered(page, browser);
  // The post is there for twelve frames only, and nothing of it is seen before and after.
  const { effects } = await clip(page, 'face');
  const post = (HIDDEN[0] + HIDDEN[1]) / 2;
  await seek(page, post);
  const params = { ...effects[0].params, x: faceAt(post)[0], y: 0.5, w: 0.2, h: 0.5 };
  await commit(page, [{ op: 'updateClip', id: 'face', patch: { effects: [{ ...effects[0], params }] } }]);
  await button(page, 'Hidden areas', 'Follow what it covers').click();
  // Neither the end nor the beginning was followed, and it says so of both.
  const said = toast(page, /^It follows from 0:0\d(\.\d)? until 0:0\d(\.\d)?\./);
  await expect(said).toBeVisible({ timeout: 60_000 });
  await expect(said).toContainText(/Before 0:0\d(\.\d)? it stays in one place\./);
  const places = doubtsOf(await clip(page, 'face'));
  expect(places.map(({ kind }) => kind)).toEqual(['lost', 'lost']);
  expect(places[0].from).toBe(0);
  expect(places[1].to).toBe(LONG);
  // What is there to do is after that, and the way from one place to the next goes round.
  await said.getByRole('button', { name: 'Go there' }).click();
  expect((await where(page)).frame).toBe(places[1].from);
  await expect(check(page)).toContainText('Nothing was followed here: the area stays where it was.');
  await expect(check(page)).toContainText('2 of 2');
  await check(page).getByRole('button', { name: 'Next place' }).click();
  expect((await where(page)).frame).toBe(0);
  await check(page).getByRole('button', { name: 'Place before' }).click();
  expect((await where(page)).frame).toBe(places[1].from);
  await check(page).getByRole('button', { name: 'It is right here' }).click();
  // On to the one that is left.
  expect((await where(page)).frame).toBe(0);
  expect(doubtsOf(await clip(page, 'face'))).toHaveLength(1);
  expect(problems(errors)).toEqual([]);
});

test('it is off with the reason where there is nothing to follow in, and given up with Stop', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);
  await localProject(page);
  await start(page, browser);
  // Beside the video there is nothing under the title.
  await commit(page, [{ op: 'updateClip', id: 'name', patch: { duration: LONG * 2 } }]);
  await seek(page, LONG + 20);
  await select(page, ['name']);
  await unfold(page, 'Transform');
  const ask = button(page, 'Transform', 'Follow something…');
  await expect(ask).toHaveAttribute('aria-disabled', 'true');
  await expect(ask).toHaveAccessibleDescription(/no video under the playhead/);
  // Being scrolled takes a tip away, so the pointer comes once the button lies still.
  await ask.scrollIntoViewIfNeeded();
  await expect(async () => {
    await page.mouse.move(700, 300);
    await ask.hover();
    await expect(page.locator('.tooltip')).toContainText('no video under the playhead', { timeout: 2000 });
  }).toPass();
  await seek(page, 5);
  await expect(ask).not.toHaveAttribute('aria-disabled', 'true');
  await ask.click();
  await roundFace(page, 5);
  const before = await steps(page);
  await page.keyboard.press('Enter');
  await section(page, 'Transform').getByRole('button', { name: 'Stop' }).click();
  await expect(toast(page, 'Stopped. Nothing was changed.')).toBeVisible();
  await expect(ask).toBeVisible();
  expect(await steps(page)).toBe(before);
  expect((await clip(page, 'name')).keyframes).toEqual({});

  // The box goes when the title is no longer the one that is selected.
  await ask.click();
  await expect(box(page)).toBeVisible();
  await select(page, ['face']);
  await expect(box(page)).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  expect(problems(errors)).toEqual([]);
});

test('leaving the project gives it up', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);
  await localProject(page);
  await covered(page, browser);
  const state = await inPage(page, (t) => {
    const { session } = t;
    (window as any).left = session;
    return Object.keys(session.store.get().clips.face.keyframes);
  });
  expect(state).toEqual([]);
  await button(page, 'Hidden areas', 'Follow what it covers').click();
  await expect(section(page, 'Hidden areas').getByRole('progressbar')).toBeVisible();
  await page.evaluate(() => void (location.hash = '#/'));
  await expect(page.locator('.tl')).toHaveCount(0);
  await page.waitForTimeout(3_000);
  const after = await page.evaluate(() => {
    const { closing, store } = (window as any).left;
    return [closing.signal.aborted, Object.keys(store.get().clips.face.keyframes)];
  });
  expect(after).toEqual([true, []]);
  await expect(page.locator('.toast', { hasText: /follow|Stopped/i })).toHaveCount(0);
  expect(problems(errors)).toEqual([]);
});

test('somebody cuts the clip while the face is followed, and who may only watch cannot ask for it', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  await noReloads(page.context());
  await newProject(page);
  await covered(page, browser);
  const fx = (await clip(page, 'face')).effects[0].id;

  const watching = await another(page, browser, 'viewer');
  await select(watching.page, ['face']);
  await unfold(watching.page, 'Hidden areas');
  await expect(section(watching.page, 'Hidden areas').locator('.section__body')).toHaveAttribute('inert', '');
  expect(watching.errors).toEqual([]);
  await watching.context.close();

  const other = await another(page, browser);
  await button(page, 'Hidden areas', 'Follow what it covers').click();
  await expect(section(page, 'Hidden areas').getByRole('progressbar')).toBeVisible();
  await seek(other.page, 80);
  await select(other.page, ['face']);
  await inPage(other.page, (t) => t.cmd.split());
  await followed(page, 'face', fxPath(fx, 'x')).toBeGreaterThan(1);
  const pieces = Object.values((await open(page)).clips).filter((c) => c.type === 'video');
  expect(pieces).toHaveLength(2);
  // What is hidden in both has to follow in both.
  for (const c of pieces) {
    const t = c.start ? 20 : 30;
    const [x] = faceAt(c.start + t);
    expect(Math.abs(animated(c, fxPath(fx, 'x'), t, 0) - x)).toBeLessThan(0.02);
  }
  expect(other.errors).toEqual([]);
  await other.context.close();
});

test('on a phone an area follows, and for a title it says that it needs more room', async ({ browser }) => {
  test.setTimeout(120_000);
  const { page, context, errors } = await onPhone(browser);
  await covered(page, browser);
  const ask = button(page, 'Hidden areas', 'Follow what it covers');
  await ask.scrollIntoViewIfNeeded();
  expect((await ask.boundingBox())!.height).toBeGreaterThanOrEqual(36);
  await ask.tap();
  const fx = (await clip(page, 'face')).effects[0].id;
  await followed(page, 'face', fxPath(fx, 'x')).toBeGreaterThan(2);
  await check(page).scrollIntoViewIfNeeded();
  await check(page).getByRole('button', { name: 'Go there' }).tap();
  await check(page).getByRole('button', { name: 'It is right here' }).tap();
  await expect(check(page)).toHaveCount(0);
  await select(page, ['name']);
  await inPage(page, (t) => t.cmd.showRow('follow'));
  await expect(page.getByRole('button', { name: 'Follow something…' })).toHaveCount(0);
  expect(problems(errors)).toEqual([]);
  await context.close();
});
