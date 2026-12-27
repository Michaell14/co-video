import { expect, test, type Page } from '@playwright/test';
import { MAIN } from '../packages/core/src/index';
import {
  another,
  at,
  commit,
  frameBox,
  group,
  inPage,
  lay,
  localProject,
  open,
  problems,
  root,
  seek,
  select,
  touch,
  where,
} from './compound-stage';
import { importFixtures, newProject, noReloads, trackErrors } from './helpers';

/**
 * Compound clips in the viewer, with the pointer and the keys of a person: what a press on the
 * picture finds, going in by a double-click and out by the chip, what is said of a file that is
 * missing inside, and other people who have another timeline open.
 */

const chip = (page: Page) => page.locator('.inside');

/** How long what is measured after the window has got another size may take to be right. */
const SETTLES = { timeout: 20_000 };

/**
 * Give the window another size and wait until the viewer has kept its own for a while: the panels
 * beside it are laid out anew some frames after the window, and it is very narrow until then.
 */
async function resize(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.evaluate(
    (width) =>
      new Promise<void>((done) => {
        let size = '';
        let since = 0;
        const look = (now: number): void => {
          const box = document.querySelector('.viewer')!.getBoundingClientRect();
          const next = [innerWidth, box.x, box.width, box.height].join(' ');
          if (next !== size) [size, since] = [next, now];
          if (innerWidth === width && now - since > 200) done();
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
    width,
  );
}

/** Press on the picture, at a share of its width and height, and say what is selected then. */
async function press(page: Page, x: number, y: number): Promise<string[]> {
  await page.mouse.click(...(await at(page, x, y)));
  return (await where(page)).selection;
}

/** The corners of the box around the selected clip, as shares of the frame, rounded to hundredths. */
const outline = (page: Page): Promise<number[][]> =>
  page.evaluate(() => {
    const frame = document.querySelector('.viewer__frame')!.getBoundingClientRect();
    const body = document.querySelector<SVGPolygonElement>('.gizmo__body');
    if (!body) return [];
    const m = body.getScreenCTM()!;
    const share = (v: number, from: number, size: number) => Math.round(((v - from) / size) * 100) / 100 + 0;
    return Array.from(body.points)
      .map((p) => new DOMPoint(p.x, p.y).matrixTransform(m))
      .map((p) => [share(p.x, frame.x, frame.width), share(p.y, frame.y, frame.height)])
      .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  });

const WHOLE = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
];

test.describe('compound clips in the viewer', () => {
  test('a press finds a compound clip where it shows something, and what lies under it elsewhere', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    // A solid that fills the frame, and above it, in a compound clip, one of a third of the frame
    // in the middle of the left half.
    await lay(page, [
      { id: 'back', type: 'solid', track: 'v1', start: 0, duration: 120, fill: '#1f3a5f' },
      {
        id: 'patch',
        type: 'solid',
        track: 'v2',
        start: 0,
        duration: 60,
        fill: '#ff0000',
        more: { x: -0.25, scaleX: 0.33, scaleY: 0.33 },
      },
    ]);
    await seek(page, 20);
    const { pic } = await group(page, ['patch'], 'Patch');

    // The compound clip has the size of the frame; what can be pressed of it is what can be seen.
    expect(await press(page, 0.75, 0.5)).toEqual(['back']);
    expect(await press(page, 0.25, 0.5)).toEqual([pic]);
    expect(await press(page, 0.25, 0.2)).toEqual(['back']);
    expect(await press(page, 0.25, 0.5)).toEqual([pic]);
    // Selected, it is moved and scaled as the whole frame that it is.
    await expect.poll(() => outline(page)).toEqual(WHOLE);

    // Half the size and a quarter to the right: what is inside goes with it.
    await commit(page, [
      {
        op: 'updateClip',
        id: pic,
        patch: { x: 0.25, scaleX: 0.5, scaleY: 0.5 },
      },
    ]);
    expect(await press(page, 0.25, 0.5)).toEqual(['back']);
    expect(await press(page, 0.9, 0.5)).toEqual(['back']);
    expect(await press(page, 0.625, 0.5)).toEqual([pic]);
    await expect
      .poll(() => outline(page))
      .toEqual([
        [0.5, 0.25],
        [1, 0.25],
        [0.5, 0.75],
        [1, 0.75],
      ]);

    // Once its contents have ended there is nothing of it to press, though the clip goes on.
    await commit(page, [{ op: 'updateClip', id: pic, patch: { duration: 110 } }]);
    await seek(page, 100);
    expect(await press(page, 0.625, 0.5)).toEqual(['back']);
    expect(problems(errors)).toEqual([]);
  });

  test('a double-click goes in, the chip says where that is, and the key and the button lead out', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await lay(page, [
      { id: 'back', type: 'solid', track: 'v1', start: 0, duration: 120, fill: '#1f3a5f' },
      { id: 'words', type: 'text', track: 'v2', start: 0, duration: 60, content: 'Harbour' },
    ]);
    await seek(page, 20);
    const { seq } = await group(page, ['words'], 'Opening');
    await expect(chip(page)).toHaveCount(0);
    const before = await frameBox(page);

    await page.mouse.dblclick(...(await at(page, 0.5, 0.5)));
    await expect.poll(async () => (await where(page)).looking).toBe(seq);
    await expect(chip(page)).toBeVisible();
    await expect(chip(page)).toHaveAccessibleName('Inside “Opening”');
    await expect(chip(page).locator('.inside__name')).toHaveText('Inside “Opening”');
    // Going in moves nothing, and the chip keeps clear of what plays the picture.
    await expect.poll(() => frameBox(page)).toEqual(before);
    expect(await touch(chip(page), page.locator('.transport'))).toBe(false);
    // The title does what a title does: another double-click types into it.
    await page.mouse.dblclick(...(await at(page, 0.5, 0.5)));
    await expect(page.locator('.title-edit')).toBeFocused();
    await page.keyboard.press('Escape');
    expect((await where(page)).looking).toBe(seq);

    // Out by the key that the chip names.
    await expect(chip(page).locator('.kbd')).toHaveText('U');
    await page.keyboard.press('u');
    await expect(chip(page)).toHaveCount(0);
    expect((await where(page)).looking).toBe(MAIN);
    await expect.poll(() => frameBox(page)).toEqual(before);

    // In again, and out by the button from the keyboard: the button goes, the keyboard stays near.
    await page.mouse.dblclick(...(await at(page, 0.5, 0.5)));
    const back = chip(page).getByRole('button', { name: 'Back to the timeline outside' });
    await expect(back).toBeVisible();
    await back.hover();
    await expect(page.locator('.tooltip')).toHaveText('Back to the timeline outsideU');
    await back.focus();
    await page.keyboard.press('Enter');
    await expect(chip(page)).toHaveCount(0);
    expect((await where(page)).looking).toBe(MAIN);
    await expect(page.locator('.transport .play')).toBeFocused();
    expect(problems(errors)).toEqual([]);
  });

  test('inside another, the chip leads one step out; a long name is cut short, not the way back', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await lay(page, [
      { id: 'back', type: 'solid', track: 'v1', start: 0, duration: 120, fill: '#1f3a5f' },
      { id: 'words', type: 'text', track: 'v2', start: 0, duration: 60, content: 'Harbour' },
    ]);
    await seek(page, 20);
    const long = 'The harbour at dawn, before the boats go out, second cut with the new music';
    const inner = await group(page, ['words'], long);
    const outer = await group(page, [inner.pic, 'back'], 'Act one');

    // Where the title is, the nearer compound clip is pressed: the one on this timeline.
    await page.mouse.dblclick(...(await at(page, 0.5, 0.5)));
    await expect(chip(page)).toHaveAccessibleName('Inside “Act one”');
    await expect(chip(page).getByRole('button', { name: 'Back to the timeline outside' })).toBeVisible();
    await page.mouse.dblclick(...(await at(page, 0.5, 0.5)));
    await expect(chip(page)).toHaveAccessibleName(`Inside “${long}”`);
    expect((await where(page)).looking).toBe(inner.seq);

    const name = chip(page).locator('.inside__name');
    expect(await name.evaluate((n) => n.scrollWidth > n.clientWidth)).toBe(true);
    await expect(name).toHaveAttribute('title', long);
    for (const width of [1440, 760]) {
      await resize(page, width, 900);
      await expect(async () => {
        const [box, viewer] = [
          (await chip(page).boundingBox())!,
          (await page.locator('.viewer').boundingBox())!,
        ];
        expect(box.x).toBeGreaterThanOrEqual(viewer.x);
        expect(box.x + box.width).toBeLessThanOrEqual(viewer.x + viewer.width);
        const back = (await chip(page).locator('.inside__back').boundingBox())!;
        expect(back.x + back.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
        expect(await touch(chip(page), page.locator('.transport'))).toBe(false);
      }).toPass(SETTLES);
    }

    // A step further in, the way back is to the one before, not to the outermost.
    const last = await group(page, ['words'], 'Words');
    await inPage(page, (t, id) => t.cmd.openCompound(id), last.pic);
    await expect(chip(page)).toHaveAccessibleName('Inside “Words”');
    await chip(page).getByRole('button', { name: 'Back to the timeline outside' }).click();

    await chip(page).getByRole('button', { name: 'Back to the timeline outside' }).click();
    await expect(chip(page)).toHaveAccessibleName('Inside “Act one”');
    expect((await where(page)).looking).toBe(outer.seq);
    await chip(page).getByRole('button', { name: 'Back to the timeline outside' }).click();
    await expect(chip(page)).toHaveCount(0);
    expect(problems(errors)).toEqual([]);
  });

  test('a press where nothing at all is shown leaves nothing selected, and a drag from there moves the clip', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await lay(page, [
      {
        id: 'patch',
        type: 'solid',
        track: 'v1',
        start: 0,
        duration: 60,
        more: { x: -0.25, scaleX: 0.33, scaleY: 0.33 },
      },
    ]);
    await seek(page, 20);
    const { pic } = await group(page, ['patch'], 'Patch');
    const place = async () => (await root(page)).clips[pic].x;

    expect(await press(page, 0.25, 0.5)).toEqual([pic]);
    expect(await press(page, 0.75, 0.5)).toEqual([]);
    // Its handles go around the whole frame, and so does what it is dragged by.
    expect(await press(page, 0.25, 0.5)).toEqual([pic]);
    await page.mouse.move(...(await at(page, 0.75, 0.6)));
    await page.mouse.down();
    await page.mouse.move(...(await at(page, 0.85, 0.6)), { steps: 4 });
    await page.mouse.up();
    expect(await place()).toBeCloseTo(0.1, 2);
    expect((await where(page)).selection).toEqual([pic]);
    expect(problems(errors)).toEqual([]);
  });

  test('a drag is over when the timeline it is on is left in the middle of it', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await lay(page, [
      { id: 'patch', type: 'solid', track: 'v1', start: 0, duration: 60, more: { scaleX: 0.5, scaleY: 0.5 } },
    ]);
    await seek(page, 20);
    const { pic, seq } = await group(page, ['patch'], 'Patch');
    await page.mouse.dblclick(...(await at(page, 0.5, 0.5)));
    await expect(chip(page)).toBeVisible();
    expect(await press(page, 0.5, 0.5)).toEqual(['patch']);
    const inner = async () => (await root(page)).sequences[seq].clips.patch.x;

    // Along the middle line, which is drawn while the clip keeps to it.
    const guide = page.locator('.gizmo__guide');
    await page.mouse.move(...(await at(page, 0.5, 0.5)));
    await page.mouse.down();
    await page.mouse.move(...(await at(page, 0.6, 0.5)), { steps: 4 });
    await expect(guide).toHaveCount(1);
    await page.keyboard.press('u');
    await expect(chip(page)).toHaveCount(0);
    await expect(guide).toHaveCount(0);
    const moved = await inner();
    expect(moved).toBeCloseTo(0.1, 2);
    await page.mouse.move(...(await at(page, 0.7, 0.5)), { steps: 4 });
    await expect(guide).toHaveCount(0);
    await page.mouse.up();
    expect(await inner()).toBe(moved);
    expect((await root(page)).clips[pic].x).toBe(0);
    expect((await where(page)).selection).toEqual([pic]);
    expect(problems(errors)).toEqual([]);
  });

  test('the chip says how often a compound clip is used, where a change in it is seen in several places', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await lay(page, [{ id: 'patch', type: 'solid', track: 'v1', start: 0, duration: 60 }]);
    const { pic } = await group(page, ['patch'], 'Opening');
    const uses = chip(page).locator('.inside__uses');
    await inPage(page, (t, id) => t.cmd.openCompound(id), pic);
    await expect(chip(page)).toBeVisible();
    await expect(uses).toHaveCount(0);
    await page.keyboard.press('u');
    const { clips } = await root(page);
    await commit(
      page,
      [1, 2].map((n) => ({ op: 'addClip', clip: { ...clips[pic], id: `use${n}`, start: n * 60 } })),
    );
    await inPage(page, (t, id) => t.cmd.openCompound(id), pic);
    await expect(uses.locator('span')).toHaveText('used 3 times');
    await expect(uses).toBeVisible();
    await uses.hover();
    await expect(page.locator('.tooltip')).toHaveText(
      '3 clips show this compound clip, and a change inside shows in all of them; make an independent copy to change this one only.',
    );
    // Where there is little room the number is left of it, and the name and the way back keep theirs.
    const seen = (): Promise<string> =>
      uses.evaluate((el) =>
        Array.from(el.children)
          .filter((part) => part.getBoundingClientRect().width > 4)
          .map((part) => part.textContent)
          .join(' '),
      );
    const short = [1440, 1280, 1220, 1100, 900];
    for (const width of [1800, 1440, 1280, 1220, 1100, 900, 760]) {
      await resize(page, width, 800);
      await expect(async () => {
        expect(await seen()).toBe(short.includes(width) ? '×3' : 'used 3 times');
        const box = (await chip(page).boundingBox())!;
        const back = (await chip(page).locator('.inside__back').boundingBox())!;
        expect(back.x + back.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
        const name = chip(page).locator('.inside__name');
        expect(await name.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
      }).toPass(SETTLES);
    }
    // One use less, by whoever: the count goes along, and with one left there is none.
    await commit(page, [{ op: 'removeClip', id: 'use1' }]);
    await expect(uses.locator('span')).toHaveText('used 2 times');
    await commit(page, [{ op: 'removeClip', id: 'use2' }]);
    await expect(uses).toHaveCount(0);
    expect(problems(errors)).toEqual([]);
  });

  test('the chip leaves every handle free, however long the name, however narrow the viewer', async ({
    page,
  }) => {
    await localProject(page);
    await lay(page, [{ id: 'patch', type: 'solid', track: 'v1', start: 0, duration: 60 }]);
    await seek(page, 20);
    await group(
      page,
      ['patch'],
      'The harbour at dawn, before the boats go out, second cut with the new music',
    );
    // Used more than once, so that the chip has all there is to it.
    const [shown] = Object.values((await root(page)).clips);
    await commit(page, [{ op: 'addClip', clip: { ...shown, id: 'again', start: 60 } }]);
    await page.mouse.dblclick(...(await at(page, 0.5, 0.5)));
    await expect(chip(page)).toBeVisible();
    // The frame leaves no room above itself here, so the chip lies in its corner. What is under the
    // words is still the picture's to press.
    expect(await touch(chip(page), page.locator('.viewer__frame'))).toBe(true);
    await select(page, []);
    const words = (await chip(page).locator('.inside__name').boundingBox())!;
    await page.mouse.click(words.x + words.width / 2, words.y + words.height / 2);
    expect((await where(page)).selection).toEqual(['patch']);
    const handles = page.locator('.gizmo__handle, .gizmo__rotate');
    for (const size of [
      { width: 1920, height: 1080 },
      { width: 1080, height: 1920 },
    ]) {
      await commit(page, [{ op: 'settings', patch: size }]);
      for (const [width, height] of [
        [1920, 1080],
        [1280, 720],
        [1100, 700],
        [760, 700],
      ]) {
        await page.setViewportSize({ width, height });
        await expect(handles).toHaveCount(9);
        // The frame is fitted again a moment after the window has another size.
        await expect
          .poll(async () => {
            const boxes = await Promise.all((await handles.all()).map((h) => h.boundingBox()));
            const c = (await chip(page).boundingBox())!;
            const covered = boxes.filter(
              (b) =>
                b &&
                b.x < c.x + c.width &&
                c.x < b.x + b.width &&
                b.y < c.y + c.height &&
                c.y < b.y + b.height,
            );
            return `${size.width} in ${width}: ${covered.length} covered`;
          })
          .toBe(`${size.width} in ${width}: 0 covered`);
        expect(await touch(chip(page), page.locator('.transport'))).toBe(false);
        // There is still something of the name to read.
        expect((await chip(page).locator('.inside__name').boundingBox())!.width).toBeGreaterThan(100);
      }
    }
  });

  test('a title that is being typed into when its timeline is left keeps its text, and is not said to be gone', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await lay(page, [
      { id: 'words', type: 'text', track: 'v1', start: 0, duration: 60, content: 'Harbour' },
      { id: 'back', type: 'solid', track: 'v2', start: 100, duration: 60 },
    ]);
    await seek(page, 20);
    const { seq, pic } = await group(page, ['words'], 'Opening');
    const says = async () => (await root(page)).sequences[seq].clips.words.text?.content;
    const field = page.locator('.title-edit');
    /** Type into the title inside, and be taken out in the middle of it, as someone who follows another is. */
    const typeAndLeave = async (text: string) => {
      await inPage(page, (t, id) => t.cmd.openCompound(id), pic);
      await inPage(page, (t) => t.cmd.editText('words'));
      await expect(field).toBeFocused();
      await field.fill(text);
      await inPage(page, (t) => t.cmd.backToParent());
      await expect(field).toHaveCount(0);
      expect((await where(page)).looking).toBe(MAIN);
    };
    await typeAndLeave('Harbour at dawn');
    expect(await says()).toBe('Harbour at dawn');
    // Asked once: a notice goes away by itself after a while.
    expect(await page.locator('.toast').allTextContents()).toEqual([]);
    // Left with nothing in it, it says again what it said: an empty title could not be seen in there.
    await typeAndLeave('');
    expect(await says()).toBe('Harbour at dawn');
    await expect(page.locator('.toast', { hasText: 'The title was left empty' })).toBeVisible();
    expect(problems(errors)).toEqual([]);
  });

  test('says which compound clip a file that is not there is missing from', async ({ page }) => {
    await localProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    // A file the project lists but that is on neither this device nor a server.
    const [file] = Object.values((await root(page)).assets);
    await commit(page, [
      { op: 'addAsset', asset: { ...file, id: 'away', name: 'away.mp4', uploaded: false } },
    ]);
    await lay(page, [
      { id: 'back', type: 'solid', track: 'v1', start: 0, duration: 120, fill: '#1f3a5f' },
      { id: 'film', type: 'video', track: 'v2', start: 0, duration: 60, file: 'away.mp4' },
    ]);
    const notice = page.locator('.viewer__media');
    const { seq, pic } = await group(page, ['film'], 'Opening');
    await seek(page, 20);
    await expect(notice).toHaveText('Media offline: away.mp4 in “Opening”');
    await expect(notice).toHaveAttribute('role', 'status');
    await seek(page, 80);
    await expect(notice).toHaveCount(0);

    // Two deep it is the compound clip on the open timeline: the one there is something to press of.
    await seek(page, 20);
    const outer = await group(page, [pic], 'Act one');
    await expect(notice).toHaveText('Media offline: away.mp4 in “Act one”');

    // Followed inwards by double-clicks, it says at each step where the file is, until it is here.
    await page.mouse.dblclick(...(await at(page, 0.5, 0.5)));
    await expect.poll(async () => (await where(page)).looking).toBe(outer.seq);
    await expect(notice).toHaveText('Media offline: away.mp4 in “Opening”');
    await page.mouse.dblclick(...(await at(page, 0.5, 0.5)));
    await expect.poll(async () => (await where(page)).looking).toBe(seq);
    await expect(notice).toHaveText('Media offline: away.mp4');
    expect(await press(page, 0.5, 0.5)).toEqual(['film']);
  });
});

