import { expect, test, type Locator, type Page } from '@playwright/test';
import { statSync } from 'node:fs';
import {
  DEFAULT_SHAPE,
  DEFAULT_TEXT,
  MAIN,
  NEST_DEEP,
  NEST_LOOP,
  SOUND_AT_NORMAL_SPEED,
  everyClip,
  instanceState,
  instancesOf,
  makeClip,
  tracksOf,
  viewOf,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '../packages/core/src/index';
import { importFixtures, newProject, noReloads, trackErrors } from './helpers';

/**
 * Compound clips, through the commands and the keys a person has for them: making one, going in
 * and editing there, coming back, taking one apart, the library's actions, and what the older
 * commands do with one. What is on the timeline to begin with is committed as clips with known
 * names; everything after that is asked of the editor the way a key or a menu asks.
 */

/** Run `fn` in the page with the editor's handle and one value from here. */
const inPage = <A, T>(page: Page, fn: (t: any, arg: A) => T, arg?: A): Promise<Awaited<T>> =>
  page.evaluate(`(${fn.toString()})(window.tandem, ${JSON.stringify(arg ?? null)})`) as Promise<Awaited<T>>;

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

/** Every toast so far. */
const allSaid = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__toasts as string[]);

const toast = (page: Page, text: string | RegExp): Locator => page.locator('.toast', { hasText: text });

/** A project in this browser only: what is tested there needs no server. */
async function localProject(page: Page): Promise<void> {
  await page.route('**/api/health', (route) => route.abort());
  await newProject(page);
  await watchToasts(page);
}

/** What went wrong in the page, but for the question to the server that `localProject` cuts off. */
const problems = (errors: string[]): string[] => errors.filter((e) => !e.includes('net::ERR_FAILED'));

/** The whole project, seen from its main timeline, whichever timeline is open. */
const root = (page: Page): Promise<Project> => inPage(page, (t) => t.session.store.root());

/** The clips of one timeline as `kind@start+duration`, sorted; a compound clip is told as one. */
const laid = async (page: Page, seq: ID = MAIN): Promise<string[]> =>
  Object.values(viewOf(await root(page), seq).clips)
    .map((c) => `${c.seqId ? `compound ${c.type}` : c.type}@${c.start}+${c.duration}`)
    .sort();

const commit = (page: Page, edits: Edit[]): Promise<void> =>
  inPage(page, (t, edits) => t.session.store.commit(edits), edits);

const select = (page: Page, ids: ID[]): Promise<void> =>
  inPage(page, (t, ids) => t.ui.getState().select(ids), ids);

const seek = (page: Page, frame: number): Promise<void> => inPage(page, (t, f) => t.cmd.seek(f), frame);

/** Where this person is: the open timeline, the playhead, the path in, and what is selected. */
const where = (page: Page) =>
  inPage(page, (t) => ({
    looking: t.session.store.looking() as string,
    frame: t.session.player.getFrame() as number,
    path: (t.ui.getState().seqPath as { seq: string }[]).map((l) => l.seq),
    selection: [...(t.ui.getState().selection as string[])].sort(),
  }));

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

type Colour = 'red' | 'green' | 'blue' | 'black' | 'other';

/** The colour of a solid, give or take what the output rounds; a film of one colour is a little off it. */
const named = ([r, g, b]: number[]): Colour =>
  r > 200 && g < 60 && b < 60
    ? 'red'
    : r < 60 && g > 200 && b < 60
      ? 'green'
      : r < 60 && g < 60 && b > 200
        ? 'blue'
        : r < 8 && g < 8 && b < 8
          ? 'black'
          : 'other';

/** What the viewer shows in its middle with the playhead on `frame` of the open timeline. */
async function shows(page: Page, frame: number): Promise<Colour> {
  await seek(page, frame);
  return named(await middle(page));
}

/** Wait until the viewer shows `colour` at `frame`: a picture is drawn a moment after it is asked for. */
const expectShows = (page: Page, frame: number, colour: Colour): Promise<void> =>
  expect.poll(() => shows(page, frame), { message: `frame ${frame}` }).toBe(colour);

interface Piece {
  id: ID;
  type: 'video' | 'audio' | 'solid' | 'text';
  /** The track by its place: `v1` is the lowest picture track, `a1` the first sound track. */
  track: 'v1' | 'v2' | 'a1' | 'a2';
  start: number;
  duration: number;
  /** The file behind a video or a sound clip, by name. */
  file?: string;
  /** The colour of a solid. */
  fill?: string;
  /** What a title says. */
  content?: string;
  link?: ID;
}

/** Put clips on the main timeline of a new project, as one step. */
async function lay(page: Page, pieces: Piece[]): Promise<void> {
  const p = await root(page);
  const files = Object.fromEntries(Object.values(p.assets).map((a) => [a.name, a.id]));
  const { video, audio } = tracksOf(p);
  const trackOf = (name: Piece['track']): ID =>
    (name[0] === 'v' ? video : audio)[Number(name.slice(1)) - 1].id;
  const edits: Edit[] = pieces.map((piece) => {
    const init: Partial<Clip> = {
      id: piece.id,
      start: piece.start,
      duration: piece.duration,
      assetId: piece.file ? files[piece.file] : null,
      linkId: piece.link ?? null,
    };
    if (piece.type === 'solid')
      Object.assign(init, {
        name: 'Solid',
        fit: 'stretch',
        shape: { ...DEFAULT_SHAPE, kind: 'rect', w: 1, h: 1, fill: piece.fill ?? '#ff0000' },
      });
    if (piece.type === 'text')
      Object.assign(init, {
        name: 'Text',
        fit: 'none',
        text: { ...DEFAULT_TEXT, content: piece.content ?? 'Title' },
      });
    return { op: 'addClip', clip: makeClip(piece.type, trackOf(piece.track), init) };
  });
  await commit(page, edits);
}

/** The compound clips of the project: each sequence but the main one, by name. */
const compounds = async (page: Page): Promise<Record<string, ID>> =>
  Object.fromEntries(
    Object.values((await root(page)).sequences)
      .filter((s) => s.id !== MAIN)
      .map((s) => [s.name, s.id]),
  );

/** The clips on the open timeline that show the compound clip `seq`: its picture first. */
const halves = async (page: Page, seq: ID): Promise<Clip[]> => {
  const open = await inPage(page, (t) => t.session.store.get() as Project);
  return Object.values(open.clips)
    .filter((c) => c.seqId === seq)
    .sort((a, b) => a.start - b.start || (a.type === 'audio' ? 1 : 0) - (b.type === 'audio' ? 1 : 0));
};

