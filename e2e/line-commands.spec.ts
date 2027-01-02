import { expect, test, type Browser, type Page } from '@playwright/test';
import { importFixtures, markRange, newProject, noReloads, submenu, trackErrors } from './helpers';
import { shot } from './people';

/**
 * What the commands of the timeline leave behind: where the playhead stands after adding and
 * pasting, which gaps there are and how they close, in what order files are listed and laid down,
 * what "Paste attributes" takes along, and what is said of a clip that is out of sync and of a
 * transition that has to repeat frames.
 */

interface Point {
  x: number;
  y: number;
}

/** `name@start+duration` for every clip of the track labelled V1, A2, …, in order. */
const row = (page: Page, label: string): Promise<string[]> =>
  page.evaluate((label) => {
    const p = (window as any).tandem.session.store.get();
    const name = (id: string) => `${p.tracks[id].kind === 'video' ? 'V' : 'A'}${p.tracks[id].order + 1}`;
    return (Object.values(p.clips) as any[])
      .filter((c) => name(c.trackId) === label)
      .sort((a, b) => a.start - b.start)
      .map((c) => `${c.name.replace(/\.\w+$/, '')}@${c.start}+${c.duration}`);
  }, label);

const clip = (page: Page, id: string): Promise<any> =>
  page.evaluate((id) => (window as any).tandem.session.store.get().clips[id], id);

/** The ids of the clips of one kind, from left to right. */
const idsOf = (page: Page, type: 'video' | 'audio' | 'image'): Promise<string[]> =>
  page.evaluate(
    (type) =>
      (Object.values((window as any).tandem.session.store.get().clips) as any[])
        .filter((c) => c.type === type)
        .sort((a, b) => a.start - b.start)
        .map((c) => c.id),
    type,
  );

const frame = (page: Page): Promise<number> =>
  page.evaluate(() => (window as any).tandem.session.player.getFrame());
const seek = (page: Page, f: number): Promise<void> =>
  page.evaluate((f) => (window as any).tandem.cmd.seek(f), f);
const commit = (page: Page, edits: unknown[]): Promise<void> =>
  page.evaluate((edits) => (window as any).tandem.session.store.commit(edits), edits);
const select = (page: Page, ids: string[]): Promise<void> =>
  page.evaluate((ids) => (window as any).tandem.ui.getState().select(ids), ids);
const uiState = (page: Page, key: string): Promise<any> =>
  page.evaluate((key) => (window as any).tandem.ui.getState()[key], key);

const MASK = {
  type: 'ellipse',
  x: 0,
  y: 0,
  w: 0.5,
  h: 0.5,
  rotation: 0,
  feather: 0.1,
  radius: 0,
  invert: false,
};

const toast = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });

/** The lane of a track, found by where its head stands in the list. */
async function laneOf(page: Page, label: string) {
  const at = await page
    .locator('.th__tag')
    .evaluateAll((tags, label) => tags.findIndex((t) => t.textContent === label), label);
  expect(at, `track ${label}`).toBeGreaterThanOrEqual(0);
  return page.locator('.lane').nth(at);
}

/** The point of the page over `f` in the middle of a lane. */
async function at(page: Page, label: string, f: number): Promise<Point> {
  const box = (await (await laneOf(page, label)).boundingBox())!;
  const x = await page.evaluate((f) => {
    const { ppf, scrollX } = (window as any).tandem.ui.getState();
    return f * ppf - scrollX;
  }, f);
  return { x: box.x + x, y: box.y + box.height / 2 };
}
const click = async (page: Page, label: string, f: number): Promise<void> => {
  const { x, y } = await at(page, label, f);
  await page.mouse.click(x, y);
};

/** The brightness of the middle of the picture on screen, 0–255. */
const brightness = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const d: Uint8Array = (window as any).tandem.session.player.compositor.readPixels();
    let sum = 0;
    for (let i = 0; i < d.length; i += 4 * 101) sum += Math.max(d[i], d[i + 1], d[i + 2]);
    return sum / Math.ceil(d.length / 404);
  });

/** The files of the pool by name, as they are listed. */
const listed = (page: Page): Promise<string[]> =>
  page.locator('.lib .asset').evaluateAll((cards) => cards.map((c) => c.getAttribute('aria-label')!));

/** Wait until a preference is written down, which happens a moment after it has changed. */
const kept = (page: Page, key: string, value: unknown) =>
  expect
    .poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem('tandem.ui.v1') ?? '{}')[key], key))
    .toBe(value);

const plus = (page: Page, name: string) =>
  page.locator(`.asset[aria-label="${name}"]`).getByRole('button', { name: /^Add .* to timeline$/ });

