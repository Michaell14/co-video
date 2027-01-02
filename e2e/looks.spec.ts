import { expect, test, type Locator, type Page } from '@playwright/test';
import { importFixtures, newProject, noReloads, trackErrors } from './helpers';

/** Looks, the shape of the picture and what the library shows, as somebody meets them on the screen. */

test.beforeEach(async ({ page }) => {
  await noReloads(page);
});

const tab = (page: Page, name: string): Locator => page.getByRole('tab', { name, exact: true });

/**
 * How many tiles of the library have been drawn so far. The very module that draws them is asked: a
 * server that saw the file change hands it out at another address, where a second copy has drawn none.
 */
const drawn = (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const text = await (await fetch('/src/features/library/Looks.tsx')).text();
    const queue = await import(/* the address it is imported by */ /"([^"]*drawQueue[^"]*)"/.exec(text)![1]);
    return queue.tilesDrawn() as number;
  });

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
    await page.setViewportSize({ width: 1366, height: 580 });
    await sample(page);
    const size = await titleSize(page);
    const panel = inspector(page);
    await panel.getByRole('button', { name: '9:16', exact: true }).click();
    const notice = panel.getByRole('status');
    await expect(notice).toHaveText('3 clips do not fill the new frame. 1 title was made to fit.');
    expect(await frame(page)).toBe('1080x1920');
    expect(await titleSize(page)).toBeLessThan(size);

    // The buttons come next for the keyboard, and are a choice that can be changed.
    const fill = panel.getByRole('button', { name: 'Fill the frame' });
    const copy = panel.getByRole('button', { name: 'Blurred copy' });
    // In this low window they come in under the edge of the panel, which shows them.
    await expect(fill).toBeInViewport({ ratio: 1 });
    await expect(fill).toHaveAccessibleDescription(/^Makes the clips larger/);
    await panel.getByRole('textbox', { name: 'Size H' }).focus();
    await page.keyboard.press('Tab');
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

    // What was pressed is about that shape. In the next one everything is full already.
    await panel.getByRole('button', { name: '9:16', exact: true }).click();
    await fill.click();
    await expect(notice).toHaveText('3 clips now fill the frame.');
    await panel.getByRole('button', { name: '4:5', exact: true }).click();
    await expect(notice).toHaveText('1 title was made to fit.');
    await expect(fill).toHaveCount(0);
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

    // A size from the list does the same. The way back is told from the frame there is by then.
    await dialog.getByRole('button', { name: /^Resolution / }).click();
    await page.getByRole('option', { name: 'Vertical 1080p · 1080×1920' }).click();
    await expect(dialog.getByRole('status')).toContainText('3 clips do not fill the new frame.');
    expect(await titleSize(page)).toBeLessThan(size);
    await width.fill('3414');
    await page.keyboard.press('Enter');
    expect([await frame(page), await titleSize(page)]).toEqual(['3414x1920', size]);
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
    // Undone, that is not said any more, though the pointer rests on the notice and it would stay.
    await undo(page);
    await expect(page.locator('.toast', { hasText: 'Blurred copy' })).toHaveCount(0);
    expect([await frame(page), await fits(page)]).toEqual(['1080x1920', ['cover', 'cover', 'cover']]);
    // Whoever takes the shape back is not asked about it any more.
    for (let i = 0; i < 2; i++) await undo(page);
    expect(await frame(page)).toBe('1920x1080');
    await palette(page, 'phone', 'Make the project vertical (9:16)');
    await notice.hover();
    await undo(page);
    await expect(notice).toHaveCount(0);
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

    // The same for a file that is dropped on the empty timeline.
    await newProject(page);
    await page.evaluate(async () => {
      const { session, cmd } = (window as any).tandem;
      const canvas = Object.assign(document.createElement('canvas'), { width: 400, height: 400 });
      canvas.getContext('2d')!.fillRect(0, 0, 400, 400);
      const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!)));
      const spot = { seq: session.store.get().seq, frame: 0 };
      await cmd.importFiles([new File([blob], 'square.png', { type: 'image/png' })], spot);
    });
    await expect(toast(page, 'This clip is square, the project is wide (16:9).')).toBeVisible();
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

    // Of several it is told and passed on only while they fit in one way.
    const some = (which: number[]) =>
      page.evaluate((which) => {
        const { session, ui } = (window as any).tandem;
        const videos = (Object.values(session.store.get().clips) as any[])
          .filter((c) => c.type === 'video')
          .sort((a, b) => a.start - b.start);
        ui.getState().select(which.map((i) => videos[i].id));
      }, which);
    const others = panel.getByRole('button', { name: 'Use for all clips' });
    await some([0, 1]);
    await expect(panel.getByRole('button', { name: 'Fit —', exact: true })).toBeVisible();
    await expect(others).toHaveCount(0);
    await some([0, 2]);
    await expect(panel.getByRole('button', { name: 'Fit Fit inside frame', exact: true })).toBeVisible();
    await others.click();
    expect(await fits(page)).toEqual(['contain', 'contain', 'contain']);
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

