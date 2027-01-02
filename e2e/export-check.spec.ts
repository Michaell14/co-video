import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { damaged } from './damage';
import {
  FIXTURES,
  ffprobe,
  hasFfprobe,
  importFixtures,
  markRange,
  newProject,
  noReloads,
  trackErrors,
} from './helpers';

/**
 * What the export dialog says of a film before it is made: where it is black, what its files do not
 * have, and what the file that comes out will play on. And the export itself, for whoever leaves the
 * computer alone with it.
 */

const dialog = (page: Page): Locator => page.getByRole('dialog');
const black = (page: Page): Locator => page.locator('.exp__black');
const rows = (page: Page): Locator => black(page).locator('.exp__blackwhat');
const warning = (page: Page): Locator => page.locator('.exp .callout--warn');
const exportButton = (page: Page): Locator => page.locator('.dialog__foot .btn--primary');
const card = (page: Page, name: string): Locator => page.locator('.exp__preset', { hasText: name });
const row = (page: Page, label: string): Locator =>
  page.locator('.exp .row', { hasText: label }).first().locator('.row__ctrl');

async function openExport(page: Page): Promise<void> {
  await page.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: 'export' }));
  await expect(page.locator('.exp')).toBeVisible();
  await expect(page.locator('.exp .spinner')).toHaveCount(0);
}

type Laid = { id: string; on?: 'v1' | 'v2'; from: number; to: number; patch?: Record<string, unknown> };

/** Coloured clips on the timeline, in frames, in a project small enough to be exported quickly. */
async function lay(page: Page, list: Laid[], settings: Record<string, unknown> = {}): Promise<void> {
  await page.evaluate(
    ({ list, settings }) => {
      const { session, cmd } = (window as any).tandem;
      const { store } = session;
      store.commit([{ op: 'settings', patch: { width: 320, height: 180, ...settings } }]);
      cmd.addSolid('#c04020');
      const solid = Object.values(store.get().clips)[0] as any;
      const tracks = (Object.values(store.get().tracks) as any[])
        .filter((t) => t.kind === 'video')
        .sort((a, b) => a.order - b.order);
      store.commit([
        { op: 'removeClip', id: solid.id },
        ...list.map(({ id, on, from, to, patch }) => ({
          op: 'addClip',
          clip: {
            ...solid,
            id,
            trackId: tracks[on === 'v2' ? 1 : 0].id,
            start: from,
            duration: to - from,
            ...patch,
          },
        })),
      ]);
    },
    { list, settings },
  );
}

/** Where the clips `ids` begin. */
const starts = (page: Page, ids: string[]): Promise<number[]> =>
  page.evaluate((ids) => ids.map((id) => (window as any).tandem.session.store.get().clips[id].start), ids);
const marked = (page: Page): Promise<unknown> =>
  page.evaluate(() => (window as any).tandem.session.player.getState().range);

/** One picture of two seconds, and music under it that goes on for more than one more. */
async function musicRunsOn(page: Page): Promise<void> {
  await importFixtures(page, ['tone.ogg']);
  await lay(page, [{ id: 'shot', from: 0, to: 60 }]);
  await page.evaluate(() => {
    const { session, cmd } = (window as any).tandem;
    cmd.seek(0);
    cmd.addAsset(Object.values(session.store.get().assets)[0]);
  });
}

async function exported(page: Page): Promise<string> {
  const download = page.waitForEvent('download');
  await exportButton(page).click();
  const path = await (await download).path();
  await expect(page.getByText(/^(Export complete|Exported with gaps)$/)).toBeVisible({ timeout: 100_000 });
  return path;
}

test.beforeEach(async ({ page }) => {
  await noReloads(page);
});