/** Press the “+” of a card, as somebody does who points at it. */
async function add(page: Page, name: string): Promise<void> {
  await page.locator(`.asset[aria-label="${name}"]`).hover();
  await plus(page, name).click();
}

/** Three shots of four seconds on V1 with their sound on A1, added as they are by hand. */
async function threeShots(page: Page, more: string[] = []): Promise<void> {
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4', ...more]);
  for (let i = 1; i <= 3; i++) {
    await add(page, 'testsrc.mp4');
    await expect.poll(() => row(page, 'V1')).toHaveLength(i);
  }
}
const THREE = ['testsrc@0+120', 'testsrc@120+120', 'testsrc@240+120'];

/** The other person, in a browser of their own, who came by an invitation for `role`. */
async function joined(page: Page, browser: Browser, role: 'editor' | 'viewer') {
  await expect(page.locator('.conn')).toContainText('All changes synced');
  const link: string = await page.evaluate(
    (role) => (window as any).tandem.session.inviteLink(role),
    role as string,
  );
  const count = await page.locator('.clip').count();
  const context = await browser.newContext();
  await noReloads(context);
  const other = await context.newPage();
  await other.goto(link);
  await other.waitForFunction(
    (n) => Object.keys((window as any).tandem?.session?.store.get().clips ?? {}).length === n,
    count,
  );
  return { other, close: () => context.close() };
}

// A source file saved while this runs must not start the page anew in the middle of a test.
test.beforeEach(({ page }) => noReloads(page));