const look = (page: Page, name: string): Locator =>
  page.getByRole('group', { name: 'Looks' }).getByRole('button', { name, exact: true });
/** The looks of the clips with a picture, in their order on the timeline, and how strong each is. */
const looks = (page: Page): Promise<string[]> =>
  editor(page, ({ session }) =>
    (Object.values(session.store.get().clips) as any[])
      .filter((c) => c.type !== 'audio')
      .sort((a, b) => a.start - b.start)
      .map((c) => {
        const inst = c.effects.find((e: any) => e.id === 'look');
        const { look, amount } = inst?.params ?? {};
        return !inst ? '' : amount === 1 ? look : `${look} ${Math.round(amount * 100)}`;
      }),
  );
/** How colourful the picture in the viewer is, from 0 for shades of grey. */
const colour = (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const read = await (window as any).tandem.session.player.readScope(48);
    if (!read) return -1;
    const data = read.data as Uint8ClampedArray;
    let sum = 0;
    for (let i = 0; i < data.length; i += 4)
      sum += Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
    return sum / (data.length / 4);
  });
/** What the document has got from everybody so far. */
const written = (page: Page): Promise<string> =>
  editor(page, ({ session }) =>
    JSON.stringify(
      [...session.doc.store.clients].map(([id, items]: any) => [id, items.at(-1).id.clock]).sort(),
    ),
  );
const away = (page: Page): Promise<void> => page.mouse.move(700, 640);

