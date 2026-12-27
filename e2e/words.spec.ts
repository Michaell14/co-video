import { expect, test, type Locator } from '@playwright/test';
import { importFixtures, trackErrors } from './helpers';
import { lay, localProject, problems, select } from './compound-stage';

/**
 * What the editor calls things, and what its colours mean. That one word is used per thing is read
 * out of the sources by `wording.test.ts`; here it is what the words and colours do on the screen.
 */

/** Whether a colour is a step of the grey ramp: its three parts are about as large. */
const isGrey = (el: Locator, what: 'color' | 'backgroundColor' = 'color'): Promise<boolean> =>
  el.evaluate((node, what) => {
    const [r, g, b] = getComputedStyle(node)
      [what].match(/[\d.]+/g)!
      .map(Number);
    return Math.max(r, g, b) - Math.min(r, g, b) < 24;
  }, what);

test('a search that finds nothing says what was looked for, and gives everything back', async ({ page }) => {
  const errors = trackErrors(page);
  await localProject(page);
  await importFixtures(page, ['testsrc.mp4']);
  const library = page.getByRole('region', { name: 'Library' });
  const nothing = async (within: Locator, field: Locator, things: string): Promise<void> => {
    await field.fill('zzz');
    await expect(within.getByText(`No ${things} match “zzz”.`)).toBeVisible();
    await within.getByRole('button', { name: 'Clear search' }).click();
    await expect(field).toHaveValue('');
    await expect(within.getByText('match “zzz”')).toHaveCount(0);
    // The button has gone, and the keyboard goes on where the words are typed.
    await expect(field).toBeFocused();
  };
  for (const [tab, things] of [
    ['Media', 'files'],
    ['Titles', 'titles'],
    ['Looks', 'looks'],
    ['Effects', 'effects'],
    ['Transitions', 'transitions'],
  ]) {
    await library.getByRole('tab', { name: tab }).click();
    await nothing(library, library.getByRole('textbox'), things);
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  const palette = page.locator('.palette');
  await nothing(palette, palette.getByRole('combobox'), 'commands');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+?');
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await nothing(shortcuts, shortcuts.getByRole('textbox'), 'shortcuts');
  expect(problems(errors)).toEqual([]);
});

test('what is said by the way is grey: that a file is used, what kind a clip is', async ({ page }) => {
  await localProject(page);
  await importFixtures(page, ['testsrc.mp4', 'tone.ogg']);
  await lay(page, [
    { id: 'film', type: 'video', track: 'v1', start: 0, duration: 60, file: 'testsrc.mp4' },
    { id: 'title', type: 'text', track: 'v2', start: 0, duration: 40 },
  ]);
  const card = (name: string): Locator => page.locator(`.asset[aria-label="${name}"]`);
  const used = card('testsrc.mp4').getByRole('img', { name: 'Used in the timeline' });
  await expect(used).toBeVisible();
  await expect(card('tone.ogg').getByRole('img', { name: 'Used in the timeline' })).toHaveCount(0);
  expect(await isGrey(used)).toBe(true);
  // It stands in the row along the foot of the picture, clear of the length.
  const [tick, length] = [
    await used.boundingBox(),
    await card('testsrc.mp4').locator('.asset__dur').boundingBox(),
  ];
  expect(tick!.x + tick!.width).toBeLessThan(length!.x);
  expect(Math.abs(tick!.y + tick!.height - length!.y - length!.height)).toBeLessThanOrEqual(1);

  const badge = page.locator('.dock .panel__head .badge');
  for (const [id, kind] of [
    ['film', 'Video'],
    ['title', 'Title'],
  ]) {
    await select(page, [id]);
    await expect(badge).toHaveText(kind);
    expect(await isGrey(badge)).toBe(true);
  }
  // The length a clip has at its speed is not a second "Duration", and is read whole.
  await select(page, ['film']);
  const inspector = page.getByRole('region', { name: 'Inspector' });
  const speed = inspector.getByRole('button', { name: 'Speed', exact: true });
  if ((await speed.getAttribute('aria-expanded')) === 'false') await speed.click();
  await expect(inspector.getByText('Duration', { exact: true })).toHaveCount(1);
  const long = inspector.getByText('Length at this speed');
  await expect(long).toBeVisible();
  expect(
    await long.evaluate(
      (el) => el.scrollWidth <= el.clientWidth || getComputedStyle(el).display === 'inline',
    ),
  ).toBe(true);
});

test('the words of the sample project fit into a film of any shape', async ({ page }) => {
  await page.route('**/api/health', (route) => route.abort());
  for (const shape of ['Landscape', 'Vertical', 'Square']) {
    await page.goto('/');
    await page.locator('.starter', { hasText: shape }).click();
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    await page.evaluate(async () => {
      const { cmd, session, ui } = (window as any).tandem;
      await cmd.loadSample();
      const title: any = Object.values(session.store.get().clips).find((c: any) => c.type === 'text');
      ui.getState().select([title.id]);
      cmd.seek(title.start + 45);
    });
    const words = (await page.locator('.gizmo__body').boundingBox())!;
    const film = (await page.locator('.viewer__frame').boundingBox())!;
    expect(words.width / film.width, shape).toBeLessThan(0.9);
    expect(words.width / film.width, shape).toBeGreaterThan(0.4);
  }
});
