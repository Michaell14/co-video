import { expect, test, type Locator, type Page } from '@playwright/test';
import { menuEntry, noReloads, submenu } from './helpers';

/** The heads of the tracks: their names, the column they stand in, and how high the tracks are. */

const tandem = <T>(page: Page, fn: (t: any) => T): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.tandem)`) as Promise<T>;

/** The sample in a project of this browser alone, in a window of a usual size. */
async function sample(page: Page, width = 1366, height = 650): Promise<void> {
  await page.setViewportSize({ width, height });
  await noReloads(page);
  await page.route('**/api/health', (route) => route.abort());
  await page.context().routeWebSocket(/\/\?token=/, () => {});
  await page.goto('/');
  await page.locator('.starter').first().click();
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
  await tandem(page, (t) => void t.cmd.loadSample());
  await expect
    .poll(() => tandem(page, (t) => Object.keys(t.session.store.get().clips).length), { timeout: 60_000 })
    .toBe(5);
}

const head = (page: Page, tag: string): Locator =>
  page.locator('.th').filter({ has: page.locator('.th__tag', { hasText: tag }) });

/** What the tracks are called, by their place. */
const names = (page: Page): Promise<string[]> =>
  tandem(page, (t) =>
    (Object.values(t.session.store.get().tracks) as any[])
      .sort((a, b) => (a.kind === b.kind ? a.order - b.order : a.kind < b.kind ? 1 : -1))
      .map((track) => track.name),
  );

async function name(page: Page, tracks: Record<string, string>): Promise<void> {
  await page.evaluate((tracks) => {
    const { store } = (window as any).tandem.session;
    store.commit(
      (Object.values(store.get().tracks) as any[]).map((t) => ({
        op: 'updateTrack',
        id: t.id,
        patch: { name: tracks[`${t.kind === 'video' ? 'V' : 'A'}${t.order + 1}`] ?? '' },
      })),
    );
  }, tracks);
}

const heights = (page: Page): Promise<number[]> =>
  page.locator('.th').evaluateAll((all) => all.map((th) => (th as HTMLElement).offsetHeight));

/** How far down the lanes can be scrolled. */
const scrolls = (page: Page): Promise<number> =>
  page.locator('.tl__body').evaluate((el) => el.scrollHeight - el.clientHeight);

test('all four tracks of a small project are in view, and the wheel goes along the film', async ({
  page,
}) => {
  await sample(page);
  for (const [width, height, drawn] of [
    [1024, 600, [42, 42, 34, 28]],
    [1280, 593, [42, 42, 34, 28]],
    [1366, 650, [42, 42, 34, 28]],
    [1440, 900, [60, 60, 48, 28]],
    [1920, 1080, [64, 64, 52, 52]],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => heights(page), `${width}x${height}`).toEqual(drawn);
    expect(await scrolls(page), `${width}x${height}`).toBe(0);
    await expect(head(page, 'A2')).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 1366, height: 650 });
  await tandem(page, (t) => t.cmd.zoom(3));
  const at = () => tandem(page, (t) => t.ui.getState().scrollX);
  const before = await at();
  await page.locator('.tl__lanes').hover();
  await page.mouse.wheel(0, 240);
  await expect.poll(at).toBeGreaterThan(before);
  // Nothing of it is written: the project says nothing of a height.
  expect(
    await tandem(page, (t) =>
      (Object.values(t.session.store.get().tracks) as any[]).map((track) => track.height).sort(),
    ),
  ).toEqual([52, 52, 64, 64]);
});

test('no lane moves under a clip that is carried, nor beside an edge that is held', async ({ page }) => {
  // High enough that the others have something to give for a track that is made higher.
  await sample(page, 1440, 900);
  await expect.poll(() => heights(page)).toEqual([60, 60, 48, 28]);
  const [v2, v1, a1, a2] = await heights(page);
  const edge = (await head(page, 'V1').locator('.th__resize').boundingBox())!;
  await page.mouse.move(edge.x + 30, edge.y + 3);
  await page.mouse.down();
  // The usual height is the one that stands for none. A drag never ends on it.
  await page.mouse.move(edge.x + 30, edge.y + 3 + (64 - v1));
  await expect.poll(() => heights(page)).toEqual([v2, 65, a1, a2]);
  // It began at the height that was drawn, and the others keep theirs until it is let go of.
  await page.mouse.move(edge.x + 30, edge.y + 43, { steps: 5 });
  await expect.poll(() => heights(page)).toEqual([v2, v1 + 40, a1, a2]);
  await page.mouse.up();
  const after = [42, v1 + 40, 34, 28];
  await expect.poll(() => heights(page)).toEqual(after);
  // One step takes all of it back, and a double-click on the edge lets it suit the window again.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => heights(page)).toEqual([v2, v1, a1, a2]);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => heights(page)).toEqual(after);
  await head(page, 'V1').locator('.th__resize').dblclick();
  await expect.poll(() => heights(page)).toEqual([v2, v1, a1, a2]);

  // The empty track gets a clip only when it is let go of there.
  const clip = page.locator('.clip', { hasText: 'pulse' });
  const from = (await clip.boundingBox())!;
  const to = (await page.locator('.lane').last().boundingBox())!;
  // By its name: what lies over the sound itself is the line of its volume.
  await page.mouse.move(from.x + 30, from.y + 9);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, to.y + 14, { steps: 8 });
  expect(await heights(page)).toEqual([v2, v1, a1, a2]);
  await page.mouse.up();
  await expect.poll(() => heights(page)).toEqual([v2, v1, a2, a1]);
});

test('a height can be chosen in the menu of the track', async ({ page }) => {
  await sample(page);
  const choose = async (height: string) => {
    await head(page, 'A1').getByRole('button').first().focus();
    await page.keyboard.press('Shift+F10');
    await head(page, 'A1').click({ button: 'right', position: { x: 12, y: 8 } });
    await submenu(page, 'Height');
    await expect(page.getByRole('menuitemradio', { checked: true })).toHaveCount(1);
    await menuEntry(page, height).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
  };
  await choose('High');
  await expect.poll(async () => (await heights(page))[2]).toBe(120);
  await choose('Low');
  await expect.poll(async () => (await heights(page))[2]).toBe(36);
  await choose('Suits the window');
  await expect.poll(async () => (await heights(page))[2]).toBe(34);
});

test('long names are read beside their buttons', async ({ page }) => {
  await sample(page);
  await name(page, {
    V2: 'Interview titles and names',
    V1: 'Interview Anna and Ben, wide',
    A1: 'Dialogue Anna lavalier',
    A2: 'Music and atmosphere',
  });
  for (const [width, height, two] of [
    [1366, 650, ['V2', 'V1']],
    [1440, 900, ['V2', 'V1', 'A1']],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('.th[data-two]')).toHaveCount(two.length);
    for (const tag of ['V2', 'V1', 'A1', 'A2']) {
      const { title, buttons, box, size } = await head(page, tag).evaluate((th) => {
        const of = (el: Element) => el.getBoundingClientRect().toJSON() as DOMRect;
        const named = th.querySelector('.th__name')!;
        return {
          title: of(named),
          buttons: of(th.querySelector('.th__buttons')!),
          box: of(th),
          size: getComputedStyle(named).fontSize,
        };
      });
      const where = `${tag} at ${width}`;
      if ((two as readonly string[]).includes(tag)) {
        expect(title.width, where).toBeGreaterThanOrEqual(120);
        expect(title.bottom, where).toBeLessThanOrEqual(buttons.top + 0.5);
      } else expect(title.right, where).toBeLessThanOrEqual(buttons.left);
      expect(buttons.bottom, where).toBeLessThanOrEqual(box.bottom + 0.5);
      expect(title.top, where).toBeGreaterThanOrEqual(box.top - 0.5);
      expect(buttons.right, where).toBeLessThanOrEqual(box.right);
      expect(size, where).toBe('12px');
    }
  }
});

test('a name is typed on a line of its own, and kept, given up or taken away', async ({ page }) => {
  await sample(page);
  const field = page.getByRole('textbox', { name: 'Track name' });
  // In a low lane the buttons make room for it.
  const low = head(page, 'A2');
  await low.locator('.th__tag').hover();
  await expect(page.getByRole('tooltip')).toHaveText('Double-click to name this track.');
  await low.locator('.th__tag').dblclick();
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('placeholder', 'A2');
  expect((await field.boundingBox())!.width).toBeGreaterThanOrEqual(100);
  await page.keyboard.type('Music');
  await page.keyboard.press('Enter');
  await expect.poll(() => names(page)).toEqual(['', '', '', 'Music']);
  await low.locator('.th__name').dblclick();
  await page.keyboard.type('Oops');
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  expect(await names(page)).toEqual(['', '', '', 'Music']);

  // From the keyboard: F2 on any button of the head, and Tab goes on to its first.
  const lock = low.getByRole('button').last();
  await page.keyboard.press('Shift');
  await lock.focus();
  await page.keyboard.press('F2');
  await expect(field).toBeFocused();
  expect(await field.evaluate((el: HTMLInputElement) => el.selectionEnd)).toBe(5);
  await page.keyboard.type('Atmosphere');
  await page.keyboard.press('Enter');
  await expect(lock).toBeFocused();
  await page.keyboard.press('F2');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Tab');
  await expect(low.getByRole('button').first()).toBeFocused();
  expect(await names(page)).toEqual(['', '', '', '']);
  // Called by its place it has no name of its own.
  await page.keyboard.press('F2');
  await page.keyboard.type('A2');
  await page.keyboard.press('Enter');
  expect(await names(page)).toEqual(['', '', '', '']);
});

test('the column of the names is as wide as somebody makes it, and all that stands beside it goes along', async ({
  page,
}) => {
  await sample(page);
  await name(page, { V1: 'Interview Anna and Ben, wide' });
  const edge = page.getByRole('separator', { name: 'Width of the track names' });
  const places = () =>
    page.evaluate(() => {
      const { left } = document.querySelector('.tl__main')!.getBoundingClientRect();
      const x = (sel: string) => Math.round(document.querySelector(sel)!.getBoundingClientRect().left - left);
      // The playhead is at frame 0, and its line in the middle of its head.
      const { left: from, width } = document.querySelector('.tl__main > .playhead')!.getBoundingClientRect();
      return {
        ruler: x('.ruler'),
        lanes: x('.tl__lanes'),
        playhead: Math.round(from + width / 2 - left),
        track: x('.tl__scrolltrack'),
      };
    });
  const isAt = async (width: number) => {
    await expect(edge).toHaveAttribute('aria-valuenow', String(width));
    const { playhead, ...rest } = await places();
    expect(rest).toEqual({ ruler: width, lanes: width, track: width });
    expect(Math.abs(playhead - width)).toBeLessThanOrEqual(1);
  };
  await tandem(page, (t) => t.cmd.seek(0));
  await tandem(page, (t) => t.cmd.zoom(3));
  await tandem(page, (t) => t.ui.getState().set({ scrollX: 0 }));
  await isAt(184);

  // What stands at the beginning of the film can be taken hold of all the same.
  const box = (await edge.boundingBox())!;
  const lanes = (await page.locator('.tl__lanes').boundingBox())!;
  expect(box.x + box.width).toBe(lanes.x);
  await page.mouse.move(box.x + 3, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 79, box.y + 60, { steps: 4 });
  await page.mouse.up();
  await isAt(260);
  const long = head(page, 'V1').locator('.th__name');
  expect(await long.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);

  await edge.focus();
  await page.keyboard.press('ArrowRight');
  await isAt(268);
  await page.keyboard.press('Shift+ArrowLeft');
  await isAt(236);
  await page.keyboard.press('End');
  await isAt(320);
  await page.keyboard.press('Home');
  await isAt(132);
  await page.keyboard.press('Shift+ArrowRight');
  await isAt(164);

  // It is kept for the next time, for all projects.
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage['tandem.ui.v1']).headerWidth))
    .toBe(164);
  await page.reload();
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
  await expect(edge).toHaveAttribute('aria-valuenow', '164');
  await edge.dblclick();
  await expect(edge).toHaveAttribute('aria-valuenow', '184');
  // A small window gives them less, and the command that puts the panels back is for them as well.
  await page.setViewportSize({ width: 1024, height: 600 });
  await expect(edge).toHaveAttribute('aria-valuenow', '148');
  await edge.focus();
  await page.keyboard.press('ArrowRight');
  await expect(edge).toHaveAttribute('aria-valuenow', '156');
  await tandem(page, (t) => t.cmd.resetPanels());
  await expect(edge).toHaveAttribute('aria-valuenow', '148');
});

test('a low lane shows what its clip is called and how loud it is', async ({ page }) => {
  await sample(page);
  const label = page.locator('.clip[data-type="audio"] .clip__label');
  // White on its own ground, and not on whatever the sound draws there.
  const contrast = await label.evaluate((el) => {
    const canvas = document.createElement('canvas').getContext('2d')!;
    const light = (colour: string): number => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = colour;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      if (a < 255) return 1;
      const part = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
    };
    const { color, backgroundColor } = getComputedStyle(el);
    const [a, b] = [light(color), light(backgroundColor)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  expect((await label.boundingBox())!.width).toBeLessThan(140);
  const meter = head(page, 'A1').locator('.th__meter');
  expect((await meter.boundingBox())!.height).toBe(3);
  await tandem(page, (t) => t.session.player.play());
  await expect
    .poll(() => meter.evaluate((el) => new DOMMatrix(getComputedStyle(el.firstElementChild!).transform).a))
    .toBeGreaterThan(0.1);
});
