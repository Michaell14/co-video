import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { damaged } from './damage';
import { FIXTURES, importFixtures, newProject, noReloads, trackErrors } from './helpers';
import { shot } from './people';

/**
 * Files that are not as they should be, as people meet them: photos from a phone, videos of another
 * age, copies that broke off. What is said of them, where, and what can be done about it.
 */

interface Given {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

const fixture = (name: string): Buffer => readFileSync(join(FIXTURES, name));
const given = (name: string, mimeType: string, buffer: Buffer): Given => ({ name, mimeType, buffer });

/** The first bytes of an iPhone's photo, and nothing that could be mistaken for one. */
const heic = (name: string): Given =>
  given(
    name,
    'image/heic',
    Buffer.concat([Buffer.from('\0\0\0\x18ftypheic\0\0\0\0mif1heic', 'latin1'), Buffer.alloc(200)]),
  );
const avi = (name: string): Given =>
  given(
    name,
    'video/x-msvideo',
    Buffer.concat([Buffer.from('RIFF\x10\0\0\0AVI LIST', 'latin1'), Buffer.alloc(200)]),
  );
/** A video of which the copying broke off: its index is in front, and claims all four seconds. */
const cutOff = (name: string): Given => {
  const whole = fixture('testsrc.mp4');
  return given(name, 'video/mp4', whole.subarray(0, Math.floor(whole.length * 0.55)));
};
const green = given('green.png', 'image/png', fixture('green.png'));

async function bring(page: Page, files: Given[]): Promise<void> {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.evaluate(() => void (window as any).tandem.cmd.importMedia()),
  ]);
  await chooser.setFiles(files);
}

const names = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (Object.values((window as any).tandem.session.store.get().assets) as any[]).map((a) => a.name).sort(),
  );
const report = (page: Page): Locator => page.locator('.report');
const toast = (page: Page, text: string): Locator => page.locator('.toast', { hasText: text });

/** Put the files of the pool on the timeline, one after another in the order of `order`. */
async function layOut(page: Page, order: string[]): Promise<void> {
  await expect.poll(() => names(page)).toEqual(expect.arrayContaining(order));
  await page.evaluate((wanted) => {
    const { session, cmd } = (window as any).tandem;
    const all = Object.values(session.store.get().assets) as any[];
    cmd.addAssets(wanted.map((name) => all.find((a) => a.name === name)));
  }, order);
}

/** The colour of the preview at a place of the picture (0…1 from its top left corner), at a frame. */
async function colourAt(page: Page, frame: number, x: number, y: number): Promise<number[]> {
  return page.evaluate(
    ([f, px, py]) => {
      const { player } = (window as any).tandem.session;
      player.seek(f);
      const { width, height } = player.compositor;
      const d: Uint8Array = player.compositor.readPixels();
      const at = (Math.floor((1 - py) * (height - 1)) * width + Math.floor(px * width)) * 4;
      return Array.from(d.slice(at, at + 3));
    },
    [frame, x, y],
  );
}

/** Whether colours are the same, as far as an encoder leaves them alone. */
const near = (a: number[][], b: number[][]): boolean =>
  a.flat().every((v, i) => Math.abs(v - b.flat()[i]) <= 8);

test.beforeEach(async ({ page }) => {
  await noReloads(page);
});

