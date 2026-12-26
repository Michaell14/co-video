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