test.describe('adding files one after another', () => {
  test('makes a row that stays in view, with the last picture on screen at the end', async ({ page }) => {
    const errors = trackErrors(page);
    await threeShots(page, ['green.png']);
    expect(await row(page, 'V1')).toEqual(THREE);
    expect(await row(page, 'A1')).toEqual(THREE);
    expect(await frame(page)).toBe(360);
    // All of it is in view, with nobody having asked for that.
    const last = (await page.locator('.clip').last().boundingBox())!;
    const tl = (await page.locator('.lane').first().boundingBox())!;
    expect(last.x + last.width).toBeLessThanOrEqual(tl.x + tl.width);
    // The playhead stands behind the last frame, which is what the viewer goes on showing.
    await expect.poll(() => brightness(page)).toBeGreaterThan(40);
    // A step further there is nothing.
    await page.locator('.tl').focus();
    await page.keyboard.press('ArrowRight');
    expect(await frame(page)).toBe(361);
    await expect.poll(() => brightness(page)).toBeLessThan(5);

    // Once somebody has zoomed, the view is theirs.
    await page.keyboard.press('Home');
    await page.keyboard.press('Equal');
    const { ppf } = await page.evaluate(() => (window as any).tandem.ui.getState());
    await page.keyboard.press('End');
    await add(page, 'green.png');
    await expect.poll(() => row(page, 'V1')).toHaveLength(4);
    expect(await uiState(page, 'ppf')).toBe(ppf);
    // Until the whole timeline is asked for again.
    await page.locator('.tl').focus();
    await page.keyboard.press('Shift+z');
    const fitted = await uiState(page, 'ppf');
    await add(page, 'testsrc.mp4');
    await add(page, 'testsrc.mp4');
    await expect.poll(() => uiState(page, 'ppf')).toBeLessThan(fitted);
    expect(errors).toEqual([]);
  });

  test('a sound goes under the film when the playhead stands on its end, and says so', async ({ page }) => {
    await threeShots(page, ['tone.ogg']);
    await add(page, 'tone.ogg');
    await expect(toast(page, '“tone.ogg” lies under the picture, from its start.')).toBeVisible();
    expect(await row(page, 'A2')).toEqual(['tone@0+90']);
    // The next picture still goes on from the last one.
    expect(await frame(page)).toBe(360);
    await toast(page, 'lies under').getByRole('button', { name: 'Undo' }).click();
    expect(await idsOf(page, 'audio')).toHaveLength(3);
    expect(await row(page, 'V1')).toEqual(THREE);
    // Elsewhere it goes where the playhead is.
    await seek(page, 200);
    await add(page, 'tone.ogg');
    await expect.poll(() => row(page, 'A2')).toEqual(['tone@200+90']);
  });

  test('a film that begins with its music gets the first picture over that, and says so', async ({
    page,
  }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4', 'testsrc.webm', 'tone.ogg']);
    await add(page, 'tone.ogg');
    await expect.poll(() => frame(page)).toBe(90);
    await add(page, 'testsrc.mp4');
    await expect(toast(page, '“testsrc.mp4” lies over the sound, from its start.')).toBeVisible();
    await add(page, 'testsrc.webm');
    expect(await row(page, 'V1')).toEqual(['testsrc@0+120', 'testsrc@120+120']);
    // The sounds of the shots stay together on one track, also where the music has ended.
    expect(await row(page, 'A1')).toEqual(['tone@0+90']);
    expect(await row(page, 'A2')).toEqual(['testsrc@0+120', 'testsrc@120+120']);
    await shot(page, 'music-first');
  });

  test('several files make a row of pictures with the sounds under them', async ({ page }) => {
    await newProject(page);
    await importFixtures(page, ['tone.ogg', 'testsrc.mp4', 'green.png', 'testsrc.webm']);
    // The first and the last of the list, with Shift: everything between them too.
    await page.locator('.asset[aria-label="testsrc.webm"]').click();
    await page.locator('.asset[aria-label="tone.ogg"]').click({ modifiers: ['Shift'] });
    await add(page, 'green.png');
    await expect.poll(() => row(page, 'V1')).toHaveLength(3);
    // In the order they are listed in, which is the order they were chosen in.
    expect(await row(page, 'V1')).toEqual(['testsrc@0+120', 'green@120+150', 'testsrc@270+120']);
    expect(await row(page, 'A1')).toEqual(['testsrc@0+120', 'testsrc@270+120']);
    expect(await row(page, 'A2')).toEqual(['tone@0+90']);
    expect(await frame(page)).toBe(390);
    await page.keyboard.press('Control+z');
    expect(await page.locator('.clip').count()).toBe(0);
  });

  test('something can be put past the end, and playing still stops at the end', async ({ page }) => {
    await threeShots(page);
    await seek(page, 330);
    await page.locator('.tl').focus();
    await page.keyboard.press('Space');
    await expect.poll(() => frame(page), { timeout: 30_000 }).toBe(360);
    await expect
      .poll(() => page.evaluate(() => (window as any).tandem.session.player.getState().playing))
      .toBe(false);
    await expect.poll(() => brightness(page)).toBeGreaterThan(40);

    // On the ruler behind the last clip: a gap on purpose.
    const ruler = (await page.locator('.ruler').first().boundingBox())!;
    const { x } = await at(page, 'V1', 375);
    await page.mouse.click(x, ruler.y + ruler.height / 2);
    const there = await frame(page);
    expect(there).toBeGreaterThan(365);
    await add(page, 'testsrc.mp4');
    expect((await row(page, 'V1')).at(-1)).toBe(`testsrc@${there}+120`);
    // Undone, the playhead is back at the end of what there is.
    await page.locator('.tl').focus();
    await page.keyboard.press('Control+z');
    await expect.poll(() => frame(page)).toBe(360);
  });

  test('the playhead rests on the end of the film again when the last shot was carried about', async ({
    page,
  }) => {
    await threeShots(page);
    expect(await frame(page)).toBe(360);
    // The film is shorter for as long as its last shot is held over the first one.
    const [from, to] = [await at(page, 'V1', 300), await at(page, 'V1', 100)];
    const carry = async (): Promise<void> => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await expect
        .poll(() => page.evaluate(() => (window as any).tandem.session.player.getFrame()))
        .toBeLessThan(360);
    };
    await carry();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(THREE);
    await expect.poll(() => frame(page)).toBe(360);
    // Brought back by the hand as well, which leaves everything as it was.
    await carry();
    await page.mouse.move(from.x, from.y, { steps: 6 });
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(THREE);
    await expect.poll(() => frame(page)).toBe(360);
    // Let go of somewhere earlier, the film is shorter, and that is where it goes on.
    await carry();
    await page.mouse.up();
    await expect.poll(() => row(page, 'V1')).not.toEqual(THREE);
    await expect.poll(() => frame(page)).toBe(240);
  });

  test('the last picture can be clicked and graded on the very end, and nothing past it exports', async ({
    page,
  }) => {
    await threeShots(page);
    expect(await frame(page)).toBe(360);
    await page.evaluate(() => (window as any).tandem.ui.getState().clearSelection());
    const [, , last] = await idsOf(page, 'video');
    const picture = (await page.locator('.viewer__frame').boundingBox())!;
    await page.mouse.click(picture.x + picture.width / 2, picture.y + picture.height / 2);
    expect(await uiState(page, 'selection')).toContain(last);

    // With nothing selected the Colour panel is on the clip that is shown.
    await page.evaluate(() => {
      const ui = (window as any).tandem.ui.getState();
      ui.clearSelection();
      ui.set({ workspace: 'color' });
    });
    await expect(page.locator('.color__clip')).toContainText('testsrc');
    await seek(page, 361);
    await expect(page.locator('.color__clip')).toHaveCount(0);

    const exported = async (range: { in: number; out: number }) => {
      await markRange(page, range);
      await page.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: 'export' }));
      await expect(page.locator('.exp')).toBeVisible();
      await expect(page.locator('.exp .spinner')).toHaveCount(0);
    };
    const nothing = page.locator('.exp', { hasText: 'There is nothing between the in and the out point' });
    const start = page.locator('.dialog__foot .btn--primary');
    await exported({ in: 400, out: 500 });
    await expect(nothing).toBeVisible();
    await expect(start).toBeDisabled();
    await page.keyboard.press('Escape');
    await exported({ in: 340, out: 500 });
    await expect(nothing).toHaveCount(0);
    await expect(start).toBeEnabled();
  });

  test('playing keeps to what there is, from past the end and with a range that reaches past it', async ({
    page,
  }) => {
    await threeShots(page);
    const player = (what: 'play' | 'range') =>
      page.evaluate((what) => {
        const { player } = (window as any).tandem.session;
        if (what === 'play') return player.play();
        player.setRange({ in: 345, out: 500 });
        player.seek(345);
      }, what);
    const playing = () =>
      page.evaluate(() => (window as any).tandem.session.player.getState().playing as boolean);

    // Backwards from past the end it begins at the end, and not with black that nobody has put there.
    await seek(page, 900);
    await page.locator('.tl').focus();
    await page.keyboard.press('j');
    expect(await frame(page)).toBeLessThanOrEqual(360);
    // A click on the ruler past the end, while it plays, is the end.
    await seek(page, 900);
    expect(await frame(page)).toBeLessThanOrEqual(360);
    await page.keyboard.press('k');
    expect(await playing()).toBe(false);

    await player('range');
    await player('play');
    await expect.poll(playing, { timeout: 30_000 }).toBe(false);
    expect(await frame(page)).toBe(360);
  });
});