test.describe('an import in which not all goes well', () => {
  test('is one message that names every file, says why and what to do, and stays until it is closed', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await newProject(page);
    await bring(page, [
      heic('IMG_0003.HEIC'),
      green,
      heic('IMG_0004.HEIC'),
      avi('holiday.avi'),
      given('letter.docx', 'application/zip', Buffer.from('PK nothing of the kind')),
      given('IMG_0007.jpg', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 1, 2, 3])),
      given('nothing.mp4', 'video/mp4', Buffer.alloc(0)),
      given('notes.srt', 'application/x-subrip', Buffer.from('nothing to be read here')),
      given('grade.cube', '', Buffer.from('LUT_1D_SIZE 2\n0 0 0\n1 1 1\n')),
      cutOff('interview.mp4'),
    ]);
    const said = report(page);
    await expect(said).toHaveCount(1);
    await expect(said.getByRole('heading', { level: 2 })).toHaveText('2 of 10 files imported');
    // Nothing is said a second time beside it. A notice would be gone by itself after a while.
    await page.waitForTimeout(300);
    expect(await page.locator('.toast').count()).toBe(0);
    expect(await names(page)).toEqual(['green.png', 'interview.mp4']);
    const group = (name: string) => said.locator('.report__group', { hasText: name });
    await expect(group('IMG_0003.HEIC')).toContainText('IMG_0003.HEIC, IMG_0004.HEIC');
    await expect(group('IMG_0003.HEIC')).toContainText('Photos in Apple’s HEIC format');
    await expect(group('IMG_0003.HEIC')).toContainText('Most Compatible');
    await expect(group('holiday.avi')).toContainText('Convert it to MP4 first');
    await expect(group('letter.docx')).toContainText('Not a video, a sound or a picture.');
    await expect(group('IMG_0007.jpg')).toContainText('Damaged, so it cannot be opened.');
    await expect(group('nothing.mp4')).toContainText('Empty: there is nothing in it.');
    await expect(group('notes.srt')).toContainText('No captions in it.');
    await expect(group('grade.cube')).toContainText('No 3D look-up table in it.');
    // The one that was taken all the same stands apart from those that were not.
    await expect(group('interview.mp4')).toContainText('Incomplete: about half of it is missing');
    await expect(said.getByRole('heading', { level: 3 })).toHaveText([
      'Not imported',
      'Imported, with a problem',
    ]);

    // It is still there when any notice would have gone, and through whatever is done meanwhile.
    await page.evaluate(() => (window as any).tandem.cmd.undo());
    await page.waitForTimeout(7000);
    await expect(said).toBeVisible();

    // Another import has a message of its own, and one in which all goes well has none.
    await bring(page, [avi('second.avi')]);
    await expect(said).toHaveCount(2);
    await expect(said.nth(1)).toContainText('The file was not imported');
    await bring(page, [green]);
    await expect(toast(page, 'Imported 1 file')).toBeVisible();
    await expect(said).toHaveCount(2);

    await said.first().getByRole('button', { name: 'Close' }).click();
    await expect(said).toHaveCount(1);
    await expect(said).toContainText('second.avi');
    // It was about this project, and says nothing in the next.
    await page.getByRole('button', { name: 'All projects' }).click();
    await page.locator('.starter').first().click();
    await expect(page.locator('.tl')).toBeVisible();
    await expect(said).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('is told of where the person goes when the project is left while files are read', async ({ page }) => {
    const errors = trackErrors(page);
    await newProject(page);
    const project = await page.evaluate(() => (window as any).tandem.session.store.root().settings.name);
    // A picture is read when the test says so.
    await page.evaluate(() => {
      const read = window.createImageBitmap.bind(window);
      window.createImageBitmap = (async (...args: Parameters<typeof read>) => {
        if (args[0] instanceof File) await new Promise<void>((go) => ((window as any).__readOn = go));
        return read(...args);
      }) as typeof window.createImageBitmap;
    });
    await bring(page, [avi('holiday.avi'), green, avi('second.avi')]);
    await page.waitForFunction(() => (window as any).__readOn);
    await page.getByRole('button', { name: 'All projects' }).click();
    await expect(page.locator('.home__hero')).toBeVisible();
    await expect(report(page)).toHaveCount(0);
    await page.evaluate(() => (window as any).__readOn());

    const said = report(page);
    await expect(said.getByRole('heading', { level: 2 })).toHaveText(
      `The file was not imported into “${project}”`,
    );
    await expect(said).toContainText('holiday.avi');
    await expect(said).toContainText('Convert it to MP4 first');
    await expect(toast(page, `2 more files for “${project}” were not imported`)).toBeVisible();
    await shot(page, 'left-import');
    // It is still there in the next project, until it is closed.
    await page.locator('.starter').first().click();
    await expect(page.locator('.tl')).toBeVisible();
    await expect(said).toHaveCount(1);
    await page.getByRole('button', { name: 'All projects' }).click();
    await expect(page.locator('.home__hero')).toBeVisible();
    const close = said.getByRole('button', { name: 'Close' });
    await close.focus();
    await page.keyboard.press('Enter');
    await expect(said).toHaveCount(0);
    await expect(page.locator('.starter').first()).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('is read and closed with the keyboard alone, however many files there are', async ({ page }) => {
    await newProject(page);
    await bring(page, [green]);
    await expect.poll(() => names(page)).toHaveLength(1);
    await bring(
      page,
      Array.from({ length: 120 }, (_, i) => heic(`IMG_${String(i + 1).padStart(4, '0')}.HEIC`)),
    );
    const said = report(page);
    await expect(said.getByRole('heading', { level: 2 })).toHaveText('None of the 120 files was imported');
    await expect(said).toContainText('IMG_0120.HEIC');

    // The card keeps to its corner, and its close button is where it can be pressed.
    const box = (await said.boundingBox())!;
    const { width, height } = page.viewportSize()!;
    expect(box.height).toBeLessThan(height / 2);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(height);

    // From the pool, where files are imported, Tab leads on into it.
    await page.getByRole('gridcell').first().click();
    const close = said.getByRole('button', { name: 'Close' });
    for (let i = 0; i < 12 && !(await close.evaluate((el) => el === document.activeElement)); i++)
      await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Tab');
    const body = said.getByRole('group', { name: 'Files' });
    await expect(body).toBeFocused();
    await page.keyboard.press('End');
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(said).toHaveCount(0);
    // The keyboard goes on where files are imported, and not at the top of the page.
    await expect(page.getByRole('button', { name: 'Import media' })).toBeFocused();
  });

  test('leaves the bar at the top free and shows the newest, however many are left open', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 650 });
    await newProject(page);
    for (let i = 1; i <= 8; i++) {
      await bring(page, [avi(`clip ${i}.avi`), heic(`photo ${i}.heic`)]);
      await expect(report(page)).toHaveCount(i);
    }
    const newest = (await report(page).last().boundingBox())!;
    expect(newest.y + newest.height).toBeLessThanOrEqual(650);
    await expect(report(page).last().getByRole('button', { name: 'Close' })).toBeInViewport();
    // A click that a card takes in its place fails.
    await page.getByRole('button', { name: 'Export' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    // The first of them is still there, behind the others.
    await report(page).last().hover();
    await page.mouse.wheel(0, -2000);
    await report(page).first().getByRole('button', { name: 'Close' }).click();
    await expect(report(page)).toHaveCount(7);
    await expect(report(page).first()).toContainText('clip 2.avi');
  });

  test('is not covered by what is said meanwhile at the lower edge of the window', async ({ page }) => {
    await newProject(page);
    await page.setViewportSize({ width: 1024, height: 650 });
    await bring(page, [heic('IMG_0003.HEIC')]);
    await expect(report(page)).toHaveCount(1);
    await page.evaluate(() =>
      (window as any).tandem.cmd.sayWithUndo(
        '“The harbour in the early morning.mp4” and “The harbour in the evening.mp4” were replaced.',
      ),
    );
    const notice = toast(page, 'were replaced');
    await expect(notice.getByRole('button', { name: 'Undo' })).toBeInViewport();
    const { x, width } = (await notice.boundingBox())!;
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x + width).toBeLessThanOrEqual((await report(page).boundingBox())!.x);
    // With the report closed the notices are in the middle again.
    await report(page).getByRole('button', { name: 'Close' }).click();
    await expect.poll(async () => (await notice.boundingBox())!.x + width / 2).toBeCloseTo(512, 0);
  });

  test('is there until it is closed, also when the project moves to a server meanwhile', async ({ page }) => {
    await page.route('**/api/health', (route) => route.abort());
    await newProject(page);
    await bring(page, [green, heic('IMG_0003.HEIC')]);
    await expect(report(page)).toContainText('1 of 2 files imported');
    await page.unroute('**/api/health');
    const here = page.url();
    await page.evaluate(async () => {
      location.hash = `#/p/${await (window as any).tandem.session.publish()}`;
    });
    await expect(page.locator('.conn')).toHaveText('All changes synced', { timeout: 40_000 });
    expect(page.url()).not.toBe(here);
    await expect(report(page)).toHaveCount(1);
    await expect(report(page)).toContainText('IMG_0003.HEIC');
    await report(page).getByRole('button', { name: 'Close' }).click();
    await expect(report(page)).toHaveCount(0);
  });

  test('leaves a file in its place that was to be replaced by one that is no use', async ({ page }) => {
    await newProject(page);
    await bring(page, [green]);
    await layOut(page, ['green.png']);
    const replace = async (file: Given) => {
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.evaluate(() => {
          const { session, cmd } = (window as any).tandem;
          void cmd.replaceMedia(Object.keys(session.store.get().assets)[0]);
        }),
      ]);
      await chooser.setFiles(file);
    };
    await replace(heic('better.heic'));
    await expect(report(page)).toContainText('“green.png” was not replaced');
    await expect(report(page)).toContainText('better.heic');
    expect(await names(page)).toEqual(['green.png']);
    await expect(page.locator('.clip')).toHaveCount(1);
  });
});

