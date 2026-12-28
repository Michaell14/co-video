/** The beats of a song: found, seen, snapped to and cut to, by hand, by keyboard, on the phone and with others. */
import { expect, test, type Page } from '@playwright/test';
import { clipBeats, clipEnd } from '../packages/core/src/index';
import { song } from '../packages/engine/test/songs';
import { inPage, localProject, open, problems } from './compound-stage';
import { dockTab, importFixtures, menuEntry, noReloads, submenu, trackErrors } from './helpers';
import { joins, owner } from './people';
import { importSounds, layOut, wav } from './sound-stage';

const RATE = 44100;
/** A drummer and a bass at 120 beats a minute: a beat every fifteen frames, and four of them a bar. */
const SONG = wav(song({ seconds: 28, bpm: 120, drums: true, loose: 0, rate: RATE }).sound, RATE);
const MARKED = /^Marked \d+ beats: 120 beats a minute\./;

/** Three shots of 100, 80 and 90 frames, and under them the song. */
async function lay(page: Page): Promise<void> {
  await importFixtures(page, ['testsrc-long.mp4']);
  const film: string = await inPage(
    page,
    (t) => (Object.values(t.session.store.get().assets) as any[]).find((a) => a.kind === 'video').id,
  );
  const { 'Song.wav': assetId } = await importSounds(page, { 'Song.wav': SONG });
  let start = 0;
  const shots = [100, 80, 90].map((duration, i) => {
    start += duration;
    return { id: `v${i + 1}`, assetId: film, name: `Shot ${i + 1}`, start: start - duration, duration };
  });
  await layOut(
    page,
    [
      {
        id: 'a1',
        track: { name: 'Music' },
        clips: [{ id: 'm', assetId, name: 'Song.wav', start: 0, duration: 750 }],
      },
    ],
    shots,
  );
  // Three pixels a frame: a beat every 45.
  await inPage(page, (t) => t.ui.getState().set({ ppf: 3, scrollX: 0 }));
}
const lying = (page: Page, id: string) => page.locator(`[data-clip="${id}"]`);
const toast = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });
/** On which frames the beats lie, and those a bar begins with. */
async function beats(page: Page): Promise<{ all: number[]; ones: number[] }> {
  const p = await open(page);
  const at = clipBeats(p, p.clips.m);
  return {
    all: at.map(({ frame }) => frame),
    ones: at.filter(({ one }) => one).map(({ frame }) => frame),
  };
}
const cuts = async (page: Page): Promise<number[]> => {
  const p = await open(page);
  return ['v1', 'v2', 'v3'].map((id) => clipEnd(p.clips[id]));
};
const steps = (page: Page): Promise<number> =>
  inPage(page, (t) => t.session.store.undoManager.undoStack.length);
const choose = (page: Page, ids: string[]): Promise<void> =>
  inPage(page, (t, ids) => t.ui.getState().select(ids), ids);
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
/** How bright the lane of the song is at a frame, between its name and the line of its volume. */
const brightAt = (page: Page, frame: number): Promise<number> =>
  lying(page, 'm').evaluate((clip, frame) => {
    const box = clip.getBoundingClientRect();
    const canvas = [...document.querySelectorAll('canvas')].find((c) => {
      const r = c.getBoundingClientRect();
      return r.top <= box.top + 21 && r.bottom >= box.top + 21 && r.left <= box.left + 5 && r.width > 200;
    })!;
    const r = canvas.getBoundingClientRect();
    const scale = canvas.width / r.width;
    const x = Math.round(box.left - r.left + frame * 3);
    const [red] = canvas.getContext('2d')!.getImageData(x * scale, (box.top - r.top + 21) * scale, 1, 1).data;
    return red;
  }, frame);

