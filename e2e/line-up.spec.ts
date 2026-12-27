/** Clips lined up by their sound: from the menu, with the keyboard alone, given up, and with others in the project. */
import { expect, test, type Page } from '@playwright/test';
import { RATE, recorded } from '../packages/engine/test/devices';
import { add, talk } from '../packages/engine/test/recording';
import { inPage, localProject, problems } from './compound-stage';
import { importFixtures, submenu, trackErrors } from './helpers';
import { joins, owner } from './people';
import { importSounds, layOut, wav } from './sound-stage';

/** Two people who talk, as a camera had it that began at second 9, and a recorder that ran from the start. */
const EVENT = add(talk(40, 5, RATE).sound, talk(40, 6, RATE, 200, 2).sound);
const CAMERA = wav(recorded(EVENT, { from: 9, seconds: 24, noise: 0.01 }), RATE);
const RECORDER = wav(recorded(EVENT, { from: 0, seconds: 40, seed: 2 }), RATE);

/** A shot of a camera at second 20, with its sound beside it, and the recorder at 0. */
async function lay(page: Page): Promise<void> {
  await importFixtures(page, ['testsrc-long.mp4']);
  const film: string = await inPage(
    page,
    (t) => (Object.values(t.session.store.get().assets) as any[]).find((a) => a.kind === 'video').id,
  );
  const files = await importSounds(page, { 'Camera.wav': CAMERA, 'Recorder.wav': RECORDER });
  const clip = (id: string, name: string, start: number, duration: number, more = {}) => ({
    id,
    assetId: files[name],
    name,
    start,
    duration,
    ...more,
  });
  await layOut(
    page,
    [
      { id: 'a1', clips: [clip('cam', 'Camera.wav', 600, 720, { linkId: 'shot' })] },
      { id: 'a2', clips: [clip('rec', 'Recorder.wav', 0, 1200)] },
    ],
    [{ id: 'shot', assetId: film, name: 'Shot', start: 600, duration: 720, linkId: 'shot' }],
  );
  await inPage(page, (t) => t.cmd.zoomFit());
}

/**
 * The frames at which the files of the three would begin. A clip begins on a whole frame, and the part
 * of a frame that is left lies in where it begins in its file, so that sounds fit to the millisecond.
 */
const starts = (page: Page): Promise<number[]> =>
  inPage(page, (t) =>
    ['shot', 'cam', 'rec'].map((id) => {
      const c = t.session.store.get().clips[id];
      return c ? Math.round((c.start - c.sourceIn * 30) * 10) / 10 : -1;
    }),
  );
const lying = (page: Page, id: string) => page.locator(`[data-clip="${id}"]`);
const toast = (page: Page, text: string) => page.locator('.toast', { hasText: text });
const DONE = 'Lined up “Recorder.wav” with “Camera.wav”.';
/** The recorder began nine seconds before the camera. */
const RIGHT = [600, 600, 330];
const WRONG = [600, 600, 0];

/** Have nothing be heard until `(window).hear()` is called, or it is given up. */
const hold = (page: Page): Promise<void> =>
  inPage(page, (t) => {
    const { library } = t.session.thumbs;
    const open = library.open.bind(library);
    const w = window as any;
    const until = new Promise<void>((go) => (w.hear = go));
    library.open = async (...args: unknown[]) => {
      await until;
      return open(...args);
    };
  });

test('two recordings are lined up from the menu, and what is linked to one goes with it', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  await lying(page, 'rec').click({ position: { x: 60, y: 34 } });
  // One recording alone is lined up with nothing.
  await lying(page, 'rec').click({ button: 'right', position: { x: 60, y: 34 } });
  let menu = await submenu(page, 'Sound');
  await expect(menu.getByRole('menuitem', { name: 'Remove pauses…' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Line up by sound' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  await lying(page, 'cam').click({ position: { x: 60, y: 34 }, modifiers: ['Shift'] });
  await hold(page);
  await lying(page, 'cam').click({ button: 'right', position: { x: 60, y: 34 } });
  menu = await submenu(page, 'Sound');
  await menu.getByRole('menuitem', { name: 'Line up by sound' }).click();
  // It is told in the bar over the timeline, and the next one has to wait.
  const working = page.locator('.tl__toolbar').getByRole('progressbar', { name: 'Listening…' });
  await expect(working).toBeVisible();
  await lying(page, 'cam').click({ button: 'right', position: { x: 60, y: 34 } });
  menu = await submenu(page, 'Sound');
  await expect(menu.getByRole('menuitem', { name: 'Line up by sound' })).toHaveAccessibleDescription(
    '“Listening” has to end first.',
  );
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.evaluate(() => (window as any).hear());
  await expect(toast(page, DONE)).toBeVisible();
  await expect(working).toHaveCount(0);
  expect(await starts(page)).toEqual(RIGHT);
  // From now on they are one: what is done to one is done to all three.
  expect(
    await inPage(
      page,
      (t) => new Set(['shot', 'cam', 'rec'].map((id) => t.session.store.get().clips[id].linkId)).size,
    ),
  ).toBe(1);
  await toast(page, DONE).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => starts(page)).toEqual(WRONG);
  expect(problems(errors)).toEqual([]);
});

test('is found and done with the keyboard alone, given up, and says what it wants', async ({ page }) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  const find = async (words: string) => {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(words);
    await expect(page.locator('.palette [aria-selected="true"]')).toContainText('Line up by sound');
    await page.keyboard.press('Enter');
  };
  // Nothing is selected yet.
  await find('sync audio');
  await expect(toast(page, 'Select clips of two or more recordings of the same thing')).toBeVisible();
  await page.keyboard.press('Control+a');
  await hold(page);
  await find('multicam');
  const stop = page.locator('.tl__toolbar').getByRole('button', { name: 'Stop' });
  await stop.focus();
  await page.keyboard.press('Enter');
  // It ends with the file that is being opened.
  await expect(page.locator('.working')).toContainText('Stopping…');
  await page.evaluate(() => (window as any).hear());
  await expect(page.locator('.working')).toHaveCount(0);
  expect(await starts(page)).toEqual(WRONG);
  await expect(toast(page, 'Lined up')).toHaveCount(0);

  await find('external microphone');
  await expect(toast(page, DONE)).toBeVisible();
  expect(await starts(page)).toEqual(RIGHT);
  await page.keyboard.press('Control+z');
  await expect.poll(() => starts(page)).toEqual(WRONG);
  // What was told of it is not so any more.
  await expect(toast(page, DONE)).toHaveCount(0);

  // The project is left while it goes on: nothing goes wrong, and nothing is said of it elsewhere.
  await hold(page);
  await find('clap');
  await expect(stop).toBeVisible();
  await page.getByRole('button', { name: 'All projects' }).click();
  await expect(page.locator('.starter').first()).toBeVisible();
  await page.evaluate(() => (window as any).hear());
  await expect(page.locator('.working')).toHaveCount(0);
  await expect(page.locator('.toast')).toHaveCount(0);
  expect(problems(errors)).toEqual([]);
});