test('a drawing is shown in the preview, in the source monitor and in the pool', async ({ page }) => {
  const errors = trackErrors(page);
  await newProject(page);
  // It says how it is proportioned, and not how large it is; the clear part shows what is below.
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9">' +
    '<rect width="8" height="9" fill="#ff0000"/></svg>';
  await bring(page, [given('logo.svg', 'image/svg+xml', Buffer.from(svg)), green]);
  await layOut(page, ['green.png']);
  await page.evaluate(() => {
    const { session, cmd } = (window as any).tandem;
    const p = session.store.get();
    const logo = (Object.values(p.assets) as any[]).find((a) => a.name === 'logo.svg');
    session.store.commit([{ op: 'updateClip', id: Object.keys(p.clips)[0], patch: { fit: 'cover' } }]);
    cmd.seek(0);
    cmd.addAsset(logo);
  });
  await expect(page.locator('.clip')).toHaveCount(2);
  await expect(report(page)).toHaveCount(0);
  await expect.poll(async () => near([await colourAt(page, 5, 0.25, 0.5)], [[255, 0, 0]])).toBe(true);
  await expect.poll(async () => near([await colourAt(page, 5, 0.75, 0.5)], [[0, 255, 0]])).toBe(true);

  /** The drawing in the monitor, left and right: its clear part has a ground it can be seen on. */
  const drawn = () =>
    page.evaluate(() => {
      const { monitor } = (window as any).tandem.session.getMeta();
      if (!monitor || !document.querySelector('.source__screen[data-ready]')) return [];
      const { width, height } = monitor.compositor;
      const d: Uint8Array = monitor.compositor.readPixels();
      return [0.25, 0.75].map((x) => {
        const at = (Math.floor(height / 2) * width + Math.floor(x * width)) * 4;
        return Array.from(d.slice(at, at + 3));
      });
    });
  const card = page.getByRole('gridcell', { name: /logo\.svg/ });
  const looks = async () => {
    const [left, right] = await drawn();
    return !!left && near([left], [[255, 0, 0]]) && near([right], [[0x77, 0x77, 0x77]]);
  };
  await card.dblclick();
  await expect.poll(looks).toBe(true);
  // There is nothing in it to play, to go through or to mark.
  await expect(page.locator('.scrub, .source__marks')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: 'Close source monitor' }).click();
  // Another file takes the place of the one that is kept for the case that it is wanted again.
  await page.getByRole('gridcell', { name: /green\.png/ }).dblclick();
  await expect.poll(async () => (await drawn()).length).toBe(2);
  await page.getByRole('button', { name: 'Close source monitor' }).click();
  // Somebody who has not got the file yet is shown it from the server, which calls it no picture.
  await page.waitForFunction(() =>
    (Object.values((window as any).tandem.session.store.get().assets) as any[]).every((a) => a.uploaded),
  );
  await page.evaluate(() => {
    const { media } = (window as any).tandem.session;
    const real = media.readChecked.bind(media);
    media.readChecked = async (id: string) => {
      const { name } = (window as any).tandem.session.store.get().assets[id];
      return name === 'logo.svg' ? null : real(id);
    };
  });
  await card.dblclick();
  await expect.poll(looks).toBe(true);
  expect(errors).toEqual([]);
});

