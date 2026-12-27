import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  MAIN,
  addGenerator,
  addTrack,
  applyEdits,
  deleteSequence,
  everyClip,
  everySequence,
  isRefused,
  makeClip,
  makeCompound,
  parseProjectFile,
  playheadLimit,
  sequenceEnd,
  tracksOf,
  viewOf,
  type Edit,
  type ID,
  type Project,
} from '../packages/core/src/index';
import { chooserOnKey, importFixtures, markRange, newProject, noReloads, trackErrors } from './helpers';

/**
 * Going into compound clips and back out, and everything that means the whole project while one
 * is open. The compound clip is made with the core operation and committed; going in and out is
 * asked of the editor's own two functions, the way its commands ask.
 */

/** Start noting what every toast says as it appears: a toast is gone again after a few seconds. */
const watchToasts = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const seen: string[] = ((window as any).__toasts = []);
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of Array.from(r.addedNodes))
          if (n instanceof HTMLElement && n.classList.contains('toast')) seen.push(n.textContent ?? '');
    }).observe(document.body, { childList: true, subtree: true });
  });

/** The toasts so far that said `text`, whether they are still showing or not. */
const said = (page: Page, text: string): Promise<string[]> =>
  page.evaluate((text) => ((window as any).__toasts as string[]).filter((t) => t.includes(text)), text);

/** A project in this browser only: what is tested there needs no server. */
async function localProject(page: Page): Promise<void> {
  await page.route('**/api/health', (route) => route.abort());
  await newProject(page);
  await watchToasts(page);
}

/** What went wrong in the page, but for the question to the server that `localProject` cuts off. */
const problems = (errors: string[]): string[] => errors.filter((e) => !e.includes('net::ERR_FAILED'));

/** Whether a colour of the viewer is the blue of the solid, give or take what the output rounds. */
const isBlue = ([r, g, b]: number[]): boolean => r < 8 && g < 8 && b > 247;
const isBlack = ([r, g, b]: number[]): boolean => r < 8 && g < 8 && b < 8;

/** The whole project as the page's store has it, seen from the timeline that is open. */
const projectOf = (page: Page): Promise<Project> =>
  page.evaluate(() => (window as any).tandem.session.store.get());

const commit = (page: Page, edits: Edit[]): Promise<void> =>
  page.evaluate((edits) => (window as any).tandem.session.store.commit(edits), edits);

/** Open the compound clip `seq`, through the clip `via` when there is one. */
const goIn = (page: Page, seq: ID, via: ID | null = null): Promise<boolean> =>
  page.evaluate(
    async ({ seq, via }) => {
      const module = '/src/state/sequences.ts';
      const doors = await import(/* @vite-ignore */ module);
      return doors.enterSequence((window as any).tandem.session, seq, via);
    },
    { seq, via },
  );

/** Come back out, `levels` steps. */
const goOut = (page: Page, levels = 1): Promise<boolean> =>
  page.evaluate(async (levels) => {
    const module = '/src/state/sequences.ts';
    const doors = await import(/* @vite-ignore */ module);
    return doors.leaveSequence((window as any).tandem.session, levels);
  }, levels);

/** Where this person is: the open timeline, the playhead, the range, and what the player shows. */
const where = (page: Page) =>
  page.evaluate(() => {
    const { session, ui } = (window as any).tandem;
    return {
      looking: session.store.looking() as string,
      playing: session.player.getProject().seq as string,
      frame: session.player.getFrame() as number,
      range: session.player.getState().range as { in: number; out: number } | null,
      path: (ui.getState().seqPath as { seq: string }[]).map((l) => l.seq),
      selection: ui.getState().selection as string[],
    };
  });

/** The ids of the clips the timeline draws, sorted. */
const drawn = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('.clip[data-clip]'))
      .map((el) => el.dataset.clip!)
      .sort(),
  );

/** The colour in the middle of the viewer's picture, once the frame asked for has been drawn. */
const middle = (page: Page): Promise<number[]> =>
  page.evaluate(async () => {
    const { session } = (window as any).tandem;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const { width, height } = session.player.compositor as { width: number; height: number };
    const d: Uint8Array = session.player.compositor.readPixels();
    const at = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    return [d[at], d[at + 1], d[at + 2]];
  });