test.describe('black in the picture', () => {
  const HOLED: Laid[] = [
    { id: 'a', from: 30, to: 120 },
    { id: 'b', from: 180, to: 240 },
    { id: 'c', from: 250, to: 300 },
  ];

  test('is listed with its places, and closed, undone and closed again with the keyboard alone', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await newProject(page);
    await lay(page, HOLED);
    await openExport(page);
    await expect(black(page)).toContainText('The picture is black in 3 places.');
    await expect(rows(page)).toHaveText([
      '1 s at the start',
      '2 s between two clips',
      '10 frames between two clips',
    ]);
    await expect(black(page).locator('.exp__place')).toHaveText([
      '00:00:00:00',
      '00:00:04:00',
      '00:00:08:00',
    ]);
    // It can be meant: it is said without an alarm, and the export goes on as it is.
    await expect(black(page)).toContainText('If that is meant, export it as it is.');
    await expect(dialog(page).getByRole('alert')).toHaveCount(0);
    await expect(exportButton(page)).toHaveText('Export');
    await expect(exportButton(page)).toBeEnabled();

    // From the cards on by Tab: the place, its button, the next place, its button.
    await card(page, 'Audio only').focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press('Tab');
    const second = black(page).getByRole('button', { name: 'Close gap' }).nth(1);
    await expect(second).toBeFocused();
    await expect(second).toHaveAccessibleDescription('2 s between two clips');
    await page.keyboard.press('Enter');
    await expect(rows(page)).toHaveCount(2);
    expect(await starts(page, ['a', 'b', 'c'])).toEqual([30, 120, 190]);
    // The button has gone with the gap. The keyboard is still there, and a second press closes
    // nothing that nobody asked for.
    await expect(black(page)).toBeFocused();
    await expect(black(page).getByRole('status')).toHaveText('Closed a gap of 2 s.');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await expect(rows(page)).toHaveCount(2);

    const undo = black(page).getByRole('button', { name: 'Undo' });
    await undo.focus();
    await page.keyboard.press('Enter');
    expect(await starts(page, ['a', 'b', 'c'])).toEqual([30, 180, 250]);
    await expect(rows(page)).toHaveCount(3);
    await expect(undo).toHaveCount(0);
    await expect(black(page)).toBeFocused();

    // All of them at once is one step.
    await black(page).getByRole('button', { name: 'Close all 3 gaps' }).press('Enter');
    await expect(black(page).getByRole('status')).toHaveText('Closed 3 gaps.');
    expect(await starts(page, ['a', 'b', 'c'])).toEqual([0, 90, 150]);
    await expect(rows(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await page.keyboard.press('Control+z');
    expect(await starts(page, ['a', 'b', 'c'])).toEqual([30, 180, 250]);
    await page.keyboard.press('Control+Shift+z');
    expect(await starts(page, ['a', 'b', 'c'])).toEqual([0, 90, 150]);
    // With nothing left to repair there is nothing to say.
    await openExport(page);
    await expect(black(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('leads to its place, and takes the marked range along when it is closed', async ({ page }) => {
    await newProject(page);
    await lay(page, HOLED);
    await openExport(page);
    await black(page).locator('.exp__place').nth(1).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).tandem.session.player.getFrame())).toBe(120);

    // What is exported is looked at, and no more: the end of one gap, and one that is all in it.
    await markRange(page, { in: 150, out: 280 });
    await openExport(page);
    await expect(rows(page)).toHaveText(['1 s between two clips', '10 frames between two clips']);
    await black(page).getByRole('button', { name: 'Close gap' }).nth(1).click();
    await expect(rows(page)).toHaveCount(1);
    expect(await marked(page)).toEqual({ in: 150, out: 270 });
    await black(page).getByRole('button', { name: 'Undo' }).click();
    await expect(rows(page)).toHaveCount(2);
    expect(await marked(page)).toEqual({ in: 150, out: 280 });
  });

  test('is not what somebody made on purpose', async ({ page }) => {
    await newProject(page);
    const fade = { type: 'dissolve', duration: 20, params: {} };
    await lay(page, [
      { id: 'a', from: 0, to: 90, patch: { transIn: fade, transOut: fade } },
      { id: 'b', from: 120, to: 200 },
      { id: 'c', from: 290, to: 340 },
    ]);
    await page.evaluate(() => {
      const { cmd } = (window as any).tandem;
      cmd.seek(210);
      cmd.addText({ content: 'Two years later' });
      const { session } = (window as any).tandem;
      const text = (Object.values(session.store.get().clips) as any[]).find((c) => c.type === 'text');
      session.store.commit([{ op: 'updateClip', id: text.id, patch: { start: 210, duration: 60 } }]);
    });
    await openExport(page);
    await expect(exportButton(page)).toBeEnabled();
    await expect(black(page)).toHaveCount(0);
    // Without the title it is a hole.
    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const text = (Object.values(session.store.get().clips) as any[]).find((c) => c.type === 'text');
      session.store.commit([{ op: 'removeClip', id: text.id }]);
    });
    await expect(rows(page)).toHaveText(['3 s between two clips']);
  });

  test('says when a clip is switched off there or its track is hidden, and brings it back', async ({
    page,
  }) => {
    await newProject(page);
    await lay(page, [
      { id: 'a', from: 0, to: 60 },
      { id: 'b', from: 60, to: 120, patch: { name: 'dusk.mp4', enabled: false } },
      { id: 'c', from: 120, to: 180 },
    ]);
    await openExport(page);
    await expect(rows(page)).toHaveText(['2 s, where “dusk.mp4” is disabled']);
    await black(page).getByRole('button', { name: 'Enable clip' }).click();
    await expect(rows(page)).toHaveCount(0);
    await expect(black(page).getByRole('status')).toHaveText('The clip is enabled.');

    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const { trackId } = session.store.get().clips.a;
      session.store.commit([{ op: 'updateTrack', id: trackId, patch: { hidden: true } }]);
    });
    await expect(black(page)).toContainText('The picture is black from start to end.');
    await expect(rows(page)).toHaveText(['6 s, where track V1 is hidden']);
    // Something else was done since: there is no more to take back here.
    await expect(black(page).getByRole('button', { name: 'Undo' })).toHaveCount(0);
    await black(page).getByRole('button', { name: 'Show track' }).click();
    await expect(rows(page)).toHaveCount(0);

    // The last clip can have been switched off to end the film there: then its time is left out.
    await page.evaluate(() =>
      (window as any).tandem.session.store.commit([{ op: 'updateClip', id: 'c', patch: { enabled: false } }]),
    );
    await expect(rows(page)).toHaveText([/^2 s at the end, where “.+” is disabled$/]);
    await expect(black(page).getByRole('button', { name: 'Enable clip' })).toBeVisible();
    await black(page).getByRole('button', { name: 'Export up to there' }).click();
    await expect(rows(page)).toHaveCount(0);
    expect(await marked(page)).toEqual({ in: null, out: 120 });
  });

  test('inside a compound clip is found, and opened where it is', async ({ page }) => {
    await newProject(page);
    await lay(page, [
      { id: 'x', from: 0, to: 30 },
      { id: 'a', from: 30, to: 90 },
      { id: 'b', from: 120, to: 180 },
    ]);
    await page.evaluate(() => {
      const { cmd, ui } = (window as any).tandem;
      ui.getState().select(['a', 'b']);
      cmd.makeCompound();
    });
    const name = await page.locator('.clip[data-compound]').getAttribute('aria-label');
    await openExport(page);
    await expect(rows(page)).toHaveText([/^1 s inside “.+”$/]);
    expect(name).toContain(/“(.+)”/.exec(await rows(page).innerText())![1]);
    await black(page).getByRole('button', { name: 'Open' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('.crumbs')).toBeVisible();
    const inside = () =>
      page.evaluate(() => {
        const { session } = (window as any).tandem;
        const p = session.store.get();
        const list = (Object.values(p.clips) as any[]).sort((a, b) => a.start - b.start);
        return { ends: list[0].start + list[0].duration, at: session.player.getFrame() };
      });
    const { ends, at } = await inside();
    expect(at).toBe(ends);

    // With the compound clip open it is the same film that is exported, and the same that is said.
    await openExport(page);
    await expect(rows(page)).toHaveText([/^1 s inside “.+”$/]);
    await expect(black(page).locator('.exp__place')).toHaveText('00:00:03:00');
    await page.keyboard.press('Escape');
    // Closed in there, it is gone from the film.
    await page.keyboard.press('Shift+g');
    await openExport(page);
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      const list = (Object.values(session.store.get().clips) as any[]).sort((a, b) => a.start - b.start);
      cmd.closeGap(list[0].trackId, list[0].start + list[0].duration);
    });
    // The compound clip is as long as it was, and has the second that was saved at its end.
    await expect(rows(page)).toHaveText([/^1 s inside “.+” at the end, without a sound$/]);
    // That is left out of the film from in here as well: it is the film's range that is marked.
    await black(page).getByRole('button', { name: 'Export up to there' }).click();
    await expect(rows(page)).toHaveCount(0);
    await expect(page.locator('.exp__est')).toContainText('0:05.0');
    expect(await marked(page)).toBeNull();
    await page.keyboard.press('Escape');
    await page.locator('.crumbs').getByRole('button').first().click();
    await expect(page.locator('.crumbs')).toHaveCount(0);
    expect(await marked(page)).toEqual({ in: null, out: 150 });
  });
});

