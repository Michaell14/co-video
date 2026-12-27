import { expect, test, type Page } from '@playwright/test';
import { newProject, trackErrors } from './helpers';

/**
 * The marks a person sets on the timeline: what playing does with them, how the ruler shows them, how
 * they stay on their shots, and what of them is left after a reload.
 */

/** Three coloured shots of two seconds each on V1, back to back, in a small picture. */
async function threeShots(page: Page): Promise<void> {
  await newProject(page);
  await page.evaluate(() => {
    const { session, cmd, ui } = (window as any).tandem;
    session.store.commit([{ op: 'settings', patch: { width: 320, height: 180 } }]);
    cmd.addSolid('#a03030');
    const { store } = session;
    const solid = Object.values(store.get().clips)[0] as any;
    store.commit([
      { op: 'removeClip', id: solid.id },
      ...['a', 'b', 'c'].map((id, i) => ({
        op: 'addClip',
        clip: { ...solid, id, start: i * 60, duration: 60 },
      })),
    ]);
    ui.getState().clearSelection();
    cmd.seek(0);
    cmd.zoomFit();
  });
  await expect(page.locator('.clip')).toHaveCount(3);
}

const range = (page: Page): Promise<unknown> =>
  page.evaluate(() => (window as any).tandem.session.player.getState().range);
const seek = (page: Page, frame: number): Promise<void> =>
  page.evaluate((f) => (window as any).tandem.cmd.seek(f), frame);
const player = (page: Page): Promise<{ playing: boolean; within: string | null; frame: number }> =>
  page.evaluate(() => {
    const { player } = (window as any).tandem.session;
    const { playing, within } = player.getState();
    return { playing, within, frame: player.getFrame() };
  });
const bar = (page: Page) => page.locator('.ruler__range');

