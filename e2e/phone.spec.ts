import { expect, test, type BrowserContextOptions, type Locator, type Page } from '@playwright/test';
import { dockTab, menuEntry, noReloads, trackErrors } from './helpers';
import { addTitle, joins, notice, owner } from './people';
import { interview, onPhone, quietFile } from './spoken-stage';

/**
 * A phone: a small screen that is touched. It is for watching, for comments and for plain cuts, and what
 * a finger does on the timeline is not what a mouse does there. The touches are the browser's own
 * (`Input.dispatchTouchEvent`), so that they come to the page as those of a finger do.
 */
const UPRIGHT = { width: 390, height: 844 };
const PHONE: BrowserContextOptions = { viewport: UPRIGHT, screen: UPRIGHT, hasTouch: true, isMobile: true };
const ACROSS = { width: 1180, height: 820 };
const TABLET: BrowserContextOptions = { viewport: ACROSS, screen: ACROSS, hasTouch: true, isMobile: true };

type Point = [x: number, y: number];

const tandem = <T>(page: Page, fn: (t: any) => T): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.tandem)`) as Promise<T>;
const frame = (page: Page): Promise<number> => tandem(page, (t) => t.session.player.getFrame());
const playing = (page: Page): Promise<boolean> => tandem(page, (t) => t.session.player.getState().playing);
/** Every clip by its name, where it starts and how long it is. */
const film = (page: Page): Promise<string[]> =>
  tandem(page, (t) =>
    Object.values(t.session.store.get().clips)
      .map((c: any) => `${c.name} ${c.start}+${c.duration}`)
      .sort(),
  );
const selected = (page: Page): Promise<string[]> =>
  tandem(page, (t) => t.ui.getState().selection.map((id: string) => t.session.store.get().clips[id].name));
const clip = (page: Page, name: string): Locator => page.locator('.clip', { hasText: name }).first();

/** The fingers of somebody at `page`. */
async function fingers(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at: Point[] = []) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at.map(([x, y], id) => ({ x, y, id })) });
  return {
    down: (...at: Point[]) => touch('touchStart', at),
    move: (...at: Point[]) => touch('touchMove', at),
    up: () => touch('touchEnd'),
    async tap(at: Point): Promise<void> {
      await touch('touchStart', [at]);
      await touch('touchEnd');
    },
    /** From one place to another, after a rest of `rest` milliseconds at the first. */
    async drag([x, y]: Point, [dx, dy]: Point, rest = 0): Promise<void> {
      await touch('touchStart', [[x, y]]);
      if (rest) await page.waitForTimeout(rest);
      for (let i = 1; i <= 10; i++) {
        await touch('touchMove', [[x + (dx * i) / 10, y + (dy * i) / 10]]);
        await page.waitForTimeout(16);
      }
      await touch('touchEnd');
    },
  };
}

/** Long enough on a selected clip to have it in hand, and too short for the menu. */
const HELD = 280;

/** The middle of a clip, or the place `from` pixels in from its left end. */
async function on(page: Page, name: string, from?: number): Promise<Point> {
  const { x, y, width, height } = (await clip(page, name).boundingBox())!;
  return [x + (from ?? width / 2), y + height / 2];
}

/** What went wrong, apart from the server that is not there. */
const faults = (errors: string[]): string[] => errors.filter((e) => !e.includes('Failed to load resource'));

/** A phone with the sample film in it, which nobody else has. */
async function start(page: Page): Promise<string[]> {
  const errors = trackErrors(page);
  await noReloads(page);
  await page.route('**/api/health', (route) => route.abort());
  await page.goto('/');
  await page.getByRole('button', { name: 'Look around anyway' }).tap();
  await page.locator('.starter').first().tap();
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
  // Neither a file to drop nor a space bar to press is spoken of.
  await expect(page.locator('.tl')).toContainText('Add videos, pictures, sound or a title from the library.');
  const said = await tandem(page, async (t) => {
    await t.cmd.loadSample();
    return [...document.querySelectorAll('.toast')].map((el) => el.textContent);
  });
  expect(said).toEqual(['Sample project loaded']);
  await expect.poll(async () => (await film(page)).length, { timeout: 60_000 }).toBe(5);
  await expect(clip(page, 'aurora.mp4')).toBeVisible();
  return errors;
}

/** What reaches out of the window sideways, by its class. */
const wider = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const out = [
      ...document.querySelectorAll<HTMLElement>('.app *, .dialog, .dialog *, .popover, .popover *'),
    ]
      .filter((el) => {
        const { left, right, width } = el.getBoundingClientRect();
        if (!width || (left >= -0.5 && right <= innerWidth + 0.5)) return false;
        // The film goes on past the edges of the timeline, and some words are only read out.
        return !el.closest('.lanes, .ruler, .viewer__stage, .conn__words');
      })
      .map((el) => el.className.toString() || el.tagName);
    if (document.documentElement.scrollWidth > innerWidth) out.push('the page');
    return [...new Set(out)];
  });

test.describe('somebody who opens a link on a phone', () => {
  test('watches the film and writes at the moment they see', async ({ browser }) => {
    const mia = await owner(browser, 'Mia');
    await addTitle(mia.page, 'Hello', 0);
    await tandem(mia.page, (t) => {
      const { user } = t.session.getMeta();
      t.session.review.add({
        frame: 40,
        text: 'Is this too long?',
        authorId: user.id,
        authorName: user.name,
        authorColor: user.color,
      });
    });
    const ben = await joins(browser, mia.page, 'Ben', 'commenter', {
      ...PHONE,
      storageState: { cookies: [], origins: [] },
    });
    const { page } = ben;
    // Nothing stands in the way, and what they came for is open.
    await expect(page.locator('.screen')).toHaveCount(0);
    await expect(dockTab(page, 'Comments')).toHaveAttribute('aria-selected', 'true');
    const row = page.getByRole('region', { name: 'About this project' });
    await expect(row).toContainText(
      'shared by Mia. Watch the film and write what you think. Each comment stays at its moment.',
    );
    await row.getByRole('button', { name: 'Got it' }).tap();
    await expect(row).toHaveCount(0);
    const picture = page.locator('.viewer__frame');
    await expect.poll(async () => (await picture.boundingBox())!.width).toBeGreaterThanOrEqual(388);
    await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeInViewport({ ratio: 1 });

    // The picture is the largest button there is.
    await page.evaluate(() => {
      const asked: string[] = ((window as any).__awake = []);
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          request: async () => {
            asked.push('on');
            return Object.assign(new EventTarget(), { release: async () => void asked.push('off') });
          },
        },
      });
    });
    await picture.tap();
    await expect.poll(() => playing(page)).toBe(true);
    await expect.poll(() => page.evaluate(() => (window as any).__awake)).toEqual(['on']);
    await picture.tap();
    await expect.poll(() => playing(page)).toBe(false);
    await expect.poll(() => page.evaluate(() => (window as any).__awake)).toEqual(['on', 'off']);

    await tandem(page, (t) => t.cmd.seek(25));
    const box = page.getByRole('textbox', { name: 'Comment at the playhead' });
    await box.tap();
    await page.keyboard.type('Lovely.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('And the music too.');
    await expect(box).toHaveValue('Lovely.\nAnd the music too.');
    await page.getByRole('button', { name: 'Comment', exact: true }).tap();
    await expect(box).toHaveValue('');
    await expect
      .poll(() =>
        tandem(mia.page, (t) => t.session.review.get().map((c: any) => [c.frame, c.authorName, c.text])),
      )
      .toContainEqual([25, 'Ben', 'Lovely.\nAnd the music too.']);

    // What Mia wrote takes them there, and stands still.
    await box.evaluate((el: HTMLElement) => el.blur());
    await picture.tap();
    await expect.poll(() => playing(page)).toBe(true);
    await page.getByText('Is this too long?').tap();
    await expect.poll(() => playing(page)).toBe(false);
    expect(await frame(page)).toBe(40);

    // Who else is here, and what they see.
    await tandem(mia.page, (t) => t.cmd.seek(12));
    const here = page.getByRole('button', { name: 'Here now: 1 person' });
    await here.tap();
    await menuEntry(page, /^Mia, at 0:00/).tap();
    await expect.poll(() => frame(page)).toBe(12);
    await here.tap();
    await expect(menuEntry(page, 'Your name: Ben…')).toBeVisible();
    await page.keyboard.press('Escape');
    expect(await wider(page)).toEqual([]);
    expect([...mia.errors, ...ben.errors]).toEqual([]);
    await ben.leave();
    await mia.leave();
  });

  test('may only watch, and is offered nothing that would change it', async ({ browser }) => {
    const mia = await owner(browser, 'Mia');
    await addTitle(mia.page, 'Hello', 0);
    const ben = await joins(browser, mia.page, 'Ben', 'viewer', PHONE);
    const { page } = ben;
    await expect(page.getByRole('button', { name: /^(Undo|Redo)$/ })).toHaveCount(0);
    await dockTab(page, 'Timeline').tap();
    const bar = page.locator('.touchbar');
    await expect(bar.getByRole('button')).toHaveCount(3);
    await expect(bar.getByRole('button', { name: 'Fit timeline' })).toBeVisible();
    const finger = await fingers(page);
    // A title goes by what it says.
    await finger.tap(await on(page, 'Hello'));
    await expect.poll(() => selected(page)).toEqual(['Title']);
    const before = await film(page);
    await finger.drag(await on(page, 'Hello'), [80, 0], HELD);
    expect(await film(page)).toEqual(before);
    await expect(page.locator('.lanes')).not.toHaveAttribute('data-held');
    expect([...mia.errors, ...ben.errors]).toEqual([]);
    await ben.leave();
    await mia.leave();
  });

  test('may edit, and takes the link along to a computer', async ({ browser }) => {
    const mia = await owner(browser, 'Mia');
    await tandem(mia.page, (t) => t.cmd.renameProject('Holiday film'));
    const ben = await joins(browser, mia.page, 'Ben', 'editor', {
      ...PHONE,
      storageState: { cookies: [], origins: [] },
    });
    const { page } = ben;
    await expect(dockTab(page, 'Timeline')).toHaveAttribute('aria-selected', 'true');
    const row = page.getByRole('region', { name: 'About this project' });
    await expect(row).toContainText(
      'On a phone you can watch, write comments and make plain cuts. For colour, sound and export, open the link on a computer.',
    );
    await page.evaluate(() => {
      (navigator as any).share = async (what: unknown) => void ((window as any).__sent = what);
    });
    await row.getByRole('button', { name: 'Send the link to myself' }).tap();
    // The address of the page has lost its key by then. What is sent opens the project.
    await expect
      .poll(() => page.evaluate(() => (window as any).__sent?.url ?? ''))
      .toMatch(/#\/p\/[\w-]+\?t=./);
    expect(page.url()).not.toContain('t=');
    const own = await browser.newContext();
    const computer = await own.newPage();
    await computer.goto(await page.evaluate(() => (window as any).__sent.url));
    await expect(computer.getByRole('textbox', { name: 'Project name' })).toHaveValue('Holiday film');
    await own.close();
    // Its projects are on the first page from then on, and a phone without any is told what this is.
    await page.goto('/');
    await expect(page.locator('.screen')).toHaveCount(0);
    await expect(page.getByText('Holiday film')).toBeVisible();
    await ben.leave();
    await mia.leave();
  });
});

test.describe('a finger on the timeline', () => {
  test.use(PHONE);

  test('selects, moves, trims, splits and deletes, and each is one step back', async ({ page }) => {
    test.setTimeout(180_000);
    const errors = await start(page);
    const finger = await fingers(page);
    const whole = await film(page);
    const back = async () => {
      // A notice of something that went with it has an `Undo` of its own.
      await page.getByRole('button', { name: 'Undo', exact: true }).first().tap();
      await expect.poll(() => film(page)).toEqual(whole);
    };
    const at = async (name: string) => (await film(page)).find((c) => c.startsWith(name))!.split(' ')[1];

    // Nothing is in hand yet, and the bar says what to do first.
    const bar = page.locator('.touchbar');
    const { x: dx, y: dy } = (await bar.getByRole('button', { name: 'Delete', exact: true }).boundingBox())!;
    await finger.tap([dx + 20, dy + 20]);
    await expect(page.getByRole('tooltip')).toContainText('Tap a clip first.');
    expect(await film(page)).toEqual(whole);
    await finger.tap(await on(page, 'aurora.mp4'));
    await expect.poll(() => selected(page)).toEqual(['aurora.mp4']);

    // Held for a moment it comes along, and says so.
    const [x, y] = await on(page, 'aurora.mp4');
    await finger.down([x, y]);
    await expect(page.locator('.lanes')).toHaveAttribute('data-held', '');
    for (let i = 1; i <= 10; i++) await finger.move([x + 8 * i, y]);
    await finger.up();
    await expect(page.locator('.lanes')).not.toHaveAttribute('data-held');
    await expect.poll(() => at('aurora')).toMatch(/^3\d\d\+120$/);
    await back();

    // Over another clip it says what becomes of that one, and names no key to somebody who has none.
    await finger.down(await on(page, 'aurora.mp4'));
    await expect(page.locator('.lanes')).toHaveAttribute('data-held', '');
    for (let i = 1; i <= 10; i++) await finger.move([x - 6 * i, y]);
    await expect(page.locator('.drop-mode')).toHaveText('Overwrite');
    await expect(page.locator('.drop-mode')).not.toHaveAttribute('data-or');
    await finger.up();
    await back();

    // By its end it gets shorter.
    const { width } = (await clip(page, 'aurora.mp4').boundingBox())!;
    await finger.drag(await on(page, 'aurora.mp4', width - 5), [-30, 0], HELD);
    await expect.poll(() => at('aurora')).toMatch(/^240\+(?!120)\d+$/);
    await back();
    await finger.drag(await on(page, 'aurora.mp4', 5), [30, 0], HELD);
    await expect.poll(() => at('aurora')).toMatch(/^2(?!40)\d\d\+(?!120)\d+$/);
    await back();

    await tandem(page, (t) => t.cmd.seek(300));
    await bar.getByRole('button', { name: 'Split at playhead' }).tap();
    await expect
      .poll(async () => (await film(page)).filter((c) => c.startsWith('aurora')))
      .toEqual(['aurora.mp4 240+60', 'aurora.mp4 300+60']);
    await back();

    await finger.tap(await on(page, 'fractal.mp4'));
    await expect.poll(() => selected(page)).toEqual(['fractal.mp4']);
    await bar.getByRole('button', { name: 'Ripple delete' }).tap();
    await expect.poll(() => at('aurora')).toBe('120+120');
    await back();
    await finger.tap(await on(page, 'fractal.mp4'));
    await bar.getByRole('button', { name: 'Delete', exact: true }).tap();
    await expect.poll(async () => (await film(page)).length).toBe(4);
    await back();

    // Where there is nothing, the playhead goes there and nothing is selected.
    await finger.tap(await on(page, 'aurora.mp4'));
    const { x: left, y: top, width: wide } = (await page.locator('.lanes').boundingBox())!;
    await finger.tap([left + wide - 30, top + 20]);
    await expect.poll(() => selected(page)).toEqual([]);
    expect(await frame(page)).toBeGreaterThan(360);
    expect(faults(errors)).toEqual([]);
  });

  test('looks through the film without changing it', async ({ page }) => {
    const errors = await start(page);
    const finger = await fingers(page);
    const whole = await film(page);
    const view = () => tandem(page, (t) => ({ x: t.ui.getState().scrollX, ppf: t.ui.getState().ppf }));
    const fitted = await view();
    // Two fingers that go apart: what is between them stays between them.
    const middle = 210;
    const { x: left } = (await page.locator('.lanes').boundingBox())!;
    const y = (await on(page, 'dusk.mp4'))[1];
    const under = (v: { x: number; ppf: number }) => (v.x + middle - left) / v.ppf;
    await finger.down([middle - 40, y]);
    await finger.down([middle - 40, y], [middle + 40, y]);
    for (let i = 1; i <= 10; i++) {
      await finger.move([middle - 40 - 6 * i, y], [middle + 40 + 6 * i, y]);
      await page.waitForTimeout(16);
    }
    await finger.up();
    const near = await view();
    expect(near.ppf / fitted.ppf).toBeGreaterThan(2);
    expect(near.ppf / fitted.ppf).toBeLessThan(3);
    expect(Math.abs(under(near) - under(fitted))).toBeLessThan(6);
    expect(await selected(page)).toEqual([]);

    // One finger takes the view along, from a clip that is not selected however long it rests there, and
    // from one that is selected when it does not rest.
    for (const first of [false, true]) {
      const from: Point = [200, y];
      if (first) await finger.tap(from);
      await tandem(page, (t) => t.ui.getState().set({ scrollX: 100 }));
      await finger.drag(from, [-70, 0], first ? 0 : HELD);
      expect((await view()).x).toBeGreaterThan(130);
      await expect(page.locator('.lanes')).not.toHaveAttribute('data-held');
    }
    expect(await film(page)).toEqual(whole);
    // The view glides on, and a button that is pressed meanwhile does what it is for.
    await finger.drag([200, y], [-90, 0]);
    await page.locator('.touchbar').getByRole('button', { name: 'More' }).tap();
    await expect(page.getByRole('menu')).toHaveCount(1);
    await page.keyboard.press('Escape');
    // A clip in hand that has gone nowhere is given back to a second finger.
    await tandem(page, (t) => t.cmd.zoomFit());
    await finger.tap(await on(page, 'aurora.mp4'));
    const at = await on(page, 'aurora.mp4');
    await finger.down(at);
    await expect(page.locator('.lanes')).toHaveAttribute('data-held', '');
    await finger.down(at, [at[0] - 120, at[1]]);
    await expect(page.locator('.lanes')).not.toHaveAttribute('data-held');
    await finger.move(at, [at[0] - 60, at[1]]);
    await finger.up();
    expect(await film(page)).toEqual(whole);
    expect((await view()).ppf).toBeLessThan(fitted.ppf);
    expect(faults(errors)).toEqual([]);
  });

  test('that rests opens the menu, once, with room for a finger in every row', async ({ page }) => {
    const errors = await start(page);
    const finger = await fingers(page);
    const whole = await film(page);
    await finger.down(await on(page, 'fractal.mp4'));
    const menu = page.getByRole('menu');
    await expect(menu).toHaveCount(1);
    // It has come up under the finger, which chooses nothing by being lifted.
    await finger.up();
    await page.waitForTimeout(400);
    await expect(menu).toHaveCount(1);
    expect(await film(page)).toEqual(whole);
    expect(await selected(page)).toEqual(['fractal.mp4']);
    const rows = await menu
      .locator('[role^="menuitem"]')
      .evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height));
    expect(Math.min(...rows)).toBeGreaterThanOrEqual(44);
    expect((await menu.boundingBox())!.width).toBeGreaterThan(360);
    // What a phone has no use for is not in it.
    await expect(menuEntry(page, 'Extend edit to playhead')).toHaveCount(0);

    await menuEntry(page, 'Speed').tap();
    await expect(page.getByRole('menuitemradio', { name: '200%' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Speed' }).tap();
    await expect(menuEntry(page, 'Duplicate')).toBeVisible();
    await menuEntry(page, 'Speed').tap();
    await page.getByRole('menuitemradio', { name: '200%' }).tap();
    await expect(menu).toHaveCount(0);
    await expect.poll(() => film(page)).toContain('fractal.mp4 120+60');

    // Beside it, the shade: a tap there puts the menu away and does nothing else.
    await finger.down(await on(page, 'dusk.mp4'));
    await expect(menu).toHaveCount(1);
    await finger.up();
    await finger.tap([195, 120]);
    await expect(menu).toHaveCount(0);
    expect(await playing(page)).toBe(false);
    expect(await selected(page)).toEqual(['dusk.mp4']);

    // The head of a track has the switches that a computer has beside its name.
    await page.getByRole('button', { name: /^Track V1/ }).tap();
    await menuEntry(page, 'Lock').tap();
    await expect(page.getByRole('button', { name: /^Track V1.*, locked$/ })).toBeVisible();
    await finger.drag(await on(page, 'dusk.mp4'), [60, 0], HELD);
    expect(await film(page)).toContain('dusk.mp4 0+120');
    // And with nothing selected, More is about the timeline.
    await tandem(page, (t) => t.ui.getState().clearSelection());
    await page.locator('.touchbar').getByRole('button', { name: 'More' }).tap();
    await expect(menuEntry(page, 'Snapping')).toHaveAttribute('aria-checked', 'true');
    await menuEntry(page, 'Add title').tap();
    await expect.poll(async () => (await film(page)).length).toBe(6);
    // A title is written in its field, and the keyboard of the phone lies over nothing.
    await expect(dockTab(page, 'Inspector')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('textbox', { name: 'Text content' })).toBeFocused();
    expect(faults(errors)).toEqual([]);
  });
});

/**
 * Three shots `v1` to `v3` with their sound `s1` to `s3`: a finger selects two of them, does something with
 * both, and is done.
 */
async function selectsSeveral(page: Page): Promise<void> {
  const finger = await fingers(page);
  const middle = async (id: string): Promise<Point> => {
    const { x, y, width, height } = (await page.locator(`[data-clip="${id}"]`).boundingBox())!;
    return [x + width / 2, y + height / 2];
  };
  const ids = (): Promise<string[]> => tandem(page, (t) => [...t.ui.getState().selection].sort());
  const starts = (): Promise<number[]> =>
    tandem(page, (t) => ['v1', 's1', 'v2', 's2'].map((id) => t.session.store.get().clips[id]?.start));
  const holds = async (id: string) => {
    await finger.down(await middle(id));
    await expect(page.getByRole('menu')).toHaveCount(1);
    await finger.up();
  };
  const line = page.getByRole('group', { name: 'Select several clips' });
  await expect(line).toHaveCount(0);

  // The menu of a held clip has it on top. The clip is selected with its sound, as with a click.
  await holds('v1');
  await expect(page.getByRole('menuitem').first()).toHaveText('Select several');
  await menuEntry(page, 'Select several').tap();
  await expect(line).toHaveText('2 clips selectedDone');

  // A tap adds a clip and what it is linked to, wherever it is taken from, and takes them away again.
  await finger.tap(await middle('s3'));
  await expect.poll(ids).toEqual(['s1', 's3', 'v1', 'v3']);
  await finger.tap(await middle('v2'));
  await expect(line).toContainText('6 clips selected');
  await finger.tap(await middle('v3'));
  await expect.poll(ids).toEqual(['s1', 's2', 'v1', 'v2']);

  // Beside the clips a tap moves the playhead, and a swipe the view: neither lets go of them.
  const { x, y } = (await page.locator('.lane[data-kind="video"]').first().boundingBox())!;
  await finger.tap([x + 60, y + 12]);
  await expect.poll(() => frame(page)).toBeGreaterThan(0);
  await finger.drag(await middle('v2'), [-40, 0]);
  await tandem(page, (t) => t.cmd.zoomFit());
  expect(await ids()).toEqual(['s1', 's2', 'v1', 'v2']);

  // Held a little longer than a tap, one of them brings the others along.
  expect(await starts()).toEqual([0, 0, 290, 290]);
  await tandem(page, (t) => t.ui.getState().set({ snapping: false }));
  await tandem(page, (t) => t.session.store.commit(['v3', 's3'].map((id) => ({ op: 'removeClip', id }))));
  await finger.drag(await middle('v2'), [40, 0], HELD);
  await expect.poll(async () => (await starts())[0]).toBeGreaterThan(0);
  const [first] = await starts();
  expect(await starts()).toEqual([first, first, 290 + first, 290 + first]);
  await expect(line).toBeVisible();

  // The menu is the one for all of them, and does not ask again.
  await holds('s2');
  await expect(menuEntry(page, 'Select several')).toHaveCount(0);
  await menuEntry(page, 'Sound').tap();
  await expect(menuEntry(page, 'Line up by sound')).toBeVisible();
  await page.keyboard.press('Escape');
  if (await page.getByRole('menu').count()) await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);

  // Done: they stay selected, and a tap is what it was.
  await line.getByRole('button', { name: 'Done' }).tap();
  await expect(line).toHaveCount(0);
  expect(await ids()).toEqual(['s1', 's2', 'v1', 'v2']);
  await finger.tap(await middle('v1'));
  await expect.poll(ids).toEqual(['s1', 'v1']);

  // The last one that is taken away ends it, and so does whatever leaves nothing selected.
  await holds('v1');
  await menuEntry(page, 'Select several').tap();
  await finger.tap(await middle('v1'));
  await expect(line).toHaveCount(0);
  await holds('v1');
  await menuEntry(page, 'Select several').tap();
  await finger.tap(await middle('s2'));
  await holds('v2');
  await menuEntry(page, /^Delete/).tap();
  await expect.poll(async () => (await starts()).some((at) => at !== undefined)).toBe(false);
  await expect(line).toHaveCount(0);

  // So does an undo, or somebody else, that takes the clips away: there is nothing left to add to.
  await tandem(page, (t) => t.cmd.undo());
  await holds('v1');
  await menuEntry(page, 'Select several').tap();
  await expect(line).toHaveText('2 clips selectedDone');
  await tandem(page, (t) => t.session.store.commit(['v1', 's1'].map((id) => ({ op: 'removeClip', id }))));
  await expect(line).toHaveCount(0);
  await finger.tap(await middle('v2'));
  await expect.poll(ids).toEqual(['s2', 'v2']);
}

test.describe('several clips on a phone', () => {
  test.use(PHONE);

  test('are selected with a finger, tap by tap', async ({ page }) => {
    const errors = trackErrors(page);
    await onPhone(page, quietFile().file);
    await selectsSeveral(page);
    expect(faults(errors)).toEqual([]);
  });
});

test.describe('several clips on a tablet', () => {
  test.use(TABLET);

  test('are selected with a finger, tap by tap', async ({ page }) => {
    const errors = trackErrors(page);
    await interview(page, quietFile().file);
    await selectsSeveral(page);
    expect(faults(errors)).toEqual([]);
  });
});

/**
 * An iPhone sends no `contextmenu`, and neither does the browser of these tests to a page that is touched. So
 * whatever opens here would open there.
 */
test.describe('a finger that rests', () => {
  /** Hold what `at` finds until its menu is there, which stays when the finger is lifted. */
  async function holds(page: Page, at: Locator, place?: Point): Promise<Locator> {
    const finger = await fingers(page);
    const menu = page.getByRole('menu');
    await expect(menu).toHaveCount(0);
    await at.scrollIntoViewIfNeeded();
    // A panel glides to its width as a workspace opens, and the finger would come down beside what it is for.
    let box = await at.boundingBox();
    await expect
      .poll(async () => {
        const before = box;
        await page.waitForTimeout(150);
        box = await at.boundingBox();
        return box !== null && box.x === before?.x && box.y === before.y;
      })
      .toBe(true);
    const { x, y, width, height } = box!;
    await finger.down(place ? [x + place[0], y + place[1]] : [x + width / 2, y + height / 2]);
    await expect(menu).toHaveCount(1);
    await finger.up();
    await page.waitForTimeout(300);
    await expect(menu).toHaveCount(1);
    return menu;
  }
  const away = async (page: Page) => {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
  };

  test.describe('on a tablet', () => {
    test.use(TABLET);

    test('opens every menu that the right button of a mouse opens', async ({ page }) => {
      const errors = trackErrors(page);
      await interview(page, quietFile().file);
      const starts = await film(page);

      const tile = page.locator('.asset', { hasText: 'testsrc-long.mp4' });
      await expect((await holds(page, tile, [30, 40])).getByRole('menuitem').first()).toHaveText(
        'Add to timeline',
      );
      await away(page);
      // The file is still in its place, and neither opened nor in the hand of anybody.
      await expect(page.locator('.source__screen')).toHaveCount(0);
      await expect(page.locator('.drag-ghost')).toHaveCount(0);

      const head = page.getByRole('group', { name: 'Track A1 Voice' });
      await holds(page, head, [60, 12]);
      await expect(menuEntry(page, 'Rename')).toBeVisible();
      await away(page);
      await holds(page, page.locator('.ruler'), [300, 14]);
      // Why an entry is off is said without a key, of which a phone has none.
      await expect(menuEntry(page, /^Copy as chapters/)).toHaveAccessibleDescription(
        'There are no markers yet.',
      );
      // In the menu there is none to ask for, and a row that is pressed slowly is pressed.
      const row = (await menuEntry(page, 'Add marker here').boundingBox())!;
      const finger = await fingers(page);
      await finger.down([row.x + 30, row.y + 10]);
      await page.waitForTimeout(700);
      await finger.up();
      await expect(page.getByRole('menu')).toHaveCount(0);
      const marks = () => tandem(page, (t) => Object.keys(t.session.store.get().markers).length);
      await expect.poll(marks).toBe(1);

      // On a button it is not a press of that button.
      await tandem(page, (t) => t.ui.getState().select(['v1']));
      const mark = page.getByRole('button', { name: 'Toggle keyframe for Rotation' });
      await holds(page, mark);
      await expect(menuEntry(page, 'Linear')).toBeVisible();
      await away(page);
      await expect(mark).toHaveAttribute('data-animated', 'false');

      // Nor does the level go where the finger rested.
      await tandem(page, (t) => t.cmd.openWorkspace('audio'));
      const fader = page.locator('.strip .fader').first();
      const sounds = () => tandem(page, (t) => JSON.stringify(t.session.store.get().tracks));
      const before = await sounds();
      await holds(page, fader, [20, 40]);
      await expect(menuEntry(page, /volume point/).first()).toBeVisible();
      await away(page);
      expect(await sounds()).toBe(before);
      const { x, y } = (await fader.boundingBox())!;
      // Later than a double-click, which would put it back to 0 dB.
      await page.waitForTimeout(400);
      await finger.tap([x + 20, y + 40]);
      await expect.poll(sounds).not.toBe(before);
      expect(await film(page)).toEqual(starts);

      // A card of a project on the first page.
      await page.goto('/');
      await holds(page, page.locator('.pcard').first());
      await expect(menuEntry(page, 'Duplicate')).toBeVisible();
      await away(page);
      await expect(page).toHaveURL(/\/$/);
      expect(faults(errors)).toEqual([]);
    });

    test('opens no longer menu of a clip than a mouse does', async ({ page }) => {
      await interview(page, quietFile().file);
      // The longest there is: a picture linked to its sound, with music under it whose beats are known.
      await tandem(page, (t) => {
        const { store } = t.session;
        const song = Object.values(store.get().assets).find((a: any) => a.name === 'Song.wav') as any;
        const beats = { at: [200, 700, 1200, 1700], ones: [0] };
        store.commit([{ op: 'updateAsset', id: song.id, patch: { beats } }]);
      });
      const menu = await holds(page, page.locator('[data-clip="v1"]'));
      const rows = await menu.getByRole('menuitem').or(menu.getByRole('menuitemcheckbox')).allInnerTexts();
      expect(rows[0]).toBe('Select several');
      expect(rows.some((row) => row.startsWith('Cut to the beat'))).toBe(true);
      // As many as `menus.spec.ts` allows.
      expect(rows.length).toBeLessThan(20);
      expect(await menu.getByRole('separator').count()).toBeLessThanOrEqual(4);
    });
  });

  test.describe('on a phone', () => {
    test.use(PHONE);

    test('opens one menu, also where the phone says by itself that it rests', async ({ page }) => {
      await start(page);
      await dockTab(page, 'Library').tap();
      const tile = page.locator('.asset', { hasText: 'aurora.mp4' });
      const { x, y } = (await tile.boundingBox())!;
      const at: Point = [x + 30, y + 40];
      /** What a phone sends that is not one of Apple. */
      const says = () =>
        page.evaluate(([x, y]) => {
          const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerType: 'touch' };
          return document.elementFromPoint(x, y)!.dispatchEvent(new PointerEvent('contextmenu', init));
        }, at);
      const finger = await fingers(page);
      const menu = page.getByRole('menu');
      await finger.down(at);
      await page.waitForTimeout(200);
      expect(await says()).toBe(false);
      await expect(menu).toHaveCount(1);
      await page.waitForTimeout(500);
      await finger.up();
      await expect(menu).toHaveCount(1);
      await expect(menuEntry(page, 'Add to timeline')).toBeVisible();
      await away(page);
      // Others say it as the finger is lifted, when the menu is there already.
      await holds(page, tile, [30, 40]);
      await says();
      await expect(menu).toHaveCount(1);
      await away(page);
    });

    test('is not one that looks through the library', async ({ page }) => {
      await start(page);
      const finger = await fingers(page);
      await tandem(page, (t) => t.ui.getState().select([]));
      await dockTab(page, 'Library').tap();
      await page.getByRole('tab', { name: 'Effects' }).tap();
      const tile = page.locator('.dock__body [data-tile]').first();
      const { x, y, width, height } = (await tile.boundingBox())!;
      const from: Point = [x + width / 2, y + height / 2];
      await finger.drag(from, [0, -90]);
      // Nothing hangs at the finger, and the next tap is not where something is dropped.
      await expect(page.locator('.drag-ghost')).toHaveCount(0);
      const whole = await tandem(page, (t) => JSON.stringify(t.session.store.get().clips));
      await dockTab(page, 'Timeline').tap();
      await finger.tap(await on(page, 'fractal.mp4'));
      await expect.poll(() => selected(page)).toEqual(['fractal.mp4']);
      expect(await tandem(page, (t) => JSON.stringify(t.session.store.get().clips))).toBe(whole);
      await expect(page.getByRole('menu')).toHaveCount(0);
    });
  });
});

test.describe('the panels of a phone', () => {
  test.use(PHONE);

  test('are tabs that fold away, and a file goes from the library to the timeline', async ({ page }) => {
    const errors = await start(page);
    const picture = async () => (await page.locator('.viewer__stage').boundingBox())!.height;
    const low = await picture();
    await dockTab(page, 'Timeline').tap();
    await expect(dockTab(page, 'Timeline')).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(picture).toBeGreaterThan(low * 2);
    await dockTab(page, 'Library').tap();
    await expect.poll(picture).toBe(low);

    // The plus is there without a mouse to find it with.
    const add = page.getByRole('button', { name: 'Add aurora.mp4 to timeline' });
    await expect(add).toHaveCSS('opacity', '1');
    await add.tap();
    await expect(dockTab(page, 'Timeline')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(async () => (await film(page)).length).toBe(6);
    expect(await selected(page)).toEqual(['aurora.mp4']);
    await page.getByRole('button', { name: 'Undo', exact: true }).tap();
    await expect.poll(async () => (await film(page)).length).toBe(5);

    // The panel is scrolled across a slider, which is moved by a finger that goes along it.
    await page.evaluate(() => {
      const t = (window as any).tandem;
      const c: any = Object.values(t.session.store.get().clips).find((c: any) => c.name === 'aurora.mp4');
      t.ui.getState().select([c.id]);
    });
    await dockTab(page, 'Inspector').tap();
    const finger = await fingers(page);
    const slider = page.locator('.slider', { has: page.getByRole('slider', { name: 'Scale' }) });
    const scale = () => page.getByRole('slider', { name: 'Scale' }).getAttribute('aria-valuenow');
    const { x, y, width, height } = (await slider.boundingBox())!;
    const was = await scale();
    await finger.drag([x + width * 0.7, y + height / 2], [0, -120]);
    await expect.poll(async () => (await slider.boundingBox())?.y ?? 0).toBeLessThan(y - 40);
    expect(await scale()).toBe(was);
    const now = (await slider.boundingBox())!;
    await finger.drag([x + width * 0.4, now.y + height / 2], [60, 0]);
    expect(await scale()).not.toBe(was);
    expect(faults(errors)).toEqual([]);
  });

  test('moves a picture slowly and puts it into a corner, with room for a finger', async ({ page }) => {
    const errors = await start(page);
    await page.evaluate(() => {
      const t = (window as any).tandem;
      const c: any = Object.values(t.session.store.get().clips).find((c: any) => c.name === 'aurora.mp4');
      t.ui.getState().select([c.id]);
    });
    const lies = () =>
      tandem(page, (t) => {
        const c: any = Object.values(t.session.store.get().clips).find((c: any) => c.name === 'aurora.mp4');
        return { x: c.x, y: c.y, moves: Object.keys(c.keyframes).length };
      });
    await dockTab(page, 'Inspector').tap();
    await page.getByRole('button', { name: 'Arrange & Move' }).tap();
    const ways = page.locator('.way');
    await expect(ways).toHaveCount(9);
    const small = await ways.evaluateAll((all) =>
      all.map((e) => e.getBoundingClientRect()).filter((b) => b.width < 44 || b.height < 44),
    );
    expect(small).toEqual([]);
    await ways.filter({ hasText: 'Zoom in' }).tap();
    expect((await lies()).moves).toBe(4);
    await ways.filter({ hasText: 'In the corner' }).tap();
    await page.getByRole('button', { name: 'Top right' }).tap();
    const { x, y, moves } = await lies();
    expect(x > 0.2 && y < -0.2 && moves === 0).toBe(true);
    expect(faults(errors)).toEqual([]);
  });

  test('and its dialogs keep to the width of the screen, upright and sideways', async ({ page }) => {
    test.setTimeout(180_000);
    const errors = await start(page);
    for (const size of [UPRIGHT, { width: 360, height: 640 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(size);
      const across = `${size.width}`;
      await expect(page.locator('.app')).toHaveAttribute(
        'data-form',
        size.width > size.height ? 'beside' : 'one',
      );
      for (const tab of ['Library', 'Inspector', 'Comments', 'Timeline']) {
        await dockTab(page, tab).tap();
        await expect(dockTab(page, tab)).toHaveAttribute('aria-selected', 'true');
        await expect.poll(() => wider(page), `${across}, ${tab}`).toEqual([]);
        // Whatever is typed into has letters that an iPhone does not zoom the page for.
        const small = await page
          .locator('.dock__body')
          .locator('input:not([type="checkbox"], [type="range"], [type="color"]), textarea')
          .evaluateAll((all) => all.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16).length);
        expect(small, `${across}, ${tab}`).toBe(0);
      }
      for (const dialog of ['share', 'profile', 'project', 'versions']) {
        await page.evaluate((dialog) => (window as any).tandem.ui.getState().set({ dialog }), dialog);
        await expect(page.getByRole('dialog')).toBeVisible();
        await expect.poll(() => wider(page), `${across}, ${dialog}`).toEqual([]);
        await page.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: null }));
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
      await page.getByRole('button', { name: 'Menu', exact: true }).tap();
      await expect(menuEntry(page, 'Import media…')).toBeVisible();
      for (const gone of ['Export…', 'Export frame', 'Keyboard shortcuts', 'Command palette'])
        await expect(menuEntry(page, gone), gone).toHaveCount(0);
      expect(await wider(page), `${across}, menu`).toEqual([]);
      await page.keyboard.press('Escape');
    }
    // A colour that was graded elsewhere stays, and the workspace for it is a computer's.
    await tandem(page, (t) => t.ui.getState().set({ workspace: 'color' }));
    await expect(page.locator('.app')).toHaveAttribute('data-workspace', 'edit');
    expect(faults(errors)).toEqual([]);
  });

  test('leave the page to the picture in full screen, and the buttons come at a tap', async ({ page }) => {
    const errors = await start(page);
    // As on an iPhone, where a page has no full screen to give.
    await page.evaluate(() =>
      Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false }),
    );
    await tandem(page, (t) => t.cmd.seek(0));
    await page.getByRole('button', { name: 'Full screen' }).tap();
    const viewer = page.locator('.panel--viewer');
    await expect.poll(async () => await viewer.boundingBox()).toEqual({ x: 0, y: 0, ...UPRIGHT });
    for (const gone of ['.topbar', '.dock']) await expect(page.locator(gone)).toBeHidden();
    const row = page.locator('.transport');
    const leave = page.getByRole('button', { name: 'Leave full screen' });
    // Standing still the buttons are there. While it plays they go, and a tap has them back.
    await expect(leave).toBeInViewport({ ratio: 1 });
    await page.locator('.viewer__stage').tap({ position: { x: 195, y: 200 } });
    await expect.poll(() => playing(page)).toBe(true);
    await expect(row).toHaveCSS('opacity', '0', { timeout: 6000 });
    await page.locator('.viewer__stage').tap({ position: { x: 195, y: 200 } });
    await expect(row).toHaveCSS('opacity', '1');
    await expect.poll(() => playing(page)).toBe(false);
    await leave.tap();
    await expect(page.locator('.topbar')).toBeVisible();
    await expect(page.locator('.dock')).toBeVisible();
    expect(faults(errors)).toEqual([]);
  });

  test('have their notices above the tabs, and no tooltip under a finger', async ({ page }) => {
    await start(page);
    await page.locator('.touchbar').getByRole('button', { name: 'Zoom in' }).tap();
    await tandem(page, (t) => t.cmd.loadSample());
    const said = notice(page, 'Sample files added to the library');
    await expect(said.last()).toBeVisible();
    const tabs = (await page.locator('.dock__bar').boundingBox())!;
    const { y, height } = (await said.last().boundingBox())!;
    expect(y + height).toBeLessThan(tabs.y);
    expect(y).toBeGreaterThan(tabs.y - 200);
    // A window that changes under a finger makes the browser send the events of a mouse.
    await page.locator('.touchbar').getByRole('button', { name: 'Zoom out' }).tap();
    await page
      .locator('.touchbar')
      .getByRole('button', { name: 'Zoom out' })
      .dispatchEvent('pointerover', { bubbles: true, pointerType: 'mouse' });
    await page.waitForTimeout(900);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
  });
});