test.describe('compound clips in the viewer, with someone else', () => {
  test('shows the cursors of the timeline that is open, says where people are, and follows them in and out', async ({
    page,
    browser,
  }) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await newProject(page);
    const meta = await inPage(page, (t) => t.session.getMeta());
    test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
    await lay(page, [
      { id: 'back', type: 'solid', track: 'v1', start: 0, duration: 120, fill: '#1f3a5f' },
      { id: 'words', type: 'text', track: 'v2', start: 0, duration: 60, content: 'Harbour' },
    ]);
    const { seq } = await group(page, ['words'], 'Opening');
    const { page: other, context, errors: otherErrors } = await another(page, browser);
    const name: string = await inPage(other, (t) => t.session.getMeta().user.name);
    const mine: string = await inPage(page, (t) => t.session.getMeta().user.name);
    const cursor = page.locator('.peer-cursor');
    const face = page.locator('.topbar').getByRole('button', { name: new RegExp(`^Follow ${name}`) });

    // Both on the main timeline: their pointer is seen, and nothing more is said of where they are.
    await other.mouse.move(...(await at(other, 0.3, 0.3)));
    await expect(cursor).toHaveCount(1);
    await expect(face).toHaveAccessibleName(`Follow ${name}`);

    // They go in. Their pointer is over another picture now.
    await seek(other, 20);
    await other.mouse.dblclick(...(await at(other, 0.5, 0.5)));
    await expect.poll(async () => (await where(other)).looking).toBe(seq);
    await other.mouse.move(...(await at(other, 0.4, 0.4)));
    await expect(face).toHaveAccessibleName(`Follow ${name} in “Opening”`);
    await expect(cursor).toHaveCount(0);
    await face.hover();
    await expect(page.locator('.tooltip')).toHaveText(`${name} in “Opening” · can edit · click to follow`);

    // Following goes to where they are, and says it.
    await face.click();
    await expect.poll(async () => (await where(page)).looking).toBe(seq);
    await expect.poll(async () => (await where(page)).frame).toBe(20);
    const pill = page.locator('.following');
    await expect(pill).toHaveText(`Following ${name} in “Opening”`);
    await expect(face).toHaveAttribute('aria-pressed', 'true');
    await expect(cursor).toHaveCount(1);
    await expect(chip(page)).toBeVisible();
    for (const width of [1440, 760]) {
      await resize(page, width, 900);
      await expect.poll(() => touch(pill, chip(page))).toBe(false);
    }
    // With how often it is used in it as well, the name is not squeezed out of it.
    const { clips } = await root(page);
    const once = Object.values(clips).find((c) => c.seqId === seq)!;
    await commit(page, [{ op: 'addClip', clip: { ...once, id: 'again', start: 600 } }]);
    await expect(chip(page).locator('.inside__uses')).toBeVisible();
    for (const width of [1440, 1280]) {
      await resize(page, width, 900);
      await expect.poll(() => touch(pill, chip(page))).toBe(false);
      const room = () =>
        chip(page)
          .locator('.inside__name')
          .evaluate((el) => el.clientWidth);
      await expect.poll(room).toBeGreaterThan(60);
      await expect(chip(page).getByRole('button', { name: 'Back to the timeline outside' })).toBeInViewport();
    }
    await commit(page, [{ op: 'removeClip', id: 'again' }]);
    await page.setViewportSize({ width: 1440, height: 900 });

    // Someone who is not following sees that this person is in there as well.
    await expect(
      other.locator('.topbar').getByRole('button', { name: `Follow ${mine} in “Opening”` }),
    ).toBeVisible();

    // They come out, and whoever follows comes with them.
    await other.keyboard.press('u');
    await expect.poll(async () => (await where(page)).looking).toBe(MAIN);
    await expect(pill).toHaveText(`Following ${name}`);
    await expect(face).toHaveAccessibleName(`Follow ${name}`);
    await pill.getByRole('button', { name: 'Stop following' }).click();
    await expect(pill).toHaveCount(0);

    // A compound clip that is gone is nowhere to be: whoever was in it is on the main timeline.
    await page.mouse.dblclick(...(await at(page, 0.5, 0.5)));
    await expect.poll(async () => (await where(page)).looking).toBe(seq);
    const main = await root(other);
    const shows = Object.values(main.clips).filter((c) => c.seqId === seq);
    await commit(other, [
      ...shows.map((c) => ({ op: 'removeClip' as const, id: c.id })),
      { op: 'removeSequence', id: seq },
    ]);
    await expect.poll(async () => (await where(page)).looking).toBe(MAIN);
    await expect(chip(page)).toHaveCount(0);
    await expect(
      other.locator('.topbar').getByRole('button', { name: `Follow ${mine}`, exact: true }),
    ).toBeVisible();
    await other.mouse.move(...(await at(other, 0.6, 0.6)));
    await expect(cursor).toHaveCount(1);
    expect(Object.keys((await open(page)).clips)).toEqual(['back']);

    expect(errors).toEqual([]);
    expect(otherErrors).toEqual([]);
    await context.close();
  });
});