test('one end is marked at a time, and the ruler shows which', async ({ page }) => {
  const errors = trackErrors(page);
  await threeShots(page);
  await seek(page, 60);
  await page.keyboard.press('i');
  expect(await range(page)).toEqual({ in: 60, out: null });
  await expect(bar(page)).toHaveAttribute('data-open', 'out');
  await expect(bar(page).locator('[data-range]')).toHaveCount(1);
  // It reaches to where the film ends.
  const [b, last] = [await bar(page).boundingBox(), await page.locator('.clip[data-clip="c"]').boundingBox()];
  expect(Math.abs(b!.x + b!.width - (last!.x + last!.width))).toBeLessThan(3);

  await seek(page, 89);
  await page.keyboard.press('o');
  expect(await range(page)).toEqual({ in: 60, out: 90 });
  await expect(bar(page)).not.toHaveAttribute('data-open', /./);

  // An end is dragged on the ruler, and stops at the other.
  const grip = (await bar(page).locator('[data-range="in"]').boundingBox())!;
  await page.mouse.move(grip.x + 4, grip.y + 8);
  await page.mouse.down();
  await page.mouse.move(grip.x + 900, grip.y + 8, { steps: 6 });
  await page.mouse.up();
  expect(await range(page)).toEqual({ in: 89, out: 90 });

  // The menu has both ways of playing, and the words of the keys.
  const ruler = (await page.locator('.ruler').boundingBox())!;
  await page.mouse.click(ruler.x + 40, ruler.y + 8, { button: 'right' });
  const entry = (name: string) => page.getByRole('menuitem', { name });
  await expect(entry('Play in to out')).toBeVisible();
  await expect(entry('Play around the playhead')).toBeVisible();
  await entry('Clear in and out').click();
  expect(await range(page)).toBeNull();
  await expect(bar(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('playing passes the marks, P plays them once, and Loop goes round between them', async ({ page }) => {
  await threeShots(page);
  await seek(page, 60);
  await page.keyboard.press('i');
  await seek(page, 74);
  await page.keyboard.press('o');
  await seek(page, 70);
  await page.keyboard.press('Space');
  await expect.poll(async () => (await player(page)).frame).toBeGreaterThan(90);
  await page.keyboard.press('Space');

  await page.keyboard.press('p');
  expect((await player(page)).within).toBe('range');
  await expect.poll(async () => (await player(page)).playing).toBe(false);
  expect(await player(page)).toEqual({ playing: false, within: null, frame: 74 });

  // Around the playhead, and back to it, stopped on the way or not.
  await seek(page, 100);
  await page.keyboard.press('Shift+P');
  expect((await player(page)).within).toBe('around');
  await expect.poll(async () => (await player(page)).frame).toBeGreaterThan(45);
  await page.keyboard.press('Space');
  expect((await player(page)).frame).toBe(100);

  await expect(bar(page)).not.toHaveAttribute('data-loop', /./);
  await page.keyboard.press('Control+l');
  await expect(bar(page)).toHaveAttribute('data-loop', /./);
  const seen = await page.evaluate(async () => {
    const { player } = (window as any).tandem.session;
    const frames: number[] = [];
    player.seek(60);
    player.play();
    let rounds = 0;
    await new Promise<void>((done) => {
      const off = player.onFrame((f: number) => {
        if (frames.length && f < frames.at(-1)!) rounds++;
        frames.push(f);
        if (rounds < 2) return;
        off();
        done();
      });
    });
    player.pause();
    return [Math.min(...frames), Math.max(...frames)];
  });
  expect(seen[0]).toBe(60);
  expect(Math.floor(seen[1])).toBeLessThanOrEqual(74);
});

test('a ripple takes the marks along with their shot, and undo brings them back', async ({ page }) => {
  await threeShots(page);
  await seek(page, 130);
  await page.keyboard.press('x');
  expect(await range(page)).toEqual({ in: 120, out: 180 });
  await page.locator('.clip[data-clip="a"]').click();
  await page.keyboard.press('Shift+Delete');
  await expect(page.locator('.clip')).toHaveCount(2);
  expect(await range(page)).toEqual({ in: 60, out: 120 });
  await page.keyboard.press('Control+z');
  await expect(page.locator('.clip')).toHaveCount(3);
  expect(await range(page)).toEqual({ in: 120, out: 180 });
});

test('the marks are there after a reload, and are not what is exported until somebody says so', async ({
  page,
}) => {
  await threeShots(page);
  await seek(page, 60);
  await page.keyboard.press('i');
  await seek(page, 89);
  await page.keyboard.press('o');
  // Nothing has been stored yet: the page goes first, and that is when it is.
  await page.reload();
  await expect(page.locator('.clip')).toHaveCount(3);
  await expect.poll(() => range(page)).toEqual({ in: 60, out: 90 });

  const choice = (name: string) =>
    page.getByRole('group', { name: 'Export range' }).getByRole('button', { name });
  const line = page.locator('.exp__range');
  const amber = () =>
    line.evaluate((el) => {
      const probe = el.ownerDocument.body.appendChild(el.ownerDocument.createElement('i'));
      probe.style.color = 'var(--amber)';
      const same = getComputedStyle(el).color === getComputedStyle(probe).color;
      probe.remove();
      return same;
    });
  await page.keyboard.press('Control+e');
  await expect(choice('Entire timeline')).toHaveAttribute('aria-pressed', 'true');
  await expect(line).toHaveText('In to out: 0:01.0 of 0:06.0');
  expect(await amber()).toBe(false);
  await choice('In to out').click();
  expect(await amber()).toBe(true);
  await page.keyboard.press('Escape');

  // One end is marked again, the other is still from the visit before.
  await seek(page, 70);
  await page.keyboard.press('i');
  await page.keyboard.press('Control+e');
  await expect(choice('Entire timeline')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await seek(page, 99);
  await page.keyboard.press('o');
  await page.keyboard.press('Control+e');
  await expect(choice('In to out')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');

  // With one end only, the words say which part of the film it is.
  await page.keyboard.press('Alt+x');
  await page.keyboard.press('i');
  await page.keyboard.press('Control+e');
  await expect(choice('Entire timeline')).toHaveAttribute('aria-pressed', 'true');
  await expect(line).toHaveText('From in to the end: 0:02.7 of 0:06.0');
});
