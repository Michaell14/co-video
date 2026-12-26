import { expect, test, type Locator, type Page } from '@playwright/test';
import { importFixtures, newProject, noReloads, trackErrors } from './helpers';

/** Looks, the shape of the picture and what the library shows, as somebody meets them on the screen. */

test.beforeEach(async ({ page }) => {
  await noReloads(page);
});

const tab = (page: Page, name: string): Locator => page.getByRole('tab', { name, exact: true });

/** How many tiles of the library have been drawn so far. */
const drawn = (page: Page): Promise<number> =>
  page.evaluate(async () =>
    (await import('/src/features/library/drawQueue.ts' as string)).tilesDrawn(),
  ) as Promise<number>;

/** The same once nothing has been drawn for a while. */
async function allDrawn(page: Page): Promise<number> {
  let last = -1;
  await expect
    .poll(
      async () => {
        const now = await drawn(page);
        const quiet = now === last && now > 0;
        last = now;
        return quiet;
      },
      { intervals: [600] },
    )
    .toBe(true);
  return last;
}

const editor = <T>(page: Page, read: (t: any) => T): Promise<T> =>
  page.evaluate(`(${read.toString()})(window.tandem)`) as Promise<T>;

const toast = (page: Page, text: string): Locator => page.locator('.toast', { hasText: text });
const inspector = (page: Page): Locator => page.locator('section[aria-label="Inspector"]');

/** The bundled sample edit: three clips, a title and music. */
async function sample(page: Page): Promise<void> {
  await newProject(page);
  await page.evaluate(() => void (window as any).tandem.cmd.loadSample());
  await expect(page.locator('.clip')).toHaveCount(5, { timeout: 60_000 });
}

/** Run a command by the words somebody would look for it with. */
async function palette(page: Page, words: string, title: string): Promise<void> {
  await page.keyboard.press('Control+k');
  await page.getByLabel('Search commands').fill(words);
  await expect(page.locator('.palette__item').first()).toContainText(title);
  await page.keyboard.press('Enter');
}

const frame = (page: Page): Promise<string> =>
  editor(page, ({ session }) => {
    const { width, height } = session.store.root().settings;
    return `${width}x${height}`;
  });
/** How the videos of the project fit, in the order they are on the timeline. */
const fits = (page: Page): Promise<string[]> =>
  editor(page, ({ session }) =>
    (Object.values(session.store.root().clips) as any[])
      .filter((c) => c.type === 'video')
      .sort((a, b) => a.start - b.start)
      .map((c) => c.fit),
  );
const titleSize = (page: Page): Promise<number> =>
  editor(
    page,
    ({ session }) => (Object.values(session.store.root().clips) as any[]).find((c) => c.text).text.size,
  );
const undo = (page: Page): Promise<void> => page.evaluate(() => (window as any).tandem.cmd.undo());

