/** Sound by hand, looked at a second time: what somebody meets who does more than one thing with it. */
import { expect, test, type Page } from '@playwright/test';
import { inPage, localProject, problems } from './compound-stage';
import { trackErrors } from './helpers';
import { beat, importSounds, layOut, talk } from './sound-stage';

const clip = (page: Page, id: string): Promise<any> =>
  inPage(page, (t, id) => t.session.store.get().clips[id], id);

/** Two songs of fifty seconds, cut together at 1200, in a project of this browser alone. */
async function songs(page: Page): Promise<void> {
  await localProject(page);
  const { 'One.wav': one, 'Two.wav': two } = await importSounds(page, {
    'One.wav': beat(50),
    'Two.wav': talk(50),
  });
  await layOut(page, [
    {
      id: 'a1',
      clips: [
        { id: 'one', assetId: one, name: 'One.wav', start: 0, duration: 1200 },
        { id: 'two', assetId: two, name: 'Two.wav', start: 1200, duration: 1200, sourceIn: 5 },
      ],
    },
  ]);
  await page.keyboard.press('Shift+z');
}

test('the length of a crossfade between two songs can be set with the slider, and is read out', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await songs(page);
  await inPage(page, (t) => t.cmd.addCrossfade('two'));
  const panel = page.locator('.insp');
  const thumb = panel.getByRole('slider', { name: 'Duration' });
  await expect(thumb).toHaveAttribute('aria-valuetext', '0.20 s');
  // A few pixels are a few hundredths of a second, though there is room for 40 seconds.
  const { x, y, width, height } = (await thumb.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2 + 4, y + height / 2, { steps: 4 });
  await page.mouse.up();
  const { duration } = (await clip(page, 'two')).transIn;
  expect(duration).toBeGreaterThan(6);
  expect(duration).toBeLessThan(15);
  // The number goes further than the slider, whose thumb then stands at the end and leaves it alone.
  await panel.getByRole('textbox', { name: 'Duration' }).fill('12');
  await page.keyboard.press('Enter');
  expect((await clip(page, 'two')).transIn.duration).toBe(360);
  await expect(thumb).toHaveAttribute('aria-valuetext', '12.00 s');
  await thumb.focus();
  await page.keyboard.press('ArrowRight');
  expect((await clip(page, 'two')).transIn.duration).toBe(360);
  expect(problems(errors)).toEqual([]);
});

test('a crossfade that is made and taken off by key is read out', async ({ page }) => {
  const errors = trackErrors(page);
  await songs(page);
  const said = page.locator('.lanes > .sr-only[role="status"]');
  await inPage(page, (t) => t.cmd.seek(1190));
  await page.keyboard.press('Shift+d');
  await expect(said).toHaveText(
    'Selected on Two.wav, A1: crossfade of 0.2 seconds from the clip before. Delete removes it.',
  );
  await page.keyboard.press('Delete');
  await expect(said).toHaveText('Crossfade removed');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Shift+d');
  await expect(said).toHaveText(/^Selected on Two\.wav/);
  await page.keyboard.press('Escape');
  await expect(said).toHaveText('No clip selected');
  expect(problems(errors)).toEqual([]);
});

test('a video that goes over with the limiter off is told by how much, before anybody exports it', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await localProject(page);
  const { 'Loud.wav': loud } = await importSounds(page, { 'Loud.wav': beat(8, 0.9) });
  await layOut(page, [
    { id: 'a1', clips: [{ id: 'loud', assetId: loud, name: 'Loud.wav', start: 0, duration: 240 }] },
  ]);
  await inPage(page, async (t) => {
    t.session.store.commit([{ op: 'settings', patch: { limiter: false, masterVolume: 9 } }]);
    await t.cmd.measureLoudness();
  });
  const over = /the loudest moment is \d+\.\d dB too loud and will crackle\./;
  await expect(page.locator('.toast', { hasText: over })).toBeVisible();
  const drawer = page.locator('.mixer__fx');
  await expect(drawer.getByText(over)).toBeVisible();
  // It follows the fader, and is over with the switch.
  await inPage(page, (t) => t.session.store.commit([{ op: 'settings', patch: { masterVolume: -20 } }]));
  await expect(drawer.getByText('Off: loud moments can crackle.')).toBeVisible();
  await drawer.getByRole('switch', { name: 'Limiter' }).click();
  await expect(drawer.getByText('Not needed right now.')).toBeVisible();
  expect(problems(errors)).toEqual([]);
});

test('the drawer of a track takes the keyboard in, and gives it back', async ({ page }) => {
  await songs(page);
  await inPage(page, (t) => {
    t.session.store.commit([
      { op: 'updateTrack', id: 'a1', patch: { duck: { enabled: true, amount: -12, down: 0.3, up: 0.6 } } },
    ]);
    t.cmd.addTrack('audio');
    t.cmd.addTrack('audio');
    t.ui.getState().set({ workspace: 'audio' });
  });
  const button = page.getByRole('button', { name: 'EQ, compressor and ducking, A1' });
  const drawer = page.getByRole('group', { name: 'EQ, compressor and ducking for A1' });
  await button.focus();
  await page.keyboard.press('Enter');
  // The strips of the other tracks and of the master stand between the two.
  await expect(drawer).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(drawer.getByRole('button', { name: 'Close' })).toBeFocused();
  // What stands beside a control is a part of what it is called: that is what is said to a computer.
  for (const [label, name] of [
    ['Amount', 'Amount, how far it goes down'],
    ['Fade down', 'Fade down, how long it takes to go down'],
    ['Fade up', 'Fade up, how long it takes to come back'],
  ]) {
    await expect(drawer.getByText(label, { exact: true })).toBeVisible();
    await expect(drawer.getByRole('slider', { name, exact: true })).toHaveCount(1);
  }
  // Not from Close, which has a tip that the first Escape would take away.
  await drawer.getByRole('slider').last().focus();
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(button).toBeFocused();
  // Opened with the pointer it leaves the keyboard where it was.
  await button.click();
  await expect(drawer).toBeVisible();
  await expect(drawer).not.toBeFocused();
});