test.describe('looks', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await sample(page);
    await tab(page, 'Looks').click();
  });

  test('are found by what they are like, put on the film with a press, and taken back', async ({ page }) => {
    const errors = trackErrors(page);
    await expect(look(page, 'Original')).toHaveAttribute('aria-pressed', 'true');
    // The words that go with the picture, for somebody who does not see it.
    await expect(look(page, 'Original')).toHaveAccessibleDescription('Shows the clip as it is without one.');
    await page.getByLabel('Search looks').fill('vintage');
    await expect(page.getByRole('status').filter({ hasText: /^5 looks$/ })).toHaveCount(1);
    await expect(look(page, 'Original')).toHaveCount(0);
    // Nothing is selected. The title lies over the clip, and it is the film that is meant.
    await look(page, 'Seventies').click();
    expect(await looks(page)).toEqual(['seventies', '', '', '']);
    await expect(toast(page, 'Seventies added to “dusk.mp4”')).toBeVisible();
    await expect(look(page, 'Seventies')).toHaveAttribute('aria-pressed', 'true');
    const section = inspector(page).locator('.section', {
      has: page.getByRole('button', { name: 'Look', exact: true }),
    });
    await expect(section.getByRole('button', { name: 'Look Seventies' })).toBeInViewport();
    // It is not one of the effects, which are counted.
    await expect(page.locator('.clip', { hasText: 'dusk' }).locator('.clip__chip')).toHaveText('1');

    // The next one takes its place, on the clip and in the notice, and keeps the strength.
    const strength = page.locator('.lib__strength').getByRole('textbox', { name: 'Strength' });
    await strength.fill('40');
    await page.keyboard.press('Enter');
    await page.getByLabel('Search looks').fill('');
    await look(page, 'Winter').click();
    expect(await looks(page)).toEqual(['winter 40', '', '', '']);
    await expect(look(page, 'Winter')).toBeInViewport({ ratio: 1 });
    await expect(toast(page, 'Winter added')).toBeVisible();
    await expect(toast(page, 'Seventies')).toHaveCount(0);

    await undo(page);
    await expect(toast(page, 'Winter added')).toHaveCount(0);
    await undo(page);
    await undo(page);
    expect(await looks(page)).toEqual(['', '', '', '']);
    await expect(look(page, 'Original')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.lib__strength')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('are shown on the picture under the playhead, as it is without the look it has', async ({ page }) => {
    /** The mean colour of a tile. */
    const shown = (name: string): Promise<number[]> =>
      look(page, name)
        .locator('canvas')
        .evaluate((el) => {
          const { width, height } = el as HTMLCanvasElement;
          const { data } = (el as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, width, height);
          const sum = [0, 0, 0];
          for (let i = 0; i < data.length; i++) if (i % 4 < 3) sum[i % 4] += data[i];
          return sum.map((s) => Math.round((s * 4) / data.length));
        });
    const far = (a: number[], b: number[]): number => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
    // Only the tiles on the screen are drawn.
    const settled = async (name: string): Promise<number[]> => {
      await look(page, name).scrollIntoViewIfNeeded();
      await allDrawn(page);
      return shown(name);
    };
    const seek = (frame: number) => page.evaluate((f) => (window as any).tandem.cmd.seek(f), frame);
    const at = await editor(page, ({ session }) => session.player.getFrame());
    const dusk = await settled('Original');
    expect(far(dusk, await settled('Silver'))).toBeGreaterThan(10);
    await look(page, 'Silver').click();
    await expect(look(page, 'Silver')).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(900);
    expect(far(await settled('Original'), dusk)).toBeLessThan(3);
    // So it is while a clip is selected that is somewhere else on the timeline.
    await page.locator('.clip', { hasText: 'aurora' }).click();
    await expect(look(page, 'Original')).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(900);
    expect(far(await settled('Original'), dusk)).toBeLessThan(3);
    await page.evaluate(() => (window as any).tandem.ui.getState().clearSelection());
    // The film begins in black, on which all looks are alike: there it is the landscape of the effects.
    await seek(0);
    await expect.poll(() => shown('Original').then((c) => far(c, dusk))).toBeGreaterThan(10);
    expect(Math.max(...(await settled('Original')))).toBeGreaterThan(40);
    const landscape = await settled('Original');
    expect(far(landscape, await settled('Silver'))).toBeGreaterThan(10);
    // So it is for a clip whose file is not there, and not the clip that was looked at before.
    await seek(at);
    await expect.poll(() => settled('Original').then((c) => far(c, dusk))).toBeLessThan(3);
    const gone = await page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const p = store.get();
      const file = (Object.values(p.assets) as any[]).find((a) => a.name === 'fractal.mp4');
      const clip = (Object.values(p.clips) as any[]).find((c) => c.assetId === file.id);
      store.commit([
        { op: 'addAsset', asset: { ...file, id: 'away', name: 'away.mp4', uploaded: false } },
        { op: 'updateClip', id: clip.id, patch: { assetId: 'away' } },
      ]);
      return clip.start + 60;
    });
    await seek(gone);
    await expect.poll(() => settled('Original').then((c) => far(c, landscape))).toBeLessThan(3);
    // A search begins at the top of what it finds, wherever somebody was in the list.
    const box = page.locator('.lib__scroll');
    await box.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await page.getByLabel('Search looks').fill('film');
    await expect.poll(() => box.evaluate((el) => el.scrollTop)).toBe(0);
  });

  test('have room in a low window, for what was found and for the one that was pressed', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 650 });
    const chips = page.locator('.lib__scroll .chips');
    await expect(chips).toBeVisible();
    // The strength takes the lowest line of the list, where the pressed tile was.
    await look(page, 'Bright & Airy').click();
    await expect(page.locator('.lib__strength')).toBeVisible();
    await expect(look(page, 'Bright & Airy').locator('canvas')).toBeInViewport({ ratio: 1 });
    await page.getByLabel('Search looks').fill('vintage');
    await expect(chips).toBeHidden();
    await expect(look(page, 'Seventies').locator('canvas')).toBeInViewport({ ratio: 1 });
    // The way to the other tabs stands under what was found. In a very low window the strength goes for it.
    const also = page.getByRole('group', { name: 'Also found in' });
    await expect(also).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.lib__strength')).toBeVisible();
    await page.setViewportSize({ width: 1366, height: 600 });
    await expect(also).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.lib__strength')).toBeHidden();
    const gap = async (): Promise<number> => {
      const list = (await page.locator('.lib__scroll').boundingBox())!;
      return (await also.boundingBox())!.y - (list.y + list.height);
    };
    await page.setViewportSize({ width: 1366, height: 1000 });
    await page.getByLabel('Search looks').fill('grain');
    await expect(also).toBeVisible();
    expect(await gap()).toBeLessThan(2);
    const last = page.locator('.lib__scroll [data-tile]').last();
    expect((await also.boundingBox())!.y - (await last.boundingBox())!.y).toBeLessThan(160);
    await page.setViewportSize({ width: 1366, height: 650 });
    // A filter that is chosen stays in sight: it is why there is so little.
    await page.getByLabel('Search looks').fill('');
    await chips.getByRole('button', { name: 'Warm' }).click();
    await page.getByLabel('Search looks').fill('sun');
    await expect(chips).toBeVisible();

    // A look that comes from elsewhere does not move the list from where somebody is in it.
    await page.getByLabel('Search looks').fill('');
    await chips.getByRole('button', { name: 'All' }).click();
    await page.evaluate(() => (window as any).tandem.cmd.applyLook(null));
    await expect(page.locator('.lib__strength')).toHaveCount(0);
    await away(page);
    const box = page.locator('.lib__scroll');
    await box.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await page.evaluate(() => (window as any).tandem.cmd.applyLook('vivid'));
    await expect(page.locator('.lib__strength')).toBeVisible();
    await page.waitForTimeout(900);
    expect(await box.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  });

  test('are found from another tab, with the keyboard, and Escape empties the search first', async ({
    page,
  }) => {
    await tab(page, 'Effects').click();
    const field = page.getByLabel('Search effects');
    await field.focus();
    await page.keyboard.type('vintage');
    await page.getByRole('group', { name: 'Also found in' }).getByRole('button', { name: 'Looks 5' }).focus();
    await page.keyboard.press('Enter');
    // The words came along, and the keyboard is on the first of what they found.
    await expect(look(page, 'Faded Film')).toBeFocused();
    const there = page.getByLabel('Search looks');
    await expect(there).toHaveValue('vintage');
    // Somebody who goes to a tab by itself begins there anew.
    await tab(page, 'Effects').click();
    await expect(field).toHaveValue('');
    await tab(page, 'Looks').click();
    await there.fill('vintage');
    expect(await looks(page)).toEqual(['', '', '', '']);
    await there.focus();
    await page.keyboard.press('Escape');
    await expect(there).toHaveValue('');
    await expect(there).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(there).not.toBeFocused();
  });

  test('are chosen with the keyboard alone', async ({ page }) => {
    await palette(page, 'filter', 'Browse looks');
    await expect(page.getByLabel('Search looks')).toBeFocused();
    await page.keyboard.type('black and white');
    await expect(page.getByRole('status').filter({ hasText: /^3 looks$/ })).toHaveCount(1);
    const first = look(page, 'Classic Black & White');
    for (let i = 0; i < 9 && !(await first.evaluate((el) => el === document.activeElement)); i++)
      await page.keyboard.press('Tab');
    await expect(first).toBeFocused();
    // Tab goes through the filters. Enter and the arrow go straight to what was found, and put on nothing.
    for (const key of ['Enter', 'ArrowDown']) {
      await page.getByLabel('Search looks').focus();
      await page.keyboard.press(key);
      await expect(first).toBeFocused();
    }
    expect(await looks(page)).toEqual(['', '', '', '']);
    // The keyboard resting on a tile tries it on, and Escape has that over and nothing else.
    const plain = await colour(page);
    await expect(page.locator('.viewer__trying')).toHaveText('Trying Classic Black & White');
    await expect.poll(() => colour(page)).toBeLessThan(plain / 4);
    await page.keyboard.press('Escape');
    await expect(page.locator('.viewer__trying')).toHaveCount(0);
    await expect(first).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    expect(await looks(page)).toEqual(['boldMono', '', '', '']);
    await palette(page, 'no filter', 'Remove the look');
    expect(await looks(page)).toEqual(['', '', '', '']);
    await expect(toast(page, 'Look removed')).toBeVisible();
  });

  test('are not tried on when a search brings them under a pointer that rests', async ({ page }) => {
    const label = page.locator('.viewer__trying');
    await look(page, 'Golden Hour').hover();
    await expect(label).toHaveText('Trying Golden Hour');
    await page.getByLabel('Search looks').focus();
    await page.keyboard.type('vintage');
    await expect(look(page, 'Original')).toHaveCount(0);
    await page.waitForTimeout(400);
    await expect(label).toHaveCount(0);
    // It is the tile that came. As soon as the pointer goes onto one, that is tried on.
    await look(page, 'Seventies').hover();
    await expect(label).toHaveText('Trying Seventies');
    // The wheel is the pointer's as well.
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    await expect(look(page, 'Original')).toHaveCount(1);
    await look(page, 'Winter').hover();
    await expect(label).toHaveText('Trying Winter');
    await page.mouse.wheel(0, 90);
    await expect(label).not.toHaveText('Trying Winter');
    await expect(label).toHaveText(/^Trying /);
  });

  test('are tried on under the pointer, on this screen and nowhere else', async ({ page }) => {
    await expect.poll(() => colour(page)).toBeGreaterThan(20);
    const plain = await colour(page);
    const before = await written(page);
    await page.locator('.clip', { hasText: 'dusk' }).click();
    const grey = look(page, 'Silver');
    await look(page, 'Bold Black & White').hover();
    const label = page.locator('.viewer__trying');
    await expect(label).toHaveText('Trying Bold Black & White');
    await expect.poll(() => colour(page)).toBeLessThan(plain / 4);
    await grey.hover();
    await expect(label).toHaveText('Trying Silver');
    await away(page);
    await expect(label).toHaveCount(0);
    await expect.poll(async () => Math.abs((await colour(page)) - plain)).toBeLessThan(1);

    // Whoever selects something else, or drags the tile away, is done trying.
    await grey.hover();
    await expect(label).toBeVisible();
    await page.evaluate(() => (window as any).tandem.ui.getState().clearSelection());
    await expect(label).toHaveCount(0);
    await away(page);
    await grey.hover();
    await expect(label).toBeVisible();
    await page.mouse.down();
    await page.mouse.move(500, 300, { steps: 4 });
    await expect(label).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    // A clip that is not in the frame cannot show it, and the label says what to do.
    await page.locator('.clip', { hasText: 'aurora' }).click();
    await look(page, 'Winter').hover();
    await expect(label).toHaveText('Move the playhead onto the clip to see the look.');
    await tab(page, 'Effects').click();
    await expect(label).toHaveCount(0);
    expect(await written(page)).toBe(before);
  });

  test('are done being tried on when something else begins, and go on over the next clip', async ({
    page,
  }) => {
    const label = page.locator('.viewer__trying');
    const grey = look(page, 'Bold Black & White');
    const ui = (patch: object) => page.evaluate((p) => (window as any).tandem.ui.getState().set(p), patch);
    /** From beside the tile onto it, and as long as it takes for a trial to begin. */
    const rest = async (): Promise<void> => {
      await away(page);
      await grey.hover();
      await page.waitForTimeout(400);
    };
    await expect.poll(() => colour(page)).toBeGreaterThan(20);
    // Nothing is selected: it is tried on the film under the playhead, and goes along with that.
    await rest();
    await expect(label).toHaveText('Trying Bold Black & White');
    await page.evaluate(() => (window as any).tandem.cmd.seek(200));
    // The next frame that is drawn is another picture, and is not measured before it is there.
    await page.waitForTimeout(700);
    await expect.poll(() => colour(page)).toBeLessThan(5);
    await expect(label).toHaveText('Trying Bold Black & White');

    // Escape ends the trial and does nothing else, and the pointer that is still there begins no other.
    await page.locator('.clip', { hasText: 'fractal' }).click();
    const selected = await editor(page, ({ ui }) => ui.getState().selection);
    expect(selected).toHaveLength(1);
    await rest();
    await page.keyboard.press('Escape');
    await expect(label).toHaveCount(0);
    expect(await editor(page, ({ ui }) => ui.getState().selection)).toEqual(selected);

    // A trim shows the two pictures beside it as they are, and not with a look nobody has given them.
    await rest();
    await expect(label).toBeVisible();
    await page.keyboard.press('Alt+Comma');
    await expect(page.locator('.viewer__frame .pair')).toBeVisible();
    await expect(label).toHaveCount(0);
    await undo(page);
    await expect(page.locator('.viewer__frame .pair')).toHaveCount(0);

    // The source monitor stands where the film would show it, and an open compound clip has other clips.
    await rest();
    await expect(label).toBeVisible();
    const file = await editor(page, ({ session }) => Object.keys(session.store.get().assets)[0]);
    await ui({ sourceAsset: file });
    await expect(label).toHaveCount(0);
    await rest();
    await expect(label).toHaveCount(0);
    await ui({ sourceAsset: null });
    await rest();
    await expect(label).toBeVisible();
    const path = await editor(page, ({ ui }) => ui.getState().seqPath);
    await ui({ seqPath: [...path] });
    await expect(label).toHaveCount(0);

    // A finger that scrolls over the tiles tries nothing on, and neither does a pointer that drags.
    await away(page);
    const enters = (init: object) => grey.dispatchEvent('pointerover', { bubbles: true, ...init });
    await enters({ pointerType: 'touch' });
    await page.waitForTimeout(400);
    await expect(label).toHaveCount(0);
    await grey.dispatchEvent('pointerout', { bubbles: true, pointerType: 'touch' });
    await enters({ pointerType: 'mouse', buttons: 1 });
    await page.waitForTimeout(400);
    await expect(label).toHaveCount(0);

    // Nor one that only passes. From one tile to the next the picture does not go back in between.
    await page.evaluate(() => {
      const seen: string[] = ((window as any).seen = []);
      const stage = document.querySelector('.viewer')!;
      new MutationObserver((all) => {
        const has = (nodes: NodeList) =>
          Array.from(nodes).some((n) => n instanceof Element && !!n.closest('.viewer__trying'));
        for (const { addedNodes, removedNodes } of all)
          if (has(addedNodes)) seen.push('on');
          else if (has(removedNodes)) seen.push('off');
      }).observe(stage, { childList: true, subtree: true });
    });
    await grey.evaluate(async (el) => {
      const send = (type: string) =>
        el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }));
      send('pointerover');
      await new Promise((done) => setTimeout(done, 40));
      send('pointerout');
    });
    await page.waitForTimeout(300);
    const seen = () => page.evaluate(() => (window as any).seen as string[]);
    expect(await seen()).toEqual([]);
    await rest();
    await look(page, 'Silver').hover();
    await expect(label).toHaveText('Trying Silver');
    expect(await seen()).toEqual(['on']);
    // The tab is left without the pointer, by a command.
    await ui({ libraryTab: 'effects' });
    await expect(label).toHaveCount(0);
    await ui({ libraryTab: 'looks' });

    // There is nothing to try about the look the clip has.
    await grey.click();
    await expect(grey).toHaveAttribute('aria-pressed', 'true');
    await rest();
    await expect(label).toHaveCount(0);
    await look(page, 'Silver').hover();
    await expect(label).toHaveText('Trying Silver');
  });

  test('come back after the graphics card was lost while one was tried on', async ({ page }) => {
    await allDrawn(page);
    await look(page, 'Bold Black & White').hover();
    await expect(page.locator('.viewer__trying')).toBeVisible();
    await page.evaluate(() => {
      const { player } = (window as any).tandem.session;
      const lose = player.compositor.gl.getExtension('WEBGL_lose_context');
      lose.loseContext();
      setTimeout(() => lose.restoreContext(), 300);
    });
    await expect.poll(() => editor(page, ({ session }) => session.player.contextLost)).toBe(false);
    await expect.poll(() => colour(page)).toBeGreaterThanOrEqual(0);
    // Still tried on, on the new one.
    await expect.poll(() => colour(page)).toBeLessThan(5);
    await away(page);
    await expect.poll(() => colour(page), { timeout: 20_000 }).toBeGreaterThan(20);
  });

  test('go on all clips from the notice, except where a track is locked', async ({ page }) => {
    await page.locator('.clip', { hasText: 'fractal' }).click();
    await look(page, 'Golden Hour').click();
    expect(await looks(page)).toEqual(['', '', 'goldenHour', '']);
    await toast(page, 'Golden Hour added').getByRole('button', { name: 'Use for all clips' }).click();
    // The title is not part of the film.
    expect(await looks(page)).toEqual(['goldenHour', '', 'goldenHour', 'goldenHour']);
    const told = toast(page, 'Golden Hour is now on all 3 clips.');
    await told.getByRole('button', { name: 'Undo' }).click();
    expect(await looks(page)).toEqual(['', '', 'goldenHour', '']);

    // Several clips at once, which have different looks: none is pressed until they have the same.
    await page.locator('.clip', { hasText: 'aurora' }).click({ modifiers: ['Shift'] });
    await expect(page.locator('.fx[aria-pressed="true"]')).toHaveCount(0);
    await expect(inspector(page).getByRole('button', { name: 'Look Mixed' })).toHaveCount(1);
    await look(page, 'Winter').click();
    await expect(toast(page, 'Winter added to 2 clips')).toBeVisible();
    await expect(look(page, 'Winter')).toHaveAttribute('aria-pressed', 'true');
    expect(await looks(page)).toEqual(['', '', 'winter', 'winter']);

    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const p = session.store.get();
      const { trackId } = (Object.values(p.clips) as any[]).find((c) => c.type === 'video');
      session.store.commit([{ op: 'updateTrack', id: trackId, patch: { locked: true } }]);
    });
    await look(page, 'Vivid').click();
    await expect(toast(page, 'locked')).toBeVisible();
    expect(await looks(page)).toEqual(['', '', 'winter', 'winter']);
  });

  test('are dropped on the clip they are for, and lie over the grade in the colour workspace', async ({
    page,
  }) => {
    const from = (await look(page, 'Vivid').boundingBox())!;
    const onto = (await page.locator('.clip', { hasText: 'aurora' }).boundingBox())!;
    await page.mouse.move(from.x + 20, from.y + 20);
    await page.mouse.down();
    await page.mouse.move(onto.x + 60, onto.y + 30, { steps: 8 });
    await page.mouse.up();
    expect(await looks(page)).toEqual(['', '', '', 'vivid']);
    await page.locator('.clip', { hasText: 'aurora' }).click();
    await page.getByRole('button', { name: 'Open in Colour workspace' }).click();
    const line = page.locator('.color__look');
    await expect(line).toContainText('Vivid lies over this grade.');
    await line.getByRole('switch', { name: 'Look on or off' }).click();
    await expect(line).toContainText('Vivid is switched off.');
    const off = await editor(page, ({ session }) =>
      (Object.values(session.store.get().clips) as any[])
        .flatMap((c) => c.effects)
        .filter((e: any) => e.type === 'look')
        .map((e: any) => e.enabled),
    );
    expect(off).toEqual([false]);
    // A lock holds the switch as well. It takes the clip out of the selection: here it is under the playhead.
    await expect(line.locator('[inert]')).toHaveCount(0);
    const lock = (locked: boolean) =>
      page.evaluate((locked) => {
        const { cmd, session } = (window as any).tandem;
        const c = (Object.values(session.store.get().clips) as any[]).find((c) => c.name === 'aurora.mp4');
        cmd.seek(c.start + 40);
        session.store.commit([{ op: 'updateTrack', id: c.trackId, patch: { locked } }]);
      }, locked);
    await lock(true);
    await expect(line.locator('[inert]')).toHaveCount(1);
    await lock(false);
    // The clip does not show the look that is off, and is not without one either.
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ workspace: 'edit' }));
    await expect(look(page, 'Vivid')).toHaveAttribute('aria-pressed', 'false');
    await expect(look(page, 'Original')).toHaveAttribute('aria-pressed', 'false');
    // The strength is there for clips that all have a look, and not where one has none.
    await expect(page.locator('.lib__strength')).toHaveCount(1);
    await page.locator('.clip', { hasText: 'aurora' }).click();
    await page.locator('.clip', { hasText: 'dusk' }).click({ modifiers: ['Shift'] });
    await expect(page.locator('.lib__strength')).toHaveCount(0);
  });

  test('may be tried on by whoever may only look, and a press says why no more is possible', async ({
    page,
    browser,
  }) => {
    const link: string = await page.evaluate(() => (window as any).tandem.session.inviteLink('viewer'));
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const guest = await context.newPage();
    await noReloads(guest);
    await guest.goto(link);
    await expect(guest.locator('.clip')).toHaveCount(5, { timeout: 30_000 });
    await tab(guest, 'Looks').click();
    // The film begins with a fade, and a black picture would tell nothing.
    await guest.evaluate(() => (window as any).tandem.cmd.seek(40));
    await expect.poll(() => colour(guest), { timeout: 30_000 }).toBeGreaterThan(20);
    const before = await written(guest);
    await look(guest, 'Bold Black & White').hover();
    await expect(guest.locator('.viewer__trying')).toBeVisible();
    await expect.poll(() => colour(guest)).toBeLessThan(5);
    await look(guest, 'Bold Black & White').click();
    await expect(guest.locator('.toast')).toHaveCount(1);
    expect(await written(guest)).toBe(before);
    expect(await looks(page)).toEqual(['', '', '', '']);
    // How strong a look is can be read there, and not be changed.
    await page.evaluate(() => (window as any).tandem.cmd.applyLook('winter'));
    await expect(guest.locator('.lib__strength')).toHaveAttribute('inert', '');
    await context.close();
  });
});