test.describe('the shape of the picture', () => {
  test('two clicks make a film upright and fill it, and each is taken back by itself', async ({ page }) => {
    const errors = trackErrors(page);
    await page.setViewportSize({ width: 1366, height: 650 });
    await sample(page);
    const size = await titleSize(page);
    const panel = inspector(page);
    await panel.getByRole('button', { name: '9:16', exact: true }).click();
    const notice = panel.getByRole('status');
    await expect(notice).toHaveText('3 clips do not fill the new frame. 1 title was made to fit.');
    expect(await frame(page)).toBe('1080x1920');
    expect(await titleSize(page)).toBeLessThan(size);

    // The buttons come next for the keyboard, and are a choice that can be changed.
    await panel.getByRole('textbox', { name: 'Size H' }).focus();
    await page.keyboard.press('Tab');
    const fill = panel.getByRole('button', { name: 'Fill the frame' });
    const copy = panel.getByRole('button', { name: 'Blurred copy' });
    await expect(fill).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(notice).toHaveText('3 clips are now on blurred copies of themselves.');
    await expect(copy).toHaveAttribute('aria-pressed', 'true');
    await expect(copy).toBeFocused();
    expect(await fits(page)).toEqual(['blur', 'blur', 'blur']);
    await fill.click();
    await expect(notice).toHaveText('3 clips now fill the frame.');
    await expect(copy).toHaveAttribute('aria-pressed', 'false');

    await undo(page);
    await undo(page);
    // Taken back, the question is there again. With the shape it goes.
    await expect(notice).toHaveText('3 clips do not fill the new frame. 1 title was made to fit.');
    await undo(page);
    await expect(notice).toBeEmpty();
    expect([await frame(page), await titleSize(page)]).toEqual(['1920x1080', size]);
    expect(errors).toEqual([]);
  });

  test('a number that is dragged fits the titles once, at its end, in the same step', async ({ page }) => {
    await sample(page);
    const size = await titleSize(page);
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: 'project' }));
    const dialog = page.getByRole('dialog', { name: 'Project settings' });
    const width = dialog.getByRole('textbox', { name: 'Size W' });
    await width.focus();
    await width.fill('700');
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('status')).toContainText('3 clips do not fill the new frame.');
    expect(await titleSize(page)).toBeLessThan(size);
    await undo(page);
    expect([await frame(page), await titleSize(page)]).toEqual(['1920x1080', size]);
    await expect(dialog.getByRole('status')).toBeEmpty();

    const box = (await width.boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x - 200, box.y + 10, { steps: 4 });
    expect(await titleSize(page)).toBe(size);
    await page.mouse.move(box.x - 620, box.y + 10, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => titleSize(page)).toBeLessThan(size);
    await undo(page);
    expect([await frame(page), await titleSize(page)]).toEqual(['1920x1080', size]);
  });

  test('the same from the palette, with the two buttons in the notice', async ({ page }) => {
    await sample(page);
    await palette(page, 'phone', 'Make the project vertical (9:16)');
    const notice = toast(page, 'do not fill the new frame');
    await expect(notice).toHaveText(/^3 clips do not fill the new frame\. 1 title was made to fit\./);
    await notice.getByRole('button', { name: 'Fill the frame' }).focus();
    await page.keyboard.press('Enter');
    // The notice stays under the finger and says what is so now.
    const now = toast(page, '3 clips now fill the frame.');
    await expect(now.getByRole('button', { name: 'Fill the frame' })).toBeFocused();
    await expect(now.getByRole('button', { name: 'Fill the frame' })).toHaveAttribute('aria-pressed', 'true');
    await now.getByRole('button', { name: 'Blurred copy' }).click();
    await expect(toast(page, 'on blurred copies of themselves')).toBeVisible();
    expect(await fits(page)).toEqual(['blur', 'blur', 'blur']);
    // Whoever takes the shape back is not asked about it any more.
    for (let i = 0; i < 3; i++) await undo(page);
    expect(await frame(page)).toBe('1920x1080');
    await expect(page.locator('.toast', { hasText: 'Blurred copy' })).toHaveCount(0);
  });

  test('the first clip offers its shape when it has another, and nothing changes without a press', async ({
    page,
  }) => {
    await newProject(page);
    await page.evaluate(async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 540, height: 960 });
      canvas.getContext('2d')!.fillRect(0, 0, 540, 960);
      const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!)));
      await (window as any).tandem.cmd.importFiles([new File([blob], 'tall.png', { type: 'image/png' })]);
    });
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      cmd.addAsset(Object.values(session.store.get().assets)[0]);
    });
    const offer = toast(page, 'This clip is upright (9:16), the project is wide (16:9).');
    await expect(offer).toBeVisible();
    expect(await frame(page)).toBe('1920x1080');
    await offer.getByRole('button', { name: 'Make the project 9:16' }).click();
    await expect.poll(() => frame(page)).toBe('1080x1920');
    await expect(toast(page, 'The project is now 1080 × 1920.')).toBeVisible();
  });

  test('a clip fits on a blurred copy of itself, and so do the others with one press', async ({ page }) => {
    await sample(page);
    await palette(page, 'square', 'Make the project square (1:1)');
    await page.locator('.clip', { hasText: 'fractal' }).click();
    const panel = inspector(page);
    const fit = panel.getByRole('button', { name: /^Fit Fit inside frame/ });
    await fit.scrollIntoViewIfNeeded();
    await fit.click();
    await page.getByRole('option', { name: 'Fit on a blurred copy' }).click();
    expect(await fits(page)).toEqual(['contain', 'blur', 'contain']);
    await panel.getByRole('button', { name: 'Use for all clips' }).first().click();
    expect(await fits(page)).toEqual(['blur', 'blur', 'blur']);
    await toast(page, 'blurred copies').getByRole('button', { name: 'Undo' }).click();
    expect(await fits(page)).toEqual(['contain', 'blur', 'contain']);
  });
});