test.describe('music that runs on after the last picture', () => {
  test('ends with the picture at a press, and the film is as long as what is seen', async ({ page }) => {
    const errors = trackErrors(page);
    await newProject(page);
    await musicRunsOn(page);
    await openExport(page);
    await expect(rows(page)).toHaveText([/ s at the end, while the sound goes on$/]);
    await expect(black(page).locator('.exp__place')).toHaveText('00:00:02:00');
    await black(page).getByRole('button', { name: 'End with the picture' }).click();
    await expect(rows(page)).toHaveCount(0);
    await expect(black(page).getByRole('status')).toHaveText('The sound ends with the picture.');
    const sound = () =>
      page.evaluate(() => {
        const all = Object.values((window as any).tandem.session.store.get().clips) as any[];
        const { duration, fadeOut } = all.find((c) => c.type === 'audio');
        return { duration, fadeOut };
      });
    const cut = await sound();
    expect(cut.duration).toBe(60);
    expect(cut.fadeOut).toBe(30);
    await expect(page.locator('.exp__est')).toContainText('0:02.0');
    const path = await exported(page);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+z');
    expect((await sound()).duration).toBeGreaterThan(60);
    expect(errors).toEqual([]);
    test.skip(!hasFfprobe(), 'ffprobe not installed');
    expect(Number(ffprobe(path).format.duration)).toBeCloseTo(2, 1);
  });

  test('can be left out instead, where it cannot be cut', async ({ page }) => {
    await newProject(page);
    await musicRunsOn(page);
    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const p = session.store.get();
      const music = (Object.values(p.clips) as any[]).find((c) => c.type === 'audio');
      session.store.commit([{ op: 'updateTrack', id: music.trackId, patch: { locked: true } }]);
    });
    await openExport(page);
    await black(page).getByRole('button', { name: 'Export up to there' }).click();
    // The film is exported from its start: only its end has been marked by it.
    expect(await marked(page)).toEqual({ in: null, out: 60 });
    const range = dialog(page).getByRole('group', { name: 'Export range' });
    await expect(range.getByRole('button', { name: 'In to out' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.exp__est')).toContainText('0:02.0');
    await expect(page.locator('.exp__range')).toHaveText(/^From the start to out: 0:02\.0 of 0:0\d\.\d$/);
    await black(page).getByRole('button', { name: 'Undo' }).click();
    expect(await marked(page)).toBeNull();
    await expect(rows(page)).toHaveCount(1);
  });

  test('is all there is where nothing has a picture, and is offered as a sound', async ({ page }) => {
    await newProject(page);
    // Nothing on the timeline: that is said, and nothing else.
    await openExport(page);
    await expect(warning(page)).toContainText('The timeline is empty');
    await expect(black(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await musicRunsOn(page);
    await page.evaluate(() =>
      (window as any).tandem.session.store.commit([{ op: 'removeClip', id: 'shot' }]),
    );
    await openExport(page);
    await expect(black(page)).toContainText('The picture is black from start to end.');
    await black(page).getByRole('button', { name: 'Export the sound only' }).press('Enter');
    await expect(card(page, 'Audio only')).toHaveAttribute('aria-pressed', 'true');
    await expect(black(page)).toHaveCount(0);
    // The button is gone, and the keyboard is still in the dialog.
    await expect(dialog(page)).toBeFocused();
  });
});

test('black is there for everyone in the project, and is repaired by those who may', async ({
  page,
  browser,
}) => {
  const errors = trackErrors(page);
  await newProject(page);
  await lay(page, [
    { id: 'a', from: 0, to: 60 },
    { id: 'b', from: 90, to: 150 },
    { id: 'x', from: 200, to: 210, patch: { enabled: false } },
  ]);
  const link: string = await page.evaluate(() => (window as any).tandem.session.inviteLink('viewer'));
  const context = await browser.newContext();
  const friend = await context.newPage();
  await friend.goto(link);
  await friend.locator('.clip').first().waitFor();
  await openExport(friend);
  await expect(rows(friend)).toHaveText(['1 s between two clips', '2 s at the end, without a sound']);
  // Somebody who may only look can go there, and leave the end out of their file.
  await expect(black(friend).getByRole('button')).toHaveText([
    '00:00:02:00',
    '00:00:05:00',
    'Export up to there',
  ]);

  await openExport(page);
  await black(page).getByRole('button', { name: 'Close gap' }).click();
  // The list of the other one follows while it is open.
  await expect(rows(friend)).toHaveText(['2 s at the end, without a sound']);
  await expect(black(friend).locator('.exp__place')).toHaveText('00:00:04:00');
  await black(friend).getByRole('button', { name: 'Export up to there' }).click();
  await expect(friend.locator('.exp__est')).toContainText('0:04.0');
  await expect(rows(friend)).toHaveCount(0);
  expect(await starts(friend, ['b'])).toEqual([60]);
  await context.close();
  expect(errors).toEqual([]);
});

test.describe('files that lack something', () => {
  const bring = async (page: Page, name: string, buffer: Buffer): Promise<void> => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.evaluate(() => void (window as any).tandem.cmd.importMedia()),
    ]);
    await chooser.setFiles({ name, mimeType: 'video/mp4', buffer });
    await page.waitForFunction(
      () => Object.keys((window as any).tandem.session.store.get().assets).length === 1,
    );
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      session.store.commit([{ op: 'settings', patch: { width: 320, height: 180 } }]);
      cmd.addAssets(Object.values(session.store.get().assets));
    });
    await page.locator('.clip').first().waitFor();
  };

  test('are named before the export when they were cut off, and after it in the same words', async ({
    page,
  }) => {
    await newProject(page);
    const whole = readFileSync(join(FIXTURES, 'testsrc.mp4'));
    await bring(page, 'interview.mp4', whole.subarray(0, Math.floor(whole.length * 0.55)));
    await openExport(page);
    const said = [
      '“interview.mp4” is incomplete: its picture ends too early, so the export holds the last frame there is.',
      '“interview.mp4” is incomplete: its sound ends too early, so the export is silent from there.',
    ];
    await expect(warning(page)).toContainText('Not everything can be exported.');
    const sentences = (page: Page) => page.locator('.exp__problems li > span:first-child');
    expect((await sentences(page).allInnerTexts()).sort()).toEqual(said);
    await expect(exportButton(page)).toHaveText('Export anyway');

    // The place is where the picture ends, and leads there.
    const place = warning(page).locator('li', { hasText: 'its picture' }).locator('.exp__place');
    const at = await place.innerText();
    await place.click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('.viewer__media')).toHaveText(
      'interview.mp4 is incomplete: this part of it is missing',
    );
    await openExport(page);
    // For a file of the sound alone the picture lacks nothing.
    await card(page, 'Audio only').click();
    await expect(sentences(page)).toHaveText([said[1]]);
    await card(page, 'Match project').click();
    await expect(sentences(page)).toHaveCount(2);

    await exported(page);
    await expect(dialog(page)).toContainText('Exported with gaps');
    expect((await sentences(page).allInnerTexts()).sort()).toEqual(said);
    await expect(dialog(page).locator('li', { hasText: 'its picture' }).locator('.exp__place')).toHaveText(
      at,
    );
  });

  test('are named in the same words when the file has no index to go by', async ({ page }) => {
    await newProject(page);
    const whole = readFileSync(join(FIXTURES, 'testsrc.webm'));
    await bring(page, 'talk.webm', whole.subarray(0, Math.floor(whole.length * 0.55)));
    await openExport(page);
    const said = [
      '“talk.webm” is incomplete: its picture ends too early, so the export holds the last frame there is.',
      '“talk.webm” is incomplete: its sound ends too early, so the export is silent from there.',
    ];
    const sentences = page.locator('.exp__problems li > span:first-child');
    await expect(sentences).toHaveCount(2);
    expect((await sentences.allInnerTexts()).sort()).toEqual(said);
    await exported(page);
    await expect(dialog(page)).toContainText('Exported with gaps');
    expect((await sentences.allInnerTexts()).sort()).toEqual(said);
  });

  test('are not left out of a film before that was said, however early Export is pressed', async ({
    page,
  }) => {
    await newProject(page);
    const whole = readFileSync(join(FIXTURES, 'testsrc.mp4'));
    await bring(page, 'interview.mp4', whole.subarray(0, Math.floor(whole.length * 0.55)));
    let downloads = 0;
    page.on('download', () => downloads++);
    // The look at the media is held back, so that Export is pressed before it has said anything.
    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const real = session.exportResolver.bind(session);
      const gate = new Promise<void>((go) => ((window as any).letGo = go));
      session.exportResolver = () => {
        const resolve = real();
        return async (id: string) => {
          await gate;
          return resolve(id);
        };
      };
    });
    await openExport(page);
    await exportButton(page).click();
    await expect(exportButton(page)).toHaveText('Checking media…');
    await page.evaluate(() => (window as any).letGo());
    await expect(exportButton(page)).toHaveText('Export anyway');
    await expect(warning(page)).toContainText('is incomplete');
    await expect(page.locator('.exp__run')).toHaveCount(0);
    expect(downloads).toBe(0);
  });

  test('are named before the export where the preview has come upon damage', async ({ page }) => {
    await newProject(page);
    await bring(page, 'tape.mp4', await damaged('testsrc.mp4', [[1.2, 1.3]]));
    // Nobody has looked at it yet, and nothing is known.
    await openExport(page);
    await expect(exportButton(page)).toHaveText('Export');
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as any).tandem.cmd.seek(39));
    await expect(page.locator('.viewer__media')).toContainText('tape.mp4 is damaged here');
    await openExport(page);
    const sentence = 'A stretch of the picture in “tape.mp4” could not be decoded';
    await expect(warning(page)).toContainText(sentence);
    await expect(warning(page).locator('li')).toHaveCount(1);
    await expect(exportButton(page)).toHaveText('Export anyway');
    await exported(page);
    await expect(dialog(page)).toContainText('Exported with gaps');
    await expect(dialog(page).locator('.exp__problems')).toContainText(sentence);
  });
});