test.describe('pasting', () => {
  test('three times makes a row, and what it covers is named, with a way back', async ({ page }) => {
    await threeShots(page);
    await select(page, [(await idsOf(page, 'video'))[0], (await idsOf(page, 'audio'))[0]]);
    await page.locator('.tl').focus();
    await page.keyboard.press('Control+c');
    await page.keyboard.press('End');
    for (let i = 0; i < 3; i++) await page.keyboard.press('Control+v');
    const more = ['testsrc@360+120', 'testsrc@480+120', 'testsrc@600+120'];
    expect(await row(page, 'V1')).toEqual([...THREE, ...more]);
    expect(await row(page, 'A1')).toEqual([...THREE, ...more]);
    expect(await frame(page)).toBe(720);
    // What was pasted is selected, and all of it in view.
    expect(await uiState(page, 'selection')).toHaveLength(2);

    await seek(page, 120);
    await page.keyboard.press('Control+v');
    await expect(toast(page, '“testsrc.mp4” was replaced')).toBeVisible();
    await toast(page, 'was replaced').getByRole('button', { name: 'Undo' }).click();
    expect(await row(page, 'V1')).toEqual([...THREE, ...more]);
    // As an insert nothing is covered, and the row grows from the front.
    await seek(page, 0);
    await page.keyboard.press('Control+Shift+v');
    await page.keyboard.press('Control+Shift+v');
    expect(await row(page, 'V1')).toHaveLength(8);
    expect(await frame(page)).toBe(240);
  });
});