/** Run a command by its name in the palette, the way a person without the key does. */
async function palette(page: Page, title: string): Promise<void> {
  await page.keyboard.press('Control+k');
  const field = page.locator('.palette input');
  await expect(field).toBeFocused();
  await field.fill(title);
  await expect(page.locator('.palette__item').first()).toContainText(title);
  await page.keyboard.press('Enter');
  await expect(field).toHaveCount(0);
}

test.describe('compound clips: the commands', () => {
  test.beforeEach(({ page }) => noReloads(page));

  test('makes one of a film with its sound, edits inside it, and every clip of it shows the change', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    await lay(page, [
      { id: 'film', type: 'video', track: 'v1', start: 0, duration: 60, file: 'testsrc.mp4', link: 'lk' },
      { id: 'sound', type: 'audio', track: 'a1', start: 0, duration: 60, file: 'testsrc.mp4', link: 'lk' },
      { id: 'red', type: 'solid', track: 'v1', start: 60, duration: 60, fill: '#ff0000' },
      { id: 'far', type: 'solid', track: 'v1', start: 400, duration: 30, fill: '#0000ff' },
    ]);
    await expectShows(page, 90, 'red');
    await seek(page, 30);
    // The background is black until the film's first frame has been decoded.
    await expect.poll(async () => Math.max(...(await middle(page)))).toBeGreaterThan(0);
    const film = await middle(page);

    // Made with the key from the film and the solid: the film's sound goes in with it.
    await select(page, ['film', 'red']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 1': seq } = await compounds(page);
    expect(seq).toBeTruthy();
    expect(await laid(page)).toEqual(['compound audio@0+120', 'compound video@0+120', 'solid@400+30']);
    expect(await laid(page, seq)).toEqual(['audio@0+60', 'solid@60+60', 'video@0+60']);
    const [pic, snd] = await halves(page, seq);
    expect([pic.type, snd.type]).toEqual(['video', 'audio']);
    expect((await where(page)).selection).toEqual([pic.id, snd.id].sort());
    // The picture is what it was.
    await expectShows(page, 90, 'red');
    await seek(page, 30);
    await expect.poll(() => middle(page)).toEqual(film);

    // A second clip of it, from the library's command: at the playhead, which then stands after it.
    await seek(page, 200);
    await inPage(page, (t, seq) => t.cmd.addCompound(seq), seq);
    expect(await laid(page)).toEqual([
      'compound audio@0+120',
      'compound audio@200+120',
      'compound video@0+120',
      'compound video@200+120',
      'solid@400+30',
    ]);
    const [, , pic2, snd2] = await halves(page, seq);
    expect(await where(page)).toMatchObject({ frame: 320, selection: [pic2.id, snd2.id].sort() });
    await expectShows(page, 290, 'red');

    // Enter opens the one that is selected, on the frame it was showing.
    await seek(page, 90);
    await select(page, [pic.id, snd.id]);
    await page.keyboard.press('Enter');
    expect(await where(page)).toMatchObject({ looking: seq, frame: 90, path: [seq], selection: [] });
    await expect(page.locator('.clip[data-clip="red"]')).toBeVisible();
    await expect(page.locator(`.clip[data-clip="${pic.id}"]`)).toHaveCount(0);

    // Inside: a clip is added, trimmed and moved,
    await seek(page, 60);
    await inPage(page, (t) => t.cmd.addSolid('#00ff00'));
    const [green] = (await where(page)).selection;
    await seek(page, 100);
    await page.keyboard.press('w');
    await inPage(page, (t) => t.cmd.nudge(10));
    expect(await laid(page, seq)).toEqual(['audio@0+60', 'solid@60+60', 'solid@70+40', 'video@0+60']);
    // another is added and deleted again,
    await seek(page, 0);
    await inPage(page, (t) => t.cmd.addSolid('#ffffff'));
    expect(await laid(page, seq)).toHaveLength(5);
    await page.keyboard.press('Delete');
    expect(await laid(page, seq)).toHaveLength(4);
    // and the film is taken out with what follows closing up.
    await select(page, ['film', 'sound']);
    await page.keyboard.press('Shift+Delete');
    expect(await laid(page, seq)).toEqual(['solid@0+60', 'solid@10+40']);
    const within = viewOf(await root(page), seq);
    expect(within.clips.red.start).toBe(0);
    expect(within.clips[green].start).toBe(10);
    await expectShows(page, 30, 'green');
    await expectShows(page, 5, 'red');

    // Back with the key: on the frame that shows the same, with the clip selected that was opened,
    // and its sound with it.
    await seek(page, 30);
    await page.keyboard.press('u');
    expect(await where(page)).toMatchObject({
      looking: MAIN,
      frame: 30,
      path: [],
      selection: [pic.id, snd.id].sort(),
    });
    // Both clips show what was done inside; past the end of what is inside there is nothing.
    await expectShows(page, 30, 'green');
    await expectShows(page, 5, 'red');
    await expectShows(page, 230, 'green');
    await expectShows(page, 205, 'red');
    await expectShows(page, 100, 'black');
    await expectShows(page, 410, 'blue');
    // The clips themselves were not changed by it.
    expect(await laid(page)).toHaveLength(5);

    // In through the second clip, which begins at 200: its frame 245 is frame 45 inside.
    await seek(page, 245);
    await inPage(page, (t, id) => t.cmd.openCompound(id), pic2.id);
    expect(await where(page)).toMatchObject({ looking: seq, frame: 45 });
    await seek(page, 20);
    await page.keyboard.press('u');
    expect(await where(page)).toMatchObject({
      looking: MAIN,
      frame: 220,
      selection: [pic2.id, snd2.id].sort(),
    });

    // The second clip loses its first ten frames to the key that trims to the playhead (what
    // follows closes up, so it still begins at 200) and is moved: it now begins at 240, on frame
    // 10 of the inside.
    await select(page, [pic2.id, snd2.id]);
    await seek(page, 210);
    await page.keyboard.press('q');
    await inPage(page, (t) => t.cmd.nudge(40));
    const trimmed = (await root(page)).clips[pic2.id];
    expect([trimmed.start, trimmed.duration, Math.round(trimmed.sourceIn * 30)]).toEqual([240, 110, 10]);
    await expectShows(page, 241, 'green');
    await seek(page, 245);
    await select(page, [pic2.id]);
    await page.keyboard.press('Enter');
    expect(await where(page)).toMatchObject({ looking: seq, frame: 15 });
    await seek(page, 40);
    await page.keyboard.press('u');
    expect(await where(page)).toMatchObject({ looking: MAIN, frame: 270 });
    // A frame of the inside that this clip does not show leads back to where the playhead was.
    await seek(page, 245);
    await page.keyboard.press('Enter');
    await seek(page, 5);
    await page.keyboard.press('u');
    expect(await where(page)).toMatchObject({
      looking: MAIN,
      frame: 245,
      selection: [pic2.id, snd2.id].sort(),
    });

    expect(problems(errors)).toEqual([]);
  });

  test('makes them of titles and across tracks, one inside the other, and refuses a loop and a fifth level', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await importFixtures(page, ['tone.ogg']);
    await lay(page, [
      { id: 'one', type: 'text', track: 'v2', start: 0, duration: 60, content: 'One' },
      { id: 'two', type: 'text', track: 'v1', start: 100, duration: 60, content: 'Two' },
      { id: 'lo', type: 'solid', track: 'v1', start: 200, duration: 60, fill: '#0000ff' },
      { id: 'hi', type: 'solid', track: 'v2', start: 230, duration: 60, fill: '#00ff00' },
      { id: 'tone', type: 'audio', track: 'a2', start: 200, duration: 60, file: 'tone.ogg' },
    ]);
    await seek(page, 30);
    const title = await middle(page);

    // Titles alone, from two tracks: a compound clip that is a picture and has no sound.
    await select(page, ['one', 'two']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 1': titles } = await compounds(page);
    expect(await laid(page, titles)).toEqual(['text@0+60', 'text@100+60']);
    const inner = viewOf(await root(page), titles);
    expect(inner.clips.one.trackId).not.toBe(inner.clips.two.trackId);
    expect((await halves(page, titles)).map((c) => `${c.type}@${c.start}+${c.duration}`)).toEqual([
      'video@0+160',
    ]);
    await seek(page, 30);
    expect(await middle(page)).toEqual(title);

    // Picture on two tracks with a sound beside it: the picture stacks inside as it did outside.
    await select(page, ['lo', 'hi', 'tone']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 2': outer } = await compounds(page);
    expect(await laid(page, outer)).toEqual(['audio@200+60', 'solid@200+60', 'solid@230+60']);
    const [pic, snd] = await halves(page, outer);
    expect([`${pic.type}@${pic.start}+${pic.duration}`, `${snd.type}@${snd.start}+${snd.duration}`]).toEqual([
      'video@200+90',
      'audio@200+90',
    ]);
    await expectShows(page, 215, 'blue');
    await expectShows(page, 245, 'green');
    await expectShows(page, 275, 'green');

    // Inside it, the two solids become a compound clip of their own, and that is opened too.
    await select(page, [pic.id, snd.id]);
    await page.keyboard.press('Enter');
    expect((await where(page)).path).toEqual([outer]);
    await select(page, ['lo', 'hi']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 3': nested } = await compounds(page);
    expect(await laid(page, outer)).toEqual(['audio@200+60', 'compound video@200+90']);
    await expectShows(page, 245, 'green');
    await page.keyboard.press('Enter');
    expect(await where(page)).toMatchObject({ looking: nested, path: [outer, nested], frame: 245 });
    await expectShows(page, 215, 'blue');
    // Neither can be placed inside itself, however far in.
    await inPage(page, (t, seq) => t.cmd.addCompound(seq), outer);
    await inPage(page, (t, seq) => t.cmd.addCompound(seq), nested);
    await expect.poll(() => said(page, NEST_LOOP)).toHaveLength(2);
    expect(await laid(page, nested)).toEqual(['solid@200+60', 'solid@230+60']);

    // Two steps back at once, as a breadcrumb asks; and one at a time with the key.
    await inPage(page, (t) => t.cmd.backToParent(2));
    expect(await where(page)).toMatchObject({
      looking: MAIN,
      path: [],
      selection: [pic.id, snd.id].sort(),
    });
    await expectShows(page, 245, 'green');
    await page.keyboard.press('Enter');
    await select(page, [(await halves(page, nested))[0].id]);
    await page.keyboard.press('Enter');
    expect((await where(page)).path).toEqual([outer, nested]);
    await page.keyboard.press('u');
    expect((await where(page)).path).toEqual([outer]);
    await page.keyboard.press('u');
    expect((await where(page)).path).toEqual([]);
    // On the main timeline the key has nowhere to go, and says so.
    await page.keyboard.press('u');
    await expect(toast(page, 'You are on the main timeline.')).toBeVisible();

    // Four deep is the most: the main timeline, then four compound clips one inside the other.
    await page.keyboard.press('Enter');
    await select(page, [(await halves(page, nested))[0].id]);
    await page.keyboard.press('Enter');
    for (const name of ['Compound 4', 'Compound 5']) {
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Alt+g');
      expect(Object.keys(await compounds(page))).toContain(name);
      await page.keyboard.press('Enter');
    }
    expect((await where(page)).path).toHaveLength(4);
    await expectShows(page, 245, 'green');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Alt+g');
    await expect(toast(page, NEST_DEEP)).toBeVisible();
    expect(Object.keys(await compounds(page))).toHaveLength(5);
    await inPage(page, (t) => t.cmd.backToParent(4));
    expect(await where(page)).toMatchObject({ looking: MAIN, path: [] });
    await expectShows(page, 245, 'green');

    // The compound clip of titles is placed a second time from the library's command.
    await seek(page, 170);
    await inPage(page, (t, seq) => t.cmd.addCompound(seq), titles);
    const placed = await halves(page, titles);
    expect(placed.map((c) => `${c.type}@${c.start}+${c.duration}`)).toEqual(['video@0+160', 'video@170+160']);
    expect(await where(page)).toMatchObject({ frame: 330, selection: [placed[1].id] });
    expect(problems(errors)).toEqual([]);
  });

  test('takes one apart, asking first when it has something of its own; and its keys keep out of fields and dialogs', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await lay(page, [
      { id: 'r', type: 'solid', track: 'v1', start: 0, duration: 60, fill: '#ff0000' },
      { id: 'b', type: 'solid', track: 'v1', start: 60, duration: 60, fill: '#0000ff' },
    ]);
    await select(page, ['r', 'b']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 1': seq } = await compounds(page);
    const [pic] = await halves(page, seq);
    expect(await laid(page)).toEqual(['compound video@0+120']);

    // Taking back the making of the compound clip that is open: back on the main timeline, told once.
    await page.keyboard.press('Enter');
    expect((await where(page)).looking).toBe(seq);
    await page.keyboard.press('Control+z');
    await expect(toast(page, 'Compound 1 was removed. You are back on the main timeline.')).toBeVisible();
    expect(await where(page)).toMatchObject({ looking: MAIN, path: [] });
    expect(await laid(page)).toEqual(['solid@0+60', 'solid@60+60']);
    expect(await allSaid(page)).toEqual(['Compound 1 was removed. You are back on the main timeline.']);
    await page.keyboard.press('Control+Shift+z');
    expect(await laid(page)).toEqual(['compound video@0+120']);
    expect(await where(page)).toMatchObject({ looking: MAIN, path: [] });

    // With the keyboard in a text field, Enter and the keys are the field's.
    await select(page, [pic.id]);
    const name = page.getByLabel('Project name');
    await name.click();
    await page.keyboard.press('Enter');
    expect((await where(page)).looking).toBe(MAIN);
    // The press that enters the field selects the name, so the letter stands alone in it.
    await name.click();
    await page.keyboard.type('u');
    await page.keyboard.press('Alt+g');
    await page.keyboard.press('Alt+Shift+g');
    await expect(name).toHaveValue('u');
    expect(await where(page)).toMatchObject({ looking: MAIN, path: [] });
    expect(Object.keys(await compounds(page))).toEqual(['Compound 1']);
    expect(await laid(page)).toEqual(['compound video@0+120']);
    await page.keyboard.press('Escape');
    await expect(name).not.toBeFocused();
    expect(await said(page, 'You are on the main timeline.')).toEqual([]);
    // Enter on a button presses the button.
    await select(page, [pic.id]);
    const snapping = page.getByRole('button', { name: 'Snapping' });
    const snapped = await inPage(page, (t) => t.ui.getState().snapping as boolean);
    await snapping.focus();
    await page.keyboard.press('Enter');
    expect(await inPage(page, (t) => t.ui.getState().snapping as boolean)).toBe(!snapped);
    expect((await where(page)).looking).toBe(MAIN);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    // Behind a dialog nothing of it runs.
    await inPage(page, (t) => t.ui.getState().set({ dialog: 'shortcuts' }));
    await expect(page.getByRole('dialog')).toBeVisible();
    // On the list and not in the field over it, which would take the keys for itself.
    await page.getByRole('dialog').locator('.dialog__body').focus();
    for (const key of ['u', 'Alt+g', 'Alt+Shift+g']) await page.keyboard.press(key);
    await expect(page.getByRole('dialog')).toBeVisible();
    // Enter there is the dialog's own.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await said(page, 'You are on the main timeline.')).toEqual([]);
    expect(await where(page)).toMatchObject({ looking: MAIN, path: [], selection: [pic.id] });
    expect(await laid(page)).toEqual(['compound video@0+120']);

    // Nothing of its own: taken apart at once, the clips from inside selected in its place.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await select(page, [pic.id]);
    await page.keyboard.press('Alt+Shift+g');
    expect(await laid(page)).toEqual(['solid@0+60', 'solid@60+60']);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const out = await root(page);
    expect((await where(page)).selection).toEqual(Object.keys(out.clips).sort());
    expect(Object.keys(out.clips)).not.toContain('r');
    // Its entry in the library stays, with what is inside.
    expect(await laid(page, seq)).toEqual(['solid@0+60', 'solid@60+60']);
    await expectShows(page, 30, 'red');
    await page.keyboard.press('Control+z');
    expect(await laid(page)).toEqual(['compound video@0+120']);

    // Half transparent, it has something that the clips inside would come out without.
    await commit(page, [{ op: 'updateClip', id: pic.id, patch: { opacity: 0.5 } }]);
    await expectShows(page, 30, 'other');
    await select(page, [pic.id]);
    await page.keyboard.press('Alt+Shift+g');
    const question = page.getByRole('dialog', { name: 'Take apart “Compound 1”?' });
    await expect(question).toContainText(
      'This compound clip has its own opacity. The clips inside come out without it.',
    );
    // While it is asked, the keys do nothing.
    for (const key of ['u', 'Alt+g']) await page.keyboard.press(key);
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toHaveCount(0);
    expect(await laid(page)).toEqual(['compound video@0+120']);
    expect(Object.keys(await compounds(page))).toEqual(['Compound 1']);

    await page.keyboard.press('Alt+Shift+g');
    await question.getByRole('button', { name: 'Take apart' }).click();
    await expect(question).toHaveCount(0);
    expect(await laid(page)).toEqual(['solid@0+60', 'solid@60+60']);
    await expectShows(page, 30, 'red');
    await expectShows(page, 90, 'blue');

    // Not a compound clip: said, in the words of the operation.
    await page.keyboard.press('Alt+Shift+g');
    await expect(toast(page, 'Select a compound clip first.')).toBeVisible();
    // On a locked track: refused.
    await page.keyboard.press('Control+z');
    const locked = (await root(page)).clips[pic.id].trackId;
    await commit(page, [{ op: 'updateTrack', id: locked, patch: { locked: true } }]);
    await inPage(page, (t, id) => t.cmd.takeApart(id), pic.id);
    await expect(toast(page, /^Unlock .+ first\.$/)).toBeVisible();
    expect(await laid(page)).toEqual(['compound video@0+120']);
    expect(problems(errors)).toEqual([]);
  });

  test('renames, copies and deletes them from the library, and gives a clip contents of its own', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await lay(page, [
      { id: 'r', type: 'solid', track: 'v1', start: 0, duration: 60, fill: '#ff0000' },
      // The playhead goes no further than the timeline does: this makes it long enough.
      { id: 'far', type: 'solid', track: 'v1', start: 400, duration: 30, fill: '#00ff00' },
    ]);
    await select(page, ['r']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 1': seq } = await compounds(page);
    await seek(page, 200);
    await inPage(page, (t, seq) => t.cmd.addCompound(seq), seq);
    const [pic, pic2] = await halves(page, seq);

    // Dragged with Alt held, it leaves a copy behind: one more clip of the same compound clip.
    const ppf = await inPage(page, (t) => t.ui.getState().ppf as number);
    const at = (await page.locator(`.clip[data-clip="${pic.id}"]`).boundingBox())!;
    const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
    await page.keyboard.down('Alt');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 100 * ppf, y, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    expect(await laid(page)).toEqual([
      'compound video@0+60',
      'compound video@100+60',
      'compound video@200+60',
      'solid@400+30',
    ]);
    expect(instancesOf(await root(page), seq)).toHaveLength(3);
    expect(Object.keys(await compounds(page))).toEqual(['Compound 1']);
    await page.keyboard.press('Control+z');
    expect(instancesOf(await root(page), seq)).toHaveLength(2);

    await inPage(page, (t, seq) => t.cmd.renameSequence(seq, 'Scene'), seq);
    expect(Object.keys(await compounds(page))).toEqual(['Scene']);
    const copy = await inPage(page, (t, seq) => t.cmd.duplicateSequence(seq) as string, seq);
    expect(await compounds(page)).toEqual({ Scene: seq, 'Scene copy': copy });
    expect(instancesOf(await root(page), copy)).toEqual([]);
    expect(await laid(page, copy)).toEqual(['solid@0+60']);

    // The second clip gets contents of its own, by the command's name.
    await select(page, [pic2.id]);
    await palette(page, 'Make independent copy');
    const own = (await root(page)).clips[pic2.id].seqId!;
    expect(own).not.toBe(seq);
    expect((await root(page)).clips[pic.id].seqId).toBe(seq);
    const ownName = (await root(page)).sequences[own].name;
    await expect(toast(page, `This clip now shows its own copy, “${ownName}”.`)).toBeVisible();
    expect((await where(page)).selection).toEqual([pic2.id]);
    // What is changed in it changes that clip alone.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Enter');
    expect((await where(page)).looking).toBe(own);
    const [solid] = Object.values(viewOf(await root(page), own).clips);
    await commit(page, [
      { op: 'updateClip', id: solid.id, patch: { shape: { ...solid.shape!, fill: '#0000ff' } } },
    ]);
    await page.keyboard.press('u');
    await expectShows(page, 230, 'blue');
    await expectShows(page, 30, 'red');

    // The one that nothing shows is deleted by the command for that, and only it.
    await palette(page, 'Delete unused compound clips');
    await expect(toast(page, 'Deleted 1 unused compound clip.')).toBeVisible();
    expect(Object.values(await compounds(page)).sort()).toEqual([seq, own].sort());
    await palette(page, 'Delete unused compound clips');
    await expect(toast(page, 'No compound clip is unused.')).toBeVisible();

    // Deleting one that a clip shows is asked about first.
    const before = await laid(page);
    void inPage(page, (t, seq) => void t.cmd.deleteSequence(seq), seq);
    const question = page.getByRole('dialog', { name: 'Delete “Scene”?' });
    await expect(question).toContainText(
      '1 clip shows this compound clip. It is removed with it. Undo brings everything back.',
    );
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toHaveCount(0);
    expect(Object.keys(await compounds(page))).toContain('Scene');
    void inPage(page, (t, seq) => void t.cmd.deleteSequence(seq), seq);
    await question.getByRole('button', { name: 'Delete compound clip' }).click();
    await expect(question).toHaveCount(0);
    expect(Object.keys(await compounds(page))).toEqual([ownName]);
    expect(await laid(page)).toEqual(['compound video@200+60', 'solid@400+30']);
    expect((await root(page)).clips[pic.id]).toBeUndefined();
    expect(await inPage(page, (t) => t.session.store.hiddenClips().length as number)).toBe(0);
    await expectShows(page, 30, 'black');
    // One undo brings back the compound clip, what is inside, and the clip that showed it.
    await page.keyboard.press('Control+z');
    expect(await laid(page)).toEqual(before);
    expect(await laid(page, seq)).toEqual(['solid@0+60']);
    expect((await root(page)).clips[pic.id].seqId).toBe(seq);
    await expectShows(page, 30, 'red');

    // Deleted while it is open, it puts its own deleter back on the main timeline.
    await seek(page, 230);
    await select(page, [pic2.id]);
    await page.keyboard.press('Enter');
    expect((await where(page)).looking).toBe(own);
    void inPage(page, (t, seq) => void t.cmd.deleteSequence(seq), own);
    await page
      .getByRole('dialog', { name: `Delete “${ownName}”?` })
      .getByRole('button', { name: 'Delete compound clip' })
      .click();
    await expect(toast(page, `${ownName} was removed. You are back on the main timeline.`)).toBeVisible();
    expect(await where(page)).toMatchObject({ looking: MAIN, path: [], frame: 230 });
    expect(await laid(page)).toEqual(['compound video@0+60', 'solid@400+30']);
    await page.keyboard.press('Control+z');
    expect(await laid(page)).toEqual(before);
    expect(await where(page)).toMatchObject({ looking: MAIN, path: [] });
    expect(problems(errors)).toEqual([]);
  });

  test('copies and pastes them across levels, refuses what cannot be, and says what undo did elsewhere', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    await lay(page, [
      { id: 'film', type: 'video', track: 'v1', start: 0, duration: 60, file: 'testsrc.mp4', link: 'lk' },
      { id: 'sound', type: 'audio', track: 'a1', start: 0, duration: 60, file: 'testsrc.mp4', link: 'lk' },
      { id: 'b', type: 'solid', track: 'v1', start: 100, duration: 60, fill: '#0000ff' },
      // The playhead goes no further than the timeline does: this makes it long enough.
      { id: 'far', type: 'solid', track: 'v1', start: 700, duration: 30, fill: '#00ff00' },
    ]);
    await select(page, ['film', 'sound']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 1': seq } = await compounds(page);
    const [pic, snd] = await halves(page, seq);

    // Copied and pasted, and duplicated: more clips of the same compound clip.
    await page.keyboard.press('Control+c');
    await seek(page, 300);
    await page.keyboard.press('Control+v');
    await page.keyboard.press('Control+d');
    expect(await laid(page)).toEqual([
      'compound audio@0+60',
      'compound audio@300+60',
      'compound audio@360+60',
      'compound video@0+60',
      'compound video@300+60',
      'compound video@360+60',
      'solid@100+60',
      'solid@700+30',
    ]);
    expect(instancesOf(await root(page), seq)).toHaveLength(6);
    expect(Object.keys(await compounds(page))).toEqual(['Compound 1']);

    // Pasted into itself it is left out, and that is said.
    await select(page, [pic.id, snd.id]);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+v');
    await expect(toast(page, NEST_LOOP)).toBeVisible();
    await page.keyboard.press('Control+Shift+v');
    await expect.poll(() => said(page, NEST_LOOP)).toHaveLength(2);
    expect(await laid(page, seq)).toEqual(['audio@0+60', 'video@0+60']);

    // What is copied inside is pasted on the main timeline as the clips they are.
    await select(page, ['film', 'sound']);
    await page.keyboard.press('Control+c');
    await page.keyboard.press('u');
    await seek(page, 500);
    await page.keyboard.press('Control+v');
    expect(await laid(page)).toContain('video@500+60');
    expect(await laid(page)).toContain('audio@500+60');
    expect(await laid(page, seq)).toEqual(['audio@0+60', 'video@0+60']);

    // What is copied on the main timeline is pasted inside, and every clip of it shows that.
    await select(page, ['b']);
    await page.keyboard.press('Control+c');
    await seek(page, 30);
    await select(page, [pic.id]);
    await page.keyboard.press('Enter');
    expect(await where(page)).toMatchObject({ looking: seq, frame: 30 });
    await page.keyboard.press('Control+v');
    expect(await laid(page, seq)).toEqual(['audio@0+60', 'solid@30+60', 'video@0+60']);
    await page.keyboard.press('u');
    await expectShows(page, 45, 'blue');
    await expectShows(page, 345, 'blue');
    await expectShows(page, 405, 'blue');

    // Undo on the main timeline takes back the paste inside, and says where that was.
    await page.keyboard.press('Control+z');
    await expect(toast(page, 'Undid a change in Compound 1.')).toBeVisible();
    expect(await laid(page, seq)).toEqual(['audio@0+60', 'video@0+60']);
    await page.keyboard.press('Control+Shift+z');
    await expect(toast(page, 'Redid a change in Compound 1.')).toBeVisible();
    expect(await laid(page, seq)).toEqual(['audio@0+60', 'solid@30+60', 'video@0+60']);
    // And from inside, about the main timeline.
    await select(page, ['b']);
    await inPage(page, (t) => t.cmd.nudge(5));
    expect((await root(page)).clips.b.start).toBe(105);
    await select(page, [pic.id]);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+z');
    await expect(toast(page, 'Undid a change in the main timeline.')).toBeVisible();
    expect((await root(page)).clips.b.start).toBe(100);
    // A change to what is open is there to see, and nothing is said about it.
    await page.keyboard.press('Control+z');
    expect(await laid(page, seq)).toEqual(['audio@0+60', 'video@0+60']);
    expect(await said(page, 'Undid a change')).toHaveLength(2);

    // Markers and comments are the main timeline's: neither is added inside.
    await page.keyboard.press('m');
    await expect(
      toast(page, 'Markers and comments live on the main timeline. Go back to add one.'),
    ).toBeVisible();
    await page.keyboard.press('Shift+m');
    await expect(
      toast(page, 'Markers live on the main timeline. Go back to step through them.'),
    ).toBeVisible();
    await inPage(page, (t) => t.ui.getState().set({ commentsOpen: true }));
    const box = page.locator('.composer textarea');
    await box.fill('A note written inside');
    await box.press('Enter');
    await expect.poll(() => said(page, 'Markers and comments live on the main timeline.')).toHaveLength(2);
    expect(await inPage(page, (t) => t.session.review.get().length as number)).toBe(0);
    await box.fill('');
    // Out of the box before it goes: keys typed on for a field that is taken away reach nothing.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await inPage(page, (t) => t.ui.getState().set({ commentsOpen: false }));
    expect(viewOf(await root(page), MAIN).markers).toEqual({});
    // A marker of the main timeline, chosen from the list, leads back there.
    await page.keyboard.press('u');
    await seek(page, 150);
    await page.keyboard.press('m');
    expect(Object.values((await root(page)).markers).map((m) => m.frame)).toEqual([150]);
    await seek(page, 20);
    await select(page, [pic.id]);
    await page.keyboard.press('Enter');
    expect((await where(page)).looking).toBe(seq);
    await palette(page, 'Go to marker: Marker 1');
    expect(await where(page)).toMatchObject({ looking: MAIN, path: [], frame: 150 });

    // A compound clip with sound takes no speed; its picture alone, unlinked, does.
    await select(page, [pic.id, snd.id]);
    await inPage(page, (t) => t.cmd.setSpeed(2));
    await expect(toast(page, SOUND_AT_NORMAL_SPEED)).toBeVisible();
    expect((await root(page)).clips[pic.id]).toMatchObject({ speed: 1, duration: 60 });
    await page.keyboard.press('Control+Shift+g');
    await select(page, [pic.id]);
    await inPage(page, (t) => t.cmd.setSpeed(2));
    const after = await root(page);
    expect(after.clips[pic.id]).toMatchObject({ speed: 2, duration: 30 });
    expect(after.clips[snd.id]).toMatchObject({ speed: 1, duration: 60 });
    expect(await said(page, SOUND_AT_NORMAL_SPEED)).toHaveLength(1);
    expect(problems(errors)).toEqual([]);
  });

  test('exports the main timeline from inside a compound clip, and keeps media that only a compound clip uses', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errors = trackErrors(page);
    await localProject(page);
    await importFixtures(page, ['red.webm', 'tone.ogg']);
    await commit(page, [{ op: 'settings', patch: { width: 320, height: 180 } }]);
    await lay(page, [
      { id: 'w', type: 'video', track: 'v1', start: 0, duration: 30, file: 'red.webm' },
      { id: 'b', type: 'solid', track: 'v1', start: 30, duration: 15, fill: '#0000ff' },
    ]);
    await select(page, ['w']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 1': seq } = await compounds(page);
    const [pic] = await halves(page, seq);

    /** Export with the dialog as it opens, and tell how many frames went out and how large the file is. */
    const exported = async (): Promise<{ frames: number; bytes: number; note: boolean }> => {
      const finished: Promise<number> = new Promise((resolve) => {
        const heard = (m: import('@playwright/test').ConsoleMessage): void => {
          if (!m.text().startsWith('[export] finished')) return;
          page.off('console', heard);
          void m
            .args()[1]
            .jsonValue()
            .then((v) => resolve((v as { frames: number }).frames));
        };
        page.on('console', heard);
      });
      await page.keyboard.press('Control+e');
      await expect(page.locator('.exp')).toBeVisible();
      const note = (await page.locator('.exp', { hasText: 'Exports the main timeline.' }).count()) > 0;
      const download = page.waitForEvent('download');
      await page.locator('.dialog__foot .btn--primary').click();
      const file = await (await download).path();
      await expect(page.getByText('Export complete')).toBeVisible({ timeout: 100_000 });
      const frames = await finished;
      await page.keyboard.press('Escape');
      await expect(page.locator('.exp')).toHaveCount(0);
      return { frames, bytes: statSync(file).size, note };
    };

    const fromMain = await exported();
    expect(fromMain).toMatchObject({ frames: 45, note: false });

    // Inside, more is added than the clip on the main timeline shows, and a range is marked.
    await select(page, [pic.id]);
    await page.keyboard.press('Enter');
    await seek(page, 30);
    await inPage(page, (t) => t.cmd.addSolid('#00ff00'));
    expect(await laid(page, seq)).toEqual(['solid@30+150', 'video@0+30']);
    await inPage(page, (t) => t.session.player.setRange({ in: 100, out: 110 }));
    const fromInside = await exported();
    // The same film: the main timeline, all of it, whatever is open and marked here.
    expect(fromInside).toMatchObject({ frames: 45, note: true });
    expect(Math.abs(fromInside.bytes - fromMain.bytes)).toBeLessThan(fromMain.bytes * 0.1);
    expect(await where(page)).toMatchObject({ looking: seq, path: [seq] });

    // The pool, from inside: red.webm is used, though only here; tone.ogg is used nowhere.
    const files = Object.fromEntries(Object.values((await root(page)).assets).map((a) => [a.name, a.id]));
    await page.locator('.pool').getByRole('button', { name: 'Remove unused media…' }).click();
    const sure = page.getByRole('dialog', { name: 'Remove tone.ogg from the project?' });
    await sure.getByRole('button', { name: 'Remove file' }).click();
    await expect(page.locator('.pool .asset')).toHaveCount(1);
    expect(Object.keys((await root(page)).assets)).toEqual([files['red.webm']]);
    await page.keyboard.press('u');
    await page.locator('.pool').getByRole('button', { name: 'Remove unused media…' }).click();
    await expect(toast(page, 'Every file in the media pool is used on the timeline.')).toBeVisible();
    expect(Object.keys((await root(page)).assets)).toEqual([files['red.webm']]);
    await expectShows(page, 15, 'red');
    expect(problems(errors)).toEqual([]);
  });

  test('is copied whole with its project by “Duplicate”', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await importFixtures(page, ['red.webm']);
    await lay(page, [
      { id: 'w', type: 'video', track: 'v1', start: 0, duration: 60, file: 'red.webm' },
      { id: 'b', type: 'solid', track: 'v1', start: 60, duration: 60, fill: '#0000ff' },
      { id: 'g', type: 'solid', track: 'v1', start: 500, duration: 30, fill: '#00ff00' },
    ]);
    await select(page, ['w', 'b']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 1': seq } = await compounds(page);
    await seek(page, 300);
    await inPage(page, (t, seq) => t.cmd.addCompound(seq), seq);
    await inPage(page, (t) => t.cmd.renameProject('Nest'));
    const source = await inPage(page, (t) => t.session.id as string);
    const original = await root(page);
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            (JSON.parse(localStorage.getItem('tandem.projects.v1') ?? '[]') as { name: string }[]).map(
              (e) => e.name,
            ),
          ),
        { timeout: 10_000 },
      )
      .toContain('Nest');

    await page.goto('/#/');
    await expect(page.locator('.home__hero')).toBeVisible();
    const card = (name: string): Locator =>
      page.locator('.pcard', { has: page.locator('.pcard__name', { hasText: new RegExp(`^${name}$`) }) });
    await card('Nest').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    await expect(card('Nest copy')).toHaveCount(1);
    await card('Nest copy').locator('.pcard__open').click();
    await page.waitForFunction((source) => {
      const s = (window as any).tandem?.session;
      return s && s.id !== source && !!s.player;
    }, source);
    await watchToasts(page);

    // Every timeline is in the copy, clip for clip, and its media with it.
    const copy = await root(page);
    expect(copy.settings.name).toBe('Nest copy');
    expect(await compounds(page)).toEqual({ 'Compound 1': seq });
    expect(await laid(page)).toEqual(['compound video@0+120', 'compound video@300+120', 'solid@500+30']);
    expect(await laid(page, seq)).toEqual(['solid@60+60', 'video@0+60']);
    expect(everyClip(copy).length).toBe(everyClip(original).length);
    expect(
      await inPage(page, (t) =>
        (Object.values(t.session.store.get().assets) as { id: string }[]).map(
          (a) => t.session.media.get(a.id).local as boolean,
        ),
      ),
    ).toEqual([true]);
    await expectShows(page, 30, 'red');
    await expectShows(page, 90, 'blue');
    await expectShows(page, 390, 'blue');
    // And it opens there as it does in the original.
    const [pic] = await halves(page, seq);
    await select(page, [pic.id]);
    await seek(page, 90);
    await page.keyboard.press('Enter');
    expect(await where(page)).toMatchObject({ looking: seq, frame: 90 });
    await expectShows(page, 90, 'blue');
    expect(problems(errors)).toEqual([]);
  });
});