test('a file that was cut off says so in the pool, on the clip, in the viewer and beside its settings', async ({
  page,
  browser,
}) => {
  const errors = trackErrors(page);
  await newProject(page);
  await bring(page, [cutOff('interview.mp4')]);
  await expect(report(page)).toContainText('File imported, with a problem');
  // Said once: the notice of an import in which all went well is left out.
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(report(page)).toContainText('Replace media…');
  await layOut(page, ['interview.mp4']);
  await page.keyboard.press('Shift+z');

  const everywhere = async (page: Page) => {
    const clip = page.locator('.clip[data-type="video"]');
    await expect(clip.locator('[data-chip="lost"]')).toHaveText('Picture stops');
    await expect(clip).toHaveAttribute('aria-label', /its file is incomplete, its picture ends at/);
    await page.evaluate(() => (window as any).tandem.cmd.seek(100));
    await expect(page.locator('.viewer__media')).toHaveText(
      'interview.mp4 is incomplete: this part of it is missing',
    );
    // The place before that has its picture, and nothing to say.
    await page.evaluate(() => (window as any).tandem.cmd.seek(30));
    await expect(page.locator('.viewer__media')).toHaveCount(0);
  };
  await everywhere(page);
  await expect(page.locator('.asset', { hasText: 'interview.mp4' }).getByLabel(/^Incomplete/)).toBeVisible();
  const beside = async (page: Page) => {
    await page.locator('.clip[data-type="video"]').click({ position: { x: 40, y: 20 } });
    await expect(page.locator('.insp')).toContainText('The file of this clip is incomplete');
  };
  await beside(page);
  await expect(page.locator('.insp')).toContainText('Replace media…');

  // Somebody who may only look sees the same, and is not told to do what they cannot.
  const link: string = await page.evaluate(() => (window as any).tandem.session.inviteLink('viewer'));
  const context = await browser.newContext();
  const friend = await context.newPage();
  await friend.goto(link);
  await friend.locator('.clip').first().waitFor();
  await everywhere(friend);
  await beside(friend);
  await expect(friend.locator('.insp')).not.toContainText('Replace media…');
  await expect(report(friend)).toHaveCount(0);
  await context.close();

  // It is known of the file, not found out again: whoever opens the project sees it at once.
  await page.reload();
  await page.locator('.clip').first().waitFor();
  await everywhere(page);
  expect(errors).toEqual([]);
});