/** Make the page say what it can write: `aac` and `h264` as given, and the rest as it is. */
async function canWrite(page: Page, can: { aac?: boolean; h264?: boolean }): Promise<void> {
  await page.addInitScript((can) => {
    const video = VideoEncoder.isConfigSupported.bind(VideoEncoder);
    const audio = AudioEncoder.isConfigSupported.bind(AudioEncoder);
    VideoEncoder.isConfigSupported = async (config) =>
      can.h264 !== undefined && config.codec.startsWith('avc')
        ? { supported: can.h264, config }
        : video(config);
    AudioEncoder.isConfigSupported = async (config) =>
      can.aac !== undefined && config.codec.startsWith('mp4a')
        ? { supported: can.aac, config }
        : audio(config);
  }, can);
}

test.describe('the cards', () => {
  test('make a small file that is H.264 in an MP4, with 720 on the shorter side', async ({ page }) => {
    await newProject(page);
    await lay(page, [{ id: 'a', from: 0, to: 6 }], { width: 1080, height: 1920 });
    await openExport(page);
    await card(page, 'Small file').click();
    await expect(card(page, 'Small file')).toHaveAttribute('aria-pressed', 'true');
    await expect(row(page, 'Format')).toHaveText('MP4');
    await expect(row(page, 'Codec')).toHaveText(/H\.264/);
    await expect(row(page, 'Resolution')).toHaveText('720×1280');
    const path = await exported(page);
    expect(readFileSync(path).subarray(4, 8).toString()).toBe('ftyp');
    test.skip(!hasFfprobe(), 'ffprobe not installed');
    expect(ffprobe(path).streams.find((s) => s.codec_type === 'video')).toMatchObject({
      codec_name: 'h264',
      width: 720,
      height: 1280,
    });
  });

  test('are one where two would give the same, and are lit by what is set', async ({ page }) => {
    await newProject(page);
    await lay(page, [{ id: 'a', from: 0, to: 30 }], { width: 1920, height: 1080 });
    await openExport(page);
    const names = page.locator('.exp__preset b');
    const lit = page.locator('.exp__preset[aria-pressed="true"] b');
    await expect(names).toHaveText(['Match project', '4K master', 'Small file', 'Audio only', 'GIF']);
    await expect(lit).toHaveText('Match project');
    // Anything that is changed below the cards is none of theirs any more, and set back it is.
    const quality = (name: string) => row(page, 'Quality').getByRole('button', { name });
    await quality('Low').click();
    await expect(lit).toHaveCount(0);
    await quality('High').click();
    await expect(lit).toHaveText('Match project');

    await page.evaluate(() =>
      (window as any).tandem.session.store.commit([{ op: 'settings', patch: { width: 3840, height: 2160 } }]),
    );
    await expect(names).toHaveText([
      'Match project',
      'Web 1080p',
      '4K master',
      'Small file',
      'Audio only',
      'GIF',
    ]);
    await card(page, 'Web 1080p').click();
    await expect(row(page, 'Resolution')).toHaveText('1920×1080');
    await card(page, '4K master').click();
    await expect(row(page, 'Resolution')).toHaveText('3840×2160 · project');
    await expect(lit).toHaveText('4K master');
  });

  test('say in one line that this browser cannot write AAC, where there is a sound', async ({ page }) => {
    await canWrite(page, { aac: false });
    await newProject(page);
    await musicRunsOn(page);
    await openExport(page);
    const line = page.locator('.exp__less');
    await expect(line).toHaveText(
      'This browser has no AAC: the sound becomes Opus, which some phones do not play. Use Chrome on Windows or a Mac.',
    );
    await expect(page.locator('.exp__presets')).not.toContainText('everywhere');
    // One line it is, on the smallest screen that is planned for.
    await page.setViewportSize({ width: 1366, height: 650 });
    const height = await line.evaluate((el) => el.getBoundingClientRect().height);
    expect(height).toBeLessThan(24);
    // It is a matter of MP4 and of sound.
    await card(page, 'Audio only').click();
    await expect(line).toHaveCount(0);
    await card(page, 'Match project').click();
    await expect(line).toBeVisible();
    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const all = Object.values(session.store.get().clips) as any[];
      const music = all.find((c) => c.type === 'audio');
      session.store.commit([{ op: 'removeClip', id: music.id }]);
    });
    await expect(line).toHaveCount(0);
  });

  test('promise what plays everywhere where the browser can write it', async ({ page }) => {
    await canWrite(page, { aac: true, h264: true });
    await newProject(page);
    await musicRunsOn(page);
    await openExport(page);
    await expect(card(page, 'Match project')).toContainText('plays everywhere');
    await expect(row(page, 'Audio')).toHaveCount(0);
    await expect(page.locator('.exp__less')).toHaveCount(0);
  });
});