test.describe('compound clips: on the server and with someone else', () => {
  /** A project on the collaboration server; false when there is no server to have it on. */
  async function sharedProject(page: Page): Promise<boolean> {
    await noReloads(page);
    await newProject(page);
    const meta = await inPage(page, (t) => t.session.getMeta() as { online: boolean; shared: boolean });
    if (!meta.online || !meta.shared) return false;
    await watchToasts(page);
    return true;
  }

  test('comes back with the version it was saved in', async ({ page }) => {
    const errors = trackErrors(page);
    test.skip(!(await sharedProject(page)), 'collaboration server not reachable');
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
    await lay(page, [
      { id: 'r', type: 'solid', track: 'v1', start: 0, duration: 60, fill: '#ff0000' },
      { id: 'b', type: 'solid', track: 'v1', start: 60, duration: 60, fill: '#0000ff' },
    ]);
    await select(page, ['r', 'b']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 1': seq } = await compounds(page);
    const [pic] = await halves(page, seq);
    await page.waitForTimeout(600);
    await saveVersion('With compound');

    // Taken apart and deleted from the library: nothing of it is left.
    await page.keyboard.press('Alt+Shift+g');
    await inPage(page, (t) => t.cmd.deleteUnusedSequences());
    expect(await compounds(page)).toEqual({});
    expect(await laid(page)).toEqual(['solid@0+60', 'solid@60+60']);

    await inPage(page, (t) => t.ui.getState().set({ dialog: 'versions' }));
    await page
      .locator('.version', { hasText: 'With compound' })
      .getByRole('button', { name: 'Restore' })
      .click();
    await page.getByRole('button', { name: 'Restore version' }).click();
    await expect(toast(page, 'Restored “With compound”')).toBeVisible();
    expect(await compounds(page)).toEqual({ 'Compound 1': seq });
    expect(await laid(page)).toEqual(['compound video@0+120']);
    expect(await laid(page, seq)).toEqual(['solid@0+60', 'solid@60+60']);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectShows(page, 90, 'blue');
    await select(page, [pic.id]);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Enter');
    expect(await where(page)).toMatchObject({ looking: seq, frame: 90 });
    expect(errors).toEqual([]);
  });

  test('is made by one person and seen by the other, edited inside while the other watches, followed into, and deleted under the one who has it open', async ({
    page,
    browser,
  }) => {
    const errors = trackErrors(page);
    test.skip(!(await sharedProject(page)), 'collaboration server not reachable');
    await lay(page, [
      { id: 'r', type: 'solid', track: 'v1', start: 0, duration: 120, fill: '#ff0000' },
      { id: 'far', type: 'solid', track: 'v1', start: 400, duration: 30, fill: '#00ff00' },
    ]);

    const link = await inPage(page, (t) => t.session.inviteLink('editor') as string);
    const ctxB = await browser.newContext();
    await noReloads(ctxB);
    const b = await ctxB.newPage();
    const errorsB = trackErrors(b);
    await b.goto(link);
    await b.waitForFunction(() => {
      const s = (window as any).tandem?.session;
      return !!s?.player && !!s.store.get().clips.r;
    });
    await watchToasts(b);
    /** Which compound clip each of the others has open, as this page reads their presence. */
    const others = (p: Page): Promise<(string | null)[]> =>
      inPage(p, (t) => (t.session.peers.get() as { seq?: string }[]).map((peer) => peer.seq ?? null));
    await expect.poll(() => others(page)).toEqual([null]);
    await expect.poll(() => others(b)).toEqual([null]);

    // The owner makes the compound clip; the guest has it a moment later.
    await select(page, ['r']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 1': seq } = await compounds(page);
    const [pic] = await halves(page, seq);
    await expect.poll(() => compounds(b)).toEqual({ 'Compound 1': seq });
    await expect.poll(() => laid(b)).toEqual(['compound video@0+120', 'solid@400+30']);
    await expect(b.locator(`.clip[data-clip="${pic.id}"]`)).toBeVisible();

    // The guest opens it, and the owner reads where the guest is.
    await seek(b, 40);
    await select(b, [pic.id]);
    await b.keyboard.press('Enter');
    expect(await where(b)).toMatchObject({ looking: seq, frame: 40 });
    await expect.poll(() => others(page)).toEqual([seq]);
    await expect.poll(() => others(b)).toEqual([null]);

    // The guest edits inside; the owner, on the main timeline, sees the clip change.
    await expectShows(page, 30, 'red');
    await seek(b, 0);
    await inPage(b, (t) => t.cmd.addSolid('#0000ff'));
    await expect.poll(() => laid(page, seq)).toEqual(['solid@0+120', 'solid@0+150']);
    await expectShows(page, 30, 'blue');
    expect(await where(page)).toMatchObject({ looking: MAIN, path: [] });

    // Following the guest goes into the compound clip first, and back out with them.
    await seek(b, 50);
    const guest = await inPage(page, (t) => (t.session.peers.get() as { clientId: number }[])[0].clientId);
    await expect
      .poll(() => inPage(page, (t) => (t.session.peers.get() as { playhead: number }[])[0].playhead))
      .toBe(50);
    await inPage(page, (t, id) => t.cmd.follow(id), guest);
    await expect.poll(() => where(page)).toMatchObject({ looking: seq, path: [seq], frame: 50 });
    await expect.poll(() => others(b)).toEqual([seq]);
    await seek(b, 70);
    await expect.poll(async () => (await where(page)).frame).toBe(70);
    await b.keyboard.press('u');
    expect((await where(b)).looking).toBe(MAIN);
    await expect.poll(async () => (await where(page)).looking).toBe(MAIN);
    expect((await where(page)).path).toEqual([]);
    await inPage(page, (t) => t.cmd.follow(null));

    // The owner deletes the compound clip that the guest has open: the guest is told, on the main timeline.
    await select(b, [pic.id]);
    await b.keyboard.press('Enter');
    await expect.poll(() => others(page)).toEqual([seq]);
    void inPage(page, (t, seq) => void t.cmd.deleteSequence(seq), seq);
    const question = page.getByRole('dialog', { name: 'Delete “Compound 1”?' });
    await expect(question).toContainText(
      '1 clip shows this compound clip. It is removed with it, for everyone working on the project. Undo brings everything back.',
    );
    await question.getByRole('button', { name: 'Delete compound clip' }).click();
    await expect(toast(b, 'removed “Compound 1”. You are back on the main timeline.')).toBeVisible();
    expect(await where(b)).toMatchObject({ looking: MAIN, path: [] });
    await expect.poll(() => others(page)).toEqual([null]);
    expect(await said(b, 'removed “Compound 1”.')).toHaveLength(1);
    await page.keyboard.press('Control+z');
    await expect.poll(() => compounds(b)).toEqual({ 'Compound 1': seq });
    expect((await where(b)).looking).toBe(MAIN);

    // The guest places a clip of it; then its maker takes back having made it.
    await seek(b, 300);
    await inPage(b, (t, seq) => t.cmd.addCompound(seq), seq);
    await expect.poll(async () => instancesOf(await root(page), seq).length).toBe(2);
    const placed = (await halves(b, seq))[1];
    // Back through the owner's steps to the making itself: the delete was taken back above.
    await page.keyboard.press('Control+z');
    await expect(
      toast(page, '1 other clip shows this compound clip and is now empty. Redo brings it back.'),
    ).toBeVisible();
    await expect.poll(() => compounds(b)).toEqual({});
    const emptied = await root(b);
    expect(instanceState(emptied, emptied.clips[placed.id])).toBe('missing');
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => compounds(b)).toEqual({ 'Compound 1': seq });
    const again = await root(b);
    expect(instanceState(again, again.clips[placed.id])).toBe('ok');

    expect(errors).toEqual([]);
    expect(errorsB).toEqual([]);
    await ctxB.close();
  });
});
