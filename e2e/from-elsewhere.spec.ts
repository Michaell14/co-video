import { expect, test, type Page } from '@playwright/test';
import { importFixtures, newProject, trackErrors } from './helpers';
import { shot } from './people';

/**
 * What somebody does first who has edited with CapCut, Premiere or Resolve for years, is in a hurry and reads
 * no guide: the keys and the presses known from there, with real keys and a real mouse.
 */

const inPage = <T>(page: Page, fn: (t: any) => T): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.tandem)`) as Promise<T>;

/** Every clip as `type@start+duration`, from left to right. */
const film = (page: Page): Promise<string[]> =>
  inPage(page, (t) =>
    (Object.values(t.session.store.get().clips) as any[])
      .map((c) => `${c.type}@${c.start}+${c.duration}`)
      .sort(),
  );
const selected = (page: Page): Promise<string[]> =>
  inPage(page, (t) => t.ui.getState().selection.map((id: string) => t.session.store.get().clips[id].type));
const frame = (page: Page): Promise<number> => inPage(page, (t) => t.session.player.getFrame());

/** A shot of four seconds with its sound beneath it, the two linked as any import is. */
async function oneShot(page: Page): Promise<void> {
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4']);
  await inPage(page, (t) => t.cmd.addAsset(Object.values(t.session.store.get().assets)[0]));
  await expect.poll(() => film(page)).toEqual(['audio@0+120', 'video@0+120']);
  await expect(page.locator('.clip')).toHaveCount(2);
  await inPage(page, (t) => {
    t.ui.getState().select([]);
    t.cmd.seek(60);
  });
}

const picture = (page: Page) => page.locator('.clip[data-type=video]').first();
const sound = (page: Page) => page.locator('.clip[data-type=audio]').first();

test('a click with Alt takes one of two linked clips, and a drag with Alt leaves a copy', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await oneShot(page);
  await picture(page).click({ position: { x: 30, y: 30 } });
  expect((await selected(page)).sort()).toEqual(['audio', 'video']);
  await sound(page).click({ position: { x: 30, y: 30 }, modifiers: ['Alt'] });
  expect(await selected(page)).toEqual(['audio']);
  await shot(page, 'alt-click');

  // What is done to it now is done to it alone, and the two are still linked.
  await page.keyboard.press('Control+b');
  await expect.poll(() => film(page)).toEqual(['audio@0+60', 'audio@60+60', 'video@0+120']);
  await page.keyboard.press('Control+z');
  await expect.poll(() => film(page)).toEqual(['audio@0+120', 'video@0+120']);
  await picture(page).click({ position: { x: 30, y: 30 } });
  expect((await selected(page)).sort()).toEqual(['audio', 'video']);

  const box = (await picture(page).boundingBox())!;
  await page.keyboard.down('Alt');
  await page.mouse.move(box.x + 40, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 30);
  await page.mouse.move(box.x + 40 + box.width * 2, box.y + 30, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await expect.poll(async () => (await film(page)).filter((c) => c.startsWith('video'))).toHaveLength(2);
  expect(errors).toEqual([]);
});

test('M sets a marker, M again opens it, and the first letter typed is its name', async ({ page }) => {
  const errors = trackErrors(page);
  await oneShot(page);
  await page.keyboard.press('m');
  const names = () =>
    inPage(page, (t) => (Object.values(t.session.store.get().markers) as any[]).map((m) => m.name));
  await expect.poll(names).toHaveLength(1);
  const before = (await names())[0];
  await page.keyboard.press('m');
  const name = page.getByRole('textbox', { name: 'Marker name' });
  await expect(name).toBeFocused();
  await shot(page, 'marker-open');
  await page.keyboard.type('Questions');
  await page.keyboard.press('Enter');
  await expect(name).toHaveCount(0);
  expect(await names()).toEqual(['Questions']);
  // The name is a step of its own, and the marker another.
  await page.keyboard.press('Control+z');
  await expect.poll(names).toEqual([before]);
  await page.keyboard.press('Control+z');
  await expect.poll(names).toEqual([]);
  expect(errors).toEqual([]);
});

test('keys known from other editors do here what they do there', async ({ page }) => {
  const errors = trackErrors(page);
  await oneShot(page);
  await inPage(page, () => ((window as any).here = true));
  // Premiere moves a clip by a frame with Alt and the arrows, where a browser goes back a page.
  await picture(page).click({ position: { x: 30, y: 30 } });
  await page.keyboard.press('Alt+ArrowRight');
  await page.keyboard.press('Alt+Shift+ArrowRight');
  const start = (await film(page))[0];
  expect(start).not.toBe('audio@0+120');
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect.poll(() => film(page)).toEqual(['audio@0+120', 'video@0+120']);

  // Ctrl+R is the speed, and not the page anew.
  await page.keyboard.press('Control+r');
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest('.insp, .inspector') !== null))
    .toBe(true);
  await shot(page, 'speed-by-key');
  await page.keyboard.press('Escape');

  // A timecode without colons is read from the right, two digits at a time.
  await page.getByLabel('Current timecode').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('215');
  await page.keyboard.press('Enter');
  await expect.poll(() => frame(page)).toBe(75);

  // The whole film in sight, and the export.
  const wide = () => inPage(page, (t) => t.ui.getState().pxPerFrame ?? t.ui.getState().zoom);
  await page.locator('.tl').click({ position: { x: 400, y: 20 } });
  await inPage(page, (t) => t.cmd.zoomIn?.());
  const near = await wide();
  await page.keyboard.press('\\');
  if (near !== undefined) await expect.poll(wide).not.toBe(near);
  await page.keyboard.press('Control+m');
  await expect(page.getByRole('dialog')).toContainText('Export');
  expect(await page.evaluate(() => (window as any).here)).toBe(true);
  expect(errors).toEqual([]);
});

test('cutting on along a take leaves the other tracks whole', async ({ page }) => {
  await oneShot(page);
  // Music that is not linked with it, over the same time.
  await importFixtures(page, ['tone.ogg'], 2);
  await inPage(page, (t) => {
    const music = (Object.values(t.session.store.get().assets) as any[]).find((a) => a.kind === 'audio');
    t.cmd.addAsset(music, { track: null, frame: 0 });
  });
  await expect(page.locator('.clip')).toHaveCount(3);
  await inPage(page, (t) => t.cmd.seek(20));
  await picture(page).click({ position: { x: 30, y: 30 } });
  await page.keyboard.press('Control+b');
  await inPage(page, (t) => t.cmd.seek(40));
  await page.keyboard.press('Control+b');
  await expect.poll(async () => (await film(page)).filter((c) => c.startsWith('video'))).toHaveLength(3);
  // Three pieces of its own sound, and the music in one.
  expect((await film(page)).filter((c) => c.startsWith('audio'))).toHaveLength(4);
});

test('a clip made faster offers to close the gap, and notices do not pile up', async ({ page }) => {
  await oneShot(page);
  await inPage(page, (t) => {
    t.cmd.addAsset(Object.values(t.session.store.get().assets)[0], { frame: 120 });
    t.cmd.seek(60);
  });
  await expect(page.locator('.clip')).toHaveCount(4);
  await picture(page).click({ position: { x: 30, y: 30 } });
  await page.keyboard.press('Control+r');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('200');
  await page.keyboard.press('Enter');
  const close = page.locator('.toast', { hasText: 'gap' }).getByRole('button', { name: /Close/ });
  await expect(close).toBeVisible();
  await shot(page, 'speed-gap');
  // Whoever goes on is not left with everything that was said on the way.
  for (const key of ['n', 'n', 'n', 'n']) await page.keyboard.press(key);
  expect(await page.locator('.toast:not([data-leaving])').count()).toBeLessThanOrEqual(2);
  await expect(close).toBeVisible();
  await close.click();
  await expect.poll(() => film(page)).toEqual(['audio@0+60', 'audio@60+120', 'video@0+60', 'video@60+120']);
});