test.describe('titles in an upright frame', () => {
  test('come in smaller, dragged and clicked alike, and captions stand on one edge', async ({ page }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    await inspector(page).getByRole('button', { name: '9:16', exact: true }).click();
    await tab(page, 'Titles').click();
    const caption = page.getByRole('button', { name: 'Caption', exact: true });
    await caption.click();
    await page.keyboard.press('Escape');
    const lane = (await page.locator('.lanes').boundingBox())!;
    const from = (await caption.boundingBox())!;
    await page.mouse.move(from.x + 20, from.y + 20);
    await page.mouse.down();
    await page.mouse.move(lane.x + 700, lane.y + 40, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.press('Escape');
    const made = await editor(page, ({ session }) =>
      (Object.values(session.store.get().clips) as any[]).map((c) => [c.y, c.text.size, c.text.grow]),
    );
    expect(made).toHaveLength(2);
    expect(made[0]).toEqual(made[1]);
    expect(made[0][0]).toBe(0.3);
    expect(made[0][2]).toBe('up');
  });

  test('a line that is typed past the edge goes on in the next one', async ({ page }) => {
    await newProject(page);
    await tab(page, 'Titles').click();
    await page.getByRole('button', { name: 'Title', exact: true }).click();
    await expect(
      page.locator('.title-editor textarea, textarea.title-editor, .viewer textarea'),
    ).toBeFocused();
    await page.keyboard.type('A long weekend by the sea with all of us');
    const wrap = (): Promise<number | null> =>
      editor(page, ({ session }) => (Object.values(session.store.get().clips) as any[])[0].text.boxWidth);
    expect(await wrap()).toBe(0.86);
    await page.keyboard.press('Escape');
    // The step of the typing takes the wrap with it.
    await undo(page);
    expect(await wrap()).toBeNull();
  });
});

test.describe('library', () => {
  test('draws the tiles that are on the screen, and each of them once', async ({ page }) => {
    const errors = trackErrors(page);
    await page.setViewportSize({ width: 1366, height: 650 });
    await newProject(page);
    await tab(page, 'Effects').click();
    const grid = page.locator('.fx-grid');
    const all = await grid.locator('.fx').count();
    const first = await allDrawn(page);
    expect(first).toBeLessThan(all / 2);

    await grid.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const end = await allDrawn(page);
    expect(end).toBeGreaterThan(first);
    expect(end).toBeLessThan(all);
    // What was drawn is there when it is seen again.
    await grid.evaluate((el) => (el.scrollTop = 0));
    expect(await allDrawn(page)).toBe(end);

    await tab(page, 'Transitions').click();
    await expect.poll(() => drawn(page)).toBeGreaterThan(end);
    expect((await allDrawn(page)) - end).toBeLessThan(await grid.locator('.fx').count());
    expect(errors).toEqual([]);
  });
});