test.describe('while the export runs', () => {
  /** A screen that can be kept awake, and an encoder that waits to be let go. */
  async function wakeful(page: Page, refuse = false): Promise<void> {
    await page.addInitScript((refuse) => {
      const w = window as any;
      w.asked = 0;
      w.holding = 0;
      w.locks = [];
      Object.defineProperty(navigator, 'wakeLock', {
        value: {
          async request(type: string) {
            if (type !== 'screen') throw new TypeError(type);
            w.asked++;
            if (refuse) throw new DOMException('The battery is low.', 'NotAllowedError');
            const lock = new EventTarget() as any;
            w.holding++;
            lock.release = async () => {
              if (lock.released) return;
              lock.released = true;
              w.holding--;
              lock.dispatchEvent(new Event('release'));
            };
            w.locks.push(lock);
            return lock;
          },
        },
      });
      const Real = w.VideoEncoder;
      const hold = new Promise<void>((go) => (w.letGo = go));
      w.VideoEncoder = class extends Real {
        async flush() {
          await hold;
          return super.flush();
        }
      };
    }, refuse);
  }
  const holding = (page: Page): Promise<number> => page.evaluate(() => (window as any).holding);

  test('the screen stays on, and is let go of when it is done', async ({ page }) => {
    await wakeful(page);
    await newProject(page);
    await lay(page, [{ id: 'a', from: 0, to: 12 }]);
    await openExport(page);
    expect(await page.evaluate(() => (window as any).asked)).toBe(0);
    const download = page.waitForEvent('download');
    await exportButton(page).click();
    const run = page.locator('.exp__run');
    await expect(run).toContainText('The screen stays on until it is done.');
    expect(await holding(page)).toBe(1);
    // The bar says that it goes on: nothing turns beside it.
    await expect(dialog(page).locator('.spinner')).toHaveCount(0);
    await expect(dialog(page).locator('.dialog__icon svg')).toBeVisible();

    // The browser takes it away with the page. It is asked for again when the page is back.
    const turn = (to: string) =>
      page.evaluate((to) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => to });
        if (to === 'hidden') for (const lock of (window as any).locks) void lock.release();
        document.dispatchEvent(new Event('visibilitychange'));
      }, to);
    await turn('hidden');
    await expect.poll(() => holding(page)).toBe(0);
    await turn('visible');
    await expect.poll(() => holding(page)).toBe(1);
    await expect(run).toContainText('The screen stays on until it is done.');

    await page.evaluate(() => (window as any).letGo());
    await download;
    await expect(page.getByText('Export complete')).toBeVisible({ timeout: 100_000 });
    expect(await holding(page)).toBe(0);
  });

  test('it is let go of when the export is cancelled', async ({ page }) => {
    await wakeful(page);
    await newProject(page);
    await lay(page, [{ id: 'a', from: 0, to: 12 }]);
    await openExport(page);
    await exportButton(page).click();
    await expect.poll(() => holding(page)).toBe(1);
    await dialog(page).getByRole('button', { name: 'Cancel export' }).click();
    await page.evaluate(() => (window as any).letGo());
    await expect(page.locator('.exp__presets')).toBeVisible({ timeout: 60_000 });
    expect(await holding(page)).toBe(0);
  });

  test('a browser that refuses is made up for with a word', async ({ page }) => {
    const errors = trackErrors(page);
    await wakeful(page, true);
    await newProject(page);
    await lay(page, [{ id: 'a', from: 0, to: 12 }]);
    await openExport(page);
    await exportButton(page).click();
    await expect(page.locator('.exp__run')).toContainText('the export stands still while it sleeps');
    await page.evaluate(() => (window as any).letGo());
    await expect(page.getByText('Export complete')).toBeVisible({ timeout: 100_000 });
    expect(errors).toEqual([]);
  });
});
