import { expect, test, type Locator, type Page } from '@playwright/test';
import { importFixtures, menuEntry, noReloads, submenu, trackErrors } from './helpers';
import {
  another,
  commit,
  group,
  inPage,
  lay,
  localProject,
  problems,
  root,
  seek,
  select,
} from './compound-stage';
import { at, clipOf } from './compound-lanes';

/**
 * The menus of the editor in a small window: each of them stands in it whole, says what its entries do
 * and why some cannot be chosen, and is worked with the pointer, the keyboard and a finger.
 */

test.use({ viewport: { width: 1024, height: 600 } });

/** A project with a clip of each kind: with and without its other half, and one that has come apart. */
async function stage(page: Page): Promise<void> {
  await localProject(page);
  await importFixtures(page, ['testsrc.mp4', 'tone.ogg', 'green.png']);
  await lay(page, [
    { id: 'film', type: 'video', track: 'v1', start: 0, duration: 60, file: 'testsrc.mp4', link: 'pair' },
    { id: 'heard', type: 'audio', track: 'a1', start: 0, duration: 60, file: 'testsrc.mp4', link: 'pair' },
    { id: 'alone', type: 'video', track: 'v1', start: 80, duration: 60, file: 'testsrc.mp4' },
    { id: 'tone', type: 'audio', track: 'a1', start: 80, duration: 60, file: 'tone.ogg' },
    { id: 'title', type: 'text', track: 'v2', start: 0, duration: 40 },
    { id: 'solid', type: 'solid', track: 'v2', start: 60, duration: 40 },
  ]);
  const p = await root(page);
  const picture = Object.values(p.assets).find((a) => a.kind === 'image')!;
  const v2 = p.clips.title.trackId;
  await commit(page, [
    {
      op: 'addClip',
      clip: { ...p.clips.alone, id: 'still', type: 'image', trackId: v2, start: 120, assetId: picture.id },
    },
    { op: 'setMarker', marker: { id: 'mark', frame: 70, name: 'Here', color: '#f59e0b', note: '' } },
  ]);
  await inPage(page, (t) => t.cmd.zoomFit());
}

/** The boxes of the menus that are open, whether each scrolls, and what stands in it. */
const shown = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.popover .menu')].map((menu) => {
      const box = menu.closest('.popover')!.getBoundingClientRect();
      const entries = [...menu.querySelectorAll('.menu-item')];
      return {
        inside:
          box.left >= 0 && box.top >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight,
        scrolls: menu.scrollHeight > menu.clientHeight + 1,
        lines: menu.querySelectorAll('[role="separator"]').length,
        rows: entries.length,
        both: entries.filter((e) => e.getAttribute('aria-haspopup') && e.querySelector('.kbd')).length,
        pictures: entries.filter((e) => e.querySelector('svg:not(.menu-item__check svg, .menu-item__more)'))
          .length,
        unnamed: entries.filter((e) => !e.textContent?.trim()).length,
      };
    }),
  );

/** Look at the menu that is open and at each one it leads to, and close it. */
async function lookThrough(page: Page, name: string): Promise<void> {
  const fits = async (which: string, count: number) => {
    const menus = await shown(page);
    expect(menus, which).toHaveLength(count);
    for (const menu of menus) {
      expect(menu, which).toMatchObject({ inside: true, scrolls: false, both: 0, pictures: 0, unnamed: 0 });
      expect(menu.lines, which).toBeLessThanOrEqual(4);
      expect(menu.rows, which).toBeLessThan(20);
    }
  };
  await expect(page.getByRole('menu').first(), name).toBeVisible();
  await fits(name, 1);
  const leading = page.locator('.popover:not(.popover--sub) [aria-haspopup="menu"]:not([aria-disabled])');
  for (const entry of await leading.all()) {
    const to = (await entry.textContent())!;
    await entry.click();
    await expect(page.getByRole('menu', { name: to, exact: true })).toBeVisible();
    await fits(`${name} › ${to}`, 2);
  }
  await close(page);
}

