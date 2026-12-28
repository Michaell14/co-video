import { expect, test, type Locator, type Page } from '@playwright/test';
import { MAIN, makeClip, makeTrack, viewOf, type Clip, type Edit } from '../packages/core/src/index';
import { importFixtures, newProject, noReloads, submenu, trackErrors } from './helpers';
import {
  at,
  carry,
  clipOf,
  compounds,
  crumbs,
  entry,
  expectShows,
  ghosts,
  gripOf,
  halves,
  hue,
  joinedBy,
  laid,
  painted,
  stripes,
  zoom,
} from './compound-lanes';
import {
  allSaid,
  commit,
  inPage,
  lay,
  localProject,
  problems,
  root,
  seek,
  select,
  toast,
  watchToasts,
  where,
} from './compound-stage';

/**
 * Compound clips on the timeline, worked by pointer and by key: how one looks beside other clips,
 * opening it and coming back, what its menu does, and what someone else's edits inside do to it.
 */

/** The menu of a clip, as a right-click on its body opens it. */
async function menuOf(page: Page, id: string): Promise<void> {
  await clipOf(page, id).click({ button: 'right', position: { x: 30, y: 34 } });
  await expect(page.getByRole('menu')).toBeVisible();
}

/** Every entry of the open menu, by its words. */
const entries = (page: Page): Promise<string[]> =>
  page.locator('[role="menu"] .menu-item__label').allTextContents();

/** Every entry of one menu, by its words. */
const offers = (menu: Locator): Promise<string[]> => menu.locator('.menu-item__label').allTextContents();

/** A double-click on the body of a clip, below its label. */
const open = (page: Page, id: string, x = 30): Promise<void> =>
  clipOf(page, id).dblclick({ position: { x, y: 34 } });