test('a damaged stretch is marked where it is, once the preview has met it', async ({ page }) => {
  const errors = trackErrors(page);
  await newProject(page);
  await bring(page, [given('tape.mp4', 'video/mp4', await damaged('testsrc.mp4', [[1.2, 1.3]]))]);
  await layOut(page, ['tape.mp4']);
  // Nothing is known of it at the import: the file is as long as it should be, and opens.
  await expect(report(page)).toHaveCount(0);
  await page.keyboard.press('Shift+z');
  const clip = page.locator('.clip[data-type="video"]');
  await page.evaluate(() => (window as any).tandem.cmd.seek(39));
  await expect(clip.locator('[data-chip="lost"]')).toHaveText('Picture gap', { timeout: 15_000 });
  await expect(page.locator('.viewer__media')).toHaveText(
    'tape.mp4 is damaged here: this part has no picture',
  );
  // Behind the next key frame the picture is back.
  await page.evaluate(() => (window as any).tandem.cmd.seek(110));
  await expect(page.locator('.viewer__media')).toHaveCount(0);

  // In a compound clip it is said of the file inside.
  await clip.click({ position: { x: 20, y: 20 } });
  await page.evaluate(() => (window as any).tandem.cmd.makeCompound());
  const compound = page.locator('.clip[data-compound]');
  await expect(compound.locator('[data-chip="lost"]')).toHaveText('Picture gap');
  await page.keyboard.press('Control+z');
  await expect(clip.locator('[data-chip="lost"]')).toHaveText('Picture gap');
  expect(errors).toEqual([]);
});