async function close(page: Page): Promise<void> {
  // A press on the page behind closes a menu and its submenu together.
  await page.locator('.topbar').click({ position: { x: 5, y: 2 } });
  await expect(page.getByRole('menu')).toHaveCount(0);
}

const labels = (menu: Locator): Promise<string[]> => menu.locator('.menu-item__label').allTextContents();

/** The menu of a clip, as a right-click on it opens it. */
async function menuOf(page: Page, id: string): Promise<Locator> {
  await clipOf(page, id).click({ button: 'right', position: { x: 8, y: 20 } });
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  return menu;
}

/** Bring the keyboard to a clip, as Tab and the arrow keys do. */
async function keyboardOn(page: Page, id: string): Promise<void> {
  await page.keyboard.press('Shift');
  await clipOf(page, id).focus();
  await expect(clipOf(page, id)).toBeFocused();
}

test('every menu stands whole in a small window, and so does every one it leads to', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);
  await stage(page);
  for (const name of [/^Menu$/, /^Edit commands$/, /^Sort media/]) {
    await page.getByRole('button', { name }).click();
    await lookThrough(page, `${name}`);
  }
  for (const id of ['film', 'heard', 'alone', 'tone', 'title', 'solid', 'still']) {
    await menuOf(page, id);
    await lookThrough(page, id);
  }
  // Several clips together, of which some have a partner.
  await select(page, ['film', 'heard', 'alone']);
  await menuOf(page, 'alone');
  await lookThrough(page, 'three clips');

  // A title that is a caption has an entry that leads to what there is for captions, and is cut to no beat.
  const { trackId: words } = (await root(page)).clips.title;
  const { name } = (await root(page)).tracks[words];
  await select(page, []);
  await commit(page, [{ op: 'updateTrack', id: words, patch: { name: 'Captions' } }]);
  expect(await labels(await menuOf(page, 'title'))).toContain('Captions');
  await lookThrough(page, 'a caption');
  // With cameras that can be lined up, and over another one, as when two people have placed them at one moment.
  await commit(page, [
    { op: 'updateClip', id: 'solid', patch: { start: 20 } },
    { op: 'updateClip', id: 'tone', patch: { start: 0 } },
  ]);
  await select(page, Object.keys((await root(page)).clips));
  expect(await labels(await menuOf(page, 'title'))).toContain('Move to a free track');
  await lookThrough(page, 'a caption with all the rest');
  await commit(page, [
    { op: 'updateClip', id: 'solid', patch: { start: 60 } },
    { op: 'updateClip', id: 'tone', patch: { start: 80 } },
  ]);
  await commit(page, [{ op: 'updateTrack', id: words, patch: { name } }]);

  // With music under a picture, whose beats are known, there is one entry more, and one that leads on for the music.
  const { tone } = (await root(page)).clips;
  await commit(page, [
    { op: 'updateClip', id: 'tone', patch: { start: 0, duration: 140 } },
    { op: 'updateAsset', id: tone.assetId!, patch: { beats: { at: [200, 700, 1200, 1700], ones: [0] } } },
  ]);
  await select(page, []);
  for (const id of ['film', 'tone']) {
    expect(await labels(await menuOf(page, id))).toContain(id === 'film' ? 'Cut to the beat' : 'Beats');
    await lookThrough(page, `${id} with music`);
  }

  // The longest there is: a compound clip whose sound has come away from it, lying over another clip.
  const made = await group(page, ['film', 'heard'], 'Scene');
  const { trackId } = (await root(page)).clips[made.pic];
  await commit(page, [
    { op: 'updateClip', id: made.snd!, patch: { start: 5 } },
    { op: 'updateClip', id: 'alone', patch: { start: 40, trackId } },
  ]);
  await select(page, []);
  for (const id of [made.pic, made.snd!]) {
    const menu = await menuOf(page, id);
    expect(await labels(menu)).toEqual(
      expect.arrayContaining(['Out of sync', ...(id === made.pic ? ['Move to a free track'] : [])]),
    );
    await lookThrough(page, `compound ${id}`);
  }

  for (const name of ['V1', 'A1']) {
    await page.locator('.th', { hasText: name }).click({ button: 'right', position: { x: 12, y: 8 } });
    await lookThrough(page, `track ${name}`);
  }
  const empty = await at(page, 150, 'v1');
  await page.mouse.click(empty.x, empty.y, { button: 'right' });
  await lookThrough(page, 'empty room');
  await page.locator('.ruler').click({ button: 'right', position: { x: 40, y: 8 } });
  await lookThrough(page, 'ruler');
  await page.locator('[data-marker="mark"]').click({ button: 'right' });
  await lookThrough(page, 'marker');
  for (const file of ['testsrc.mp4', 'tone.ogg', 'green.png']) {
    await page.locator('.asset', { hasText: file }).click({ button: 'right', position: { x: 20, y: 20 } });
    await lookThrough(page, file);
  }
  await page
    .locator('.pool .compound')
    .first()
    .click({ button: 'right', position: { x: 20, y: 20 } });
  await lookThrough(page, 'compound card');
  await clipOf(page, 'title').click({ position: { x: 8, y: 20 } });
  await page.locator('.kf').first().click({ button: 'right' });
  await lookThrough(page, 'keyframe');

  // These have their buttons in a wide viewer.
  await page.setViewportSize({ width: 1680, height: 600 });
  // In the first two one of several is chosen, and is told as the one that is. What is on or off is a tick.
  for (const [name, choices] of [
    ['Preview quality', 4],
    ['Viewer zoom', 6],
    ['View options', 0],
  ] as const) {
    await page.locator('.transport').getByRole('button', { name }).click();
    await expect(page.getByRole('menuitemradio'), name).toHaveCount(choices);
    await expect(page.getByRole('menuitemradio', { checked: true }), name).toHaveCount(choices ? 1 : 0);
    await lookThrough(page, name);
  }

  // And these are the menus of what a small window has no room for. Words that say something is wrong
  // take the room of the buttons there.
  await inPage(page, (t) => t.session.setMeta({ shared: true, status: 'offline' }));
  for (const [bar, name, width, height] of [
    ['.topbar', 'More', 640, 500],
    ['.transport', 'More viewer controls', 720, 500],
    ['.tl__toolbar', 'More tools', 480, 700],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.locator(bar).getByRole('button', { name, exact: true }).click();
    await lookThrough(page, name);
  }
  expect(problems(errors)).toEqual([]);
});

