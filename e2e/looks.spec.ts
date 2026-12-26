import { expect, test, type Locator, type Page } from '@playwright/test';
import { newProject, noReloads, trackErrors } from './helpers';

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