/** Bring the keyboard to a clip with Tab and the arrow keys, and leave nothing selected. */
async function tabTo(page: Page, id: string): Promise<void> {
  await page.locator('.ruler').evaluate((el) => {
    // The stop before the clips: from it one Tab, or a few past the markers, leads to them.
    const stops = Array.from(document.querySelectorAll<HTMLElement>('button, [tabindex="0"]')).filter(
      (stop) => stop.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    stops[stops.length - 1].focus();
  });
  await expect
    .poll(async () => {
      const on = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.clip ?? null);
      if (!on) await page.keyboard.press('Tab');
      return on;
    })
    .not.toBeNull();
  await page.keyboard.press('Home');
  for (let i = 0; i < 6 && !(await clipOf(page, id).evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press(i % 2 ? 'ArrowDown' : 'ArrowUp');
  await expect(clipOf(page, id)).toBeFocused();
  await select(page, []);
}

/** How far down its tracks the timeline is scrolled, and whether a clip on it is in view. */
const scrolled = (page: Page): Promise<number> =>
  page.locator('.tl__body').evaluate((el) => Math.round(el.scrollTop));
const inView = (page: Page, id: string): Promise<boolean> =>
  clipOf(page, id).evaluate((el) => {
    const [clip, body] = [el, el.closest('.tl__body')!].map((e) => e.getBoundingClientRect());
    return clip.top < body.bottom && clip.bottom > body.top;
  });

/** More tracks than there is room for: seven of picture, of which the first is the lowest. */
async function manyTracks(page: Page): Promise<void> {
  await inPage(page, (t) => {
    const has = () =>
      Object.values(t.session.store.get().tracks as Record<string, { kind: string }>).filter(
        (k) => k.kind === 'video',
      ).length;
    while (has() < 9) t.cmd.addTrack('video');
    t.ui.getState().clearSelection();
  });
  await expect(page.locator('.lane')).not.toHaveCount(3);
}

/** Start noting what the timeline has read out, each time that changes. */
const listen = (page: Page): Promise<void> =>
  page.locator('.lanes > .sr-only[role="status"]').evaluate((el) => {
    const heard: string[] = ((window as any).__heard = []);
    new MutationObserver(() => heard.push(el.textContent ?? '')).observe(el, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
/** What was read out since the last time this was asked. */
const heard = (page: Page): Promise<string[]> =>
  page.evaluate(() => ((window as any).__heard as string[]).splice(0).filter((text) => text !== ''));

/** The chips on a clip, by what each of them is. */
const chips = (page: Page, id: string): Promise<(string | null)[]> =>
  clipOf(page, id)
    .locator('[data-chip]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-chip')));

/** Where the parts of the editor around the lanes are. */
const layout = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => {
      const r = document.querySelector(selector)!.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    return { timeline: box('.tl'), ruler: box('.ruler'), viewer: box('.viewer') };
  });

/**
 * A red film with a tone under it, a blue solid behind that, and a compound clip of the film and
 * the tone: its picture and its sound lie over 0–40, and the solid over 40–80.
 */
async function stage(page: Page): Promise<{ seq: string; pic: Clip; snd: Clip }> {
  await importFixtures(page, ['red.webm', 'tone.ogg']);
  await lay(page, [
    { id: 'film', type: 'video', track: 'v1', start: 0, duration: 40, file: 'red.webm' },
    { id: 'tone', type: 'audio', track: 'a1', start: 0, duration: 40, file: 'tone.ogg' },
    { id: 'solid', type: 'solid', track: 'v1', start: 40, duration: 40, fill: '#0000ff' },
  ]);
  await zoom(page, 6);
  await select(page, ['film', 'tone']);
  await page.keyboard.press('Alt+g');
  const { 'Compound 1': seq } = await compounds(page);
  const [pic, snd] = await halves(page, seq);
  await select(page, []);
  return { seq, pic, snd };
}

test.describe('compound clips on the timeline', () => {
  test.beforeEach(({ page }) => noReloads(page));

  test('one is made from the menu, opened with a double-click, edited inside, and left by the way back above the ruler', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await importFixtures(page, ['red.webm', 'tone.ogg']);
    await lay(page, [
      { id: 'film', type: 'video', track: 'v1', start: 0, duration: 40, file: 'red.webm' },
      { id: 'tone', type: 'audio', track: 'a1', start: 10, duration: 30, file: 'tone.ogg' },
      { id: 'solid', type: 'solid', track: 'v1', start: 40, duration: 40, fill: '#0000ff' },
    ]);
    await zoom(page, 6);

    // Two clips picked by hand, and the menu of one of them.
    await clipOf(page, 'film').click({ position: { x: 60, y: 34 } });
    await clipOf(page, 'tone').click({ position: { x: 60, y: 34 }, modifiers: ['Shift'] });
    await menuOf(page, 'film');
    await entry(page, 'Make compound clip').click();
    const { 'Compound 1': seq } = await compounds(page);
    const [pic, snd] = await halves(page, seq);
    expect(await laid(page)).toEqual(['compound audio@0+40', 'compound video@0+40', 'solid@40+40']);
    await expect(clipOf(page, pic.id)).toHaveAttribute(
      'aria-label',
      'Compound 1, compound clip, V1, 0:00.00 to 0:01.10',
    );
    await expect(clipOf(page, pic.id).locator('.clip__name')).toHaveText('Compound 1');

    // It shows the film that is in it, and the sound where that begins, a quarter of the way in.
    await expect.poll(async () => hue(await painted(page, pic.id), 10, 230)).toBe('red');
    await expect
      .poll(async () => {
        const tall = (await painted(page, snd.id)).map((column) => column.ink > 0.12);
        return [tall.indexOf(true), tall.lastIndexOf(true)].map((x) => Math.round(x / 6));
      })
      .toEqual([10, 40]);

    // In: the row with the way back takes its own height from the lanes, and nothing else moves.
    const before = await layout(page);
    await expect.poll(() => crumbs(page)).toEqual([]);
    await open(page, pic.id);
    await expect(page.locator('.crumbs')).toBeVisible();
    await expect.poll(() => crumbs(page)).toEqual(['Main timeline', 'Compound 1']);
    await expect(page.locator('.crumbs [aria-current="location"]')).toHaveText('Compound 1');
    const row = (await page.locator('.crumbs').boundingBox())!.height;
    expect(row).toBeLessThan(40);
    await expect
      .poll(() => layout(page))
      .toEqual({
        ...before,
        ruler: { ...before.ruler, y: before.ruler.y + row },
      });
    await expect(clipOf(page, 'film')).toBeVisible();
    await expect(clipOf(page, 'solid')).toHaveCount(0);
    expect(await where(page)).toMatchObject({ looking: seq, path: [seq] });

    // Edited by hand inside: the film is dragged 20 frames on, and what is dropped stays inside.
    const from = await at(page, 10, 'v1');
    await carry(page, { x: from.x, y: from.y + 6 }, { x: from.x + 120, y: from.y + 6 });
    await page.mouse.up();
    expect(await laid(page, seq)).toEqual(['audio@10+30', 'video@20+40']);
    expect(await laid(page)).toEqual(['compound audio@0+40', 'compound video@0+40', 'solid@40+40']);

    // Out by the name of the main timeline: everything is where it was, and the clip is up to date.
    await page.locator('.crumbs').getByRole('button', { name: 'Main timeline', exact: true }).click();
    await expect(page.locator('.crumbs')).toHaveCount(0);
    await expect.poll(() => layout(page)).toEqual(before);
    expect(await where(page)).toMatchObject({ looking: MAIN, path: [] });
    await expect.poll(async () => hue(await painted(page, pic.id), 130, 230)).toBe('red');
    await expect.poll(async () => hue(await painted(page, pic.id), 10, 110)).toBe('other');

    // In again, and out by the button beside it, which names its key, and by that key.
    await open(page, pic.id);
    const back = page.locator('.crumbs__back');
    await expect(back).toHaveAccessibleName('Back to the timeline outside');
    await expect(back).toContainText('U');
    await back.click();
    await expect(page.locator('.crumbs')).toHaveCount(0);
    await open(page, snd.id);
    expect((await where(page)).looking).toBe(seq);
    await page.keyboard.press('u');
    await expect(page.locator('.crumbs')).toHaveCount(0);
    expect(problems(errors)).toEqual([]);
  });

  test('Enter selects a clip first and then goes into it, and a title still opens for its words', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic, snd } = await stage(page);
    await commit(page, [
      {
        op: 'addClip',
        clip: makeClip('text', pic.trackId, { id: 'title', start: 100, duration: 30, name: 'Text' }),
      },
    ]);

    // Two pictures follow each other inside, and the playhead is on the second.
    const film = viewOf(await root(page), seq).clips.film;
    await commit(page, [
      { op: 'updateClip', id: 'film', patch: { duration: 20 } },
      { op: 'addClip', clip: makeClip('solid', film.trackId, { id: 'later', start: 20, duration: 20 }) },
    ]);
    await seek(page, 30);

    // The keyboard comes to the clip: the first Enter selects it, the next one opens it.
    await tabTo(page, pic.id);
    await page.keyboard.press('Enter');
    expect((await where(page)).selection).toEqual([pic.id, snd.id].sort());
    expect((await where(page)).looking).toBe(MAIN);
    await page.keyboard.press('Enter');
    await expect(page.locator('.crumbs')).toBeVisible();
    expect((await where(page)).looking).toBe(seq);
    // It is on what is seen there.
    await expect(clipOf(page, 'later')).toBeFocused();

    // From there the way back is reached with Tab. It goes with the row, and the keyboard is on
    // the clip that was open.
    await page.locator('.crumbs__back').focus();
    await page.keyboard.press('Tab');
    await expect(
      page.locator('.crumbs').getByRole('button', { name: 'Main timeline', exact: true }),
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.crumbs')).toHaveCount(0);
    expect((await where(page)).selection).toEqual([pic.id, snd.id].sort());
    await expect(clipOf(page, pic.id)).toBeFocused();

    // Enter is for the clip that has the keyboard. While that is another than the one selected,
    // it selects it and opens nothing.
    await page.keyboard.press('ArrowRight');
    await expect(clipOf(page, 'solid')).toBeFocused();
    await select(page, [pic.id, snd.id]);
    await expect(clipOf(page, 'solid')).toBeFocused();
    await page.keyboard.press('Enter');
    expect(await where(page)).toMatchObject({ looking: MAIN, selection: ['solid'] });

    // With more than the one clip selected Enter stays what it was, and goes nowhere.
    await select(page, [pic.id, snd.id, 'solid']);
    await page.keyboard.press('Enter');
    expect((await where(page)).looking).toBe(MAIN);

    // A double-click on a title is for its words, as ever, and on a solid it opens nothing.
    await open(page, 'title');
    expect((await where(page)).looking).toBe(MAIN);
    await expect.poll(async () => (await where(page)).selection).toEqual(['title']);
    await page.keyboard.press('Escape');
    await open(page, 'solid');
    expect((await where(page)).looking).toBe(MAIN);
    expect(problems(errors)).toEqual([]);
  });

  test('the keyboard comes back out on the half of the clip that it went in through', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic, snd } = await stage(page);
    for (const by of ['its key', 'the way back']) {
      await tabTo(page, snd.id);
      await page.keyboard.press('Enter');
      expect((await where(page)).selection).toEqual([pic.id, snd.id].sort());
      await page.keyboard.press('Enter');
      await expect(page.locator('.crumbs')).toBeVisible();
      expect((await where(page)).looking).toBe(seq);
      if (by === 'its key') await page.keyboard.press('u');
      else {
        await page.locator('.crumbs__back').focus();
        await page.keyboard.press('Enter');
      }
      await expect(page.locator('.crumbs')).toHaveCount(0);
      // Both are selected, as after a click on either.
      expect((await where(page)).selection).toEqual([pic.id, snd.id].sort());
      await expect(clipOf(page, snd.id), `by ${by}`).toBeFocused();
    }
    expect(problems(errors)).toEqual([]);
  });

  test('its menu has what a compound clip can do, and leaves out what only a file can', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic, snd } = await stage(page);

    const filmOnly = ['Match frame', 'Show in the library'];
    const own = ['Open', 'Compound clip'];
    await menuOf(page, pic.id);
    let shown = await entries(page);
    for (const label of own) expect(shown).toContain(label);
    for (const label of [...filmOnly, 'Replace media…']) expect(shown).not.toContain(label);
    // What is done to it as such stands together, a step away, with making another of it last.
    expect(shown).not.toContain('Make compound clip');
    const whole = ['Rename…', 'Make independent copy', 'Take apart', 'Make compound clip'];
    expect(await offers(await submenu(page, 'Compound clip'))).toEqual(whole);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await menuOf(page, snd.id);
    shown = await entries(page);
    for (const label of own) expect(shown).toContain(label);
    for (const label of filmOnly) expect(shown).not.toContain(label);
    // Its loudness is that of what is inside: there is who it goes down for, and what is said in it is
    // heard from outside. The noise is that of the files inside, so that is said.
    const sound = await submenu(page, 'Sound');
    expect(await offers(sound)).toEqual([
      'Remove pauses…',
      'Clear voice',
      'Lower while somebody speaks',
      'Mark the beats',
    ]);
    await expect(sound.getByRole('menuitemcheckbox', { name: 'Clear voice' })).toHaveAccessibleDescription(
      'Open the compound clip to set Clear voice on the clips inside.',
    );
    await expect(sound.getByRole('menuitem', { name: 'Mark the beats' })).toHaveAccessibleDescription(
      'Open the compound clip and mark the beats of the song in it.',
    );
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    // Its sound is heard at normal speed only, so that is all there is to go back to, once it left it.
    expect(shown).not.toContain('Speed');
    await commit(page, [{ op: 'updateClip', id: snd.id, patch: { speed: 2, reverse: true } }]);
    await menuOf(page, snd.id);
    const speed = await submenu(page, 'Speed');
    expect(await offers(speed)).toEqual(['100%', 'Reverse']);
    await expect(speed.getByRole('menuitemradio', { name: '100%' })).not.toBeChecked();
    await expect(speed.getByRole('menuitemcheckbox', { name: 'Reverse' })).toBeChecked();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await commit(page, [{ op: 'updateClip', id: snd.id, patch: { speed: 1, reverse: false } }]);
    // An ordinary clip has none of it but making one.
    await menuOf(page, 'solid');
    shown = await entries(page);
    expect(shown).toContain('Make compound clip');
    for (const label of own) expect(shown).not.toContain(label);
    await page.keyboard.press('Escape');

    // Renamed in a dialog with the name in it to type over; the keyboard comes back to the clip.
    await menuOf(page, pic.id);
    await submenu(page, 'Compound clip');
    await entry(page, 'Rename…').click();
    const dialog = page.getByRole('dialog', { name: 'Rename compound clip' });
    await expect(dialog.getByRole('textbox')).toBeFocused();
    await expect(dialog.getByRole('textbox')).toHaveValue('Compound 1');
    await page.keyboard.type('Harbour');
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(clipOf(page, pic.id).locator('.clip__name')).toHaveText('Harbour');
    await expect(clipOf(page, snd.id).locator('.clip__name')).toHaveText('Harbour');

    // Two clips of it say so; the one with a copy of its own does not, and the edit inside the
    // copy is in that one alone.
    await seek(page, 80);
    await inPage(page, (t, seq) => t.cmd.addCompound(seq), seq);
    const [, , second] = await halves(page, seq);
    expect(second.start).toBe(80);
    await expect.poll(() => chips(page, pic.id)).toEqual(['uses', 'linked']);
    await expect(clipOf(page, pic.id).locator('[data-chip="uses"]')).toHaveText('×2');
    await expect(clipOf(page, pic.id)).toHaveAttribute('aria-label', /, shown by 2 clips$/);
    await menuOf(page, second.id);
    await submenu(page, 'Compound clip');
    await entry(page, 'Make independent copy').click();
    await expect.poll(() => chips(page, pic.id)).toEqual(['linked']);
    await expect.poll(() => chips(page, second.id)).toEqual(['linked']);
    const copy = (await root(page)).clips[second.id].seqId!;
    expect(copy).not.toBe(seq);
    await menuOf(page, second.id);
    await entry(page, 'Open').click();
    await expect.poll(async () => (await where(page)).looking).toBe(copy);
    await inPage(page, (t) => t.cmd.selectAll());
    await page.keyboard.press('Delete');
    await page.keyboard.press('u');
    expect(await laid(page, seq)).toEqual(['audio@0+40', 'video@0+40']);
    await expect.poll(() => chips(page, second.id)).toEqual(['empty', 'linked']);

    // Taken apart, what was inside lies where it was seen.
    await menuOf(page, pic.id);
    await submenu(page, 'Compound clip');
    await entry(page, 'Take apart').click();
    await expect
      .poll(() => laid(page))
      .toEqual(['audio@0+40', 'compound audio@80+40', 'compound video@80+40', 'solid@40+40', 'video@0+40']);
    expect(problems(errors)).toEqual([]);
  });

  test('shows where there is nothing in it, and inside it what the clip does not reach', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic, snd } = await stage(page);
    await commit(page, [{ op: 'removeClip', id: 'solid' }]);
    await expect.poll(async () => hue(await painted(page, pic.id), 10, 230)).toBe('red');

    // What is inside is cut short by hand, 20 frames from its end: hatched from there on, though
    // the picture beside it would reach further.
    const cutShort = async (track: 'v1' | 'a1', from: number, to: number) => {
      const a = await at(page, from, track);
      const b = await at(page, to, track);
      const inward = to > from ? 2 : -2;
      await carry(page, { x: a.x + inward, y: a.y + 6 }, { x: b.x + inward, y: b.y + 6 });
      await page.mouse.up();
    };
    await open(page, pic.id);
    await expect(page.locator('.crumbs')).toBeVisible();
    await cutShort('v1', 40, 20);
    await cutShort('a1', 40, 20);
    expect(await laid(page, seq)).toEqual(['audio@0+20', 'video@0+20']);
    // The clip outside reaches further than what is left, and where it ends the shade begins.
    const shade = (side: 'before' | 'after') => page.locator(`.tl__shade [data-side="${side}"]`);
    const frameOf = async (side: 'before' | 'after') => {
      const box = (await shade(side).boundingBox())!;
      const lanes = (await page.locator('.lanes').boundingBox())!;
      const { ppf, scrollX } = await inPage(page, (t) => t.ui.getState() as { ppf: number; scrollX: number });
      return Math.round(((side === 'before' ? box.x + box.width : box.x) - lanes.x + scrollX) / ppf);
    };
    expect(await frameOf('after')).toBe(40);
    await expect(shade('before')).toHaveCount(0);
    await page.keyboard.press('u');

    // The film ends where it ends inside, on the frame, and the stripes go on from there.
    const halvesOf = async () => {
      const columns = await painted(page, pic.id);
      return [hue(columns, 10, 117), hue(columns, 123, 230)];
    };
    await expect.poll(halvesOf).toEqual(['red', 'other']);
    // The tile it ends in is wider than what is left of it, and is not seen behind that.
    const behind = (await painted(page, pic.id)).slice(123, 140);
    expect(Math.max(...behind.map((column) => column.r))).toBeLessThan(60);
    // A line every 7 pixels over 105 of them, on both halves, and none where there is something.
    await expect.poll(() => stripes(page, pic.id, 125, 230)).toBeGreaterThanOrEqual(14);
    await expect.poll(() => stripes(page, snd.id, 125, 230)).toBeGreaterThanOrEqual(14);
    await expect.poll(() => stripes(page, pic.id, 10, 75)).toBeLessThan(3);

    // Outside it is cut at both ends: 10 frames off the head and 25 off the tail.
    await cutShort('v1', 40, 15);
    await cutShort('v1', 0, 10);
    expect(await laid(page)).toEqual(['compound audio@10+5', 'compound video@10+5']);
    await open(page, pic.id, 15);
    expect(await frameOf('before')).toBe(10);
    expect(await frameOf('after')).toBe(15);
    // What is shaded is there to be worked on like the rest: it takes the pointer.
    const outside = await at(page, 18, 'v1');
    await page.mouse.click(outside.x, outside.y + 6);
    expect((await where(page)).selection).toEqual(['film']);
    await page.keyboard.press('u');

    // At twice the speed no frame inside answers to one outside, and nothing is said of any.
    await commit(page, [
      { op: 'updateClip', id: pic.id, patch: { speed: 2 } },
      { op: 'updateClip', id: snd.id, patch: { speed: 2 } },
    ]);
    await expect(clipOf(page, snd.id)).toHaveAttribute('aria-label', /, silent at this speed/);
    await open(page, pic.id, 15);
    await expect(page.locator('.crumbs')).toBeVisible();
    await expect(page.locator('.tl__shade')).toHaveCount(0);
    await page.keyboard.press('u');

    // A clip whose inside is gone says that it is missing, in place of showing anything.
    await commit(page, [
      { op: 'updateClip', id: pic.id, patch: { seqId: 'gone' } },
      { op: 'updateClip', id: snd.id, patch: { seqId: 'gone' } },
    ]);
    await expect(clipOf(page, pic.id)).toHaveAttribute('aria-label', /its contents are missing/);
    await zoom(page, 24);
    await expect.poll(() => chips(page, pic.id)).toContain('missing');
    // There is no name to change of one that is gone.
    await menuOf(page, pic.id);
    const gone = await offers(await submenu(page, 'Compound clip'));
    expect(gone).toContain('Take apart');
    expect(gone).not.toContain('Rename…');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await open(page, pic.id, 15);
    expect((await where(page)).looking).toBe(MAIN);
    expect(Object.values(await compounds(page))).toEqual([seq]);
    expect(problems(errors)).toEqual([]);
  });

  test('a drag that is under way when another timeline is opened is let go of, and one from the pool goes on there', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await importFixtures(page, ['red.webm']);
    await lay(page, [
      { id: 'pad', type: 'solid', track: 'v1', start: 0, duration: 60, fill: '#0000ff' },
      { id: 'film', type: 'video', track: 'v1', start: 100, duration: 40, file: 'red.webm' },
    ]);
    await zoom(page, 4);
    await select(page, ['film']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 1': seq } = await compounds(page);
    const [pic] = await halves(page, seq);
    const outside = await laid(page);
    /** Go in with the playhead at 110, take hold of the end of the film, and go out with it held. */
    const holdAndLeave = async (drag: { from: number; to: number }) => {
      await seek(page, 110);
      await open(page, pic.id);
      expect((await where(page)).looking).toBe(seq);
      const lane = await at(page, drag.from, 'v1');
      const from = { x: lane.x - (drag.from === 140 ? 2 : 0), y: lane.y + 5 };
      const to = { x: from.x + (drag.to - drag.from) * 4, y: from.y };
      await carry(page, from, to);
      await expect
        .poll(() => inPage(page, (t) => Object.values(t.ui.getState().preview?.clips ?? {}).length))
        .toBe(1);
      await page.keyboard.press('u');
      const landed = await where(page);
      expect(landed.looking).toBe(MAIN);
      expect(landed.selection).toEqual([pic.id]);
      await page.mouse.move(to.x + 90, to.y, { steps: 3 });
      await page.mouse.up();
      // Neither timeline was changed, nor the playhead or the selection of the one that is open.
      expect(await where(page)).toEqual(landed);
      expect(await laid(page)).toEqual(outside);
      expect(await laid(page, seq)).toEqual(['video@100+40']);
      expect(await inPage(page, (t) => t.ui.getState().preview)).toBeNull();
    };
    // Its end, which shows the frame it is held at meanwhile, and the film as a whole.
    await holdAndLeave({ from: 140, to: 125 });
    await holdAndLeave({ from: 120, to: 150 });

    // A file is of no timeline. The track it would open is that of the timeline it is over.
    const lock = (track: 'v1' | 'v2') =>
      inPage(
        page,
        (t, i) => {
          const films = (
            Object.values(t.session.store.get().tracks) as { id: string; kind: string; order: number }[]
          )
            .filter((track) => track.kind === 'video')
            .sort((a, b) => a.order - b.order);
          t.session.store.commit([{ op: 'updateTrack', id: films[i].id, patch: { locked: true } }]);
        },
        track === 'v1' ? 0 : 1,
      );
    await lock('v1');
    await lock('v2');
    await inPage(page, (t, seq) => t.cmd.openSequence(seq), seq);
    await lock('v1');
    const lane = await at(page, 160, 'v1');
    const grip = await gripOf(page.locator('.pool .asset[aria-label="red.webm"]'));
    await carry(page, grip, lane);
    await expect.poll(() => ghosts(page)).toHaveLength(1);
    await page.keyboard.press('u');
    // Seen there at once, with the pointer held still.
    await expect.poll(() => ghosts(page)).toHaveLength(1);
    await page.mouse.move(lane.x + 8, lane.y, { steps: 2 });
    await expect.poll(() => ghosts(page)).toHaveLength(1);
    await page.mouse.up();
    await expect.poll(() => laid(page)).toHaveLength(3);
    const p = await root(page);
    const dropped = Object.values(p.clips).find((c) => c.assetId)!;
    const films = Object.values(p.tracks)
      .filter((track) => track.kind === 'video')
      .sort((a, b) => a.order - b.order);
    expect(films).toHaveLength(3);
    expect(new Set(films.map((track) => track.order)).size).toBe(3);
    expect(films[2].id).toBe(dropped.trackId);
    expect(Object.keys(p.sequences[seq].tracks)).toHaveLength(1);
    expect(problems(errors)).toEqual([]);
  });

  test('the keyboard is not lost with the clip that its own menu opens, deletes or turns into another', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await importFixtures(page, ['red.webm']);
    await lay(page, [
      { id: 'pad', type: 'solid', track: 'v1', start: 0, duration: 60, fill: '#0000ff' },
      { id: 'film', type: 'video', track: 'v1', start: 100, duration: 40, file: 'red.webm' },
      { id: 'last', type: 'solid', track: 'v1', start: 200, duration: 40, fill: '#00ff00' },
    ]);
    await zoom(page, 3);
    const focused = () =>
      page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.clip ?? null);
    /** Open the menu of the clip that has the keyboard and go down to an entry of it, all by key. */
    const choose = async (...way: string[]) => {
      await page.keyboard.press('Shift+F10');
      await expect(page.getByRole('menu')).toBeVisible();
      for (const label of way) {
        const item = page
          .getByRole('menu')
          .last()
          .getByRole('menuitem', { name: new RegExp(`^${label}`) });
        for (let i = 0; i < 30 && !(await item.evaluate((el) => el === document.activeElement)); i++)
          await page.keyboard.press('ArrowDown');
        await expect(item).toBeFocused();
        await page.keyboard.press('Enter');
      }
      await expect(page.getByRole('menu')).toHaveCount(0);
    };
    await tabTo(page, 'pad');
    await page.keyboard.press('ArrowRight');
    await expect.poll(focused).toBe('film');
    await choose('Make compound clip');
    const { 'Compound 1': seq } = await compounds(page);
    const [pic] = await halves(page, seq);
    await expect.poll(focused).toBe(pic.id);
    await choose('Open');
    expect((await where(page)).looking).toBe(seq);
    await expect.poll(focused).toBe('film');
    await page.keyboard.press('u');
    await expect.poll(focused).toBe(pic.id);
    // A question the menu asks gives the keyboard back when it is called off.
    await choose('Compound clip', 'Rename');
    await expect(page.getByLabel('Name of the compound clip')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect.poll(focused).toBe(pic.id);
    await choose('Compound clip', 'Take apart');
    const apart = Object.values((await root(page)).clips).find((c) => c.assetId)!;
    await expect.poll(focused).toBe(apart.id);
    await choose('Delete');
    await expect.poll(focused).toBe('last');
    expect(problems(errors)).toEqual([]);
  });

  test('the tracks are scrolled as they were left, by whatever way and however many steps one comes back', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic } = await stage(page);
    await manyTracks(page);
    // One inside the other, with as many tracks in there.
    await select(page, [pic.id]);
    await page.keyboard.press('Alt+g');
    const [outer] = await halves(page, (await compounds(page))['Compound 2']);
    await select(page, []);
    const down = async (top: number): Promise<number> => {
      await page.locator('.tl__body').evaluate((el, top) => (el.scrollTop = top), top);
      return scrolled(page);
    };
    const end = 10_000;
    const main = (await down(end)) - 6;
    await down(main);
    expect(main).toBeGreaterThan(100);
    await expect.poll(() => inView(page, outer.id)).toBe(true);

    // In and out by the key: inside it begins at the top.
    await open(page, outer.id);
    await expect(page.locator('.crumbs')).toBeVisible();
    expect(await scrolled(page)).toBe(0);
    await page.keyboard.press('u');
    await expect.poll(() => scrolled(page)).toBe(main);
    expect(await inView(page, outer.id)).toBe(true);
    expect((await where(page)).selection).toContain(outer.id);

    // Two deep, each level where it was left: a step by the viewer's button, one by the crumb.
    await open(page, outer.id);
    await manyTracks(page);
    const middle = (await down(end)) - 11;
    await down(middle);
    expect(middle).toBeGreaterThan(100);
    const deeper = async () => {
      await open(page, pic.id);
      await expect.poll(async () => (await where(page)).looking).toBe(seq);
      expect(await scrolled(page)).toBe(0);
    };
    await deeper();
    await page.locator('.inside__back').click();
    await expect.poll(() => scrolled(page)).toBe(middle);
    expect(await inView(page, pic.id)).toBe(true);
    await page.locator('.crumbs').getByRole('button', { name: 'Main timeline', exact: true }).click();
    await expect.poll(() => scrolled(page)).toBe(main);

    // Both at once, by the crumb of the main timeline.
    await open(page, outer.id);
    await down(middle);
    await deeper();
    await page.locator('.crumbs').getByRole('button', { name: 'Main timeline', exact: true }).click();
    await expect.poll(() => scrolled(page)).toBe(main);
    // Two steps in at one go: the one in between was never on screen, and is as far down as it takes
    // for the clip that was open to be seen, not where the main timeline was left.
    await inPage(
      page,
      (t, [outer, inner]) => {
        t.cmd.openCompound(outer);
        t.cmd.openCompound(inner);
      },
      [outer.id, pic.id] as const,
    );
    await expect.poll(async () => (await where(page)).looking).toBe(seq);
    await page.keyboard.press('u');
    await expect.poll(async () => (await where(page)).path.length).toBe(1);
    const between = await scrolled(page);
    await down(0);
    const body = (await page.locator('.tl__body').boundingBox())!;
    const clip = (await clipOf(page, pic.id).boundingBox())!;
    const bottom = body.y + body.height;
    expect(Math.abs(between - (clip.y >= bottom ? clip.y + clip.height - bottom : 0))).toBeLessThan(2);
    await page.keyboard.press('u');
    await expect.poll(() => scrolled(page)).toBe(main);

    // And when the one that is open is deleted.
    await open(page, outer.id);
    await deeper();
    await inPage(page, (t, seq) => void t.cmd.deleteSequence(seq), seq);
    await page.getByRole('button', { name: 'Delete compound clip' }).click();
    await expect.poll(async () => (await where(page)).looking).not.toBe(seq);
    await expect(toast(page, 'was removed')).toBeVisible();
    if ((await where(page)).path.length) await page.keyboard.press('u');
    await expect.poll(() => scrolled(page)).toBe(main);

    // A clip that was opened from out of view is brought into it.
    await down(0);
    expect(await inView(page, outer.id)).toBe(false);
    await inPage(page, (t, id) => t.cmd.openCompound(id), outer.id);
    await page.keyboard.press('u');
    await expect(page.locator('.crumbs')).toHaveCount(0);
    await expect.poll(() => inView(page, outer.id)).toBe(true);
    expect(problems(errors)).toEqual([]);
  });

  test('says once which timeline is open, whoever or whatever opened it', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic, snd } = await stage(page);
    await listen(page);
    // By the keyboard, from the clip and back to it.
    await tabTo(page, pic.id);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await where(page)).selection.length).toBe(2);
    await heard(page);
    await page.keyboard.press('Enter');
    await expect(page.locator('.crumbs')).toBeVisible();
    await expect.poll(() => heard(page)).toEqual(['Inside “Compound 1”']);
    await page.keyboard.press('u');
    await expect(page.locator('.crumbs')).toHaveCount(0);
    await expect(clipOf(page, pic.id)).toBeFocused();
    await expect.poll(() => heard(page)).toEqual(['Main timeline']);
    // By the pointer.
    await open(page, snd.id);
    await expect.poll(() => heard(page)).toEqual(['Inside “Compound 1”']);
    await page.locator('.crumbs__back').click();
    await expect.poll(() => heard(page)).toEqual(['Main timeline']);
    // Where a notice says it, that is enough.
    await open(page, pic.id);
    await expect.poll(() => heard(page)).toEqual(['Inside “Compound 1”']);
    await inPage(page, (t, seq) => void t.cmd.deleteSequence(seq), seq);
    await page.getByRole('button', { name: 'Delete compound clip' }).click();
    await expect(toast(page, 'You are back on the main timeline.')).toBeVisible();
    expect(await heard(page)).toEqual([]);
    expect(problems(errors)).toEqual([]);
  });

  test('the ruler says of what the clip does not show that it is not shown, and what to do about it', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { pic, snd } = await stage(page);
    const cut = { start: 20, duration: 10, sourceIn: 20 / 30 };
    await commit(page, [
      { op: 'updateClip', id: pic.id, patch: cut },
      { op: 'updateClip', id: snd.id, patch: cut },
    ]);
    await expect(page.locator('.ruler__unshown')).toHaveCount(0);
    await zoom(page, 12);
    await open(page, pic.id);
    const part = (side: 'before' | 'after') => page.locator(`.ruler__unshown[data-side="${side}"]`);
    await expect(part('before')).toHaveText('Not shown');
    await expect(part('after')).toHaveText('Not shown');
    await zoom(page, 12);
    // It is over the shaded stretch and nowhere else.
    for (const side of ['before', 'after'] as const) {
      const shade = (await page.locator(`.tl__shade [data-side="${side}"]`).boundingBox())!;
      const box = (await part(side).boundingBox())!;
      expect(Math.abs(box.x - shade.x)).toBeLessThan(2);
      expect(Math.abs(box.width - shade.width)).toBeLessThan(2);
    }
    const words = page.locator('.tooltip');
    await part('after').locator('b').hover();
    await expect(words).toHaveText(
      'The clip you opened does not show what lies here. To show it, go back and drag its end to the right.',
    );
    await part('before').locator('b').hover();
    await expect(words).toHaveText(
      'The clip you opened does not show what lies here. To show it, go back and drag its start to the left.',
    );
    // A press on the words is one on the ruler.
    const box = (await part('after').locator('b').boundingBox())!;
    const ruler = (await page.locator('.ruler').boundingBox())!;
    await page.mouse.click(box.x + 20, box.y + 6);
    await expect.poll(async () => (await where(page)).frame).toBeGreaterThanOrEqual(30);
    expect(Math.abs((await where(page)).frame - (box.x + 20 - ruler.x) / 12)).toBeLessThan(2);
    // An end of the marked range that lies on them is taken hold of like any other.
    await zoom(page, 12);
    await inPage(page, (t) => t.session.player.setRange({ in: 22, out: 33 }));
    const end = page.locator('[data-range="out"]');
    const grip = (await end.boundingBox())!;
    const over = (await part('after').locator('b').boundingBox())!;
    expect(grip.x).toBeGreaterThan(over.x);
    expect(grip.x + grip.width).toBeLessThan(over.x + over.width);
    await page.mouse.move(grip.x + 4, grip.y + 8);
    await page.mouse.down();
    await page.mouse.move(grip.x + 4 + 10 * 12, grip.y + 8, { steps: 5 });
    await page.mouse.up();
    const range = () => inPage(page, (t) => t.session.player.getState().range as { in: number; out: number });
    await expect.poll(range).toEqual({ in: 22, out: 43 });
    // Too narrow for the words, the stretch still answers the pointer.
    await zoom(page, 2);
    await expect(part('before').locator('b')).toHaveCount(0);
    await part('before').hover({ position: { x: 10, y: 5 } });
    await expect(words).toContainText('drag its start to the left');
    await expect(part('after')).toHaveText('Not shown');
    expect(problems(errors)).toEqual([]);
  });

  test('the ruler writes no time that the words “Not shown” would cover in part', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { pic, snd } = await stage(page);
    const cut = { start: 20, duration: 10, sourceIn: 20 / 30 };
    await commit(page, [
      { op: 'updateClip', id: pic.id, patch: cut },
      { op: 'updateClip', id: snd.id, patch: cut },
    ]);
    /** Whether a time is written beside the tick at each of `frames`, at `ppf` pixels to a frame. */
    const written = (frames: number[], ppf = 12) =>
      page.locator('.ruler canvas').evaluate(
        (el, [frames, ppf]) => {
          const canvas = el as HTMLCanvasElement;
          const dpr = canvas.width / canvas.clientWidth;
          const ctx = canvas.getContext('2d')!;
          return frames.map((frame) => {
            const { data } = ctx.getImageData((frame * ppf + 4) * dpr, 4 * dpr, 60 * dpr, 10 * dpr);
            return data.some((v, i) => i % 4 === 3 && v > 0);
          });
        },
        [frames, ppf] as const,
      );
    const ticks = [0, 10, 20, 30, 40, 50];
    await zoom(page, 12);
    await expect.poll(() => written(ticks)).toEqual([true, true, true, true, true, true]);
    await open(page, pic.id);
    await zoom(page, 12);
    const words = (side: 'before' | 'after') => page.locator(`.ruler__unshown[data-side="${side}"] b`);
    await expect(words('before')).toBeVisible();
    // The time at frame 10 would run under the words before the clip, and the one at 30 lie under
    // those after it with its end sticking out. The others are clear of them.
    const x = (await page.locator('.ruler').boundingBox())!.x;
    const before = (await words('before').boundingBox())!;
    expect(before.x - x).toBeGreaterThan(10 * 12 + 4);
    expect(before.x - x).toBeLessThan(10 * 12 + 60);
    expect((await words('after').boundingBox())!.x - x).toBeGreaterThan(30 * 12);
    await expect.poll(() => written(ticks)).toEqual([true, false, true, false, true, true]);
    // A few pixels are enough: here the box around the words before the clip would lie on the last
    // digit of the time at 10, and the one after it on the first digit of the time at 30.
    await page.keyboard.press('u');
    const narrow = { start: 21, duration: 4, sourceIn: 21 / 30 };
    await commit(page, [
      { op: 'updateClip', id: pic.id, patch: narrow },
      { op: 'updateClip', id: snd.id, patch: narrow },
    ]);
    await open(page, pic.id);
    await zoom(page, 12.5);
    await expect(words('after')).toBeVisible();
    const box = async (side: 'before' | 'after') => {
      const b = (await words(side).boundingBox())!;
      return [b.x - x, b.x - x + b.width];
    };
    expect((await box('before'))[0]).toBeLessThan(10 * 12.5 + 70);
    expect((await box('after'))[1]).toBeGreaterThan(30 * 12.5 + 4);
    await expect.poll(() => written(ticks, 12.5)).toEqual([true, false, false, false, true, true]);
    // Where there is no room for the words, there is nothing to keep clear of.
    await zoom(page, 12, 190);
    await expect(words('before')).toHaveCount(0);
    await zoom(page, 12);
    await page.keyboard.press('u');
    await zoom(page, 12);
    await expect.poll(() => written(ticks)).toEqual([true, true, true, true, true, true]);
    expect(problems(errors)).toEqual([]);
  });

  test('a clip whose compound clip got its sound afterwards says so, and is given the sound from its menu', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await importFixtures(page, ['tone.ogg']);
    await lay(page, [{ id: 'title', type: 'text', track: 'v1', start: 0, duration: 60, content: 'Dawn' }]);
    await zoom(page, 8);
    await select(page, ['title']);
    await page.keyboard.press('Alt+g');
    const { 'Compound 1': seq } = await compounds(page);
    const [pic, none] = await halves(page, seq);
    expect(none).toBeUndefined();
    const voices = () =>
      inPage(page, (t) => {
        const own = Object.values(t.session.store.root().clips as Record<string, Clip>);
        return own.filter((c) => c.type === 'audio').length;
      });
    await expect.poll(() => chips(page, pic.id)).toEqual([]);
    await menuOf(page, pic.id);
    const silent = await offers(await submenu(page, 'Compound clip'));
    expect(silent).toContain('Take apart');
    expect(silent).not.toContain('Add its sound');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // A tone goes in, from the pool as anyone would put it there.
    await open(page, pic.id);
    await expect(page.locator('.crumbs')).toBeVisible();
    await inPage(page, (t) => {
      const tone = Object.values(t.session.store.get().assets as Record<string, { id: string }>)[0];
      t.cmd.addAsset(tone);
    });
    await expect.poll(async () => (await laid(page, seq)).length).toBe(2);
    await page.keyboard.press('u');
    await expect.poll(() => chips(page, pic.id)).toEqual(['unheard']);
    await expect(clipOf(page, pic.id)).toHaveAttribute('aria-label', /, the sound inside is not heard$/);
    await clipOf(page, pic.id).locator('[data-chip="unheard"]').hover();
    await expect(page.locator('.tooltip')).toHaveText(
      'This clip has a picture only, so the sound inside is not heard; add its sound from its menu or the inspector.',
    );
    expect(await voices()).toBe(0);

    await menuOf(page, pic.id);
    await submenu(page, 'Compound clip');
    await entry(page, 'Add its sound').click();
    await expect.poll(() => laid(page)).toEqual(['compound audio@0+60', 'compound video@0+60']);
    await expect.poll(() => chips(page, pic.id)).toEqual(['linked']);
    // The waveform of the new clip is that of the tone inside.
    const [, snd] = await halves(page, seq);
    await expect
      .poll(async () => (await painted(page, snd.id)).filter((column) => column.ink > 0.12).length)
      .toBeGreaterThan(20);
    expect((await where(page)).selection).toEqual([pic.id, snd.id].sort());
    // One step takes it back, and with it the link and the chip.
    await page.keyboard.press('Control+z');
    await expect.poll(() => laid(page)).toEqual(['compound video@0+60']);
    await expect.poll(() => chips(page, pic.id)).toEqual(['unheard']);
    // Unlinked and moved, the sound still lies there, and is not said to be missing.
    await page.keyboard.press('Control+Shift+z');
    await commit(page, [
      { op: 'updateClip', id: pic.id, patch: { linkId: null } },
      { op: 'updateClip', id: snd.id, patch: { linkId: null, start: 90 } },
    ]);
    await expect.poll(() => chips(page, pic.id)).toEqual(['uses']);
    expect(problems(errors)).toEqual([]);
  });

  test('a clip says when a part of it is not shown, by the compound clip inside that is at fault', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await lay(page, [{ id: 'red', type: 'solid', track: 'v1', start: 0, duration: 60, fill: '#ff0000' }]);
    await zoom(page, 8);
    // Four deep is as deep as they go, and all of it is shown.
    for (let i = 0; i < 4; i++) {
      await inPage(page, (t) => t.cmd.selectAll());
      await page.keyboard.press('Alt+g');
    }
    await select(page, []);
    const all = await compounds(page);
    expect(Object.keys(all).sort()).toEqual(['Compound 1', 'Compound 2', 'Compound 3', 'Compound 4']);
    const [clip] = await halves(page, all['Compound 4']);
    await expect.poll(() => chips(page, clip.id)).toEqual([]);

    // Someone else made a compound clip inside the innermost one at the same moment.
    const red = viewOf(await root(page), all['Compound 1']).clips.red;
    await commit(page, [
      { op: 'addSequence', sequence: { id: 'late', name: 'Late', createdAt: 2 } },
      { op: 'addTrack', track: { ...makeTrack('video', 0, undefined, 'late'), id: 'late-v' } },
      { op: 'addClip', clip: makeClip('solid', 'late-v', { id: 'blue', start: 0, duration: 60 }) },
      {
        op: 'addClip',
        clip: makeClip('video', red.trackId, { id: 'late-clip', seqId: 'late', start: 60, duration: 60 }),
      },
    ]);
    // It lies after what the clip shows, and is none of it.
    await expect.poll(() => chips(page, clip.id)).toEqual([]);
    await commit(page, [
      { op: 'updateClip', id: 'red', patch: { duration: 30 } },
      { op: 'updateClip', id: 'late-clip', patch: { start: 30 } },
    ]);
    await expect.poll(() => chips(page, clip.id)).toEqual(['part']);
    await expect(clipOf(page, clip.id).locator('[data-chip="part"]')).toHaveText('Part not shown');
    await clipOf(page, clip.id).locator('[data-chip="part"]').hover();
    await expect(page.locator('.tooltip')).toHaveText(
      '“Late” inside “Compound 1” lies more than 4 compound clips deep here, so that part shows nothing; take apart one of those around it.',
    );
    await expect(clipOf(page, clip.id)).toHaveAttribute('aria-label', /, part of it is not shown$/);
    // One step in, it is no longer too deep.
    await open(page, clip.id);
    await expect(page.locator('.crumbs')).toBeVisible();
    const [inner] = await halves(page, all['Compound 3']);
    await expect(clipOf(page, inner.id)).toBeVisible();
    await expect.poll(() => chips(page, inner.id)).toEqual([]);
    // Deleted, it is missing from every level; switched off, from none.
    await commit(page, [{ op: 'updateClip', id: 'late-clip', patch: { seqId: 'gone' } }]);
    await expect.poll(() => chips(page, inner.id)).toEqual(['part']);
    await clipOf(page, inner.id).locator('[data-chip="part"]').hover();
    await expect(page.locator('.tooltip')).toContainText(
      'A compound clip inside “Compound 1” has been deleted',
    );
    await commit(page, [{ op: 'updateClip', id: 'late-clip', patch: { enabled: false } }]);
    await expect.poll(() => chips(page, inner.id)).toEqual([]);
    expect(problems(errors)).toEqual([]);
  });

  test('the way back names every level, and goes to any of them in one step', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    await lay(page, [{ id: 'red', type: 'solid', track: 'v1', start: 0, duration: 60, fill: '#ff0000' }]);
    await zoom(page, 6);
    const names = ['Lighthouse keeper, second camera, colour corrected', 'Act one', 'Reel'];
    for (const name of names) {
      const made = new Set(Object.values(await compounds(page)));
      await inPage(page, (t) => t.cmd.selectAll());
      await page.keyboard.press('Alt+g');
      const id = Object.values(await compounds(page)).find((seq) => !made.has(seq))!;
      await inPage(page, (t, a) => t.cmd.renameSequence(a.id, a.name), { id, name });
    }
    const all = await compounds(page);
    const topmost = () =>
      inPage(page, (t) => Object.values(t.session.store.get().clips as Record<string, Clip>)[0].id);
    for (let level = 1; level <= 3; level++) {
      await open(page, await topmost());
      await expect
        .poll(() => crumbs(page))
        .toEqual(['Main timeline', 'Reel', 'Act one', names[0]].slice(0, level + 1));
    }

    // In a narrow window the short names are whole still, and the open one can be read.
    await page.setViewportSize({ width: 900, height: 700 });
    const whole = await page.locator('.crumb__name').evaluateAll((els) =>
      els.map((el) => {
        // A name that lacks a fraction of a pixel is cut as well, which whole pixels do not tell.
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().width <= el.getBoundingClientRect().width + 0.01;
      }),
    );
    expect(whole.slice(0, 3)).toEqual([true, true, true]);
    expect((await page.locator('.crumb--current').boundingBox())!.width).toBeGreaterThan(150);
    const box = (await page.locator('.crumbs').boundingBox())!;
    expect(await page.locator('.crumbs').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(box.height).toBeLessThan(40);
    await page.setViewportSize({ width: 1440, height: 900 });

    // Past five parts the ones between are in a menu. Chosen by key, a step back leaves the
    // keyboard on the way back, though the menu and what opened it are gone.
    for (let i = 0; i < 3; i++) {
      await inPage(page, (t) => {
        const id = 'spare' + Object.keys(t.session.store.root().sequences).length;
        t.session.store.commit([{ op: 'addSequence', sequence: { id, name: id, createdAt: 1 } }]);
        t.cmd.openSequence(id);
      });
    }
    const { path: deep } = await where(page);
    expect(deep).toHaveLength(6);
    const between = page.getByRole('button', { name: /^\d+ more$/ });
    await between.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(between).toHaveCount(0);
    await expect(page.locator('.crumbs__back')).toBeFocused();
    expect(await where(page)).toMatchObject({ path: deep.slice(0, 1) });
    for (const seq of deep.slice(1, 3)) await inPage(page, (t, seq) => t.cmd.openSequence(seq), seq);

    // Two levels at once, by the name; and from there one, by the button.
    await page.locator('.crumbs').getByRole('button', { name: 'Reel', exact: true }).click();
    expect(await where(page)).toMatchObject({ looking: all.Reel, path: [all.Reel] });
    // The name of the main timeline says where it leads, and the button beside it what it does.
    const words = page.locator('.tooltip');
    await page.locator('.crumbs').getByRole('button', { name: 'Main timeline', exact: true }).hover();
    await expect(words).toHaveText('Back to the main timeline');
    await page.locator('.crumbs__back').hover();
    await expect(words).toHaveText('Back to the timeline outside');
    await expect.poll(() => crumbs(page)).toEqual(['Main timeline', 'Reel']);
    await page.locator('.crumbs__back').click();
    expect(await where(page)).toMatchObject({ looking: MAIN, path: [] });
    // A fifth level is refused in words, and nothing is made.
    const deepest = Object.keys(await compounds(page)).length;
    await inPage(page, (t) => t.cmd.selectAll());
    await page.keyboard.press('Alt+g');
    await inPage(page, (t) => t.cmd.selectAll());
    await page.keyboard.press('Alt+g');
    await expect(toast(page, /4 deep/)).toBeVisible();
    expect(Object.keys(await compounds(page))).toHaveLength(deepest + 1);
    expect(problems(errors)).toEqual([]);
  });

  test('what is dropped while one is open lands inside, and markers and comments stay outside', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic } = await stage(page);
    await seek(page, 20);
    await page.keyboard.press('m');
    await expect(page.locator('.ruler .marker')).toHaveCount(1);

    await open(page, pic.id);
    await expect(page.locator('.crumbs')).toBeVisible();
    await expect(page.locator('.ruler .marker')).toHaveCount(0);
    // The ruler offers no marker here either, and still offers the range.
    await page.locator('.ruler').click({ button: 'right', position: { x: 200, y: 8 } });
    const offered = await entries(page);
    expect(offered).toContain('Mark in');
    expect(offered.filter((label) => /marker/i.test(label))).toEqual([]);
    await page.keyboard.press('Escape');
    // Captions are exported from the main timeline, so a track inside does not offer its own.
    await page
      .locator('.th[data-kind="video"]')
      .first()
      .click({ button: 'right', position: { x: 60, y: 6 } });
    const ofTrack = await entries(page);
    expect(ofTrack).toContain('Rename');
    expect(ofTrack.filter((label) => /captions/i.test(label))).toEqual([]);
    await page.keyboard.press('Escape');

    // A file from the pool, carried to frame 60 of the inside.
    const card = page.locator('.pool .asset[aria-label="red.webm"]');
    await carry(page, await gripOf(card), await at(page, 60, 'v1'));
    await expect(page.locator('.drag-ghost')).toBeVisible();
    await page.mouse.up();
    const inside = await laid(page, seq);
    expect(inside.filter((c) => c.startsWith('video@'))).toHaveLength(2);
    expect(await laid(page)).toEqual(['compound audio@0+40', 'compound video@0+40', 'solid@40+40']);

    // An effect carried from the library to a clip inside is on that clip; one carried to the
    // compound clip outside is on the whole of it.
    await page.locator('.lib__tabs').getByText('Effects').click();
    const effect = page.locator('.lib .fx').first();
    await carry(page, await gripOf(effect), await at(page, 15, 'v1'));
    await page.mouse.up();
    const effects = async (id: string) => {
      const p = await root(page);
      return (viewOf(p, seq).clips[id] ?? p.clips[id]).effects.length;
    };
    await expect.poll(() => effects('film')).toBe(1);
    expect(await effects(pic.id)).toBe(0);
    await page.keyboard.press('u');
    await expect(page.locator('.ruler .marker')).toHaveCount(1);
    await carry(page, await gripOf(effect), await at(page, 15, 'v1'));
    await page.mouse.up();
    await expect.poll(() => effects(pic.id)).toBe(1);
    expect(await effects('film')).toBe(1);
    await expect.poll(() => chips(page, pic.id)).toContain('effects');
    expect(problems(errors)).toEqual([]);
  });

  test('says of trouble inside what a file’s own clip says: a file that is gone, and sound that stops', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic, snd } = await stage(page);
    const files = Object.fromEntries(Object.values((await root(page)).assets).map((a) => [a.name, a.id]));

    // The decoder gave up half-way through the tone, as the mixer says it while the timeline plays.
    await inPage(
      page,
      (t, a) =>
        t.session.thumbs.heard(
          {
            clipId: a.clip,
            key: `${a.clip}/tone`,
            assetId: a.asset,
            reason: 'decode-error',
            lost: 'rest',
            at: 0.5,
            cause: 'EncodingError',
          },
          t.session.store.get(),
        ),
      { clip: snd.id, asset: files['tone.ogg'] },
    );
    await expect(clipOf(page, snd.id).locator('[data-chip="lost"]')).toHaveText('Sound stops');
    await expect(clipOf(page, snd.id)).toHaveAttribute('aria-label', /its sound stopped decoding at 0:00.15/);
    await expect.poll(() => chips(page, pic.id)).toEqual(['linked']);
    // Inside, the clip whose file it is says so itself.
    await open(page, snd.id);
    await expect(clipOf(page, 'tone')).toHaveAttribute('aria-label', /its sound stopped decoding at 0:00.15/);
    await page.keyboard.press('u');

    // The strip along the top of a clip too short for its name has the clip's colour, green, for as
    // long as nothing is missing.
    const strip = async (id: string) => {
      const [r, g] = await page.evaluate((id) => {
        const el = document.querySelector(`.clip[data-clip="${id}"]`)!;
        const canvas = el.closest('.lane')!.querySelector('canvas')!;
        const box = canvas.getBoundingClientRect();
        const clip = el.getBoundingClientRect();
        const scale = canvas.width / box.width;
        const at = Math.round((clip.left - box.left + clip.width / 2) * scale);
        return [...canvas.getContext('2d')!.getImageData(at, Math.round(8 * scale), 1, 1).data];
      }, id);
      return r > g ? 'red' : 'green';
    };
    const { ppf } = await inPage(page, (t) => t.ui.getState() as { ppf: number });
    await zoom(page, 0.5);
    await expect.poll(() => strip(pic.id)).toBe('green');

    // The film's file is taken out of the project by someone: the picture is offline, the sound is not.
    await commit(page, [{ op: 'removeAsset', id: files['red.webm'] }]);
    await expect.poll(() => strip(pic.id)).toBe('red');
    expect(await strip(snd.id)).toBe('green');
    await zoom(page, ppf);
    await expect(clipOf(page, pic.id).locator('[data-chip="offline"]')).toHaveText('Offline');
    await expect(clipOf(page, pic.id)).toHaveAttribute('aria-label', /media offline/);
    await expect.poll(() => chips(page, snd.id)).toEqual(['lost', 'linked']);
    expect(Object.keys((await root(page)).sequences)).toContain(seq);
    expect(problems(errors)).toEqual([]);
  });

  test('a clip that lost its track comes back on the timeline that is open', async ({ page }) => {
    const errors = trackErrors(page);
    await localProject(page);
    const { seq, pic } = await stage(page);
    const stray: Edit = {
      op: 'addClip',
      clip: makeClip('solid', 'no-such-track', { id: 'stray', start: 50, duration: 20 }),
    };
    await commit(page, [stray]);
    const notice = page.locator('.tl__lost');
    await expect(notice).toContainText('A clip has lost its track.');
    await open(page, pic.id);
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: 'Restore to a new track' }).click();
    await expect(notice).toHaveCount(0);
    expect(await laid(page, seq)).toEqual(['audio@0+40', 'solid@50+20', 'video@0+40']);
    await expect(clipOf(page, 'stray')).toBeVisible();
    // Taken back, it is lost again, and the main timeline offers the same.
    await page.keyboard.press('Control+z');
    await expect(notice).toBeVisible();
    await page.keyboard.press('u');
    await notice.getByRole('button', { name: 'Restore to a new track' }).click();
    await expect(notice).toHaveCount(0);
    expect(await laid(page)).toContain('solid@50+20');
    expect(await laid(page, seq)).toEqual(['audio@0+40', 'video@0+40']);
    expect(problems(errors)).toEqual([]);
  });

  test('someone else takes away the compound clips one is inside of, and the tracks outside are where they were left', async ({
    page,
    browser,
  }) => {
    const errors = trackErrors(page);
    await newProject(page);
    const meta = await inPage(page, (t) => t.session.getMeta() as { online: boolean; shared: boolean });
    test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
    const { seq, pic } = await stage(page);
    await manyTracks(page);
    await select(page, [pic.id]);
    await page.keyboard.press('Alt+g');
    const around = (await compounds(page))['Compound 2'];
    const [outer] = await halves(page, around);
    const kept = makeClip('solid', outer.trackId, { id: 'kept', start: 200, duration: 20 });
    await commit(page, [{ op: 'addClip', clip: kept }]);
    await select(page, []);
    const { page: b, close } = await joinedBy(page, browser, 'editor', 'kept');
    const errorsB = trackErrors(b);

    const top = await page.locator('.tl__body').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return (el.scrollTop -= 7);
    });
    expect(top).toBeGreaterThan(100);
    await expect.poll(() => scrolled(page)).toBe(Math.round(top));
    await open(page, outer.id);
    await open(page, pic.id);
    await expect.poll(async () => (await where(page)).looking).toBe(seq);
    expect(await scrolled(page)).toBe(0);
    await listen(page);
    // The outer one goes, and with it the way in. A notice says so, and nothing else does.
    await inPage(b, (t, around) => void t.cmd.deleteSequence(around), around);
    await b.getByRole('button', { name: 'Delete compound clip' }).click();
    await expect(page.locator('.crumbs')).toHaveCount(0);
    await expect(toast(page, 'You are back on the main timeline.')).toBeVisible();
    await expect.poll(() => scrolled(page)).toBe(Math.round(top));
    expect(await heard(page)).toEqual([]);
    expect(problems(errors)).toEqual([]);
    expect(problems(errorsB)).toEqual([]);
    await close();
  });

  test('someone else’s edits inside are seen on the clip as they are made, and their playhead only by who is there with them', async ({
    page,
    browser,
  }) => {
    const errors = trackErrors(page);
    await newProject(page);
    const meta = await inPage(page, (t) => t.session.getMeta() as { online: boolean; shared: boolean });
    test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
    await watchToasts(page);
    const { seq, pic, snd } = await stage(page);
    await commit(page, [
      {
        op: 'addClip',
        clip: makeClip('solid', pic.trackId, { id: 'far', start: 200, duration: 20 }),
      },
    ]);
    const { page: b, close } = await joinedBy(page, browser, 'editor', pic.id);
    const errorsB = trackErrors(b);
    await zoom(b, 6);
    const theirs = page.locator('.playhead--peer');
    await seek(b, 30);
    await expect(theirs).toHaveCount(1);
    await expect.poll(async () => hue(await painted(page, pic.id), 10, 230)).toBe('red');
    const heard = async (from: number, to: number) =>
      (await painted(page, snd.id)).slice(from, to).some((column) => column.ink > 0.12);
    await expect.poll(() => heard(10, 110)).toBe(true);
    await expect.poll(() => heard(130, 230)).toBe(true);

    // The other one goes in. Their playhead is a place on a timeline that is not open here.
    await open(b, pic.id);
    await expect(b.locator('.crumbs')).toBeVisible();
    await expect(theirs).toHaveCount(0);
    // Both are cut to half their length inside: the clip out here has its picture and its sound
    // for the first half, and stripes behind that.
    await commit(b, [
      { op: 'updateClip', id: 'film', patch: { duration: 20 } },
      { op: 'updateClip', id: 'tone', patch: { duration: 20 } },
    ]);
    await expect.poll(async () => hue(await painted(page, pic.id), 10, 110)).toBe('red');
    await expect.poll(async () => hue(await painted(page, pic.id), 130, 230)).toBe('other');
    await expect.poll(() => heard(130, 230)).toBe(false);
    expect(await heard(10, 110)).toBe(true);
    // Who edits inside has the clip they work on marked for those inside with them, and for no one else.
    await select(b, ['film']);
    await expect(clipOf(page, pic.id)).not.toHaveAttribute('data-peer', /.+/);

    // The owner goes in as well, and there is the other playhead, on the frame it is on there.
    await open(page, pic.id);
    await expect(theirs).toHaveCount(1);
    await b.keyboard.press('u');
    await expect(theirs).toHaveCount(0);
    await page.keyboard.press('u');
    await expect(theirs).toHaveCount(1);

    // A comment is on a frame of the main timeline, and so is its mark on the ruler.
    await inPage(page, (t) => {
      const u = t.session.getMeta().user;
      const by = { authorId: u.id, authorName: u.name, authorColor: u.color };
      t.session.review.add({ ...by, frame: 10, text: 'Here', x: null, y: null });
    });
    const marks = (on: typeof page) => on.locator('.ruler__comment');
    await expect(marks(page)).toHaveCount(1);
    await expect(marks(b)).toHaveCount(1);
    await open(b, pic.id);
    await expect(b.locator('.crumbs')).toBeVisible();
    await expect(marks(b)).toHaveCount(0);
    await expect(marks(page)).toHaveCount(1);

    await expectShows(page, 10, 'red');
    expect(await allSaid(page)).toEqual(['Imported 2 files']);
    expect(errors).toEqual([]);
    expect(errorsB).toEqual([]);
    await close();
  });
});