test('a whole copy in the place of a file that was cut off is all it takes, and undo brings back what was', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await newProject(page);
  await bring(page, [cutOff('interview.mp4')]);
  await layOut(page, ['interview.mp4']);
  await page.keyboard.press('Shift+z');
  const chip = page.locator('.clip[data-type="video"] [data-chip="lost"]');
  const notice = page.locator('.viewer__media');
  const badge = page.locator('.asset', { hasText: 'interview' }).getByLabel(/^Incomplete/);
  await page.evaluate(() => (window as any).tandem.cmd.seek(100));
  await expect(chip).toHaveText('Picture stops');
  await expect(notice).toContainText('is incomplete');

  // Just as the message says it: from the menu of the file, in the media pool.
  await page.getByRole('gridcell', { name: /interview/ }).click({ button: 'right' });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('menuitem', { name: 'Replace media…' }).click(),
  ]);
  await chooser.setFiles(given('interview.mp4', 'video/mp4', fixture('testsrc.mp4')));
  await expect(chip).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  await expect(badge).toHaveCount(0);
  await expect(page.locator('.clip[data-type="video"]')).toHaveCount(1);

  await page.locator('.report__close').click();
  await page.keyboard.press('Control+z');
  await expect(chip).toHaveText('Picture stops');
  await expect(notice).toContainText('is incomplete');
  await expect(badge).toBeVisible();
  await page.keyboard.press('Control+Shift+z');
  await expect(chip).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a damaged stretch is marked at the other end of a clip that plays backwards', async ({ page }) => {
  await newProject(page);
  await bring(page, [given('tape.mp4', 'video/mp4', await damaged('testsrc.mp4', [[1.2, 1.3]]))]);
  await layOut(page, ['tape.mp4']);
  const notice = page.locator('.viewer__media');
  // Forwards it lies in the second second of the four, backwards in the third.
  await page.evaluate(() => (window as any).tandem.cmd.seek(39));
  await expect(notice).toContainText('is damaged here', { timeout: 15_000 });
  const last: number = await page.evaluate(() => {
    const { session, cmd } = (window as any).tandem;
    const clips = Object.values(session.store.get().clips) as any[];
    cmd.selectAll();
    cmd.setReverse(true);
    return clips[0].duration - 1;
  });
  await page.evaluate((f) => (window as any).tandem.cmd.seek(f), last - 39);
  await expect(notice).toContainText('is damaged here');
  await expect(page.locator('.clip[data-type="video"] [data-chip="lost"]')).toHaveText('Picture gap');
  await page.evaluate(() => (window as any).tandem.cmd.seek(5));
  await expect(notice).toHaveCount(0);
});

test('a damaged video that no proxy can be made of says so in plain words', async ({ page }) => {
  await newProject(page);
  await bring(page, [given('tape.mp4', 'video/mp4', await damaged('testsrc.mp4', [[1.2, 1.3]]))]);
  await expect.poll(() => names(page)).toEqual(['tape.mp4']);
  // A tip says what there was to say when the pointer came, so that this waits for the end of it.
  const made = await page.evaluate(() => {
    const { session } = (window as any).tandem;
    return session.media.buildProxy(Object.keys(session.store.get().assets)[0]);
  });
  expect(made).toBe(false);
  const card = page.getByRole('gridcell', { name: /tape\.mp4/ });
  await card.locator('.asset__status span').hover();
  await expect(page.getByRole('tooltip')).toHaveText(
    /^No proxy could be made of this video\. The preview uses the original\. Cause: \w/,
  );
});