test.describe('a gap', () => {
  test('is offered to be closed when a delete leaves one, and is closed by a click and Delete', async ({
    page,
  }) => {
    await threeShots(page);
    const [, middle] = await idsOf(page, 'video');
    await select(page, [middle, (await idsOf(page, 'audio'))[1]]);
    await page.locator('.tl').focus();
    await page.keyboard.press('Delete');
    const holed = ['testsrc@0+120', 'testsrc@240+120'];
    const closed = ['testsrc@0+120', 'testsrc@120+120'];
    expect(await row(page, 'V1')).toEqual(holed);
    await toast(page, 'That left a gap in the picture.').getByRole('button', { name: 'Close gap' }).click();
    expect(await row(page, 'V1')).toEqual(closed);
    // The sound comes along, and it is a step of its own.
    expect(await row(page, 'A1')).toEqual(closed);
    await page.locator('.tl').focus();
    await page.keyboard.press('Control+z');
    expect(await row(page, 'V1')).toEqual(holed);
    await page.keyboard.press('Control+z');
    expect(await row(page, 'V1')).toEqual(THREE);
    // The offer goes with the gap, however that was closed.
    await select(page, [middle, (await idsOf(page, 'audio'))[1]]);
    await page.keyboard.press('Delete');
    await expect(toast(page, 'That left a gap in the picture.')).toBeVisible();
    await page.keyboard.press('Control+z');
    await expect(toast(page, 'That left a gap in the picture.')).toHaveCount(0, { timeout: 2000 });
    await page.keyboard.press('Control+Shift+z');
    expect(await row(page, 'V1')).toEqual(holed);

    // By hand: a click selects the gap and says what can be done, and Delete does it.
    await click(page, 'V1', 180);
    const gap = page.locator('.lane__gap');
    await expect(gap).toHaveText('Delete closes this gap');
    const from = await at(page, 'V1', 120);
    const box = (await gap.boundingBox())!;
    expect(Math.abs(box.x - from.x)).toBeLessThan(2);
    await expect(page.locator('[role="status"]', { hasText: 'Gap on V1' })).toHaveCount(1);
    await page.keyboard.press('Delete');
    expect(await row(page, 'V1')).toEqual(closed);
    expect(await row(page, 'A1')).toEqual(closed);
    await expect(gap).toHaveCount(0);

    // Another click, a clip or Escape lets go of it.
    await page.keyboard.press('Control+z');
    await click(page, 'V1', 180);
    await expect(gap).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(gap).toHaveCount(0);
    await click(page, 'V1', 180);
    await click(page, 'V1', 60);
    await expect(gap).toHaveCount(0);
    expect(await uiState(page, 'selection')).toHaveLength(2);
    // Behind the last clip there is no gap to close.
    await click(page, 'V1', 370);
    await expect(gap).toHaveCount(0);
  });

  test('can be closed with the keyboard alone, which is back at the clips then', async ({ page }) => {
    await threeShots(page);
    const [first, , last] = await idsOf(page, 'video');
    const clip = (id: string) => page.locator(`.clip[data-clip="${id}"]`);
    // The lanes are one stop, a Tab after the last button of the track headers.
    await page
      .getByRole('button', { name: /^Lock, / })
      .last()
      .focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Home');
    await expect(clip(first)).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Delete');
    expect(await row(page, 'V1')).toEqual(['testsrc@0+120', 'testsrc@240+120']);
    await expect(clip(last)).toBeFocused();
    // The offer is one Tab from there.
    const offer = toast(page, 'That left a gap in the picture.');
    await page.keyboard.press('Tab');
    await expect(offer.getByRole('button', { name: 'Close gap' })).toBeFocused();
    await page.keyboard.press('Enter');
    expect(await row(page, 'V1')).toEqual(['testsrc@0+120', 'testsrc@120+120']);
    await expect(offer).toHaveCount(0);
    await expect(clip(last)).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(clip(first)).toBeFocused();
  });

  test('pressed with the pointer, it does not bring the keyboard back to the pool when a key comes next', async ({
    page,
  }) => {
    await threeShots(page);
    // The keyboard was at the button in the pool that the shots were added with.
    const pool = page.locator('.asset__add');
    await pool.first().focus();
    const middle = [(await idsOf(page, 'video'))[1], (await idsOf(page, 'audio'))[1]];
    await select(page, middle);
    await page.evaluate(() => (window as any).tandem.cmd.delete(false));
    // The notice takes a second to go, for the key to come while it does.
    await page.evaluate(() => {
      const real = window.setTimeout.bind(window) as typeof setTimeout;
      window.setTimeout = ((fn: () => void, ms?: number) =>
        real(fn, ms === 120 ? 1000 : ms)) as typeof setTimeout;
    });
    const offer = toast(page, 'That left a gap in the picture.');
    await offer.getByRole('button', { name: 'Close gap' }).click();
    expect(await row(page, 'V1')).toEqual(['testsrc@0+120', 'testsrc@120+120']);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    expect(await row(page, 'V1')).toEqual(THREE);
    await expect(offer).toHaveCount(1);
    await expect(offer).toHaveCount(0);
    await expect(pool.first()).not.toBeFocused();
    // Delete is still about the clips, and does not ask whether the file is to go.
    await select(page, middle);
    await page.keyboard.press('Delete');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await row(page, 'V1')).toEqual(['testsrc@0+120', 'testsrc@240+120']);
  });

  test('a second gap makes the offer once more, and not twice', async ({ page }) => {
    await threeShots(page);
    const offer = toast(page, 'That left a gap in the picture.');
    await page.evaluate(() => {
      const { cmd, ui } = (window as any).tandem;
      ui.getState().clearSelection();
      cmd.seek(300);
      cmd.split();
    });
    const pictures = await idsOf(page, 'video');
    const sounds = await idsOf(page, 'audio');
    await select(page, [pictures[0], sounds[0]]);
    await page.locator('.tl').focus();
    await page.keyboard.press('Delete');
    await expect(offer).toHaveCount(1);
    await select(page, [pictures[2], sounds[2]]);
    await page.keyboard.press('Delete');
    expect(await row(page, 'V1')).toEqual(['testsrc@120+120', 'testsrc@300+60']);
    // The gap of the first offer is still there, and the one button closes the later one.
    await page.waitForTimeout(400);
    await expect(offer).toHaveCount(1);
    await offer.getByRole('button', { name: 'Close gap' }).click();
    expect(await row(page, 'V1')).toEqual(['testsrc@120+120', 'testsrc@240+60']);
  });

  test('a trim offers it too, and the ripple switch, which is remembered, leaves none', async ({ page }) => {
    await threeShots(page);
    // The left edge of the second shot, by hand.
    const edge = await at(page, 'V1', 121);
    const to = await at(page, 'V1', 150);
    await page.mouse.move(edge.x, edge.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    const notice = toast(page, 'That left a gap in the picture.');
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: 'Close gap' }).click();
    const [, second, third] = await row(page, 'V1');
    expect(second).toMatch(/^testsrc@120\+/);
    expect(third).not.toBe('testsrc@240+120');
    await page.locator('.tl').focus();
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    expect(await row(page, 'V1')).toEqual(THREE);

    const ripple = page.getByRole('button', { name: 'Ripple editing' });
    await expect(ripple).toHaveAttribute('aria-pressed', 'false');
    await ripple.hover();
    await expect(page.locator('[role="tooltip"]')).toContainText(
      'Close gaps: what follows moves along when you trim or delete',
    );
    await ripple.click();
    await kept(page, 'rippleMode', true);
    await page.reload();
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    await expect(ripple).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => row(page, 'V1')).toEqual(THREE);
    await click(page, 'V1', 180);
    await page.keyboard.press('Delete');
    await expect.poll(() => row(page, 'V1')).toEqual(['testsrc@0+120', 'testsrc@120+120']);
    await expect(toast(page, 'gap')).toHaveCount(0);
  });

  test('goes when somebody else closes it, and someone who may only look selects none', async ({
    page,
    browser,
  }) => {
    await threeShots(page);
    const [, video, last] = await idsOf(page, 'video');
    const [, audio] = await idsOf(page, 'audio');
    await commit(
      page,
      [video, audio].map((id) => ({ op: 'removeClip', id })),
    );
    await click(page, 'V1', 180);
    await expect(page.locator('.lane__gap')).toBeVisible();
    const { other, close } = await joined(page, browser, 'editor');
    await expect(other.locator('.lane__gap')).toHaveCount(0);
    await other.evaluate((id) => {
      const { cmd, session } = (window as any).tandem;
      cmd.closeGap(session.store.get().clips[id].trackId, 180);
    }, last);
    await expect.poll(() => row(page, 'V1')).toEqual(['testsrc@0+120', 'testsrc@120+120']);
    await expect(page.locator('.lane__gap')).toHaveCount(0);
    await page.locator('.tl').focus();
    await page.keyboard.press('Delete');
    expect(await row(page, 'V1')).toHaveLength(2);
    await close();

    await page.evaluate(() => (window as any).tandem.cmd.undo());
    await commit(page, [{ op: 'updateClip', id: last, patch: { start: 240 } }]);
    const looking = await joined(page, browser, 'viewer');
    await click(looking.other, 'V1', 180);
    await expect(looking.other.locator('.lane__gap')).toHaveCount(0);
    await looking.close();
  });
});