test('the beats are found from the inspector, are seen on the song, and are put right in its menu', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  await lying(page, 'm').click({ position: { x: 40, y: 40 } });
  await hold(page);
  await page.locator('.insp').getByRole('button', { name: 'Mark the beats' }).click();
  await expect(
    page.locator('.tl__toolbar').getByRole('progressbar', { name: 'Finding the beats…' }),
  ).toBeVisible();
  await expect(
    page.locator('.insp').getByRole('button', { name: 'Mark the beats' }),
  ).toHaveAccessibleDescription('“Finding the beats” has to end first.');
  await page.evaluate(() => (window as any).hear());
  await expect(toast(page, MARKED)).toBeVisible();
  await expect(page.locator('.insp')).toContainText('120 beats a minute');

  const { all, ones } = await beats(page);
  expect(all.length).toBeGreaterThan(45);
  const plain = all.find((frame) => !ones.includes(frame) && frame > 0)!;
  const [, one] = ones;
  // A line on the beat, a stronger one where a bar begins, and nothing in between.
  await expect.poll(() => brightAt(page, plain)).toBeGreaterThan((await brightAt(page, plain + 5)) + 30);
  expect(await brightAt(page, one)).toBeGreaterThan((await brightAt(page, plain)) + 30);

  const right = async (name: string, says: string) => {
    await lying(page, 'm').click({ button: 'right', position: { x: 40, y: 40 } });
    await (await submenu(page, 'Beats')).getByRole('menuitem', { name }).click();
    await expect(toast(page, says)).toBeVisible();
  };
  await right('Half as many', 'Half as many beats: 60 beats a minute.');
  expect((await beats(page)).all.length).toBeLessThan(all.length / 2 + 2);
  await right('Twice as many', 'Twice as many beats: 120 beats a minute.');
  // Where the bar begins is told with the playhead, on the beat that is nearest to it.
  await inPage(page, (t, frame) => t.session.player.seek(frame), all[5] + 2);
  await right('A bar begins at the playhead', 'A bar begins here now.');
  expect((await beats(page)).ones).toContain(all[5]);
  await right('Remove the beats', 'Removed the beat marks.');
  await expect(page.locator('.insp').getByRole('button', { name: 'Mark the beats' })).toBeVisible();
  await toast(page, 'Removed the beat marks.').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await beats(page)).ones).toContain(all[5]);
  // Beside the song nothing is said about where it is.
  await inPage(page, (t) => t.session.player.seek(760));
  await lying(page, 'm').click({ button: 'right', position: { x: 40, y: 40 } });
  await expect(
    (await submenu(page, 'Beats')).getByRole('menuitem', { name: 'A bar begins at the playhead' }),
  ).toHaveAccessibleDescription('Put the playhead on this clip first.');
  expect(problems(errors)).toEqual([]);
});

test('what is moved, trimmed and cut snaps to a beat, and to a cut before that', async ({ page }) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  await inPage(page, (t) => t.session.player.seek(600));
  // Two pixels a frame, so that nothing of it lies under what is told of the beats.
  await inPage(page, (t) => t.ui.getState().set({ ppf: 2, scrollX: 0 }));
  await inPage(page, (t) => t.cmd.markBeats('m'));
  await expect(toast(page, MARKED)).toBeVisible();
  const { all } = await beats(page);
  const box = async (id: string) => (await lying(page, id).boundingBox())!;
  /** Take what is at `from` along by `by` frames. */
  const drag = async (x: number, y: number, by: number, keys: string[] = []) => {
    for (const key of keys) await page.keyboard.down(key);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by, y, { steps: 4 });
    await page.mouse.move(x + by * 2, y, { steps: 4 });
    await page.mouse.up();
    for (const key of keys) await page.keyboard.up(key);
  };
  const near = (frame: number): number =>
    all.reduce((best, at) => (Math.abs(at - frame) < Math.abs(best - frame) ? at : best));

  // The last shot goes to two frames beside a beat, and lands on it.
  const target = near(300);
  let at = await box('v3');
  await drag(at.x + 100, at.y + 30, target + 2 - 180);
  expect((await open(page)).clips.v3.start).toBe(target);
  // With Shift it is let go exactly where it is held.
  at = await box('v3');
  await drag(at.x + 100, at.y + 30, 5, ['Shift']);
  expect((await open(page)).clips.v3.start).toBe(target + 5);

  // An end that is trimmed.
  const end = near(150);
  at = await box('v2');
  await drag(at.x + at.width - 3, at.y + 30, end - 2 - 180);
  expect(clipEnd((await open(page)).clips.v2)).toBe(end);
  // The cut before it is nearer than any beat is worth: two shots that are to touch do.
  at = await box('v3');
  await drag(at.x + 100, at.y + 30, end + 2 - (target + 5));
  expect((await open(page)).clips.v3.start).toBe(end);

  // The blade.
  const split = near(60);
  await page.keyboard.press('b');
  at = await box('v1');
  await page.mouse.click(at.x + (split - 2) * 2, at.y + 30);
  expect(clipEnd((await open(page)).clips.v1)).toBe(split);
  // Without snapping it cuts where it is.
  await page.keyboard.press('n');
  await page.mouse.click(at.x + 25 * 2, at.y + 30);
  expect(clipEnd((await open(page)).clips.v1)).toBe(25);
  expect(problems(errors)).toEqual([]);
});

