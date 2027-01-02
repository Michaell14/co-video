import { expect, test, type Locator, type Page } from '@playwright/test';
import { clips, menuEntry, newProject, trackErrors } from './helpers';
import { addTitle, hasTitle, joins, notice, owner } from './people';

/**
 * The curve between two keyframes: the graph at the foot of the inspector, shaped with the mouse and
 * with the keyboard alone, for one property, several and several clips, and with somebody else at it.
 */
const EASED = [0.42, 0, 0.58, 1];
const MOVES = {
  x: [
    { t: 10, v: -0.3, e: 'easeInOut' },
    { t: 40, v: 0, e: 'easeInOut' },
    { t: 80, v: 0.2, e: 'easeInOut' },
  ],
  opacity: [
    { t: 10, v: 0, e: 'easeInOut' },
    { t: 40, v: 1, e: 'easeInOut' },
  ],
};

const tandem = <T>(page: Page, fn: (t: any, arg: any) => T, arg?: unknown): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.tandem, ${JSON.stringify(arg) ?? 'undefined'})`) as Promise<T>;
const animate = (page: Page, id: string, keyframes: object = MOVES): Promise<void> =>
  tandem(page, (t, edit) => void t.session.store.commit([edit]), {
    op: 'updateClip',
    id,
    patch: { keyframes },
  });
/** What each keyframe of a clip goes by, property by property. */
const curves = (page: Page, id: string): Promise<Record<string, unknown[]>> =>
  tandem(
    page,
    (t, id) =>
      Object.fromEntries(
        Object.entries(t.session.store.get().clips[id].keyframes).map(([path, keys]) => [
          path,
          (keys as any[]).map((k) => k.e),
        ]),
      ),
    id,
  );
const steps = (page: Page): Promise<number> =>
  tandem(page, (t) => t.session.store.undoManager.undoStack.length);
const undo = (page: Page): Promise<void> => tandem(page, (t) => t.cmd.undo());
const select = (page: Page, ids: string[]): Promise<void> =>
  tandem(page, (t, ids) => t.ui.getState().select(ids), ids);
const seek = async (page: Page, frame: number): Promise<void> => {
  await tandem(page, (t, f) => t.cmd.seek(f), frame);
  // The inspector reads animated values a few times a second.
  await page.waitForTimeout(250);
};

const head = (page: Page): Locator => page.getByRole('button', { name: 'Curve', exact: true });
const graph = (page: Page): Locator => page.getByRole('group', { name: /^Curve from/ });
const handle = (page: Page, which: 'First' | 'Second'): Locator =>
  page.getByRole('slider', { name: `${which} handle` });
const ready = (page: Page, name: string): Locator =>
  page.getByRole('group', { name: 'Ready-made curves' }).getByRole('button', { name, exact: true });
const number = (page: Page, name: string): Locator => page.getByRole('textbox', { name });

/** A place in the graph: how far along, and how far of the way. */
async function place(page: Page, x: number, y: number): Promise<[number, number]> {
  const r = (await page.locator('.kfcurve__box').boundingBox())!;
  return [r.x + x * r.width, r.y + ((1.5 - y) / 2) * r.height];
}

/** A project of this browser alone with two titles, and the first of them moving. */
async function moving(page: Page): Promise<{ errors: string[]; id: string; other: string }> {
  const errors = trackErrors(page);
  await page.route('**/api/health', (route) => route.abort());
  await newProject(page);
  const id = await addTitle(page, 'Opening');
  const other = await addTitle(page, 'Closing', 200);
  await expect.poll(() => clips(page)).toHaveLength(2);
  await animate(page, id);
  await select(page, [id]);
  await seek(page, 25);
  return { errors, id, other };
}
const faults = (errors: string[]): string[] => errors.filter((e) => !e.includes('Failed to load resource'));

test.describe('the curve between two keyframes', () => {
  test('is shaped with the mouse, for what starts together or for one property alone', async ({ page }) => {
    const { errors, id, other } = await moving(page);
    // One line at the foot of the panel until somebody wants it, in sight however long the panel is.
    await expect(head(page)).toBeInViewport({ ratio: 1 });
    await expect(head(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('button', { name: 'Use for all' })).toHaveCount(0);
    // Where it is seen: a click of the test's own would scroll the panel to where it is in the rows.
    const name = (await head(page).boundingBox())!;
    await page.mouse.click(name.x + 40, name.y + name.height / 2);
    await expect(graph(page)).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: 'Use for all' })).toBeVisible();
    await expect(graph(page)).toHaveAccessibleName('Curve from 00:00:00:10 to 00:00:01:10: Ease in-out');
    await expect(ready(page, 'Ease in-out')).toHaveAttribute('aria-pressed', 'true');

    // The first handle, held a little beside it. Both properties begin here, and take it over.
    const depth = await steps(page);
    const [x, y] = await place(page, 0.42, 0);
    await page.mouse.move(x + 6, y - 4);
    await page.mouse.down();
    await page.mouse.move(x + 20, y - 20, { steps: 4 });
    const [toX, toY] = await place(page, 0.8, 0.5);
    await page.mouse.move(toX + 6, toY - 4, { steps: 4 });
    await page.mouse.up();
    // The rows above it stay where they are all the while.
    expect(await page.locator('.insp').evaluate((el) => el.scrollTop)).toBe(0);
    const drawn = [expect.closeTo(0.8, 1), expect.closeTo(0.5, 1), 0.58, 1];
    expect(await curves(page, id)).toEqual({
      x: [drawn, 'easeInOut', 'easeInOut'],
      opacity: [drawn, 'easeInOut'],
    });
    expect(await steps(page)).toBe(depth + 1);
    await expect(graph(page)).toHaveAccessibleName(/A curve of your own$/);
    await undo(page);
    expect(await curves(page, id)).toEqual({
      x: ['easeInOut', 'easeInOut', 'easeInOut'],
      opacity: ['easeInOut', 'easeInOut'],
    });

    // Near where the way ends the second handle stays at its height, so that it ends softly.
    const [sx, sy] = await place(page, 0.58, 1);
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx - 30, sy + 3, { steps: 4 });
    await page.mouse.up();
    expect((await curves(page, id)).x[0]).toEqual([0.42, 0, expect.closeTo(0.32, 1), 1]);
    await undo(page);

    // Escape gives up a drag, the clip stays selected and there is nothing of it to undo.
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 20, y - 30, { steps: 4 });
    expect((await curves(page, id)).x[0]).not.toBe('easeInOut');
    await page.keyboard.press('Escape');
    expect((await curves(page, id)).x[0]).toBe('easeInOut');
    await page.mouse.move(x + 40, y - 30, { steps: 2 });
    await page.mouse.up();
    expect((await curves(page, id)).x[0]).toBe('easeInOut');
    expect(await steps(page)).toBe(depth);
    await expect(graph(page)).toBeVisible();
    // Given up before it went anywhere, it takes back nothing of what was done before.
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await steps(page)).toBe(depth);

    // One property alone, by its name.
    await page.getByRole('button', { name: 'What the curve is for' }).click();
    await page.getByRole('option', { name: 'Opacity', exact: true }).click();
    await ready(page, 'Hold').click();
    expect(await curves(page, id)).toEqual({
      x: ['easeInOut', 'easeInOut', 'easeInOut'],
      opacity: ['hold', 'easeInOut'],
    });
    await expect(graph(page)).toHaveAccessibleName(/Hold$/);
    await expect(page.locator('.kfcurve')).toContainText('It waits, and jumps at the next keyframe.');
    await expect(handle(page, 'First')).toHaveCount(0);

    // Every keyframe of the clip can have it.
    await page.getByRole('button', { name: 'Use for all' }).click();
    expect(await curves(page, id)).toEqual({
      x: ['hold', 'hold', 'easeInOut'],
      opacity: ['hold', 'easeInOut'],
    });
    await expect(page.getByRole('button', { name: 'Use for all' })).toHaveAttribute('aria-disabled', 'true');
    await undo(page);
    await undo(page);

    // Several clips take it over at once, each for the way it is on.
    await animate(page, other, { rotation: [MOVES.opacity[0], { t: 60, v: 20, e: 'linear' }] });
    await select(page, [id, other]);
    await page.getByRole('button', { name: 'What the curve is for' }).click();
    await page.getByRole('option', { name: 'All that starts together' }).click();
    await ready(page, 'Overshoot').click();
    const over = [0.34, 1.5, 0.64, 1];
    expect((await curves(page, id)).opacity[0]).toEqual(over);
    expect((await curves(page, other)).rotation).toEqual([over, 'linear']);
    await undo(page);
    expect((await curves(page, other)).rotation).toEqual(['easeInOut', 'linear']);

    // A clip in which nothing moves has no curve.
    await animate(page, other, { rotation: [MOVES.opacity[0]] });
    await select(page, [other]);
    await expect(head(page)).toHaveCount(0);
    expect(faults(errors)).toEqual([]);
  });

  test('is found, shaped and typed with the keyboard alone', async ({ page }) => {
    const { errors, id, other } = await moving(page);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('bezier');
    await expect(page.getByRole('option').first()).toContainText('Shape the curve between two keyframes');
    await page.keyboard.press('Enter');
    // The panel unfolds with the keyboard in the graph, and is not scrolled for it.
    expect(await page.locator('.insp').evaluate((el) => el.scrollTop)).toBe(0);
    await expect(handle(page, 'First')).toBeFocused();
    await expect(handle(page, 'First')).toHaveAttribute('aria-valuetext', '42% of the time, 0% of the way');
    const depth = await steps(page);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowUp');
    expect((await curves(page, id)).x[0]).toEqual([0.44, 0.1, 0.58, 1]);
    // What one run of the keys did is one step, and the playhead stayed where it was.
    expect(await steps(page)).toBe(depth + 1);
    expect(await tandem(page, (t) => t.session.player.getFrame())).toBe(25);
    await page.keyboard.press('Tab');
    await expect(handle(page, 'Second')).toBeFocused();
    await page.keyboard.press('Shift+ArrowUp');
    expect((await curves(page, id)).x[0]).toEqual([0.44, 0.1, 0.58, 1.1]);

    // Going back through the rows above it, none that has the keyboard is under it.
    const covered = (): Promise<string | null> =>
      page.evaluate(() => {
        const at = document.activeElement!;
        const curve = document.querySelector('.kfcurve')!;
        if (!at.closest('.insp') || curve.contains(at)) return null;
        const over = at.getBoundingClientRect().bottom - curve.getBoundingClientRect().top;
        return over > 0.5 ? `${at.getAttribute('aria-label') ?? at.className} by ${over}` : null;
      });
    for (const key of ['Shift+Tab', 'Tab'])
      for (let i = 0; i < 20; i++) {
        await page.keyboard.press(key);
        expect(await covered()).toBeNull();
      }

    // By number.
    await number(page, 'Second handle, way').focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('0.9');
    await page.keyboard.press('Enter');
    expect((await curves(page, id)).x[0]).toEqual([0.44, 0.1, 0.58, 0.9]);
    await number(page, 'First handle, time').focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('7');
    await page.keyboard.press('Enter');
    expect((await curves(page, id)).x[0]).toEqual([1, 0.1, 0.58, 0.9]);

    // Without two keyframes there is nothing to shape, and that is said.
    await select(page, [other]);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('graph editor');
    await expect(page.getByRole('option').first()).toContainText('Shape the curve between two keyframes');
    await page.keyboard.press('Enter');
    await expect(
      notice(page, 'Select a clip that has two keyframes, to shape the way from one to the other.'),
    ).toBeVisible();
    expect(faults(errors)).toEqual([]);
  });

  test('names a property once, and has its six curves in one stop of Tab', async ({ page }) => {
    const { errors, id, other } = await moving(page);
    await head(page).focus();
    await page.keyboard.press('Enter');
    const list = page.getByRole('button', { name: 'What the curve is for' });
    const offered = async (): Promise<string[]> => {
      await list.click();
      const names = await page
        .getByRole('listbox', { name: 'What the curve is for' })
        .getByRole('option')
        .allTextContents();
      await page.keyboard.press('Escape');
      return names;
    };
    expect(await offered()).toEqual(['Position X, Opacity', 'Position X', 'Opacity']);
    // Where the position goes on by itself, it is what the curve is for already.
    await seek(page, 50);
    await expect(list).toContainText('Position X');
    expect(await offered()).toEqual(['Position X', 'Opacity']);
    // With one property chosen there is a way back to all of them, here as well.
    await list.click();
    await page.getByRole('option', { name: 'Position X', exact: true }).click();
    expect(await offered()).toEqual(['All that starts together', 'Position X', 'Opacity']);

    // Tab comes to the curve that is in use, and goes on to what follows the row.
    await list.focus();
    await page.keyboard.press('Tab');
    await expect(ready(page, 'Ease in-out')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(ready(page, 'Overshoot')).toBeFocused();
    await page.keyboard.press('Enter');
    expect((await curves(page, id)).x[1]).toEqual([0.34, 1.5, 0.64, 1]);
    await page.keyboard.press('Tab');
    await expect(number(page, 'First handle, time')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(ready(page, 'Overshoot')).toBeFocused();

    await animate(page, other, { rotation: [MOVES.opacity[0], { t: 60, v: 20, e: 'linear' }] });
    await select(page, [id, other]);
    await page.getByRole('button', { name: 'Use for all' }).hover();
    await expect(page.getByRole('tooltip')).toHaveText('Give every keyframe of the clips this curve');
    expect(faults(errors)).toEqual([]);
  });

  test('opens from a keyframe, in the timeline and beside a number', async ({ page }) => {
    const { errors, id, other } = await moving(page);
    const mark = (clip: string, t: number): Locator =>
      page.locator(`.clip[data-clip="${clip}"] [data-handle="keyframe"][data-t="${t}"]`);
    await mark(id, 40).click({ button: 'right' });
    await menuEntry(page, 'Shape the curve…').click();
    await expect(graph(page)).toHaveAccessibleName(/^Curve from 00:00:01:10 to 00:00:02:20/);
    // Going to another keyframe shows the way that begins there.
    await mark(id, 10).click();
    await expect(graph(page)).toHaveAccessibleName(/^Curve from 00:00:00:10 to 00:00:01:10/);

    // Where one property only ends and another goes on its way, it is about the one that ends.
    await animate(page, id, { ...MOVES, x: [MOVES.x[0], MOVES.x[2]] });
    await mark(id, 40).click({ button: 'right' });
    await menuEntry(page, 'Shape the curve…').click();
    await expect(graph(page)).toHaveAccessibleName(/^Curve from 00:00:00:10 to 00:00:01:10/);
    await animate(page, id);
    await mark(id, 10).click();

    // From the diamond of one property it is about that one.
    const diamond = page.getByRole('button', { name: 'Toggle keyframe for Opacity' });
    await diamond.click({ button: 'right' });
    await menuEntry(page, 'Shape the curve…').click();
    await expect(page.getByRole('button', { name: 'What the curve is for' })).toContainText('Opacity');
    await ready(page, 'Overshoot').click();
    expect((await curves(page, id)).opacity[0]).toEqual([0.34, 1.5, 0.64, 1]);
    expect((await curves(page, id)).x[0]).toBe('easeInOut');
    // The menu knows the curve that was chosen in the graph.
    await diamond.click({ button: 'right' });
    await expect(page.getByRole('menuitemradio', { checked: true })).toHaveText('Overshoot');
    await page.keyboard.press('Escape');

    // One keyframe goes nowhere: the entry says what is missing.
    await animate(page, other, { rotation: [MOVES.opacity[0]] });
    await select(page, [other]);
    await seek(page, 210);
    await page.getByRole('button', { name: 'Toggle keyframe for Rotation' }).click({ button: 'right' });
    const entry = menuEntry(page, /^Shape the curve…/);
    await expect(entry).toHaveAttribute('aria-disabled', 'true');
    await expect(entry).toHaveAccessibleDescription(
      'It takes two keyframes: one it goes from and one it goes to.',
    );
    expect(faults(errors)).toEqual([]);
  });

  test('stays in the hand while others edit, and is let go of when they take the keyframe away', async ({
    browser,
  }) => {
    const ada = await owner(browser);
    const id = await addTitle(ada.page, 'Opening');
    await animate(ada.page, id);
    const bo = await joins(browser, ada.page, 'Bo');
    const vic = await joins(browser, ada.page, 'Vic', 'viewer');
    const { page } = bo;
    for (const p of [page, vic.page]) {
      await hasTitle(p, 'Opening');
      await select(p, [id]);
      await seek(p, 25);
      await head(p).click();
    }
    const [x, y] = await place(page, 0.42, 0);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 20, y - 30, { steps: 4 });
    // Whoever may only look sees it move, and cannot take hold of it.
    await expect(graph(vic.page)).toHaveAccessibleName(/A curve of your own$/);
    await expect(page.locator('.kfcurve__plot')).toHaveAttribute('data-held', '');
    await expect(vic.page.locator('.kfcurve .section__body')).toHaveAttribute('inert', '');

    // The keyframes of another property go: this one stays in the hand.
    await animate(ada.page, id, {
      x: (await tandem(ada.page, (t, id) => t.session.store.get().clips[id].keyframes.x, id)) as object,
    });
    await expect.poll(async () => Object.keys(await curves(page, id))).toEqual(['x']);
    await expect(page.locator('.kfcurve__plot')).toHaveAttribute('data-held', '');
    await page.mouse.move(x + 25, y - 25);
    expect((await curves(page, id)).x[0]).not.toEqual(EASED);

    await animate(ada.page, id, { x: MOVES.x.slice(1) });
    await expect(notice(page, 'Somebody has removed this keyframe.')).toBeVisible();
    await expect(page.locator('.kfcurve__plot')).not.toHaveAttribute('data-held', '');
    const left = await curves(page, id);
    // The pointer is still down. Moving it does nothing any more.
    await page.mouse.move(x + 40, y - 40, { steps: 3 });
    await page.mouse.up();
    expect(await curves(page, id)).toEqual(left);
    for (const one of [ada, bo, vic]) {
      expect(one.errors).toEqual([]);
      await one.leave();
    }
  });

  test('leaves the rows of the panel in reach in the low window of a laptop', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 650 });
    const { errors } = await moving(page);
    await head(page).click();
    await expect(graph(page)).toBeInViewport({ ratio: 1 });
    // It is the last of the rows, and goes with them: the panel is theirs again.
    await page.locator('.insp').evaluate((el) => el.scrollTo(0, 0));
    await expect(graph(page)).not.toBeInViewport();
    // With room for both it stays at the foot of the panel.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(graph(page)).toBeInViewport({ ratio: 1 });
    expect(faults(errors)).toEqual([]);
  });

  test('is there for a finger on a phone, and leaves the rows of the panel in reach', async ({ browser }) => {
    const ada = await owner(browser);
    const id = await addTitle(ada.page, 'Opening');
    await animate(ada.page, id);
    const size = { width: 390, height: 664 };
    const bo = await joins(browser, ada.page, 'Bo', 'editor', {
      viewport: size,
      screen: size,
      hasTouch: true,
      isMobile: true,
    });
    const { page } = bo;
    await hasTitle(page, 'Opening');
    await seek(page, 25);
    await select(page, [id]);
    await page.getByRole('tab', { name: 'Inspector' }).tap();
    await head(page).tap();
    await expect(graph(page)).toBeInViewport({ ratio: 0.95 });
    const last = ready(page, 'Overshoot');
    const { width, height } = (await last.boundingBox())!;
    // To the pixel: the box is told in fractions of one, from wherever the panel is scrolled to.
    expect(Math.round(Math.min(width, height))).toBeGreaterThanOrEqual(44);
    await last.tap();
    expect((await curves(page, id)).x[0]).toEqual([0.34, 1.5, 0.64, 1]);
    // The graph is the last of the rows and goes with them.
    await page.locator('.insp').evaluate((el) => el.scrollTo(0, 0));
    await expect(graph(page)).not.toBeInViewport();
    expect(bo.errors).toEqual([]);
    await bo.leave();
    await ada.leave();
  });
});