test.describe('the files of the pool', () => {
  test('keep the order they were chosen in, and can be sorted', async ({ page }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.webm', 'green.png', 'testsrc-long.mp4']);
    const first = ['testsrc.webm', 'green.png', 'testsrc-long.mp4'];
    expect(await listed(page)).toEqual(first);
    await importFixtures(page, [
      'tone.ogg',
      'testsrc.mp4',
      'red.webm',
      'green.png',
      'warm.cube',
      'large.mp4',
    ]);
    await expect.poll(async () => (await listed(page)).length).toBe(9);
    expect(await listed(page)).toEqual([
      'tone.ogg',
      'testsrc.mp4',
      'red.webm',
      'green.png',
      'warm.cube',
      'large.mp4',
      ...first,
    ]);

    // By the keyboard: the button says what the files are sorted by.
    const sort = page.getByRole('button', { name: /^Sort media/ });
    await expect(sort).toHaveAccessibleName('Sort media: Newest import first');
    await sort.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitemradio', { name: 'Longest first' }).click();
    await expect(sort).toHaveAccessibleName('Sort media: Longest first');
    expect((await listed(page))[0]).toBe('testsrc-long.mp4');
    // Several are added as they are shown, in whatever order they were clicked.
    await page.locator('.asset[aria-label="red.webm"]').click();
    await page.locator('.asset[aria-label="testsrc-long.mp4"]').click({ modifiers: ['Control'] });
    await add(page, 'red.webm');
    await expect.poll(() => row(page, 'V1')).toEqual(['testsrc-long@0+810', 'red@810+60']);
    // It is remembered.
    await kept(page, 'poolSort', 'length');
    await page.reload();
    await expect(sort).toHaveAccessibleName('Sort media: Longest first');
    await sort.click();
    await page.getByRole('menuitemradio', { name: 'Name' }).click();
    expect((await listed(page)).slice(0, 4)).toEqual(['green.png', 'green.png', 'large.mp4', 'red.webm']);
  });
});