test('pictures are cut to the beat from their menu, which finds it first, as one step', async ({ page }) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  await choose(page, ['v1', 'v2', 'v3']);
  const menu = async () => {
    await lying(page, 'v1').click({ button: 'right', position: { x: 40, y: 30 } });
    return submenu(page, 'Cut to the beat');
  };
  const before = await steps(page);
  await hold(page);
  let lengths = await menu();
  await expect(lengths).toContainText('Finds the beats of the music first');
  await lengths.getByRole('menuitem', { name: 'Every 4 beats' }).click();
  await page.locator('.tl__toolbar').getByRole('button', { name: 'Stop' }).click();
  await page.evaluate(() => (window as any).hear());
  await expect(page.locator('.working')).toHaveCount(0);
  expect([await cuts(page), await steps(page)]).toEqual([[100, 180, 270], before]);

  await (await menu()).getByRole('menuitem', { name: 'Every 4 beats' }).click();
  const done = toast(page, /^Marked \d+ beats: 120 beats a minute\. Cut 3 clips to the beat\./);
  await expect(done).toBeVisible();
  const { all } = await beats(page);
  const ends = await cuts(page);
  for (const end of ends) expect(all).toContain(end);
  // Two seconds each.
  expect([ends[1] - ends[0], ends[2] - ends[1]]).toEqual([60, 60]);
  expect(await steps(page)).toBe(before + 1);

  // Now it says how long that is.
  lengths = await menu();
  await expect(lengths.getByRole('menuitem')).toHaveText([
    'Every beat (0.5 s)',
    'Every 2 beats (1.0 s)',
    'Every 4 beats (2.0 s)',
    'Every 8 beats (4.0 s)',
    'Nearest beat',
  ]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await done.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => cuts(page)).toEqual([100, 180, 270]);
  expect((await beats(page)).all).toEqual([]);

  // Without music under them there is nothing to offer.
  await inPage(page, (t) =>
    t.session.store.commit([{ op: 'updateTrack', id: 'a1', patch: { speech: true } }]),
  );
  await lying(page, 'v1').click({ button: 'right', position: { x: 40, y: 30 } });
  await expect(menuEntry(page, 'Make compound clip')).toBeVisible();
  await expect(menuEntry(page, 'Cut to the beat')).toHaveCount(0);
  expect(problems(errors)).toEqual([]);
});

test('is found and done with the keyboard alone, and says what it wants', async ({ page }) => {
  const errors = trackErrors(page);
  await localProject(page);
  await lay(page);
  const find = async (words: string, name: string) => {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(words);
    await expect(page.locator('.palette [aria-selected="true"]')).toContainText(name);
    await page.keyboard.press('Enter');
  };
  // Nothing is selected: the music of the film is meant.
  await find('bpm', 'Mark the beats');
  await expect(toast(page, MARKED)).toBeVisible();
  await find('cut to music', 'Time the cuts to the beat: every 4 beats');
  await expect(toast(page, 'Select the clips that are to be cut to the beat')).toBeVisible();
  await page.keyboard.press('Control+a');
  await find('snap to beat', 'Time the cuts to the beat: nearest beat');
  await expect(toast(page, /^Cut \d clips? to the beat/)).toBeVisible();
  const { all } = await beats(page);
  for (const end of await cuts(page)) expect(all).toContain(end);
  await page.keyboard.press('Control+z');
  await expect.poll(() => cuts(page)).toEqual([100, 180, 270]);
  expect(problems(errors)).toEqual([]);
});

test('everybody sees the beats, and only who may edit changes them', async ({ browser }) => {
  test.setTimeout(90_000);
  const ada = await owner(browser);
  await lay(ada.page);
  const bo = await joins(browser, ada.page, 'Bo');
  await expect.poll(async () => (await open(bo.page)).clips.m?.duration).toBe(750);
  await choose(bo.page, ['m']);
  await expect(bo.page.locator('.insp').getByRole('button', { name: 'Mark the beats' })).toBeVisible();
  await inPage(ada.page, (t) => t.cmd.markBeats('m'));
  await expect(toast(ada.page, MARKED)).toBeVisible();
  await expect(bo.page.locator('.insp')).toContainText('120 beats a minute');
  await expect.poll(async () => (await beats(bo.page)).all.length).toBeGreaterThan(45);
  // Bo cuts to what Ada had found, and Ada takes back the beats alone.
  await inPage(bo.page, (t) => t.cmd.cutToBeat(4, ['v1', 'v2', 'v3']));
  await expect(toast(bo.page, 'Cut 3 clips to the beat.')).toBeVisible();
  const cut = await cuts(bo.page);
  await expect.poll(() => cuts(ada.page)).toEqual(cut);
  await toast(ada.page, MARKED).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await beats(bo.page)).all.length).toBe(0);
  expect(await cuts(bo.page)).toEqual(cut);
  for (const one of [ada, bo]) {
    expect(one.errors).toEqual([]);
    await one.leave();
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
  test('the beats are found and cut to with a finger', async ({ page }) => {
    await noReloads(page);
    await page.route('**/api/health', (route) => route.abort());
    await page.goto('/');
    await page.getByRole('button', { name: 'Look around anyway' }).tap();
    await page.locator('.starter').first().tap();
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    await lay(page);
    await lying(page, 'm').tap({ position: { x: 40, y: 30 } });
    await dockTab(page, 'Inspector').tap();
    const mark = page.locator('.insp').getByRole('button', { name: 'Mark the beats' });
    await mark.scrollIntoViewIfNeeded();
    await mark.tap();
    await expect(toast(page, MARKED)).toBeVisible();
    await expect(page.locator('.insp')).toContainText('120 beats a minute');
    await page.locator('.insp').getByRole('button', { name: 'Change the beats' }).tap();
    await page.getByRole('menuitem', { name: 'Half as many' }).tap();
    await expect(page.locator('.insp')).toContainText('60 beats a minute');
  });
});