interface Stage {
  /** The sequence of the compound clip “Scene”. */
  seq: ID;
  /** Its clip on the main timeline. */
  pic: ID;
  /** What is inside it: a clip of red.webm, a blue solid and the title “Inside”. */
  inside: ID[];
  /** The ids of the three files, by name. */
  files: Record<string, ID>;
}

/**
 * Three files in the pool and this on the timeline, at 30 frames a second:
 *
 * - V1: `a`, the film testsrc.mp4, over 0–60; “Scene” over 60–180; the title “Outside” over 200–260
 * - inside “Scene”: `b`, the film red.webm, over 60–120 with the title “Inside” above it, and a
 *   blue solid over 120–180
 *
 * tone.ogg is used nowhere, and red.webm only inside “Scene”.
 */
async function stage(page: Page): Promise<Stage> {
  await importFixtures(page, ['testsrc.mp4', 'red.webm', 'tone.ogg']);
  let p = await projectOf(page);
  const files = Object.fromEntries(Object.values(p.assets).map((a) => [a.name, a.id]));
  const edits: Edit[] = [];
  const add = (more: Edit[]): void => {
    edits.push(...more);
    p = applyEdits(p, more);
  };
  while (tracksOf(p).video.length < 2) add(addTrack(p, 'video').edits);
  const [v1, v2] = tracksOf(p).video;
  add([
    {
      op: 'addClip',
      clip: makeClip('video', v1.id, { id: 'a', assetId: files['testsrc.mp4'], start: 0, duration: 60 }),
    },
    {
      op: 'addClip',
      clip: makeClip('video', v1.id, { id: 'b', assetId: files['red.webm'], start: 60, duration: 60 }),
    },
  ]);
  const solid = addGenerator(p, 'solid', {
    frame: 120,
    duration: 60,
    trackId: v1.id,
    shape: { fill: '#0000ff' },
  });
  add(solid.edits);
  const title = addGenerator(p, 'text', {
    frame: 60,
    duration: 60,
    trackId: v2.id,
    text: { content: 'Inside' },
  });
  add(title.edits);
  add(
    addGenerator(p, 'text', { frame: 200, duration: 60, trackId: v1.id, text: { content: 'Outside' } }).edits,
  );
  await commit(page, edits);

  // The compound clip is a step of its own, as it is when a person makes one.
  const inside = ['b', ...solid.created, ...title.created];
  const made = makeCompound(await projectOf(page), inside, { now: Date.now(), name: 'Scene' });
  if (isRefused(made)) throw new Error(made.refused);
  await commit(page, made.edits);
  await page.evaluate(() => (window as any).tandem.ui.getState().set({ selection: [] }));
  return { seq: made.seq, pic: made.created[0], inside: inside.sort(), files };
}

const toast = (page: Page, text: string): Locator => page.locator('.toast', { hasText: text });