test.describe('paste attributes', () => {
  test('takes all of it, or what was chosen, and says which', async ({ page }) => {
    await threeShots(page);
    const [from, one, two] = await idsOf(page, 'video');
    const zoom = [0, 60].map((t) => ({ t, v: 1 + t / 60, e: 'linear' }));
    await commit(page, [
      {
        op: 'updateClip',
        id: from,
        patch: { flipH: true, anchorX: 0.2, fit: 'cover', keyframes: { scaleX: zoom, scaleY: zoom } },
      },
      { op: 'updateClip', id: from, patch: { mask: MASK } },
    ]);
    await select(page, [from]);
    await page.locator('.tl').focus();
    await page.keyboard.press('Control+Alt+c');
    await select(page, [one, two]);
    await page.keyboard.press('Control+Alt+v');
    await expect(toast(page, 'Transform, mask and keyframes pasted onto 2 clips')).toBeVisible();
    const { flipH, anchorX, fit, mask, keyframes } = await clip(page, from);
    for (const id of [one, two])
      expect(await clip(page, id)).toMatchObject({ flipH, anchorX, fit, mask, keyframes });
    // One step, and back.
    await page.keyboard.press('Control+z');
    expect(await clip(page, one)).toMatchObject({ flipH: false, mask: null, keyframes: {} });

    // Choose which, with the keyboard alone.
    await page.keyboard.press('Control+Alt+Shift+v');
    const dialog = page.getByRole('dialog', { name: 'Paste attributes' });
    await expect(dialog).toContainText('Choose what the 2 selected clips take over');
    // The copy has no grade of its own to give and no sound was selected, but the look is all there.
    await expect(dialog.getByRole('switch')).toHaveCount(6);
    await dialog.getByRole('switch', { name: 'Mask' }).focus();
    await page.keyboard.press('Space');
    await dialog.getByRole('switch', { name: 'Keyframes' }).focus();
    await page.keyboard.press('Space');
    await dialog.getByRole('button', { name: 'Paste' }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(toast(page, 'Transform pasted onto 2 clips')).toBeVisible();
    expect(await clip(page, two)).toMatchObject({ flipH: true, mask: null, keyframes: {} });
    // The choice is what the short way takes from now on, and the menu names it.
    await page.locator(`.clip[data-clip="${one}"]`).click({ button: 'right', position: { x: 30, y: 20 } });
    await submenu(page, 'Attributes');
    await expect(
      page.getByRole('menuitem', { name: /^Grade, look, effects, text style, transform and sound/ }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    // Nothing chosen, nothing to paste.
    await select(page, [one]);
    await page.locator('.tl').focus();
    await page.keyboard.press('Control+Alt+Shift+v');
    for (const name of ['Grade', 'Look', 'Effects', 'Transform'])
      await dialog.getByRole('switch', { name }).click();
    await expect(dialog.getByRole('button', { name: 'Paste' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(await uiState(page, 'pasteParts')).toContain('transform');
  });
});

test.describe('picture and sound that have come apart', () => {
  test('say by how much, and go back together by moving or by slipping', async ({ page, browser }) => {
    await threeShots(page);
    const [picture] = await idsOf(page, 'video');
    const sounds = await idsOf(page, 'audio');
    const sound = sounds[0];
    // The other two make room, and the sound comes to lie five frames late.
    await commit(page, [
      ...sounds.slice(1).map((id) => ({ op: 'removeClip', id })),
      { op: 'updateClip', id: sound, patch: { start: 5 } },
    ]);
    const chip = (id: string) => page.locator(`.clip[data-clip="${id}"] .clip__chip--warn`);
    await expect(chip(sound)).toHaveText('+5');
    await expect(chip(picture)).toHaveText('−5');
    await expect(page.locator(`.clip[data-clip="${sound}"]`)).toHaveAccessibleName(
      /out of sync, 5 frames later than its picture/,
    );
    const { other, close } = await joined(page, browser, 'viewer');
    await expect(other.locator(`.clip[data-clip="${sound}"] .clip__chip--warn`)).toHaveText('+5');
    await close();

    // From the menu of the clip: that clip moves, the other stays.
    await page.locator(`.clip[data-clip="${sound}"]`).click({ button: 'right', position: { x: 60, y: 20 } });
    await (await submenu(page, 'Out of sync')).getByRole('menuitem', { name: 'Move into sync' }).click();
    expect((await clip(page, sound)).start).toBe(0);
    expect((await clip(page, picture)).start).toBe(0);
    await expect(chip(sound)).toHaveCount(0);
    await page.locator('.tl').focus();
    await page.keyboard.press('Control+z');
    await expect(chip(sound)).toHaveText('+5');
    // From the inspector: what the sound plays is slipped, and it stays where it is.
    await select(page, [sound]);
    const note = page.locator('.insp__trouble[data-sync]');
    await expect(note).toContainText('Out of sync: this sound is 5 frames later than its picture.');
    await note.getByRole('button', { name: 'Slip into sync' }).click();
    // Its file has nothing before its start: the reason is given, with the other way.
    await expect(toast(page, 'not enough of the file')).toBeVisible();
    expect((await clip(page, sound)).start).toBe(5);
    // Selected with its picture: both are as long, and they begin and end at different places.
    const timing = page.locator('.insp');
    await select(page, [sound, picture]);
    await expect(timing.getByLabel('Duration', { exact: true })).toHaveValue('00:00:04:00');
    await expect(timing.getByLabel('Start', { exact: true })).toHaveValue('—');
    await expect(timing.locator('.insp__read').first()).toHaveText('—');
    await select(page, [picture]);
    await expect(timing.getByLabel('Start', { exact: true })).toHaveValue('00:00:00:00');
    await expect(timing.locator('.insp__read').first()).toHaveText('00:00:04:00');
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByLabel('Search commands').fill('move into sync');
    await page.keyboard.press('Enter');
    expect([(await clip(page, sound)).start, (await clip(page, picture)).start]).toEqual([5, 5]);
    await expect(note).toHaveCount(0);
  });
});

test.describe('a transition without enough material', () => {
  test('is hatched where it repeats a frame, and says so when it is set', async ({ page }) => {
    await threeShots(page);
    const [, second, third] = await idsOf(page, 'video');
    // Whole files meet here: there is nothing beyond the cut on either side.
    await select(page, [second]);
    await page.evaluate((id) => (window as any).tandem.cmd.applyTransition('crossDissolve', id), second);
    await expect(toast(page, 'This transition repeats frames.')).toBeVisible();
    const hatched = (id: string) => page.locator(`.clip[data-clip="${id}"] .clip__trans--in b`);
    await expect(hatched(second)).toHaveCount(2);
    const band = (await page.locator(`.clip[data-clip="${second}"] .clip__trans--in`).boundingBox())!;
    await page.mouse.click(band.x + band.width - 6, band.y + band.height / 2);
    await expect(page.locator('.insp [data-repeats]')).toContainText(
      'neither clip has enough of its file beyond the cut',
    );

    // Trimmed on both sides there is room: nothing is hatched, and nothing is said.
    await commit(page, [
      { op: 'updateClip', id: second, patch: { duration: 90 } },
      { op: 'updateClip', id: third, patch: { start: 210, duration: 90, sourceIn: 1 } },
    ]);
    await expect(toast(page, 'This transition repeats frames.')).toHaveCount(0, { timeout: 15_000 });
    await page.evaluate((id) => (window as any).tandem.cmd.applyTransition('crossDissolve', id), third);
    await expect(page.locator(`.clip[data-clip="${third}"] .clip__trans--in`)).toBeVisible();
    await expect(hatched(third)).toHaveCount(0);
    await expect(toast(page, 'This transition repeats frames.')).toHaveCount(0);
  });
});