test.describe('a proxy of a video that is see-through in places', () => {
  /** A green picture with the overlay on the track above: clear, half red and red, a third each. */
  async function over(page: Page): Promise<void> {
    await newProject(page);
    await importFixtures(page, ['green.png', 'overlay.webm']);
    await layOut(page, ['green.png']);
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      session.setProxies(true);
      const p = session.store.get();
      const [clip] = Object.values(p.clips) as any[];
      session.store.commit([{ op: 'updateClip', id: clip.id, patch: { fit: 'cover' } }]);
      const overlay = (Object.values(p.assets) as any[]).find((a) => a.name === 'overlay.webm');
      cmd.addAsset(overlay, { frame: 0 });
      cmd.seek(0);
    });
    await expect(page.locator('.clip')).toHaveCount(2);
  }
  const status = (page: Page) =>
    page.evaluate(() => {
      const { session } = (window as any).tandem;
      const overlay = (Object.values(session.store.get().assets) as any[]).find(
        (a) => a.name === 'overlay.webm',
      );
      const { proxy, proxying, proxyError } = session.media.get(overlay.id);
      const cursors: any[] = Array.from(session.player.sources.cursors.values());
      return { proxy, proxying, proxyError, drawn: Math.max(0, ...cursors.map((c) => c.width)) };
    });
  /** Nothing of the overlay, half of it and all of it, from left to right. */
  const BLENDED = [
    [0, 255, 0],
    [128, 127, 0],
    [255, 0, 0],
  ];
  const thirds = async (page: Page): Promise<number[][]> => {
    const out: number[][] = [];
    for (const x of [0.25, 0.5, 0.75]) out.push(await colourAt(page, 4, x, 0.5));
    return out;
  };
  const blended = (page: Page): Promise<void> =>
    expect
      .poll(async () => {
        const seen = await thirds(page);
        return near(seen, BLENDED) ? BLENDED : seen;
      })
      .toEqual(BLENDED);
  test('keeps what is below it in view', async ({ page }) => {
    const errors = trackErrors(page);
    await over(page);
    await blended(page);
    await page.evaluate(() => (window as any).tandem.cmd.createProxies());
    await expect.poll(async () => (await status(page)).proxy, { timeout: 60_000 }).toBe(true);
    await expect
      .poll(async () => {
        await colourAt(page, 4, 0.5, 0.5);
        return (await status(page)).drawn;
      })
      .toBe(720);
    await blended(page);
    expect(errors).toEqual([]);
  });

  test('is not made where it would lose that, and the menu of the file says so', async ({ page }) => {
    await page.addInitScript(() => {
      const real = VideoEncoder.isConfigSupported.bind(VideoEncoder);
      VideoEncoder.isConfigSupported = async (config) =>
        /^vp/.test(config.codec) ? { supported: false, config } : real(config);
    });
    await over(page);
    await page.evaluate(() => (window as any).tandem.cmd.createProxies());
    await expect
      .poll(async () => (await status(page)).proxyError)
      .toBe('This browser cannot make a proxy that keeps the transparency of this video');
    await page.getByRole('gridcell', { name: /overlay\.webm/ }).click({ button: 'right' });
    const create = page.getByRole('menuitem', { name: 'Create proxy' });
    await expect(create).toBeDisabled();
    await expect(create).toHaveAttribute('aria-description', 'A proxy would lose the transparency.');
    // Nor is it tried over and over with the others.
    expect(await page.evaluate(() => (window as any).tandem.session.createProxies())).toBe(0);
  });

  test('is made anew where an earlier one had lost it', async ({ page }) => {
    const errors = trackErrors(page);
    await over(page);
    await blended(page);
    // What proxies were made of such files before: H.264, which has nothing see-through.
    const old = fixture('large.mp4').toString('base64');
    await page.evaluate(async (bytes) => {
      const { session } = (window as any).tandem;
      const overlay = (Object.values(session.store.get().assets) as any[]).find(
        (a) => a.name === 'overlay.webm',
      );
      const blob = await (await fetch(`data:video/mp4;base64,${bytes}`)).blob();
      session.media.proxies.set(overlay.id, new File([blob], 'old'));
      session.media.patch(overlay.id, { proxy: true });
      session.refreshMedia(overlay.id);
    }, old);
    await expect
      .poll(
        async () => {
          await colourAt(page, 4, 0.5, 0.5);
          const { proxy, proxying, drawn } = await status(page);
          return { proxy, proxying, drawn };
        },
        { timeout: 60_000 },
      )
      .toEqual({ proxy: true, proxying: null, drawn: 720 });
    await blended(page);
    expect(errors).toEqual([]);
  });
});