test.describe('compound clips: going in and out', () => {
  test.beforeEach(({ page }) => noReloads(page));

  test('opens the inside of a compound clip in the timeline and the viewer, and comes back to the same frame', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic, inside } = await stage(page);
    const main = await projectOf(page);
    expect(main.seq).toBe(MAIN);
    expect(Object.keys(main.sequences).sort()).toEqual([MAIN, seq].sort());
    expect(await drawn(page)).toEqual(Object.keys(main.clips).sort());
    expect(await drawn(page)).toHaveLength(3);

    // The clip is moved away from where it was made, so that a frame inside is another number
    // than the frame of the main timeline that shows it: 300 here is 60 there.
    await commit(page, [{ op: 'updateClip', id: pic, patch: { start: 300 } }]);
    await page.evaluate(() => {
      const { session, cmd, ui } = (window as any).tandem;
      cmd.seek(330);
      session.player.setRange({ in: 10, out: 250 });
      ui.getState().set({ selection: ['a'] });
    });
    const zoom = await page.evaluate(() => (window as any).tandem.ui.getState().ppf);
    const lanesOutside = await page.locator('.lane').count();

    // In, through the clip under the playhead.
    expect(await goIn(page, seq, pic)).toBe(true);
    expect(await where(page)).toEqual({
      looking: seq,
      playing: seq,
      frame: 90,
      range: null,
      path: [seq],
      selection: [],
    });
    // The timeline draws the clips inside, on the tracks of the compound clip.
    await expect.poll(() => drawn(page)).toEqual(inside);
    const within = await projectOf(page);
    expect(within.seq).toBe(seq);
    await expect(page.locator('.lane')).toHaveCount(Object.keys(within.tracks).length);
    expect(Object.keys(within.tracks).length).not.toBe(lanesOutside);
    // Seeking and the end of the timeline are those of the inside.
    await page.evaluate(() => (window as any).tandem.cmd.goEnd());
    expect((await where(page)).frame).toBe(180);
    await page.evaluate(() => (window as any).tandem.cmd.seek(100_000));
    expect((await where(page)).frame).toBe(playheadLimit(within));
    expect(sequenceEnd(within)).toBe(180);

    // The viewer shows the inside alone: the blue solid at 150, which the main timeline has
    // nothing at.
    await page.evaluate(() => (window as any).tandem.cmd.seek(150));
    await expect.poll(async () => isBlue(await middle(page))).toBe(true);

    // A change on the main timeline is none to what is open: the player is handed nothing new.
    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const w = window as any;
      w.__handed = 0;
      const hand = session.player.setProject.bind(session.player);
      session.player.setProject = (p: unknown) => {
        w.__handed++;
        hand(p);
      };
      session.store.commit([{ op: 'updateClip', id: 'a', patch: { name: 'renamed outside' } }]);
    });
    expect(await page.evaluate(() => (window as any).__handed)).toBe(0);
    await commit(page, [{ op: 'updateClip', id: 'b', patch: { name: 'renamed inside' } }]);
    expect(await page.evaluate(() => (window as any).__handed)).toBe(1);
    expect((await where(page)).playing).toBe(seq);

    // Inside, a range is marked and the view zoomed; the playhead goes to frame 100.
    await page.evaluate(() => {
      const { session, cmd, ui } = (window as any).tandem;
      cmd.seek(100);
      session.player.setRange({ in: 95, out: 110 });
      ui.getState().set({ ppf: ui.getState().ppf * 2, selection: ['b'] });
    });

    // Out: frame 100 inside is 40 frames into the clip at 300, and the main timeline is as it was left.
    expect(await goOut(page)).toBe(true);
    expect(await where(page)).toEqual({
      looking: MAIN,
      playing: MAIN,
      frame: 340,
      range: { in: 10, out: 250 },
      path: [],
      selection: [pic],
    });
    expect(await page.evaluate(() => (window as any).tandem.ui.getState().ppf)).toBe(zoom);
    await expect.poll(() => drawn(page)).toEqual(Object.keys(main.clips).sort());
    await expect(page.locator('.lane')).toHaveCount(lanesOutside);
    // The same picture from outside, where the compound clip shows it; nothing where it was made.
    await page.evaluate(() => (window as any).tandem.cmd.seek(390));
    await expect.poll(async () => isBlue(await middle(page))).toBe(true);
    await page.evaluate(() => (window as any).tandem.cmd.seek(150));
    await expect.poll(async () => isBlack(await middle(page))).toBe(true);

    // Opened without a clip (as from the library), it begins where its contents do, and the way
    // back leads to where the playhead stood.
    await page.evaluate(() => (window as any).tandem.cmd.seek(20));
    expect(await goIn(page, seq)).toBe(true);
    expect((await where(page)).frame).toBe(60);
    expect(await goIn(page, seq)).toBe(false);
    expect(await goOut(page, 5)).toBe(true);
    expect(await where(page)).toMatchObject({ looking: MAIN, frame: 20, path: [], selection: [] });
    expect(await goOut(page)).toBe(false);

    // A compound clip inside the compound clip: in twice, out in one go.
    await page.evaluate(() => (window as any).tandem.cmd.seek(330));
    await goIn(page, seq, pic);
    const detail = makeCompound(await projectOf(page), ['b'], { now: Date.now(), name: 'Detail' });
    if (isRefused(detail)) throw new Error(detail.refused);
    // `b` is selected with the solid when it goes into a compound clip of its own: a selection is
    // of clips on the open timeline, so `b` leaves it and the solid stays.
    const solid = inside.find((id) => (within.clips[id] as { type: string }).type === 'solid')!;
    await page.evaluate((ids) => (window as any).tandem.ui.getState().set({ selection: ids }), ['b', solid]);
    await commit(page, detail.edits);
    expect((await where(page)).selection).toEqual([solid]);
    expect(await goIn(page, detail.seq, detail.created[0])).toBe(true);
    expect(await where(page)).toMatchObject({ looking: detail.seq, playing: detail.seq, frame: 90 });
    expect((await where(page)).path).toEqual([seq, detail.seq]);
    await expect.poll(() => drawn(page)).toEqual(['b']);
    await page.evaluate(() => (window as any).tandem.cmd.seek(75));
    expect(await goOut(page, 2)).toBe(true);
    expect(await where(page)).toMatchObject({ looking: MAIN, playing: MAIN, frame: 315, path: [] });
    expect((await where(page)).selection).toEqual([pic]);

    // Another project opens on its main timeline.
    await goIn(page, seq, pic);
    await page.goto('/');
    await page.locator('.starter').first().click();
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    expect(await where(page)).toMatchObject({ looking: MAIN, path: [] });
    expect(problems(errors)).toEqual([]);
  });

  test('keeps what means the whole project on every timeline of it while a compound clip is open', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic, files } = await stage(page);
    const projectId: string = await page.evaluate(() => (window as any).tandem.session.id);
    const listed = () =>
      page.evaluate(
        (id) =>
          (
            JSON.parse(localStorage.getItem('tandem.projects.v1') ?? '[]') as {
              id: string;
              duration: number;
            }[]
          ).find((e) => e.id === id)?.duration,
        projectId,
      );
    // A range on the main timeline, for the export further down.
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      session.store.commit([{ op: 'settings', patch: { width: 320, height: 180 } }]);
      cmd.seek(90);
    });
    await markRange(page, { in: 0, out: 30 });
    await goIn(page, seq, pic);
    expect((await where(page)).looking).toBe(seq);

    // The pool: red.webm is used, though only inside; tone.ogg is the one file nothing uses.
    const card = (name: string): Locator => page.locator(`.pool .asset[aria-label="${name}"]`);
    await expect(page.locator('.pool .asset')).toHaveCount(3);
    await expect(card('red.webm').locator('.asset__used')).toHaveCount(1);
    await expect(card('testsrc.mp4').locator('.asset__used')).toHaveCount(1);
    await expect(card('tone.ogg').locator('.asset__used')).toHaveCount(0);
    await page.locator('.pool').getByRole('button', { name: 'Remove unused media…' }).click();
    const sure = page.getByRole('dialog', { name: 'Remove tone.ogg from the project?' });
    await expect(sure).toContainText('Nothing on the timeline uses it: 1 file');
    await sure.getByRole('button', { name: 'Remove file' }).click();
    await expect(page.locator('.pool .asset')).toHaveCount(2);
    await expect(card('red.webm')).toHaveCount(1);
    let p = await projectOf(page);
    expect(Object.keys(p.assets).sort()).toEqual([files['red.webm'], files['testsrc.mp4']].sort());
    expect(p.clips.b.assetId).toBe(files['red.webm']);
    // Asked again, there is nothing to remove: the file inside the compound clip is in use.
    await page.locator('.pool').getByRole('button', { name: 'Remove unused media…' }).click();
    await expect(toast(page, 'Every file in the media pool is used on the timeline.')).toBeVisible();
    expect(Object.keys((await projectOf(page)).assets)).toHaveLength(2);

    // Markers and comments are the main timeline's.
    await page.keyboard.press('m');
    await expect(
      toast(page, 'Markers and comments live on the main timeline. Go back to add one.'),
    ).toBeVisible();
    expect(viewOf(await projectOf(page), MAIN).markers).toEqual({});
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ commentsOpen: true }));
    const box = page.locator('.composer textarea');
    await box.fill('A note written inside');
    await box.press('Enter');
    await expect.poll(() => said(page, 'Markers and comments live on the main timeline.')).toHaveLength(2);
    expect(await page.evaluate(() => (window as any).tandem.session.review.get().length)).toBe(0);
    // What was written is still in the box.
    await expect(box).toHaveValue('A note written inside');
    await box.fill('');
    // A comment that is there is gone to on the main timeline, and the way back in is the same as ever.
    await page.evaluate(() => {
      const { session } = (window as any).tandem;
      const u = session.getMeta().user;
      session.review.add({
        frame: 215,
        text: 'On the title',
        authorId: u.id,
        authorName: u.name,
        authorColor: u.color,
        x: null,
        y: null,
      });
    });
    await page.locator('.comment__tc').click();
    expect(await where(page)).toMatchObject({ looking: MAIN, playing: MAIN, frame: 215, path: [] });
    await page.evaluate(() => {
      const { session, cmd, ui } = (window as any).tandem;
      session.review.remove(session.review.get()[0].id);
      ui.getState().set({ commentsOpen: false });
      cmd.seek(90);
    });
    await goIn(page, seq, pic);
    expect((await where(page)).looking).toBe(seq);

    // The EDL and the subtitles are those of the main timeline, and say what they leave out.
    const saved = async (run: () => Promise<unknown>): Promise<string> => {
      const [download] = await Promise.all([page.waitForEvent('download'), run()]);
      return readFileSync(await download.path(), 'utf8');
    };
    const edl = await saved(() => page.evaluate(() => (window as any).tandem.cmd.exportEdl()));
    expect(edl).toContain('testsrc.mp4');
    expect(edl).not.toContain('red.webm');
    expect(await said(page, '1 compound clip is left out of the EDL.')).toHaveLength(1);
    const srt = await saved(() => page.evaluate(() => (window as any).tandem.cmd.exportSubtitles()));
    expect(srt).toContain('Outside');
    expect(srt).not.toContain('Inside');
    expect(await said(page, '1 title inside a compound clip is left out of the subtitles.')).toHaveLength(1);

    // The project list tells the length of the main timeline, whatever is open and edited.
    await commit(page, [{ op: 'updateClip', id: 'b', patch: { name: 'touched' } }]);
    await expect.poll(listed, { timeout: 10_000 }).toBeCloseTo(260 / 30, 3);

    // The project file holds every timeline, from the main one.
    const file = await page.evaluate(() => (window as any).tandem.session.store.root());
    const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
    const path = await download.path();
    const read = parseProjectFile(readFileSync(path, 'utf8'))!;
    expect(read.seq).toBe(MAIN);
    expect(Object.keys(read.clips).sort()).toEqual(Object.keys(file.clips).sort());
    expect(Object.keys(read.sequences[seq].clips).sort()).toEqual(
      Object.keys(file.sequences[seq].clips).sort(),
    );
    expect(read.sequences[seq].name).toBe('Scene');

    // The export is the main timeline's, with the range marked on it, not the one marked inside.
    await page.evaluate(() => (window as any).tandem.session.player.setRange({ in: 100, out: 112 }));
    const finished: Promise<number> = new Promise((resolve) => {
      page.on('console', (m) => {
        if (m.text().startsWith('[export] finished'))
          void m
            .args()[1]
            .jsonValue()
            .then((v) => resolve((v as { frames: number }).frames));
      });
    });
    await page.keyboard.press('Control+e');
    await expect(page.locator('.exp')).toBeVisible();
    await expect(page.locator('.exp')).toContainText('Exports the main timeline.');
    const exported = page.waitForEvent('download');
    await page.locator('.dialog__foot .btn--primary').click();
    await exported;
    await expect(page.getByText('Export complete')).toBeVisible({ timeout: 100_000 });
    expect(await finished).toBe(30);
    await page.keyboard.press('Escape');
    await expect(page.locator('.exp')).toHaveCount(0);
    // Still inside, with the range that was marked there.
    expect(await where(page)).toMatchObject({ looking: seq, range: { in: 100, out: 112 } });

    // The project is changed on both timelines, and then replaced by the file: all of it comes
    // back, and the person is on the main timeline of what took its place.
    const solid = Object.values((await projectOf(page)).clips).find((c) => c.type === 'solid')!;
    await commit(page, [
      { op: 'removeClip', id: 'a' },
      { op: 'removeClip', id: solid.id },
    ]);
    p = await projectOf(page);
    const all = Object.values(everySequence(p));
    const clipCount = everyClip(p).length;
    const trackCount = all.reduce((n, s) => n + Object.keys(s.tracks).length, 0);
    expect(clipCount).toBe(Object.keys(viewOf(p, MAIN).clips).length + 2);
    await page.keyboard.press('Control+k');
    await expect(page.locator('.palette input')).toBeFocused();
    await page.locator('.palette input').fill('replace this project');
    await expect(page.locator('.palette__item')).toHaveCount(1);
    const chooser = await chooserOnKey(page, 'Enter');
    await chooser.setFiles(path);
    const replace = page.getByRole('dialog').filter({ hasText: 'Everything in the open project is removed' });
    // What goes is counted over every timeline, not the open one alone.
    await expect(replace).toContainText(`${clipCount} clips, ${trackCount} tracks and 2 media files`);
    await replace.getByRole('button', { name: 'Replace project' }).click();
    await expect(toast(page, 'Replaced with')).toBeVisible();
    expect(await where(page)).toMatchObject({ looking: MAIN, playing: MAIN, path: [] });
    p = await projectOf(page);
    expect(Object.keys(p.clips).sort()).toEqual(Object.keys(file.clips).sort());
    expect(Object.keys(viewOf(p, seq).clips).sort()).toEqual(Object.keys(file.sequences[seq].clips).sort());
    // Nobody was told that a compound clip was removed: the person had left it for the new project.
    expect(await said(page, 'was removed. You are back on the main timeline.')).toEqual([]);
    expect(problems(errors)).toEqual([]);
  });

  test('does not edit a project that a newer version of Tandem has changed, and says so for as long as that holds', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic } = await stage(page);
    const notice = page.locator('.work__notice');
    await expect(notice).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).tandem.session.canEdit)).toBe(true);

    // The document says it is of a layout that only a later version writes.
    await page.evaluate(() => (window as any).tandem.session.store.doc.getMap('meta').set('schema', 9999));
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText(
      /This project was changed by a newer version of Tandem\. Reload to edit it\./,
    );
    await expect(notice.getByRole('button', { name: 'Reload' })).toBeVisible();
    expect(
      await page.evaluate(() => {
        const { session } = (window as any).tandem;
        return [session.store.newer, session.getMeta().newer, session.canEdit];
      }),
    ).toEqual([true, true, false]);

    // Every way of editing is refused at the one place, with the same sentence.
    const before = await projectOf(page);
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ selection: ['a'] }));
    await page.keyboard.press('Delete');
    await page.keyboard.press('m');
    await page.evaluate(() => {
      const { cmd } = (window as any).tandem;
      cmd.seek(30);
      cmd.split();
      cmd.addSolid('#ff0000');
    });
    expect(await projectOf(page)).toEqual(before);
    expect(
      (await said(page, 'This project was changed by a newer version of Tandem. Reload to edit it.')).length,
    ).toBeGreaterThanOrEqual(4);
    expect(await said(page, 'access to this project')).toEqual([]);

    // Looking is still allowed: the compound clip opens and closes.
    expect(await goIn(page, seq, pic)).toBe(true);
    expect((await where(page)).looking).toBe(seq);
    expect(await goOut(page)).toBe(true);
    await expect(notice).toBeVisible();
    expect(problems(errors)).toEqual([]);
  });
});

