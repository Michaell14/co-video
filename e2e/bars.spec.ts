import { expect, test, type Page } from '@playwright/test';
import { menuEntry, noReloads, submenu, trackErrors } from './helpers';

/**
 * The three rows of buttons (over the panels, under the picture, over the timeline) in windows of all
 * sizes: what they give up where there is no room for it, where that is then, and that nothing of it
 * moves while somebody works.
 */

const tandem = <T>(page: Page, fn: (t: any) => T): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.tandem)`) as Promise<T>;
const setUI = (page: Page, patch: Record<string, unknown>): Promise<void> =>
  page.evaluate((patch) => (window as any).tandem.ui.getState().set(patch), patch);

/** A project of this browser alone, for a wide film or an upright one, with the sample in it or empty. */
async function start(page: Page, film: 'wide' | 'upright' = 'wide', sample = true): Promise<void> {
  await noReloads(page);
  await page.route('**/api/health', (route) => route.abort());
  await page.context().routeWebSocket(/\/\?token=/, () => {});
  await page.goto('/');
  await page
    .locator('.starter')
    .nth(film === 'wide' ? 0 : 1)
    .click();
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
  await expect(page.locator('.conn')).toHaveText('Saved on this device');
  if (!sample) return;
  await tandem(page, (t) => void t.cmd.loadSample());
  await expect
    .poll(() => tandem(page, (t) => Object.keys(t.session.store.get().clips).length), { timeout: 60_000 })
    .toBe(5);
  await expect(page.locator('.conn')).toHaveText('Saved on this device');
}

/** Others in the project, each somewhere else in it. */
const people = (page: Page, count: number): Promise<void> =>
  page.evaluate((count) => {
    const { awareness } = (window as any).tandem.session;
    for (let i = 1; i <= count; i++)
      awareness.states.set(i, {
        user: { id: `guest-${i}`, name: `Guest ${i}`, color: '#7ce8b5' },
        role: 'editor',
        playhead: i * 30,
      });
    awareness.emit('change', [{ added: [], updated: [], removed: [] }, 'test']);
  }, count);

/** The size of the window, with the panels at rest in it. */
async function size(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect
    .poll(() => page.evaluate(() => document.querySelector('.work__grid')!.getAnimations().length))
    .toBe(0);
}

/** What is wrong with the rows as they stand: what lies over something else, or is not in the window. */
const faults = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const seen = (e: Element): boolean =>
      e.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    const name = (e: Element): string => (e.getAttribute('aria-label') ?? e.textContent ?? '').slice(0, 30);
    const found: string[] = [];
    for (const bar of document.querySelectorAll(
      '.topbar, .transport, .tl__toolbar, .panel__head, .dock__bar',
    )) {
      if (!seen(bar)) continue;
      const edge = bar.getBoundingClientRect();
      const all = Array.from(bar.querySelectorAll('button, input, .conn, .transport__dur')).filter(
        (e) => seen(e) && !e.closest('.vol__slider'),
      );
      all.forEach((e, i) => {
        const a = e.getBoundingClientRect();
        const right = Math.min(edge.right, innerWidth);
        if (a.right > right + 1 || a.left < edge.left - 1)
          found.push(`${name(e)} is out of ${bar.className}`);
        for (const o of all.slice(i + 1)) {
          // The faces lie one on the edge of the other, like cards in a hand.
          if (e.contains(o) || o.contains(e) || e.matches('.avatar') || o.matches('.avatar')) continue;
          const b = o.getBoundingClientRect();
          if (
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
          )
            found.push(`${name(e)} lies over ${name(o)}`);
        }
      });
    }
    for (const part of [
      '.topbar [aria-label="Menu"]',
      '.topbar [aria-label="Undo"]',
      '.topbar .conn i',
      '.topbar .avatar--me',
      '.topbar__right > .btn',
      '.transport .tc',
      '.transport .play',
      '.transport [aria-label="Full screen"]',
    ]) {
      const e = document.querySelector(part);
      if (!e || !seen(e)) found.push(`${part} is not to be seen`);
    }
    const { scrollWidth, scrollHeight } = document.documentElement;
    if (scrollWidth > innerWidth || scrollHeight > innerHeight) found.push('the page can be scrolled');
    return found;
  });

/** The stages the row `bar` has given up. */
const stage = (page: Page, bar: string): Promise<number> =>
  page.locator(bar).evaluate((el: HTMLElement) => (el.dataset.out ? el.dataset.out.split(' ').length : 0));

const WINDOWS = [
  [2560, 1440],
  [1920, 1080],
  [1440, 900],
  [1366, 650],
  [1280, 593],
  [1024, 600],
  [911, 433],
  [768, 1024],
  [720, 450],
  [683, 325],
] as const;

for (const film of ['wide', 'upright'] as const)
  test(`no button lies over another or out of the window, beside a film that is ${film}`, async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await page.setViewportSize({ width: 1366, height: 650 });
    await start(page, film);
    for (const [width, height] of WINDOWS) {
      await size(page, width, height);
      for (const workspace of ['edit', 'color', 'audio']) {
        await setUI(page, { workspace });
        await size(page, width, height);
        expect(await faults(page), `${workspace} in ${width}x${height}`).toEqual([]);
      }
    }
    // The server is left out on purpose.
    expect(errors.filter((e) => !e.includes('net::ERR_FAILED'))).toEqual([]);
  });

test('what the top bar gives up is in its menu, and does the same there', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page);
  const bar = page.locator('.topbar');
  const button = (name: string) => bar.getByRole('button', { name, exact: true });
  const more = button('More');
  await expect(button('Redo')).toBeVisible();
  await expect(button('Edit commands')).toBeVisible();
  await expect(more).toBeHidden();
  await expect(bar.locator('.topbar__meta')).toHaveText('1920×1080 · 30 fps');

  // The size goes first, and the words of what one can see and knows after it. They stay as names.
  await size(page, 720, 450);
  await expect(bar.locator('.topbar__meta')).toBeHidden();
  await expect(bar.locator('.conn')).toHaveText('Saved on this device');
  expect((await bar.locator('.conn').boundingBox())!.width).toBeLessThan(30);
  await expect(button('Colour')).toBeVisible();
  expect((await button('Colour').boundingBox())!.width).toBeLessThan(40);
  await bar.locator('.conn').hover();
  await expect(page.getByRole('tooltip')).toBeVisible();

  // Then the buttons, for a menu that has them.
  await people(page, 4);
  await size(page, 640, 700);
  await expect(more).toBeVisible();
  await expect(button('Redo')).toBeHidden();
  await expect(button('Edit commands')).toBeHidden();
  const markers = () => tandem(page, (t) => Object.keys(t.session.store.get().markers).length);
  const before = await markers();
  await tandem(page, (t) => t.cmd.addMarker());
  await expect.poll(markers).toBe(before + 1);
  await button('Undo').click();
  await expect.poll(markers).toBe(before);
  await more.click();
  await menuEntry(page, /^Redo/).click();
  await expect.poll(markers).toBe(before + 1);
  await more.click();
  for (const name of ['Select', 'Paste part', 'Mark', 'Trim', 'Compound clip'])
    await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
  // Nothing is there to be done again, and the entry says so.
  await expect(menuEntry(page, /^Redo/)).toHaveAttribute('aria-description', 'Nothing to redo.');
  await submenu(page, 'Select');
  await menuEntry(page, /^Select next clip/).click();
  await expect.poll(() => tandem(page, (t) => t.ui.getState().selection.length)).toBeGreaterThan(0);

  // On the smallest screens the workspaces and the way to the finished file are there as well.
  await size(page, 390, 844);
  await expect(button('Export')).toBeHidden();
  await more.click();
  await submenu(page, 'Workspace');
  await expect(page.getByRole('menuitemradio', { checked: true })).toHaveText(/^Edit/);
  await menuEntry(page, /^Colour/).click();
  expect(await tandem(page, (t) => t.ui.getState().workspace)).toBe('color');
  await more.click();
  await menuEntry(page, /^Export…/).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('what the row under the picture gives up is in its menu, and does the same there', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page);
  const row = page.locator('.transport');
  const button = (name: string) => row.getByRole('button', { name, exact: true });
  const more = button('More viewer controls');
  await expect(more).toBeHidden();
  await expect(row.locator('.transport__dur')).toBeVisible();

  await size(page, 640, 700);
  expect(await stage(page, '.transport')).toBeGreaterThanOrEqual(7);
  for (const name of [
    'Go to start',
    'Go to end',
    'Loop playback',
    'Mute',
    'Preview quality',
    'Viewer zoom',
    'Zoom',
  ])
    await expect(button(name), name).toBeHidden();
  // The film is as long as it was, and the timecode says so now.
  await row.locator('.tc').hover();
  await expect(page.getByRole('tooltip')).toHaveText(/The film is 00:00:12:00 long\.$/);

  const choose = async (name: string | RegExp, into?: string) => {
    await more.click();
    if (into) await submenu(page, into);
    await menuEntry(page, name).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
  };
  const player = (key: string) =>
    page.evaluate((key) => (window as any).tandem.session.player.getState()[key], key);
  const at = () => tandem(page, (t) => t.session.player.getFrame());
  await choose('Go to end');
  await expect.poll(at).toBeGreaterThan(300);
  await choose('Go to start');
  await expect.poll(at).toBe(0);
  await choose('Loop playback');
  expect(await player('loop')).toBe(true);
  await choose('Mute');
  expect(await player('muted')).toBe(true);
  await more.click();
  for (const name of ['Loop playback', 'Mute'])
    await expect(menuEntry(page, name)).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await choose('Half', 'Preview quality');
  expect(await player('quality')).toBe(0.5);
  await choose('50%', 'Viewer zoom');
  expect(await tandem(page, (t) => t.ui.getState().viewerZoom)).toBe(0.5);
  await choose(/^Zoom$/);
  await expect(page.getByRole('slider', { name: 'Place to zoom in on' })).toBeFocused();
  await page.keyboard.press('Escape');
  await choose('Rule of thirds', 'Show over the picture');
  expect(await tandem(page, (t) => t.ui.getState().showGrid)).toBe(true);

  // With room again the buttons are back, and as they have been set.
  await size(page, 1440, 900);
  await expect(more).toBeHidden();
  await expect(button('Unmute')).toBeVisible();
  await expect(button('Preview quality')).toHaveText('1/2');
  await expect(button('Viewer zoom')).toHaveText('50%');
});

test('what the tools give up is in their menu, and a recording never goes', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await start(page);
  const row = page.locator('.tl__toolbar');
  const button = (name: string) => row.getByRole('button', { name, exact: true });
  await expect(button('More tools')).toBeHidden();
  await size(page, 683, 325);
  for (const name of ['Blade tool', 'Split at playhead', 'Delete', 'Ripple delete', 'More tools'])
    await expect(button(name), name).toBeVisible();
  await button('More tools').click();
  await menuEntry(page, 'Snapping').click();
  expect(await tandem(page, (t) => t.ui.getState().snapping)).toBe(false);
  const markers = await tandem(page, (t) => Object.keys(t.session.store.get().markers).length);
  await button('More tools').click();
  await menuEntry(page, 'Add marker').click();
  await expect
    .poll(() => tandem(page, (t) => Object.keys(t.session.store.get().markers).length))
    .toBe(markers + 1);
  const ppf = await tandem(page, (t) => t.ui.getState().ppf);
  await button('More tools').click();
  await menuEntry(page, 'Zoom in').click();
  await expect.poll(() => tandem(page, (t) => t.ui.getState().ppf)).toBeGreaterThan(ppf);

  await button('More tools').click();
  await expect(menuEntry(page, 'Record voiceover')).toBeVisible();
  await page.keyboard.press('Escape');
  await setUI(page, { recording: { startedAt: 0 } });
  await expect(button('Stop voiceover')).toBeInViewport({ ratio: 1 });
  expect(await faults(page)).toEqual([]);
});

test('words that say something is wrong are read in full in a small window', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 450 });
  await start(page);
  await tandem(page, (t) =>
    t.cmd.renameProject('A much longer project name for the launch film, final cut v12'),
  );
  await people(page, 6);
  await tandem(page, (t) => t.session.setMeta({ shared: true, status: 'offline' }));
  const words = page.locator('.conn [role="status"]');
  await expect(words).toHaveText('Offline — changes will sync');
  const cut = () => words.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(await cut()).toBe(false);
  expect((await words.boundingBox())!.width).toBeGreaterThan(130);
  expect(await faults(page)).toEqual([]);

  // The faces have gone for a button with their number, which says who they are and where.
  const others = page.getByRole('button', { name: 'Here now: 6 people' });
  await expect(others).toHaveText('6');
  await others.click();
  await expect(page.getByRole('menuitem', { name: /^Guest \d, at 0:/ })).toHaveCount(6);
  await menuEntry(page, 'Follow Guest 2').click();
  expect(await tandem(page, (t) => t.ui.getState().following)).toBe(2);
  // Going to where somebody is does not follow them.
  await others.click();
  await expect(menuEntry(page, 'Follow Guest 2')).toHaveAttribute('aria-checked', 'true');
  await menuEntry(page, 'Guest 3, at 0:03').click();
  expect(await tandem(page, (t) => t.ui.getState().following)).toBe(null);
  expect(await tandem(page, (t) => t.session.player.getFrame())).toBeGreaterThan(80);

  // On the smallest screen they are cut short, and whole in the tip.
  await size(page, 390, 844);
  expect(await cut()).toBe(true);
  expect(await faults(page)).toEqual([]);
  await words.hover();
  await expect(page.getByRole('tooltip')).toContainText('Offline — changes will sync');
});

test('the name of the project is read whole for as long as something else can go for it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await start(page);
  const name = page.getByRole('textbox', { name: 'Project name' });
  const cut = () => name.evaluate((el) => el.scrollWidth > el.clientWidth);
  for (const [width, height] of [...WINDOWS, [390, 844]] as const) {
    await size(page, width, height);
    expect(await cut(), `${width}`).toBe(false);
  }
  // A long one is cut, but not to a stump while the size of the picture stands beside it.
  await tandem(page, (t) =>
    t.cmd.renameProject('A much longer project name for the launch film, final cut v12'),
  );
  for (const [width, height] of WINDOWS) {
    await size(page, width, height);
    expect((await name.boundingBox())!.width, `${width}`).toBeGreaterThanOrEqual(160);
    expect(await faults(page), `${width}`).toEqual([]);
  }
  // It grows with what is typed into it.
  await size(page, 1440, 900);
  await name.fill('Two');
  const short = (await name.boundingBox())!.width;
  await name.pressSequentially(' weeks in the north of Norway');
  expect((await name.boundingBox())!.width).toBeGreaterThan(short + 60);
  expect(await cut()).toBe(false);
});

test('a row gives up more and more as it gets narrower, and gets it all back', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page);
  await people(page, 4);
  for (const bar of ['.topbar', '.transport', '.tl__toolbar']) {
    const stages = await page.evaluate(async (bar) => {
      const el = document.querySelector<HTMLElement>(bar)!;
      const from = el.clientWidth;
      const seen: number[] = [];
      const at = async (width: number) => {
        el.style.width = `${width}px`;
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        seen.push(el.dataset.out ? el.dataset.out.split(' ').length : 0);
      };
      for (let width = from; width >= 300; width -= 7) await at(width);
      const down = seen.splice(0);
      for (let i = down.length - 1; i >= 0; i--) await at(from - 7 * i);
      el.style.width = '';
      return { down, up: seen.reverse() };
    }, bar);
    expect(stages.down, bar).toEqual([...stages.down].sort((a, b) => a - b));
    expect(stages.up, bar).toEqual(stages.down);
    expect(stages.down[0], bar).toBe(0);
    expect(new Set(stages.down).size, bar).toBeGreaterThan(2);
  }
});

test('nothing in the bars moves while the work is saved', async ({ page }) => {
  await start(page, 'wide', false);
  const places = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('.topbar button, .topbar input, .transport button'))
        .filter((e) => e.checkVisibility())
        .map(
          (e) =>
            `${e.getAttribute('aria-label') ?? e.textContent} ${Math.round(e.getBoundingClientRect().x)}`,
        ),
    );
  await tandem(page, (t) => t.session.setMeta({ shared: true, status: 'connected' }));
  // With others there the right side is the longer one, and pushes the workspaces off the middle.
  await people(page, 6);
  for (const width of [1366, 1120, 1024, 1000, 768]) {
    await size(page, width, 600);
    await tandem(page, (t) => t.session.settled.set(true));
    await expect(page.locator('.conn')).toHaveText('All changes synced');
    const rest = await places();
    await tandem(page, (t) => t.session.settled.set(false));
    await expect(page.locator('.conn')).toHaveText('Syncing…');
    expect(await places(), `${width}`).toEqual(rest);
  }
});

test('the keyboard goes with a control that is left out, and comes back with it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page);
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  await page.locator('.transport').getByRole('button', { name: 'Loop playback' }).focus();
  await size(page, 640, 700);
  expect(await focused()).toBe('More viewer controls');
  await size(page, 1440, 900);
  expect(await focused()).toBe('Preview quality');
  await page.locator('.topbar__meta').focus();
  await size(page, 640, 700);
  expect(await focused()).toBe('Project name');
});

test('work that takes a while is in the bar over the timeline, and a notice where that has no room', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page);
  const begin = (name: string) =>
    page.evaluate(async (name) => {
      const at = '/src/state/working.ts';
      const { work } = await import(/* @vite-ignore */ at);
      const w = window as any;
      w.done = work(w.tandem.session, name, (signal: AbortSignal, tell: (part: number) => void) => {
        w.tell = tell;
        return new Promise((resolve) => signal.addEventListener('abort', () => resolve('stopped')));
      });
    }, name);
  const row = page.locator('.tl__toolbar');
  const inBar = row.locator('.working');
  const notice = page.locator('.toast--working');
  const boxes = () =>
    row
      .locator('button:visible')
      .evaluateAll((all) =>
        all.filter((el) => !el.closest('.working')).map((el) => Math.round(el.getBoundingClientRect().x)),
      );
  const before = await boxes();
  await begin('Listening…');
  await expect(inBar).toBeVisible();
  await expect(notice).toHaveCount(0);
  // Nothing beside it moves, at no per cent.
  expect(await boxes()).toEqual(before);
  await page.evaluate(() => (window as any).tell(0.07));
  const place = await inBar.boundingBox();
  await page.evaluate(() => (window as any).tell(1));
  await expect(inBar).toContainText('100 %');
  expect(await inBar.boundingBox()).toEqual(place);
  // In every window it is in one of the two, whole, and lies over nothing in the bar.
  const seen = new Set<string>();
  for (const [width, height] of [
    [1366, 650],
    [1024, 600],
    [820, 600],
    [683, 325],
    [1024, 600],
  ]) {
    await size(page, width, height);
    const bar = await inBar.isVisible();
    seen.add(bar ? 'bar' : 'notice');
    await expect(notice, `${width}x${height}`).toHaveCount(bar ? 0 : 1);
    await expect(bar ? inBar : notice).toBeInViewport({ ratio: 1 });
    expect(await faults(page), `${width}x${height}`).toEqual([]);
  }
  expect([...seen].sort()).toEqual(['bar', 'notice']);
  // A name that is too long for it is cut, and "Stop" is where it was. It is ended with the keyboard.
  await inBar.getByRole('button', { name: 'Stop' }).click();
  await expect(inBar).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).done)).toBe('stopped');
  await begin('Finding out how the camera has moved in three clips…');
  expect(await faults(page)).toEqual([]);
  await inBar.getByRole('button', { name: 'Stop' }).focus();
  await page.keyboard.press('Enter');
  await expect(inBar).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  expect(errors.filter((e) => !e.includes('Failed to load resource'))).toEqual([]);
});
