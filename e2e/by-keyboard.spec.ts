import { expect, test, type Locator, type Page } from '@playwright/test';
import { importFixtures, newProject, noReloads, source, trackErrors } from './helpers';

/**
 * An edit from the first file to the last trim without the mouse: a file is opened in the source
 * monitor, marked, inserted and put over a part of the film, a shot is graded, slipped and slid, and
 * then all of it is taken back, one act at a time.
 */

/** `start+duration@frame of the file` for every clip with a picture, in order. */
const film = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (Object.values((window as any).tandem.session.store.get().clips) as any[])
      .filter((c) => c.type === 'video')
      .sort((a, b) => a.start - b.start)
      .map((c) => `${c.start}+${c.duration}@${Math.round(c.sourceIn * 30)}`),
  );
/** The same of the sound that belongs to it. */
const sound = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (Object.values((window as any).tandem.session.store.get().clips) as any[])
      .filter((c) => c.type === 'audio')
      .sort((a, b) => a.start - b.start)
      .map((c) => `${c.start}+${c.duration}@${Math.round(c.sourceIn * 30)}`),
  );
const playhead = (page: Page): Promise<number> =>
  page.evaluate(() => Math.round((window as any).tandem.session.player.getFrame()));
/** The line that a screen reader reads out. */
const said = (page: Page) => page.locator('.sr-only[role="status"]').first();

/** Press Tab until `target` has the keyboard, as somebody does who cannot point at it. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}
const press = async (page: Page, key: string, times = 1): Promise<void> => {
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
};

test('a film is made and taken apart again by the keyboard alone', async ({ page }) => {
  const errors = trackErrors(page);
  await noReloads(page);
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4']);
  const file = page.locator('.asset[aria-label="testsrc.mp4"]');
  await expect(file).toBeVisible();

  // Open the file, and step to what is wanted of it.
  await tabTo(page, file);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Source monitor' })).toBeVisible();
  // The keyboard is in the file then: beside it in the pool the arrow keys would go to the next one.
  const line = page.getByRole('slider', { name: 'Position in the file' });
  await expect(line).toBeFocused();
  // It plays by itself when it is opened.
  await page.keyboard.press('k');
  await page.keyboard.press('Home');
  await press(page, 'ArrowRight', 3);
  await press(page, 'Shift+ArrowRight');
  await expect.poll(async () => (await source(page))?.frame).toBe(33);
  await page.keyboard.press('i');
  await expect(said(page)).toHaveText(/In point at 00:00:01:03/);
  await press(page, 'Shift+ArrowRight');
  await page.keyboard.press('o');
  await expect(said(page)).toHaveText(/Out point at 00:00:02:03/);

  // Insert it twice. The keyboard stays where it is, so nothing has to be found again in between.
  await page.keyboard.press(',');
  await expect.poll(() => film(page)).toEqual(['0+31@33']);
  await expect(said(page)).toHaveText('On the timeline at 00:00:00:00');
  await page.keyboard.press(',');
  const two = ['0+31@33', '31+31@33'];
  await expect.poll(() => film(page)).toEqual(two);
  expect(await sound(page)).toEqual(two);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'Source monitor' })).toBeHidden();
  // From here on the same keys are about the film again.
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeFocused();

  // Mark ten frames of the film and put the file over them. There are more marks than it takes, so
  // the piece begins where the file is marked and is as long as the place for it.
  await page.keyboard.press('Home');
  await press(page, 'ArrowRight', 10);
  await page.keyboard.press('i');
  await press(page, 'ArrowRight', 9);
  await page.keyboard.press('o');
  await tabTo(page, file);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Source monitor' })).toBeVisible();
  await expect(line).toBeFocused();
  await page.keyboard.press('.');
  const over = ['0+10@33', '10+10@33', '20+11@53', '31+31@33'];
  await expect.poll(() => film(page)).toEqual(over);
  await page.keyboard.press('Escape');

  // Grade the last shot: going from edit to edit selects the shot one arrives at.
  await page.keyboard.press('Shift+Digit2');
  await press(page, 'End');
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => playhead(page)).toBe(31);
  const chip = page.locator('.color__clip');
  await expect(chip).toContainText('testsrc.mp4');
  await expect(chip).not.toHaveAttribute('data-away');
  await tabTo(page, page.getByRole('slider', { name: 'Lift colour balance' }));
  await press(page, 'ArrowRight', 3);
  const graded = (): Promise<number> =>
    page.evaluate(
      () =>
        (Object.values((window as any).tandem.session.store.get().clips) as any[]).filter(
          (c) => c.grade && c.grade.lift.some((v: number) => v !== 0),
        ).length,
    );
  await expect.poll(graded).toBe(1);

  // Trim: the same shot shows a little more of what comes later, and the one before it goes on.
  await page.keyboard.press('Shift+Digit1');
  await page.keyboard.press('Alt+,');
  await expect(said(page)).toHaveText(/Slip: 1 frame later in the file/);
  await expect(page.locator('.viewer__frame[data-pair]')).toBeVisible();
  await page.keyboard.press('Alt+Shift+<');
  await expect(said(page)).toHaveText(/Slip: 10 frames later in the file/);
  await page.keyboard.press('Control+Alt+.');
  await expect(said(page)).toHaveText(/Slide: \+1 frame/);
  const trimmed = ['0+10@33', '10+10@33', '20+12@53', '32+31@44'];
  expect([await film(page), await sound(page)]).toEqual([trimmed, trimmed]);
  // The two pictures go by themselves.
  await expect(page.locator('.viewer__frame[data-pair]')).toHaveCount(0);

  // Undo takes back one act at a time: the slide, two slips, the grade, the overwrite, two inserts.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
  expect(await film(page)).toEqual(over);
  expect(await graded()).toBe(1);
  await page.keyboard.press('Control+z');
  expect(await graded()).toBe(0);
  await page.keyboard.press('Control+z');
  expect([await film(page), await sound(page)]).toEqual([two, two]);
  await press(page, 'Control+z', 2);
  expect(await film(page)).toEqual([]);
  expect(await sound(page)).toEqual([]);
  // And redo brings all of it back.
  await press(page, 'Control+Shift+Z', 7);
  expect([await film(page), await graded()]).toEqual([trimmed, 1]);
  expect(errors).toEqual([]);
});