test.describe('compound clips: with someone else in the project', () => {
  test('tells the others which compound clip is open, and puts a person back on the main timeline when it is removed', async ({
    page,
    browser,
  }) => {
    const errors = trackErrors(page);
    await noReloads(page);
    await newProject(page);
    const meta = await page.evaluate(() => (window as any).tandem.session.getMeta());
    test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
    await watchToasts(page);

    // A version from before the compound clip is made, for later.
    const saveVersion = (name: string) =>
      page.evaluate(async (name) => {
        const s = (window as any).tandem.session;
        const res = await fetch(`/api/projects/${s.id}/versions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}` },
          body: JSON.stringify({ name, author: 'Test' }),
        });
        if (!res.ok) throw new Error(`version not saved (${res.status})`);
      }, name);
    await commit(page, [{ op: 'settings', patch: { name: 'Doors' } }]);
    await page.waitForTimeout(600);
    await saveVersion('Empty');
    const { seq, pic, inside } = await stage(page);
    await page.waitForTimeout(600);
    await saveVersion('With scene');

    const link: string = await page.evaluate(() => (window as any).tandem.session.inviteLink('editor'));
    const ctxB = await browser.newContext();
    await noReloads(ctxB);
    const b = await ctxB.newPage();
    const errorsB = trackErrors(b);
    await b.goto(link);
    await b.waitForFunction((seq) => {
      const s = (window as any).tandem?.session;
      return !!s?.player && Object.hasOwn(s.store.get().sequences, seq);
    }, seq);
    await watchToasts(b);
    /** Which compound clip each of the others has open, as this page reads their presence. */
    const others = (p: Page): Promise<(string | null)[]> =>
      p.evaluate(() =>
        ((window as any).tandem.session.peers.get() as { seq?: string }[]).map((peer) => peer.seq ?? null),
      );
    await expect.poll(() => others(page)).toEqual([null]);
    await expect.poll(() => others(b)).toEqual([null]);

    // The guest goes in: the owner reads where they are, and the guest's own view is the inside.
    await b.evaluate(() => (window as any).tandem.cmd.seek(90));
    expect(await goIn(b, seq, pic)).toBe(true);
    await expect.poll(() => others(page)).toEqual([seq]);
    await expect.poll(() => others(b)).toEqual([null]);
    await expect.poll(() => drawn(b)).toEqual(inside);
    expect(await where(b)).toMatchObject({ looking: seq, playing: seq, frame: 90, path: [seq] });
    // What is said of the guest never names the main timeline: on it, they say nothing.
    expect(await b.evaluate(() => (window as any).tandem.session.awareness.getLocalState().seq)).toBe(seq);
    expect(await page.evaluate(() => 'seq' in (window as any).tandem.session.awareness.getLocalState())).toBe(
      false,
    );

    // The owner edits the main timeline: the guest stays where they are, and sees the edit there.
    await commit(page, [{ op: 'updateClip', id: 'a', patch: { start: 10, duration: 50 } }]);
    await expect.poll(async () => viewOf(await projectOf(b), MAIN).clips.a.start).toBe(10);
    expect((await where(b)).looking).toBe(seq);
    // The guest edits inside: the owner has it inside the compound clip, on the main timeline still.
    await commit(b, [{ op: 'updateClip', id: 'b', patch: { name: 'from the guest' } }]);
    await expect.poll(async () => viewOf(await projectOf(page), seq).clips.b.name).toBe('from the guest');
    expect((await where(page)).looking).toBe(MAIN);

    // The guest restores the version that has the compound clip, from inside it: all of the
    // version comes back, on both timelines, and the guest is still inside.
    await b.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: 'versions' }));
    await b.locator('.version', { hasText: 'With scene' }).getByRole('button', { name: 'Restore' }).click();
    await b.getByRole('button', { name: 'Restore version' }).click();
    await expect(toast(b, 'Restored “With scene”')).toBeVisible();
    for (const p of [page, b]) {
      await expect.poll(async () => viewOf(await projectOf(p), MAIN).clips.a.start).toBe(0);
      await expect.poll(async () => viewOf(await projectOf(p), seq).clips.b.name).toBe('');
    }
    expect(await where(b)).toMatchObject({ looking: seq, path: [seq] });
    expect(await said(b, 'removed')).toEqual([]);

    // The owner deletes the compound clip from the project: the guest is back on the main
    // timeline, where the playhead stood before going in, and is told which one went, and by whom.
    await commit(page, deleteSequence(await projectOf(page), seq));
    await expect(toast(b, 'removed “Scene”. You are back on the main timeline.')).toBeVisible();
    expect(await where(b)).toMatchObject({
      looking: MAIN,
      playing: MAIN,
      frame: 90,
      path: [],
      selection: [],
    });
    await expect.poll(() => others(page)).toEqual([null]);
    await expect.poll(async () => (await drawn(b)).includes(pic)).toBe(false);
    expect(await said(b, 'removed “Scene”. You are back on the main timeline.')).toHaveLength(1);

    // Taken back by the owner, it is there again; nobody is moved into it.
    await page.evaluate(() => (window as any).tandem.cmd.undo());
    await expect.poll(async () => Object.hasOwn((await projectOf(b)).sequences, seq)).toBe(true);
    expect(await where(b)).toMatchObject({ looking: MAIN, path: [] });

    // The guest goes in again, and the owner restores the version from before there was a
    // compound clip: the guest is put back on the main timeline of the restored project.
    await b.evaluate(() => (window as any).tandem.cmd.seek(100));
    expect(await goIn(b, seq, pic)).toBe(true);
    await expect.poll(() => others(page)).toEqual([seq]);
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ dialog: 'versions' }));
    await page.locator('.version', { hasText: 'Empty' }).getByRole('button', { name: 'Restore' }).click();
    await page.getByRole('button', { name: 'Restore version' }).click();
    await expect.poll(async () => Object.keys((await projectOf(b)).sequences)).toEqual([MAIN]);
    await expect.poll(() => said(b, 'removed “Scene”. You are back on the main timeline.')).toHaveLength(2);
    expect(await where(b)).toMatchObject({ looking: MAIN, playing: MAIN, path: [] });
    expect(Object.keys((await projectOf(b)).clips)).toEqual([]);
    await expect.poll(() => others(page)).toEqual([null]);

    expect(errors).toEqual([]);
    expect(errorsB).toEqual([]);
    await ctxB.close();
  });
});
