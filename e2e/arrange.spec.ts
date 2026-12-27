import { expect, test, type Locator, type Page } from '@playwright/test';
import { dockTab, noReloads, submenu, trackErrors } from './helpers';

/**
 * Where the panels stand in windows of all sizes, for films of both kinds; the splitters between
 * them; and what goes on undisturbed while they move.
 */

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const tandem = <T>(page: Page, fn: (t: any) => T): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.tandem)`) as Promise<T>;
const setUI = (page: Page, patch: Record<string, unknown>): Promise<void> =>
  page.evaluate((patch) => (window as any).tandem.ui.getState().set(patch), patch);
const panel = (page: Page, name: string): Locator => page.locator(`section[aria-label="${name}"]`);
const splitter = (page: Page, name: string): Locator => page.getByRole('separator', { name });
const workspace = (page: Page, name: string): Promise<void> =>
  page.locator('.topbar__center').getByRole('button', { name }).click();

/** A project of this browser alone, for a wide film or, with the second starter, an upright one. */
async function start(page: Page, film: 'wide' | 'upright' = 'wide', sample = true): Promise<void> {
  await noReloads(page);
  await page.route('**/api/health', (route) => route.abort());
  await page.goto('/');
  await page
    .locator('.starter')
    .nth(film === 'wide' ? 0 : 1)
    .click();
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
  if (!sample) return;
  await tandem(page, (t) => void t.cmd.loadSample());
  await expect
    .poll(() => tandem(page, (t) => Object.keys(t.session.store.get().clips).length), { timeout: 60_000 })
    .toBe(5);
}

/** Every box of the arrangement, once the panels stand still: they glide to their places. */
async function settled(page: Page): Promise<Record<string, Box>> {
  const read = () =>
    page.evaluate(() => {
      const grid = document.querySelector('.work__grid')!;
      const boxes: Record<string, { x: number; y: number; width: number; height: number }> = {};
      const add = (name: string, el: Element | null): void => {
        if (!el) return;
        const { x, y, width, height } = el.getBoundingClientRect();
        const round = (v: number) => Math.round(v * 10) / 10;
        boxes[name] = { x: round(x), y: round(y), width: round(width), height: round(height) };
      };
      for (const el of grid.querySelectorAll(':scope > section')) add(el.getAttribute('aria-label')!, el);
      add('picture', document.querySelector('.viewer__frame'));
      return { boxes, gliding: grid.getAnimations().length > 0 };
    });
  let last = '';
  await expect
    .poll(async () => {
      const { boxes, gliding } = await read();
      const now = JSON.stringify(boxes);
      const still = !gliding && now === last;
      last = now;
      return still;
    })
    .toBe(true);
  return JSON.parse(last);
}

/** Drag a splitter by `dx` and `dy`, taken hold of in its middle. */
async function drag(page: Page, handle: Locator, dx: number, dy = 0): Promise<void> {
  const b = (await handle.boundingBox())!;
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

test.describe('in every window', () => {
  for (const [film, windows] of [
    [
      'wide',
      [
        [1366, 650, 'three', 480, 270],
        [1440, 900, 'three', 776, 436],
        [1024, 600, 'three', 360, 203],
        [911, 433, 'two', 256, 144],
        [820, 1100, 'two', 597, 336],
        [620, 700, 'one', 522, 294],
        [683, 325, 'beside', 325, 182],
      ],
    ],
    [
      'upright',
      [
        [1366, 650, 'tall', 300, 534],
        [911, 433, 'two', 178, 317],
        [768, 1024, 'two', 347, 617],
      ],
    ],
  ] as const)
    test(`no panel lies over another, and the ${film} film is shown large`, async ({ page }) => {
      const errors = trackErrors(page);
      await start(page, film);
      for (const [width, height, form, least, high] of windows) {
        await page.setViewportSize({ width, height });
        await expect(page.locator('.app')).toHaveAttribute('data-form', form);
        for (const ws of ['edit', 'color', 'audio']) {
          await setUI(page, { workspace: ws });
          const { picture, ...boxes } = await settled(page);
          const where = `${ws} in ${width}x${height}`;
          expect(picture.width, where).toBeGreaterThanOrEqual(least - 2);
          expect(picture.height, where).toBeGreaterThanOrEqual(high - 2);
          const all = Object.entries(boxes);
          expect(all.length, where).toBe(form === 'three' || form === 'tall' ? 4 : form === 'two' ? 3 : 2);
          for (const [name, b] of all) {
            expect(b.x, `${name}, ${where}`).toBeGreaterThanOrEqual(0);
            expect(b.x + b.width, `${name}, ${where}`).toBeLessThanOrEqual(width);
            expect(b.y + b.height, `${name}, ${where}`).toBeLessThanOrEqual(height);
            for (const [other, o] of all)
              if (name < other) {
                const apart =
                  b.x + b.width <= o.x ||
                  o.x + o.width <= b.x ||
                  b.y + b.height <= o.y ||
                  o.y + o.height <= b.y;
                expect(apart, `${name} and ${other}, ${where}`).toBe(true);
              }
          }
          const scrolls = await page.evaluate(() => {
            const { scrollWidth, scrollHeight } = document.documentElement;
            return [scrollWidth > innerWidth, scrollHeight > innerHeight];
          });
          expect(scrolls, where).toEqual([false, false]);
          // What is read and pressed all the time is whole beside the picture, however narrow that is.
          const row = await page.evaluate(() => {
            const box = (sel: string) => document.querySelector(`.transport ${sel}`)!.getBoundingClientRect();
            const [left, tc, play, whole] = [
              box('.transport__left'),
              box('.tc'),
              box('.play'),
              box('.transport__right > :last-child'),
            ];
            // The field has room for one character more than a timecode has.
            const cut = tc.right - left.right > tc.width / 12;
            return {
              seen: tc.width > 0 && play.width > 0 && whole.width > 0,
              cut,
              apart: left.right <= play.left,
            };
          });
          expect(row, where).toEqual({ seen: true, cut: false, apart: true });
        }
      }
      // The server is left out on purpose.
      expect(errors.filter((e) => !e.includes('net::ERR_FAILED'))).toEqual([]);
    });

  test('the lower row of the mixer is in view', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 650 });
    await start(page);
    await workspace(page, 'Audio');
    const mixer = page.getByRole('region', { name: 'Mixer' });
    const whole = async () => {
      for (const button of ['Mute, A1', 'Solo, A1', 'EQ, compressor and ducking, A1'])
        await expect(mixer.getByRole('button', { name: button, exact: true })).toBeInViewport({ ratio: 1 });
    };
    await whole();
    // Under the picture, in a window that is higher than wide, as well; and so are the wheels with their numbers.
    await page.setViewportSize({ width: 820, height: 1100 });
    await setUI(page, { dock: 'main' });
    await settled(page);
    await whole();
    await workspace(page, 'Colour');
    await settled(page);
    await expect(page.locator('.wheel__read').first()).toBeInViewport({ ratio: 1 });
  });

  test('the row of the first steps is one line, and the panels make room for it', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('tandem.guide.v1', '{"visit":"over"}'));
    await page.setViewportSize({ width: 1024, height: 600 });
    await start(page, 'wide', false);
    const row = page.getByRole('region', { name: 'First edit' });
    for (const width of [1366, 1200, 1024, 911]) {
      await page.setViewportSize({ width, height: 600 });
      const boxes = await settled(page);
      expect((await row.boundingBox())!.height, String(width)).toBeLessThanOrEqual(36);
      expect(boxes.Timeline.y + boxes.Timeline.height, String(width)).toBe(594);
    }
  });
});

test.describe('the splitters', () => {
  test('size their own panel, in this window and in the next one', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await start(page);
    const before = await settled(page);
    await drag(page, splitter(page, 'Library width'), 70);
    await drag(page, splitter(page, 'Inspector width'), 60);
    await drag(page, splitter(page, 'Timeline height'), 0, -90);
    const set = await settled(page);
    expect(set.Library.width).toBe(before.Library.width + 70);
    expect(set.Inspector.width).toBe(before.Inspector.width - 60);
    expect(set.Timeline.height).toBe(before.Timeline.height + 90);

    // In a small window they give up what does not fit, and in the large one they are as they were set.
    await page.setViewportSize({ width: 1100, height: 640 });
    const small = await settled(page);
    expect(small.Library.width).toBeLessThan(set.Library.width);
    expect(small.Viewer.width).toBeGreaterThanOrEqual(340);
    await page.setViewportSize({ width: 1920, height: 1080 });
    expect(await settled(page)).toEqual(set);
    // The pause after which preferences are stored, and then the page again.
    await expect
      .poll(() => page.evaluate(() => Object.keys(JSON.parse(localStorage['tandem.ui.v1']).panels).length))
      .toBe(3);
    await page.reload();
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    expect(await settled(page)).toEqual(set);

    // The other workspaces have sizes of their own. How high the timeline is holds for all of them.
    await workspace(page, 'Colour');
    const colour = await settled(page);
    expect(colour.Timeline.height).toBe(set.Timeline.height);
    await drag(page, splitter(page, 'Colour width'), -40);
    await workspace(page, 'Edit');
    expect(await settled(page)).toEqual(set);
  });

  test('go back to the size that suits the window with a double-click, Enter or one command', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await start(page, 'wide', false);
    const usual = await settled(page);
    await drag(page, splitter(page, 'Library width'), 90);
    await drag(page, splitter(page, 'Timeline height'), 0, -90);
    await splitter(page, 'Library width').dblclick();
    const one = await settled(page);
    expect(one.Library.width).toBe(usual.Library.width);
    expect(one.Timeline.height).toBe(usual.Timeline.height + 90);
    await splitter(page, 'Timeline height').focus();
    await page.keyboard.press('Enter');
    expect(await settled(page)).toEqual(usual);

    await drag(page, splitter(page, 'Library width'), 90);
    await drag(page, splitter(page, 'Inspector width'), -50);
    await workspace(page, 'Audio');
    await drag(page, splitter(page, 'Mixer width'), -50);
    await page.keyboard.press('Control+k');
    await page.locator('.palette input').fill('panel sizes');
    await page.keyboard.press('Enter');
    await expect(
      page.locator('.toast', { hasText: 'The panels are back to the sizes that suit this window.' }),
    ).toBeVisible();
    await workspace(page, 'Edit');
    expect(await settled(page)).toEqual(usual);
    expect(await tandem(page, (t) => t.ui.getState().panels)).toEqual({});
  });

  test('are moved from the keyboard, and a drag leaves the keyboard alone', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await start(page, 'wide', false);
    const library = splitter(page, 'Library width');
    const at = (value: number) => expect(library).toHaveAttribute('aria-valuenow', String(value));
    await expect(library).toHaveAttribute('aria-orientation', 'vertical');
    const least = Number(await library.getAttribute('aria-valuemin'));
    const most = Number(await library.getAttribute('aria-valuemax'));
    await library.focus();
    await page.keyboard.press('Home');
    await at(least);
    await page.keyboard.press('ArrowRight');
    await at(least + 16);
    await page.keyboard.press('Shift+ArrowRight');
    await at(Math.min(most, least + 176));
    await page.keyboard.press('End');
    await at(most);
    expect((await settled(page)).Library.width).toBe(most);
    await page.keyboard.press('Enter');

    // The splitter of a panel on the far side makes it larger as it moves towards the middle.
    const inspector = splitter(page, 'Inspector width');
    const was = (await settled(page)).Inspector.width;
    await inspector.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(inspector).toHaveAttribute('aria-valuenow', String(was + 16));
    const timeline = splitter(page, 'Timeline height');
    await expect(timeline).toHaveAttribute('aria-orientation', 'horizontal');
    const high = (await settled(page)).Timeline.height;
    await timeline.focus();
    await page.keyboard.press('ArrowUp');
    await expect(timeline).toHaveAttribute('aria-valuenow', String(high + 16));

    // Dragged with the pointer it does not keep the keyboard: the arrow keys stay the playhead's.
    await tandem(page, (t) => t.cmd.addSolid());
    await tandem(page, (t) => t.cmd.seek(10));
    const wide = (await settled(page)).Library.width;
    await drag(page, library, 40);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await page.keyboard.press('ArrowRight');
    expect(await tandem(page, (t) => t.session.player.getFrame())).toBe(11);
    expect((await settled(page)).Library.width).toBe(wide + 40);
  });

  test('stop at their end without dead travel on the way back, and draw no panel again that stays as it is', async ({
    page,
  }) => {
    // Counts, by name, the components React renders again: what its developer tools would show.
    await page.addInitScript(() => {
      const renders: Record<string, number> = ((window as any).__renders = {});
      const walk = (fiber: any, mounting: boolean): void => {
        const was = fiber.alternate;
        const mount = mounting || !was;
        const type = typeof fiber.type === 'object' && fiber.type ? fiber.type.type : fiber.type;
        if (!mount && fiber.flags & 1 && typeof type === 'function')
          renders[type.name] = (renders[type.name] ?? 0) + 1;
        if (mount || fiber.child !== was.child)
          for (let child = fiber.child; child; child = child.sibling) walk(child, mount);
      };
      (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        supportsFiber: true,
        isDisabled: false,
        renderers: new Map(),
        inject: () => 1,
        onCommitFiberRoot: (_id: number, root: any) => walk(root.current, false),
        onCommitFiberUnmount: () => {},
        onPostCommitFiberRoot: () => {},
      };
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await start(page, 'wide', false);
    const b = (await splitter(page, 'Library width').boundingBox())!;
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    const width = (await settled(page)).Library.width;
    const library = async () => (await panel(page, 'Library').boundingBox())!.width;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.evaluate(() =>
      Object.keys((window as any).__renders).forEach((k) => delete (window as any).__renders[k]),
    );
    await page.mouse.move(x + 40, y, { steps: 8 });
    await expect.poll(library).toBe(width + 40);
    const renders = await page.evaluate(() => ({ ...(window as any).__renders }));
    expect(renders.Panels).toBeGreaterThan(0);
    for (const name of ['Timeline', 'Library', 'Inspector', 'TopBar'])
      expect(renders[name] ?? 0, name).toBe(0);

    await page.mouse.move(x + 900, y, { steps: 8 });
    await expect.poll(library).toBe(480);
    // The pointer finds the edge where it left it.
    await page.mouse.move(x + 60, y, { steps: 8 });
    await expect.poll(library).toBe(width + 60);
    await page.mouse.up();
  });
});

test.describe('the picture', () => {
  test('goes on playing in the same place of the page, whatever form the window takes', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 650 });
    await start(page);
    await page.evaluate(() => {
      for (const sel of ['.viewer__frame canvas', '.tl']) (document.querySelector(sel) as any).__same = true;
    });
    const same = (sel: string) => page.evaluate((sel) => !!(document.querySelector(sel) as any)?.__same, sel);
    // Round and round: the film is twelve seconds long, and this can take longer.
    await tandem(page, (t) => (t.session.player.setLoop(true), t.session.player.play()));
    for (const [width, height, form] of [
      [911, 433, 'two'],
      [820, 1100, 'two'],
      [620, 700, 'one'],
      [683, 325, 'beside'],
      [1366, 650, 'three'],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.locator('.app')).toHaveAttribute('data-form', form);
      expect(await same('.viewer__frame canvas'), form).toBe(true);
      if (form === 'two') expect(await same('.tl'), form).toBe(true);
    }
    // From one film to another shape of it, and back.
    await tandem(page, (t) => t.session.player.play());
    const resize = (width: number, height: number) =>
      page.evaluate(
        ([width, height]) =>
          (window as any).tandem.session.store.commit([{ op: 'settings', patch: { width, height } }]),
        [width, height],
      );
    await resize(1080, 1920);
    await expect(page.locator('.app')).toHaveAttribute('data-form', 'tall');
    expect(await same('.viewer__frame canvas')).toBe(true);
    const upright = await settled(page);
    expect(upright.Viewer.height).toBeGreaterThan(590);

    // The whole height is a choice, made where it does something, and kept.
    const overPicture = async () => {
      const more = page.getByRole('button', { name: 'More viewer controls' });
      if (await more.isVisible()) {
        await more.click();
        await submenu(page, 'Show over the picture');
      } else await page.getByRole('button', { name: 'View options' }).click();
    };
    await overPicture();
    const whole = page.getByRole('menuitemcheckbox', { name: 'Whole height for the picture' });
    await expect(whole).toHaveAttribute('aria-checked', 'true');
    await whole.click();
    await expect(page.locator('.app')).toHaveAttribute('data-form', 'three');
    expect((await settled(page)).picture.height).toBeLessThan(upright.picture.height);
    await resize(1920, 1080);
    await overPicture();
    await expect(page.getByRole('menuitemcheckbox', { name: 'Safe areas' })).toBeVisible();
    await expect(whole).toHaveCount(0);
    expect(await tandem(page, (t) => t.session.player.getState().playing)).toBe(true);
  });

  test('stays where it is, whatever is selected and whichever tab is open', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 650 });
    await start(page);
    const { picture } = await settled(page);
    for (const type of ['video', 'text', 'audio']) {
      await page.evaluate((type) => {
        const { session, ui } = (window as any).tandem;
        const clips = Object.values(session.store.get().clips) as any[];
        ui.getState().select([clips.find((c) => c.type === type).id]);
      }, type);
      expect((await settled(page)).picture, type).toEqual(picture);
    }
    await dockTab(page, 'Comments').click();
    expect((await settled(page)).picture).toEqual(picture);
  });

  test('has the handle that turns it inside where there is no room over it', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 650 });
    await start(page);
    const { picture } = await settled(page);
    const id = await tandem(page, (t) => {
      const clip = Object.values(t.session.store.get().clips as any[]).find((c) => c.type === 'video');
      t.ui.getState().select([clip.id]);
      return clip.id as string;
    });
    const set = (patch: Record<string, number>) =>
      page.evaluate(
        ([id, patch]) => (window as any).tandem.session.store.commit([{ op: 'updateClip', id, patch }]),
        [id, patch] as const,
      );
    const turned = () =>
      page.evaluate((id) => (window as any).tandem.session.store.get().clips[id].rotation as number, id);
    const at = async () => {
      const b = (await page.locator('.gizmo__rotate').boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };

    // The shot fills the frame, and over the frame there is next to nothing.
    const inside = await at();
    expect(inside.y).toBeGreaterThan(picture.y);
    expect(inside.y).toBeLessThan(picture.y + 40);
    // Taken from there to the right it turns as the pointer goes, and stays inside until it is let go of.
    const half = { x: picture.x + picture.width / 2, y: picture.y + picture.height / 2 };
    await page.mouse.move(inside.x, inside.y);
    await page.mouse.down();
    await page.mouse.move(half.x + (half.y - inside.y), half.y, { steps: 12 });
    await expect.poll(async () => Math.round((await at()).x)).toBeGreaterThan(half.x + 60);
    await page.mouse.up();
    expect(Math.abs((await turned()) - 90)).toBeLessThan(2);
    expect((await settled(page)).picture).toEqual(picture);

    // Where the shot is smaller there is room, and the handle stands out of its way.
    await set({ rotation: 0, scaleX: 0.5, scaleY: 0.5 });
    await expect.poll(async () => (await at()).y).toBeLessThan(half.y - picture.height / 4);
  });
});

test.describe('a small window', () => {
  test('has its panels as tabs, which keep their place while another is open', async ({ page }) => {
    await page.setViewportSize({ width: 620, height: 700 });
    await start(page);
    const tabs = page.locator('.dock').getByRole('tab');
    await expect(tabs).toHaveText(['Timeline', 'Library', 'Inspector', 'Comments']);
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    // The same zoom and the same place of the timeline, after it has been away.
    await setUI(page, { ppf: 9 });
    await page.locator('.tl__body').hover();
    await page.mouse.wheel(600, 0);
    const place = () =>
      tandem(page, (t) => {
        const { ppf, scrollX, scrollY } = t.ui.getState();
        return { ppf, scrollX, scrollY };
      });
    await expect.poll(async () => (await place()).scrollX).toBeGreaterThan(0);
    const before = await place();
    await tabs.filter({ hasText: 'Library' }).click();
    await expect(page.locator('.tl')).toHaveCount(0);
    await expect(page.locator('.asset')).toHaveCount(4);
    await tabs.filter({ hasText: 'Timeline' }).click();
    await expect(page.locator('.tl')).toBeVisible();
    expect(await place()).toEqual(before);

    // What was searched for in the files is still there too, and what they were narrowed to.
    await tabs.filter({ hasText: 'Library' }).click();
    await page.locator('.chip', { hasText: 'Video' }).click();
    await page.getByRole('textbox', { name: 'Search media' }).fill('dusk');
    await tabs.filter({ hasText: 'Comments' }).click();
    await tabs.filter({ hasText: 'Library' }).click();
    await expect(page.getByRole('textbox', { name: 'Search media' })).toHaveValue('dusk');
    await expect(page.locator('.chip', { hasText: 'Video' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.asset')).toHaveCount(1);

    // The settings as well: how far down they were, clip by clip.
    await tandem(page, (t) => t.ui.getState().select([Object.keys(t.session.store.get().clips)[0]]));
    await tabs.filter({ hasText: 'Inspector' }).click();
    const body = page.locator('.dock .panel__body');
    await body.evaluate((el) => (el.scrollTop = 120));
    await tabs.filter({ hasText: 'Comments' }).click();
    await tabs.filter({ hasText: 'Inspector' }).click();
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(120);

    // Pressed once more, the open one folds away and gives the picture its room. The arrow keys walk.
    const low = (await settled(page)).picture;
    await tabs.filter({ hasText: 'Inspector' }).click();
    await expect(tabs.nth(2)).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.dock [role="tabpanel"]')).toHaveCount(0);
    expect((await settled(page)).picture.height).toBeGreaterThan(low.height);
    await page.getByRole('button', { name: 'Full screen' }).focus();
    await page.keyboard.press('Tab');
    await expect(tabs.nth(2)).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(tabs.nth(3)).toBeFocused();
    await expect(page.locator('.composer')).toBeVisible();
    await page.keyboard.press('Home');
    await expect(tabs.first()).toBeFocused();
    await expect(page.locator('.tl')).toBeVisible();
    expect((await settled(page)).picture).toEqual(low);
  });

  test('has the library in the column with the tabs, and opens it for whoever asks for it', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 911, height: 600 });
    await start(page);
    const tabs = page.locator('.dock').getByRole('tab');
    await expect(tabs).toHaveText(['Library', 'Inspector', 'Comments']);
    await expect(panel(page, 'Inspector')).toBeVisible();
    await tandem(page, (t) => t.cmd.openLibrary('effects'));
    await expect(panel(page, 'Library').getByRole('tab', { name: 'Effects' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await workspace(page, 'Colour');
    await expect(tabs).toHaveText(['Scopes', 'Colour', 'Comments']);
    // Asked for once more, the workspace opens what it is for.
    await workspace(page, 'Colour');
    await expect(page.locator('.wheels')).toBeVisible();
    // Wide again, everything has its own place, and the tab that has none left gives way.
    await setUI(page, { dock: 'library', workspace: 'edit' });
    await page.setViewportSize({ width: 1366, height: 650 });
    await expect(tabs).toHaveText(['Inspector', 'Comments']);
    await expect(panel(page, 'Library')).toBeVisible();
    await expect(panel(page, 'Inspector')).toBeVisible();
  });

  test('shows the names of the colour tools, all curves and whole wheels', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 450 });
    await start(page);
    await workspace(page, 'Colour');
    await setUI(page, { dock: 'main' });
    const tools = page.getByRole('tablist', { name: 'Grading tools' });
    const colour = panel(page, 'Colour');
    const right = async (of: Locator): Promise<number> => {
      const { x, width } = (await of.boundingBox())!;
      return x + width;
    };
    for (const [width, height] of [
      [640, 400],
      [680, 700],
      [720, 450],
      [900, 500],
    ]) {
      await page.setViewportSize({ width, height });
      await settled(page);
      const size = `${width}×${height}`;
      const last = tools.getByRole('tab', { name: 'LUT & Input' });
      expect(
        await last.evaluate((el) => {
          const words = document.createRange();
          words.selectNodeContents(el);
          return words.getBoundingClientRect().right;
        }),
        size,
      ).toBeLessThan((await page.getByRole('button', { name: 'Bypass grade' }).boundingBox())!.x);
      await tools.getByRole('tab', { name: 'Curves' }).click();
      // The line goes along with the tab when that changes its width.
      const [tab, ink] = [
        await tools.getByRole('tab', { name: 'Curves' }).boundingBox(),
        await tools.locator('.tabs__ink'),
      ];
      await expect.poll(async () => (await ink.boundingBox())!.x, size).toBeCloseTo(tab!.x, 0);
      for (const curve of await colour.locator('.curve__tabs .chip').all())
        expect(await right(curve), size).toBeLessThanOrEqual((await right(colour)) - 4);
      await tools.getByRole('tab', { name: 'Wheels' }).click();
    }
    await page.setViewportSize({ width: 720, height: 450 });
    await settled(page);
    const { y, height } = (await colour.boundingBox())!;
    for (const wheel of await colour.locator('.wheel__disc').all()) {
      const disc = (await wheel.boundingBox())!;
      expect(disc.y + disc.height).toBeLessThanOrEqual(y + height);
    }
    // The curves are one stop of Tab, at the one that is open.
    await tools.getByRole('tab', { name: 'Curves' }).click();
    const curves = page.getByRole('group', { name: 'Curves', exact: true });
    await curves.getByRole('button', { name: 'Master' }).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(curves.getByRole('button', { name: 'Master' })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(curves.getByRole('button', { name: 'R', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(curves.locator(':focus')).toHaveCount(0);
  });
});

test.describe('on a touch screen', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

  test('neither the keyboard nor a pinch moves the panels to other places', async ({ page }) => {
    await noReloads(page);
    await page.route('**/api/health', (route) => route.abort());
    await page.goto('/');
    await page.getByRole('button', { name: 'Look around anyway' }).tap();
    await page.locator('.starter').first().tap();
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    const app = page.locator('.app');
    await expect(app).toHaveAttribute('data-form', 'one');
    await dockTab(page, 'Comments').tap();
    const box = page.getByRole('textbox', { name: 'Comment at the playhead' });
    await box.tap();
    await expect(box).toBeFocused();
    await page.evaluate(() => ((document.querySelector('.composer textarea') as any).__same = true));
    // The keyboard comes up: some browsers make the window lower for it, wider than high. What is
    // written stays in view with its button, and the picture is there for as long as it has room.
    const written = page.locator('.composer');
    for (const height of [400, 330, 250]) {
      await page.setViewportSize({ width: 390, height });
      await expect(app).toHaveAttribute('data-form', 'one');
      await expect(written, String(height)).toBeInViewport({ ratio: 1 });
      await expect(page.locator('.viewer__frame')).toBeVisible({ visible: height > 300 });
      await expect(page.locator('.dock__bar')).toBeHidden();
    }
    await expect(box).toBeFocused();
    await page.keyboard.type('Hold this');
    await expect(box).toHaveValue('Hold this');
    expect(await box.evaluate((el: any) => el.__same)).toBe(true);
    // With the field left, a window like that is one held sideways.
    await box.evaluate((el: HTMLElement) => el.blur());
    await expect(app).toHaveAttribute('data-form', 'beside');
    await page.setViewportSize({ width: 390, height: 664 });
    await expect(app).toHaveAttribute('data-form', 'one');
    await expect(page.locator('.dock__bar')).toBeVisible();

    const before = await settled(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBeGreaterThan(1.5);
    await expect(app).toHaveAttribute('data-form', 'one');
    await page.evaluate(() => scrollTo(0, 0));
    const zoomed = await settled(page);
    for (const name of Object.keys(before)) {
      expect(zoomed[name].width, name).toBe(before[name].width);
      expect(zoomed[name].height, name).toBe(before[name].height);
    }
  });
});