test('the menu of a clip has what is wanted every minute, and leads to the rest', async ({ page }) => {
  await stage(page);
  expect(await labels(await menuOf(page, 'film'))).toEqual([
    'Cut',
    'Copy',
    'Paste',
    'Duplicate',
    'Attributes',
    'Split at playhead',
    'Extend edit to playhead',
    'Delete',
    'Ripple delete',
    'Speed',
    'Picture',
    'Sound',
    'Add default transition',
    'Make compound clip',
    'Enabled',
    'Unlink',
    'Find and mark',
  ]);
  // The speed the clip has is the marked one of a few.
  const speed = await submenu(page, 'Speed');
  const marked = speed.getByRole('menuitemradio', { checked: true });
  await expect(marked).toHaveText(['100%', 'None']);
  await speed.getByRole('menuitemradio', { name: '200%' }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect.poll(async () => (await root(page)).clips.film.speed).toBe(2);
  // At a speed that is not one of them none is.
  await inPage(page, (t) => t.cmd.setSpeed(1.37));
  await menuOf(page, 'film');
  await expect((await submenu(page, 'Speed')).getByRole('menuitemradio', { checked: true })).toHaveText([
    'None',
  ]);
  await close(page);

  // What is on is ticked, and the tick is said.
  await menuOf(page, 'film');
  const enabled = menuEntry(page, 'Enabled');
  await expect(enabled).toHaveAttribute('role', 'menuitemcheckbox');
  await expect(enabled).toHaveAttribute('aria-checked', 'true');
  await enabled.click();
  expect((await root(page)).clips.film.enabled).toBe(false);
  await menuOf(page, 'film');
  await expect(menuEntry(page, 'Enabled')).toHaveAttribute('aria-checked', 'false');
  await close(page);

  // The way it fits and what else is done to the picture, and its name in the list of colours.
  await menuOf(page, 'film');
  expect(await labels(await submenu(page, 'Picture'))).toEqual([
    'Fit inside frame',
    'Fill frame (crop)',
    'Fit on a blurred copy',
    'Stretch to frame',
    'Original size',
    'Zoom in…',
    'Zoom back',
    'Slow move…',
    'Mask…',
    'Hide an area',
    'In the corner',
    'Whole again',
  ]);
  await close(page);
  await menuOf(page, 'film');
  await expect((await submenu(page, 'Picture')).getByRole('menuitemradio', { checked: true })).toHaveText(
    'Fit inside frame',
  );
  await menuEntry(page, 'Stretch to frame').click();
  expect((await root(page)).clips.film.fit).toBe('stretch');
  await expect(page.locator('.toast', { hasText: '1 clip is now stretched to the frame.' })).toBeVisible();
  await menuOf(page, 'film');
  await (await submenu(page, 'Find and mark')).getByRole('menuitemradio', { name: 'Teal' }).click();
  expect((await root(page)).clips.film.label).toBeTruthy();
});

test('a submenu is gone into and out of with the keyboard, one step at a time', async ({ page }) => {
  await stage(page);
  await keyboardOn(page, 'film');
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu').first();
  await expect(menuEntry(page, 'Cut')).toBeFocused();

  // By its first letters, then into it. The entry says that it leads on, and that it is open.
  await page.keyboard.type('spe');
  const lead = page.getByRole('menuitem', { name: 'Speed', exact: true });
  await expect(lead).toBeFocused();
  await expect(lead).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('ArrowRight');
  await expect(lead).toHaveAttribute('aria-expanded', 'true');
  await expect(menuEntry(page, '25%')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(lead).toBeFocused();
  await expect(page.getByRole('menu')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(menuEntry(page, '25%')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(lead).toBeFocused();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(clipOf(page, 'film')).toBeFocused();

  // Tab closes both, and the clip has the keyboard.
  await page.keyboard.press('Shift+F10');
  await page.keyboard.type('spe');
  await page.keyboard.press('ArrowRight');
  await expect(menuEntry(page, '25%')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(clipOf(page, 'film')).toBeFocused();

  // Choosing in it does the thing, and the keyboard is back on the clip as well.
  await page.keyboard.press('Shift+F10');
  await page.keyboard.type('spe');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toHaveCount(0);
  expect((await root(page)).clips.film.speed).toBe(0.5);
  await expect(clipOf(page, 'film')).toBeFocused();
  // It counts as a key pressed on the clip: when the clip goes, the keyboard goes on to the next.
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await root(page)).clips.film.speed).toBe(1);

  // The colours are a row: left goes along it, and from its first one out of it.
  await page.keyboard.press('Shift+F10');
  await page.keyboard.type('find');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menuitem', { name: /^Match frame/ })).toBeFocused();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitemradio').first()).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menuitemradio').nth(1)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('menuitem', { name: 'Find and mark', exact: true })).toBeFocused();
});

test('a submenu opens under a pointer that rests, and stays while the pointer is on its way', async ({
  page,
}) => {
  await stage(page);
  await menuOf(page, 'film');
  const middle = async (l: Locator) => {
    const b = (await l.boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, box: b };
  };
  const lead = page.getByRole('menuitem', { name: 'Speed', exact: true });
  const from = await middle(lead);
  await page.mouse.move(from.x, from.y);
  const speed = page.getByRole('menu', { name: 'Speed', exact: true });
  await expect(speed).toBeVisible();
  // The straight way to its lowest entry goes over the entries below, slowly enough to rest on each.
  const to = await middle(speed.getByRole('menuitem', { name: 'Freeze frame at playhead' }));
  const edge = to.box.x > from.x ? to.box.x : to.box.x + to.box.width;
  const steps = 24;
  // The page itself watches that it stays: looking from here at every step takes so long on a busy
  // machine that the pointer would count as standing still.
  await speed.evaluate((el) => {
    const seen = new MutationObserver(() => {
      if (!el.isConnected) (window as any).__wentAway = true;
    });
    seen.observe(document.body, { childList: true, subtree: true });
  });
  for (let i = 1; i <= steps; i++) {
    const share = (i / steps) * ((edge - from.x) / (to.x - from.x));
    await page.mouse.move(from.x + (to.x - from.x) * share, from.y + (to.y - from.y) * share);
    await page.waitForTimeout(25);
  }
  await page.mouse.move(to.x, to.y);
  // It rests there to read, for longer than an entry of the menu takes to open one of its own.
  await page.waitForTimeout(700);
  expect(await page.evaluate(() => (window as any).__wentAway)).toBeUndefined();
  await expect(speed).toBeVisible();

  // Going down the menu itself is not going there: the next entry's own takes its place.
  await page.mouse.move(from.x, from.y);
  const next = await middle(page.getByRole('menuitem', { name: 'Picture', exact: true }));
  await page.mouse.move(next.x, next.y, { steps: 3 });
  await expect(page.getByRole('menu', { name: 'Picture', exact: true })).toBeVisible();
  await expect(speed).toHaveCount(0);
  const plain = await middle(page.getByRole('menuitem', { name: /^Cut/ }));
  await page.mouse.move(plain.x, plain.y, { steps: 3 });
  await expect(page.getByRole('menu')).toHaveCount(1);

  // A press outside closes both at once.
  await page.mouse.move(from.x, from.y, { steps: 3 });
  await expect(speed).toBeVisible();
  await page.mouse.click(10, 590);
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('an entry that is off is reached, says why, and does nothing', async ({ page }) => {
  await stage(page);
  // The menu takes longer to open than the tip waits, and has its size at the end only. A tip that
  // follows another one waits for nothing, so this happens to whoever types quickly.
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--dur-2', '900ms');
    document.documentElement.style.setProperty('--ease-out', 'steps(1, end)');
  });
  await keyboardOn(page, 'title');
  await page.keyboard.press('Shift+F10');
  await page.keyboard.type('pas');
  const paste = page.getByRole('menuitem', { name: /^Paste/ });
  await expect(paste).toBeFocused();
  await expect(paste).toBeDisabled();
  await expect(paste).toHaveAttribute('aria-description', 'Nothing has been copied yet.');
  const why = page.locator('.tooltip', { hasText: 'Nothing has been copied yet.' });
  await expect(why).toBeVisible();
  // Beside the menu, where it covers no entry.
  for (const part of [why, page.locator('.popover')])
    await part.evaluate((el) => Promise.all(el.getAnimations().map((entrance) => entrance.finished)));
  const [tip, menu] = [(await why.boundingBox())!, (await page.locator('.popover').boundingBox())!];
  expect(tip.x >= menu.x + menu.width || tip.x + tip.width <= menu.x).toBe(true);
  const before = await root(page);
  await page.keyboard.press('Enter');
  await paste.click({ force: true });
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(why).toBeVisible();
  expect(await root(page)).toEqual(before);
  await page.keyboard.press('Escape');
  await expect(why).toHaveCount(0);

  // Without a clip before it a sound has nothing to fade from, and one clip has none to link to.
  await menuOf(page, 'tone');
  await expect(menuEntry(page, /^Add crossfade/)).toHaveAttribute(
    'aria-description',
    'This clip touches no other sound.',
  );
  await expect(menuEntry(page, /^Link selected/)).toHaveAttribute(
    'aria-description',
    'Select two or more clips first.',
  );
  await close(page);
  await page.locator('.th', { hasText: 'V2' }).click({ button: 'right', position: { x: 12, y: 8 } });
  await expect(menuEntry(page, 'Move up')).toHaveAttribute('aria-description', 'It is at the top already.');
  await expect(menuEntry(page, 'Move down')).toBeEnabled();
});

test('whoever may only look reads the whole menu, and why most of it is off', async ({ page, browser }) => {
  test.setTimeout(90_000);
  await noReloads(page);
  await page.goto('/');
  await page.locator('.starter').first().click();
  await page.waitForFunction(() => (window as any).tandem?.session?.getMeta().status === 'connected');
  await lay(page, [{ id: 'title', type: 'text', track: 'v1', start: 0, duration: 40 }]);
  const other = await another(page, browser, 'viewer');
  await clipOf(other.page, 'title').click({ button: 'right', position: { x: 8, y: 20 } });
  const menu = other.page.getByRole('menu');
  const why = 'You have view-only access to this project.';
  for (const name of [/^Cut/, /^Paste/, /^Delete/, /^Edit text/, 'Attributes', 'Words'])
    await expect(menuEntry(other.page, name)).toHaveAttribute('aria-description', why);
  // One that leads on stays shut, and what changes nothing can be chosen.
  await menuEntry(other.page, 'Words').click({ force: true });
  await expect(menu).toHaveCount(1);
  await expect(menuEntry(other.page, /^Copy/)).toBeEnabled();
  await expect(await submenu(other.page, 'Find and mark')).toBeVisible();
  await expect(menuEntry(other.page, 'Label')).toHaveAttribute('aria-description', why);
  await close(other.page);
  await other.page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(menuEntry(other.page, /^Import media/)).toHaveAttribute('aria-description', why);
  await close(other.page);
  // The same words on the buttons.
  await other.page.getByRole('button', { name: 'Undo', exact: true }).hover();
  await expect(other.page.locator('.tooltip')).toHaveText(`Undo${why}`);
  await other.context.close();
});

test('in a narrow window a submenu takes the place of its menu, and leads back to it', async ({ page }) => {
  await stage(page);
  await seek(page, 10);
  await page.setViewportSize({ width: 600, height: 600 });
  // The lanes are put up anew for a narrow window, and a clip that had the keyboard before that has it no longer.
  await expect(page.locator('.dock__tabs--below')).toBeVisible();
  await keyboardOn(page, 'title');
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menu')).toBeVisible();
  const row = page.getByRole('menuitem', { name: 'Find and mark', exact: true });
  await row.hover();
  await page.waitForTimeout(300);
  await expect(page.getByRole('menu')).toHaveCount(1);
  await expect(row).toBeVisible();
  await row.click();
  const inside = page.getByRole('menu', { name: 'Find and mark', exact: true });
  await expect(inside).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCount(1);
  expect((await shown(page))[0]).toMatchObject({ inside: true, scrolls: false });
  await page.getByRole('menuitem', { name: 'Back from Find and mark' }).click();
  await expect(row).toBeVisible();
  // Escape leads back too, and only then out.
  await row.click();
  await expect(inside).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('the keyboard goes back to where a menu was opened, also after the pointer', async ({ page }) => {
  await stage(page);
  const edit = page.getByRole('button', { name: 'Edit commands', exact: true });
  await edit.click();
  await (await submenu(page, 'Mark')).getByRole('menuitem', { name: /^Mark clip/ }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(edit).toBeFocused();
  await edit.click();
  const follow = page.getByRole('menuitemcheckbox', { name: 'Markers and comments follow ripple edits' });
  await expect(follow).toHaveAttribute('aria-checked', 'true');
  await follow.click();
  await expect(edit).toBeFocused();
  expect(await inPage(page, (t) => t.ui.getState().markersFollow)).toBe(false);
});

test('the picture is on the full screen by name, and back', async ({ page }) => {
  await stage(page);
  const full = () => page.evaluate(() => document.fullscreenElement?.className ?? null);
  await page.keyboard.press('Control+Shift+f');
  await expect.poll(full).toContain('viewer__stage');
  await page.keyboard.press('Control+Shift+f');
  await expect.poll(full).toBeNull();
});