test('devices that do not run equally fast are matched, and a file that fits nowhere stays', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await localProject(page);
  const long = add(talk(100, 5, RATE).sound, talk(100, 6, RATE, 200, 2).sound);
  const files = await importSounds(page, {
    'Camera.wav': wav(recorded(long, { from: 0, seconds: 100, noise: 0.01 }), RATE),
    'Recorder.wav': wav(recorded(long, { from: 2, seconds: 95, ppm: 900 }), RATE),
    'Elsewhere.wav': wav(talk(50, 77, RATE).sound, RATE),
  });
  const clip = (id: string, name: string, start: number, duration: number) => ({
    id,
    clips: [{ id, assetId: files[name], name, start, duration }],
  });
  await layOut(page, [
    clip('cam', 'Camera.wav', 600, 3000),
    clip('rec', 'Recorder.wav', 0, 2850),
    clip('else', 'Elsewhere.wav', 0, 1500),
  ]);
  await inPage(page, (t) => t.cmd.zoomFit());
  const film = () =>
    inPage(page, (t) => ['cam', 'rec', 'else'].map((id) => t.session.store.get().clips[id].start));

  await inPage(page, (t) => t.cmd.lineUp(['cam', 'else']));
  const apart = toast(page, '“Camera.wav” and “Elsewhere.wav” have not heard the same thing, so nothing has');
  await expect(apart).toBeVisible();
  await expect(apart.getByRole('button')).toHaveCount(0);
  expect(await film()).toEqual([600, 0, 0]);

  await inPage(page, (t) => t.cmd.lineUp(['cam', 'rec', 'else']));
  const off = toast(page, 'off at its ends, because the devices do not run equally fast.');
  await expect(off).toContainText('What is heard in “Elsewhere.wav” is not heard in the others.');
  // The last word on it takes the place of the one before it.
  await expect(apart).toHaveCount(0);
  await off.getByRole('button', { name: 'Match their speed' }).click();
  await expect(off).toHaveCount(0);
  await expect(toast(page, DONE).getByRole('button', { name: 'Undo' })).toBeVisible();
  await expect(lying(page, 'rec')).toContainText('100.09%');
  expect((await film())[2]).toBe(0);
  expect(problems(errors)).toEqual([]);
});

test('goes by what the others have done meanwhile, and is seen by them', async ({ browser }) => {
  test.setTimeout(90_000);
  const ada = await owner(browser);
  await lay(ada.page);
  const bo = await joins(browser, ada.page, 'Bo');
  await expect.poll(() => starts(bo.page)).toEqual(WRONG);
  await hold(ada.page);
  await inPage(ada.page, (t) => void t.cmd.lineUp(['cam', 'rec']));
  await expect(ada.page.locator('.tl__toolbar').getByRole('progressbar')).toBeVisible();
  // Bo moves the shot while it is listened to. It is lined up where it lies now.
  await inPage(bo.page, (t) =>
    t.session.store.commit(['shot', 'cam'].map((id) => ({ op: 'updateClip', id, patch: { start: 750 } }))),
  );
  await expect.poll(() => starts(ada.page)).toEqual([750, 750, 0]);
  await ada.page.evaluate(() => (window as any).hear());
  await expect(toast(ada.page, DONE)).toBeVisible();
  await expect.poll(() => starts(bo.page)).toEqual([750, 750, 480]);
  // Undo takes back what Ada did, and leaves what Bo did.
  await toast(ada.page, DONE).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => starts(bo.page)).toEqual([750, 750, 0]);
  for (const one of [ada, bo]) {
    expect(one.errors).toEqual([]);
    await one.leave();
  }
});