test.describe('library', () => {
  test('has a tab for looks, and none of the five is cut off in a narrow panel', async ({ page }) => {
    await newProject(page);
    const names = ['Media', 'Titles', 'Looks', 'Effects', 'Transitions'];
    for (const width of [220, 240, 320, 420]) {
      await page.evaluate(
        (left) => (window as any).tandem.ui.getState().set({ panels: { 'edit-left': left } }),
        width,
      );
      for (const name of names) {
        await tab(page, name).click();
        const head = (await page.locator('.panel__head', { has: tab(page, 'Media') }).boundingBox())!;
        for (const other of names) {
          const box = (await tab(page, other).boundingBox())!;
          expect(box.width, `${other} at ${width}`).toBeGreaterThan(20);
          expect(box.x + box.width, `${other} at ${width}`).toBeLessThanOrEqual(head.x + head.width);
        }
      }
    }
    // In a usual window the kinds of transitions take one row at every width the panel can have, and where
    // they need two, none stands alone in the second.
    const kinds = page.locator('.lib__scroll > .chips > .chip');
    await expect(kinds).toHaveText(['All', 'Dissolve', 'Wipe', 'Motion', 'Stylise', 'Sound']);
    /** How many stand in each row, once the panel stands still at `width`. */
    const rows = async (width?: number): Promise<number[]> => {
      await page.evaluate(
        (left) => (window as any).tandem.ui.getState().set({ panels: left ? { 'edit-left': left } : {} }),
        width,
      );
      await (await page.locator('.lib__scroll').elementHandle())!.waitForElementState('stable');
      const tops = await kinds.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().top));
      return [...new Set(tops)].map((top) => tops.filter((at) => at === top).length);
    };
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const width of [undefined, 220, 295, 305, 420]) expect(await rows(width), `${width}`).toEqual([6]);
    await page.setViewportSize({ width: 1024, height: 768 });
    expect(await rows()).toEqual([3, 3]);
  });

  test('shows the titles whole on their tiles, however narrow those are', async ({ page }) => {
    await newProject(page);
    await tab(page, 'Titles').click();
    const tiles = page.locator('.preset');
    await expect(tiles.filter({ hasText: 'Handwritten' })).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // The second is where three tiles have just found room, each as narrow as they come.
    for (const width of [240, 340]) {
      await page.evaluate(
        (left) => (window as any).tandem.ui.getState().set({ panels: { 'edit-left': left } }),
        width,
      );
      await (await page.locator('.lib__scroll').elementHandle())!.waitForElementState('stable');
      const cut = await tiles.evaluateAll((all) =>
        all
          .filter((el) => {
            const [tile, words] = [el, el.firstElementChild!].map((e) => e.getBoundingClientRect());
            return words.left < tile.left + 4 || words.right > tile.right - 4;
          })
          .map((el) => el.textContent),
      );
      expect(cut, `${width}`).toEqual([]);
    }
  });

  test('draws the tiles that are on the screen, and each of them once', async ({ page }) => {
    const errors = trackErrors(page);
    await page.setViewportSize({ width: 1366, height: 650 });
    await newProject(page);
    await tab(page, 'Effects').click();
    const grid = page.locator('.lib__scroll');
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

test.describe('the inspector', () => {
  const focused = (page: Page) =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLInputElement;
      const row = el.closest('.row')?.querySelector('.row__label')?.textContent;
      const section = el.closest('.section')?.querySelector('.section__title')?.textContent;
      return [section, row, el.selectionEnd === el.value?.length].join(' / ');
    });

  test('opens at a row that is asked for by name, with the keyboard in it', async ({ page }) => {
    const errors = trackErrors(page);
    await page.setViewportSize({ width: 1024, height: 600 });
    await sample(page);
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ workspace: 'color' }));
    // Nothing is selected: it is the film that is cropped. The section has been folded until now.
    await palette(page, 'cut edges', 'Crop the selected clips');
    await expect.poll(() => focused(page)).toBe('Crop / Left / true');
    await expect(inspector(page).locator('input:focus')).toBeInViewport({ ratio: 1 });
    await page.keyboard.type('10');
    await page.keyboard.press('Enter');
    const crop = await editor(page, ({ session }) =>
      (Object.values(session.store.get().clips) as any[]).filter((c) => c.cropL === 0.1).map((c) => c.name),
    );
    expect(crop).toEqual(['dusk.mp4']);

    await palette(page, 'slow motion', 'Change the speed of the selected clips');
    await expect.poll(() => focused(page)).toBe('Speed / Speed / true');
    // What was only looked at is left with Escape, as any number is.
    await page.keyboard.press('Escape');
    await palette(page, 'bigger', 'Change the size of the selected clips');
    await expect.poll(() => focused(page)).toBe('Transform / Scale / true');
    // A clip on a ramp has no one speed to type: the keyboard is among the points of the ramp.
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as any).tandem.cmd.setRamp('montage'));
    await palette(page, 'slow motion', 'Change the speed of the selected clips');
    await expect.poll(() => focused(page)).toContain('Speed / ');

    // The sound is asked for on the picture it belongs to, and has none here: the music is meant.
    await page.evaluate(() => (window as any).tandem.ui.getState().clearSelection());
    await palette(page, 'louder', 'Change the volume of the selected clips');
    await expect.poll(() => focused(page)).toBe('Audio / Volume / true');
    expect(errors).toEqual([]);
  });

  test('opens at buttons too, and is found by what they are for', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 600 });
    await sample(page);
    await palette(page, 'flip video', 'Flip the selected clips');
    await expect.poll(() => focused(page)).toBe('Transform / Flip / false');
    await expect(inspector(page).locator('button:focus')).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Enter');
    const flipped = await editor(page, ({ session }) =>
      (Object.values(session.store.get().clips) as any[]).filter((c) => c.flipH).map((c) => c.name),
    );
    expect(flipped).toEqual(['dusk.mp4']);
    // The section of the mask is folded until it is asked for.
    await palette(page, 'mask', 'Mask the selected clips');
    await expect.poll(() => focused(page)).toBe('Mask / Shape / false');
    await expect(inspector(page).locator('button:focus')).toHaveText('None');
    await palette(page, 'blend mode', 'Blend the selected clips with what is below');
    await expect.poll(() => focused(page)).toContain('Opacity & Blend / Blend mode');
    await palette(page, 'position', 'Move the selected clips in the frame');
    await expect.poll(() => focused(page)).toBe('Transform / Position X / true');
    await page.keyboard.press('Escape');
    await palette(page, 'winter', 'Winter');
    await palette(page, 'filter strength', 'Change the strength of the look');
    await expect.poll(() => focused(page)).toBe('Look / Strength / true');
  });

  test('has the sliders of an effect that shows nothing yet, and says so', async ({ page }) => {
    await sample(page);
    await page.locator('.clip', { hasText: 'dusk' }).click();
    await palette(page, 'exposure', 'Exposure');
    await expect(
      toast(page, 'Exposure added. Move its sliders in the inspector to see a change.'),
    ).toBeVisible();
    // It was the keyboard that added it, and the keyboard is at its first slider.
    await expect.poll(() => focused(page)).toMatch(/^Effects/);
    await expect(inspector(page).locator('.fxitem', { hasText: 'Exposure' })).toBeInViewport();
  });
});
