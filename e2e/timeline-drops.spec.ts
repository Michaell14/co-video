import { expect, test, type Browser, type Page } from '@playwright/test';
import { importFixtures, newProject, noReloads } from './helpers';

/**
 * What the hand does on the timeline: where a drop goes in between the clips and where it replaces
 * them, what a drag does while somebody else works on the same clips, and files that come from the
 * computer straight onto the lanes.
 */

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The clips of a track in order, as the store has them. */
const clipsOn = (page: Page, label: string): Promise<any[]> =>
  page.evaluate((label) => {
    const p = (window as any).tandem.session.store.get();
    const name = (id: string) => `${p.tracks[id].kind === 'video' ? 'V' : 'A'}${p.tracks[id].order + 1}`;
    return (Object.values(p.clips) as any[])
      .filter((c) => name(c.trackId) === label)
      .sort((a, b) => a.start - b.start);
  }, label);

/** `name@start+duration` for every clip of a track, in order. */
const row = async (page: Page, label: string): Promise<string[]> =>
  (await clipsOn(page, label)).map((c) => `${c.name}@${c.start}+${c.duration}`);

/** The same of the preview of the drag in progress, or null when there is none. */
const shown = (page: Page, label: string): Promise<string[] | null> =>
  page.evaluate((label) => {
    const p = (window as any).tandem.ui.getState().preview;
    if (!p) return null;
    const name = (id: string) => `${p.tracks[id].kind === 'video' ? 'V' : 'A'}${p.tracks[id].order + 1}`;
    return (Object.values(p.clips) as any[])
      .filter((c) => name(c.trackId) === label)
      .sort((a, b) => a.start - b.start)
      .map((c) => `${c.name}@${c.start}+${c.duration}`);
  }, label);

const THREE = ['testsrc.mp4@0+120', 'testsrc.webm@120+120', 'testsrc.mp4@240+120'];

/** A new project with three shots of four seconds on V1 and their sound on A1, all of it in view. */
async function threeShots(page: Page, more: string[] = []): Promise<void> {
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4', 'testsrc.webm', ...more]);
  await page.evaluate(() => {
    const { session, cmd, ui } = (window as any).tandem;
    const assets = Object.values(session.store.get().assets) as any[];
    for (const name of ['testsrc.mp4', 'testsrc.webm', 'testsrc.mp4']) {
      cmd.addAsset(assets.find((a) => a.name === name));
    }
    cmd.zoomFit();
    // Away from every cut, so that nothing snaps to the playhead.
    cmd.seek(60);
    ui.getState().clearSelection();
  });
  await expect.poll(() => row(page, 'V1')).toEqual(THREE);
  await expect.poll(() => row(page, 'A1')).toEqual(THREE);
  await expect(page.locator('.clip')).toHaveCount(6);
}

const ppfOf = (page: Page): Promise<number> => page.evaluate(() => (window as any).tandem.ui.getState().ppf);

async function box(page: Page, selector: string): Promise<Box> {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`${selector} is not on screen`);
  return b;
}

const boxOf = (page: Page, id: string) => box(page, `.clip[data-clip="${id}"]`);

/** The lane of the track labelled V1, A2, … */
async function laneBox(page: Page, label: string): Promise<Box> {
  const index = await page
    .locator('.th__tag')
    .evaluateAll((els, label) => els.findIndex((e) => e.textContent === label), label);
  if (index < 0) throw new Error(`no track ${label}`);
  return box(page, `.lane >> nth=${index}`);
}

/** The point of the page over `frame` in the middle of a lane. */
async function at(page: Page, frame: number, label: string): Promise<[number, number]> {
  const lane = await laneBox(page, label);
  return [lane.x + frame * (await ppfOf(page)), lane.y + lane.height / 2];
}

/** Press at `from` and move to `to`, leaving the button down. */
async function dragTo(page: Page, from: [number, number], to: [number, number], steps = 10): Promise<void> {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  await page.mouse.move(to[0], to[1], { steps });
}

const card = async (page: Page, name: string): Promise<[number, number]> => {
  const b = await box(page, `.asset[aria-label="${name}"]`);
  return [b.x + 40, b.y + 30];
};

/** What the drag in progress says a drop would do. */
const mode = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.drop-mode')!;
    return getComputedStyle(el).visibility === 'visible' ? el.textContent : null;
  });

const selected = (page: Page): Promise<string[]> =>
  page.evaluate(() => [...(window as any).tandem.ui.getState().selection].sort());

const select = (page: Page, ids: string[]): Promise<void> =>
  page.evaluate((ids) => (window as any).tandem.ui.getState().select(ids), ids);

const commit = (page: Page, edits: unknown[]): Promise<void> =>
  page.evaluate((edits) => (window as any).tandem.session.store.commit(edits), edits);

const call = (page: Page, name: string, ...args: unknown[]): Promise<void> =>
  page.evaluate(([name, args]) => void (window as any).tandem.cmd[name as string](...(args as unknown[])), [
    name,
    args,
  ] as const);

const toast = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });

const setUi = (page: Page, patch: object): Promise<void> =>
  page.evaluate((patch) => (window as any).tandem.ui.getState().set(patch), patch);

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

const online = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const { online, shared } = (window as any).tandem.session.getMeta();
    return online && shared;
  });

test.describe('what the hand does on the timeline', () => {
  test.beforeEach(({ page }) => noReloads(page));

  test('a drop that begins on a cut goes in between, and with Ctrl it replaces', async ({ page }) => {
    await threeShots(page);
    const [first, second, third] = await clipsOn(page, 'V1');
    const from = await boxOf(page, third.id);
    const ppf = await ppfOf(page);
    const grip: [number, number] = [from.x + 30, from.y + 8];
    /** Where the pointer is when the third shot begins at `frame`. */
    const to = (frame: number): [number, number] => [grip[0] + (frame - 240) * ppf, grip[1]];

    // Held a few pixels from the first cut it snaps there, and the others are seen to make room.
    await dragTo(page, grip, [to(120)[0] + 4, grip[1]]);
    expect(await mode(page)).toBe('Insert');
    const between = ['testsrc.mp4@0+120', 'testsrc.mp4@120+120', 'testsrc.webm@240+120'];
    expect(await shown(page, 'V1')).toEqual(between);
    expect(await shown(page, 'A1')).toEqual(between);
    // Ctrl replaces instead, and says so while it is held.
    await page.keyboard.down('Control');
    await expect.poll(() => mode(page)).toBe('Overwrite');
    expect(await shown(page, 'V1')).toEqual(['testsrc.mp4@0+120', 'testsrc.mp4@120+120']);
    await page.keyboard.up('Control');
    await expect.poll(() => mode(page)).toBe('Insert');
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(between);
    expect(await row(page, 'A1')).toEqual(between);
    expect((await clipsOn(page, 'V1')).map((c) => c.id)).toEqual([first.id, third.id, second.id]);
    // Nothing is gone, so nothing is said, and it is one step back.
    await expect(toast(page, 'replaced')).toHaveCount(0);
    await call(page, 'undo');
    expect(await row(page, 'V1')).toEqual(THREE);
    await call(page, 'redo');
    expect(await row(page, 'A1')).toEqual(between);
    await call(page, 'undo');

    // Away from a cut the drop lies over what is there, as it always did.
    await dragTo(page, grip, to(60));
    expect(await mode(page)).toBeNull();
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(['testsrc.mp4@0+60', 'testsrc.mp4@60+120', 'testsrc.webm@180+60']);
    expect(await row(page, 'A1')).toEqual(await row(page, 'V1'));
    // Half of each is left: that is seen, and no notice is needed.
    await expect(toast(page, 'replaced')).toHaveCount(0);
    await call(page, 'undo');

    // With snapping off there is only the very frame, and Shift lets go of a cut that pulls.
    await page.keyboard.down('Shift');
    await dragTo(page, grip, [to(120)[0] + 6, grip[1]]);
    expect(await mode(page)).toBeNull();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.keyboard.up('Shift');
    expect(await row(page, 'V1')).toEqual(THREE);
  });

  test('a shot that is replaced is named, with a way back, and leaves no sound behind', async ({ page }) => {
    await threeShots(page);
    const [, second, third] = await clipsOn(page, 'V1');
    // The third shot on tracks of its own, as when two cameras are laid out one over the other.
    const tracks: Record<string, string> = await page.evaluate(() => {
      const p = (window as any).tandem.session.store.get();
      const of = (kind: string, order: number) =>
        (Object.values(p.tracks) as any[]).find((t) => t.kind === kind && t.order === order).id;
      return { v2: of('video', 1), a2: of('audio', 1) };
    });
    const sound = (await clipsOn(page, 'A1'))[2];
    await commit(page, [
      { op: 'updateClip', id: third.id, patch: { trackId: tracks.v2, start: 300 } },
      { op: 'updateClip', id: sound.id, patch: { trackId: tracks.a2, start: 300 } },
    ]);
    await expect.poll(() => row(page, 'V2')).toEqual(['testsrc.mp4@300+120']);
    const ppf = await ppfOf(page);
    const from = await boxOf(page, third.id);
    const v1 = await laneBox(page, 'V1');
    const target: [number, number] = [from.x + 30 - 180 * ppf, v1.y + v1.height / 2];

    // Over the second shot: the picture takes its place, and so does the sound, on its track.
    await page.keyboard.down('Control');
    await dragTo(page, [from.x + 30, from.y + 8], target);
    await page.mouse.up();
    await page.keyboard.up('Control');
    const replaced = ['testsrc.mp4@0+120', 'testsrc.mp4@120+120'];
    expect(await row(page, 'V1')).toEqual(replaced);
    expect(await row(page, 'A1')).toEqual(replaced);
    expect(await row(page, 'A2')).toEqual([]);
    const notice = toast(page, '“testsrc.webm” was replaced.');
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: 'Undo' }).click();
    expect(await row(page, 'V1')).toEqual(THREE.slice(0, 2));
    expect(await row(page, 'A1')).toEqual(THREE.slice(0, 2));
    expect(await row(page, 'V2')).toEqual(['testsrc.mp4@300+120']);
    expect(await row(page, 'A2')).toEqual(['testsrc.mp4@300+120']);
    expect((await clipsOn(page, 'V1'))[1].id).toBe(second.id);

    // The way back is for this drop. Once something else has been done it does not take that back.
    await page.keyboard.down('Control');
    await dragTo(page, [from.x + 30, from.y + 8], target);
    await page.mouse.up();
    await page.keyboard.up('Control');
    await expect(notice).toBeVisible();
    await commit(page, [{ op: 'updateClip', id: third.id, patch: { opacity: 0.5 } }]);
    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(toast(page, 'Something was changed after that. Undo it first.')).toBeVisible();
    expect(await row(page, 'V1')).toEqual(replaced);
    expect((await clipsOn(page, 'V1'))[1].opacity).toBe(0.5);
  });

  test('ripple editing makes room wherever it is dropped, and closes the place it came from', async ({
    page,
  }) => {
    await threeShots(page, ['tone.ogg']);
    await page.getByRole('button', { name: 'Ripple editing' }).click();
    // A file from the pool over the middle of the first shot: the shot opens for it.
    await dragTo(page, await card(page, 'testsrc.webm'), await at(page, 40, 'V1'), 14);
    await expect.poll(() => mode(page)).toBe('Insert');
    await page.mouse.up();
    const opened = [
      'testsrc.mp4@0+40',
      'testsrc.webm@40+120',
      'testsrc.mp4@160+80',
      'testsrc.webm@240+120',
      'testsrc.mp4@360+120',
    ];
    expect(await row(page, 'V1')).toEqual(opened);
    expect(await row(page, 'A1')).toEqual(opened);
    await call(page, 'undo');

    // Music on a track of its own is in nobody's way, and nothing moves for it.
    await dragTo(page, await card(page, 'tone.ogg'), await at(page, 40, 'A2'), 14);
    expect(await mode(page)).toBeNull();
    await page.mouse.up();
    expect(await row(page, 'A2')).toEqual(['tone.ogg@40+90']);
    expect(await row(page, 'V1')).toEqual(THREE);
    await call(page, 'undo');

    // The first shot, taken past the end: the others close up behind it.
    const [first] = await clipsOn(page, 'V1');
    const from = await boxOf(page, first.id);
    const ppf = await ppfOf(page);
    await dragTo(page, [from.x + 30, from.y + 8], [from.x + 30 + 360 * ppf, from.y + 8]);
    await page.mouse.up();
    const last = ['testsrc.webm@0+120', 'testsrc.mp4@120+120', 'testsrc.mp4@240+120'];
    expect(await row(page, 'V1')).toEqual(last);
    expect(await row(page, 'A1')).toEqual(last);
    expect((await clipsOn(page, 'V1'))[2].id).toBe(first.id);
    await call(page, 'undo');
    expect(await row(page, 'V1')).toEqual(THREE);
  });

  test('several files go in one after another, in one step, and show all of it before', async ({ page }) => {
    await threeShots(page, ['tone.ogg']);
    await page.locator('.asset[aria-label="testsrc.webm"]').click();
    await page.locator('.asset[aria-label="testsrc.mp4"]').click({ modifiers: ['Control'] });
    await dragTo(page, await card(page, 'testsrc.webm'), await at(page, 121, 'V1'), 14);
    await expect(page.locator('.drag-ghost')).toHaveText('2 files');
    await expect.poll(() => mode(page)).toBe('Insert');
    const placed = [
      'testsrc.mp4@0+120',
      'testsrc.webm@120+120',
      'testsrc.mp4@240+120',
      'testsrc.webm@360+120',
      'testsrc.mp4@480+120',
    ];
    expect(await shown(page, 'V1')).toEqual(placed);
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(placed);
    expect(await row(page, 'A1')).toEqual(placed);
    expect(await selected(page)).toHaveLength(4);
    await call(page, 'undo');
    expect(await row(page, 'V1')).toEqual(THREE);
    expect(await row(page, 'A1')).toEqual(THREE);
  });

  test('Ctrl on a clip that is selected takes it out when it is a click and moves it when it is a drag', async ({
    page,
  }) => {
    await threeShots(page);
    const [first, , third] = await clipsOn(page, 'V1');
    const sounds = await clipsOn(page, 'A1');
    const all = [first.id, sounds[0].id, third.id, sounds[2].id];
    await select(page, all);
    const from = await boxOf(page, third.id);
    const grip: [number, number] = [from.x + 30, from.y + 8];
    // A click takes the shot that is pressed out of the selection, with its sound.
    await page.keyboard.down('Control');
    await page.mouse.click(...grip);
    expect(await selected(page)).toEqual([first.id, sounds[0].id].sort());
    await page.mouse.click(...grip);
    expect(await selected(page)).toEqual([...all].sort());

    // A drag takes everything that is selected along, and nothing falls out of the selection.
    const ppf = await ppfOf(page);
    await dragTo(page, grip, [grip[0] - 118 * ppf, grip[1]]);
    expect(await selected(page)).toEqual([...all].sort());
    expect(await mode(page)).toBe('Insert');
    await page.mouse.up();
    await page.keyboard.up('Control');
    expect(await selected(page)).toEqual([...all].sort());

    // Shift does the same with a click, and a drag that is given up leaves the selection too.
    await call(page, 'undo');
    await select(page, all);
    await page.keyboard.down('Shift');
    await dragTo(page, grip, [grip[0] + 60, grip[1]]);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await selected(page)).toEqual([...all].sort());
    await page.mouse.click(...grip);
    await page.keyboard.up('Shift');
    expect(await selected(page)).toEqual([first.id, sounds[0].id].sort());
    expect(await row(page, 'V1')).toEqual(THREE);
  });

  test('a copy goes in on a cut and stays the same clip while it is held', async ({ page }) => {
    await threeShots(page);
    const [first] = await clipsOn(page, 'V1');
    const from = await boxOf(page, first.id);
    const ppf = await ppfOf(page);
    await page.keyboard.down('Alt');
    await dragTo(page, [from.x + 30, from.y + 8], [from.x + 30 + 121 * ppf, from.y + 8]);
    expect(await mode(page)).toBe('Insert a copy');
    const fresh = () =>
      page.evaluate(() => {
        const { ui, session } = (window as any).tandem;
        const p = session.store.get();
        return Object.keys(ui.getState().preview.clips).filter((id) => !p.clips[id]);
      });
    const ids = await fresh();
    expect(ids).toHaveLength(2);
    await page.mouse.move(from.x + 30 + 60 * ppf, from.y + 8, { steps: 4 });
    expect(await mode(page)).toBe('Duplicate');
    expect(await fresh()).toEqual(ids);
    await page.mouse.move(from.x + 30 + 121 * ppf, from.y + 8, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    const copied = [
      'testsrc.mp4@0+120',
      'testsrc.mp4@120+120',
      'testsrc.webm@240+120',
      'testsrc.mp4@360+120',
    ];
    expect(await row(page, 'V1')).toEqual(copied);
    expect(await row(page, 'A1')).toEqual(copied);
    expect(await selected(page)).toEqual([...ids].sort());
    await call(page, 'undo');
    expect(await row(page, 'V1')).toEqual(THREE);
  });

  test('a transition dropped on the very cut lands there', async ({ page }) => {
    await threeShots(page);
    await page.getByRole('tab', { name: 'Transitions' }).click();
    const tile = (await page.locator('.fx', { hasText: 'Cross Dissolve' }).first().boundingBox())!;
    const [x, y] = await at(page, 120, 'V1');
    const [, second] = await clipsOn(page, 'V1');
    await dragTo(page, [tile.x + tile.width / 2, tile.y + 20], [x, y], 14);
    await expect(page.locator(`.clip[data-clip="${second.id}"]`)).toHaveAttribute('data-hint', 'in');
    await page.mouse.up();
    const after = (await clipsOn(page, 'V1')).map((c) => [c.transIn?.type ?? null, c.transOut?.type ?? null]);
    expect(after).toEqual([
      [null, null],
      ['crossDissolve', null],
      [null, null],
    ]);
    // Past the last frame of the row there is no clip, and nothing happens.
    const [end] = await at(page, 380, 'V1');
    await dragTo(page, [tile.x + tile.width / 2, tile.y + 20], [end, y], 14);
    await page.mouse.up();
    expect((await clipsOn(page, 'V1')).filter((c) => c.transIn || c.transOut)).toHaveLength(1);
  });

  test('a drag goes by where the clip is, and not by where it was when it was taken', async ({ page }) => {
    await threeShots(page);
    const [first, second, third] = await clipsOn(page, 'V1');
    const sounds = await clipsOn(page, 'A1');
    // Small enough that nothing below comes near the edge of the lanes, where they would scroll.
    const ppf = 1.5;
    await setUi(page, { snapping: false, ppf });
    const from = await boxOf(page, third.id);
    const grip: [number, number] = [from.x + 30, from.y + 8];
    const starts = () =>
      page.evaluate((id) => (window as any).tandem.ui.getState().preview?.clips[id].start, third.id);

    // Moved: somebody closes a gap before the clip that is held. It stays under the pointer.
    await dragTo(page, grip, [grip[0] + 200 * ppf, grip[1]]);
    expect(await starts()).toBe(440);
    await commit(page, [
      { op: 'updateClip', id: third.id, patch: { start: 200 } },
      { op: 'updateClip', id: sounds[2].id, patch: { start: 200 } },
      { op: 'updateClip', id: second.id, patch: { duration: 80 } },
      { op: 'updateClip', id: sounds[1].id, patch: { duration: 80 } },
    ]);
    // At once, with the pointer standing still.
    expect(await starts()).toBe(440);
    await page.mouse.up();
    const moved = ['testsrc.mp4@0+120', 'testsrc.webm@120+80', 'testsrc.mp4@440+120'];
    expect(await row(page, 'V1')).toEqual(moved);
    expect(await row(page, 'A1')).toEqual(moved);
    await call(page, 'undo');
    await call(page, 'undo');
    expect(await row(page, 'V1')).toEqual(THREE);

    // Trimmed: the edge goes to where the pointer is, wherever the clip has been taken meanwhile.
    const b = await boxOf(page, third.id);
    await dragTo(page, [b.x + b.width - 2, b.y + 40], [b.x + b.width - 2 - 40 * ppf, b.y + 40]);
    await commit(page, [
      { op: 'updateClip', id: third.id, patch: { start: 250 } },
      { op: 'updateClip', id: sounds[2].id, patch: { start: 250 } },
    ]);
    await page.mouse.up();
    expect((await row(page, 'V1'))[2]).toBe('testsrc.mp4@250+70');
    expect((await row(page, 'A1'))[2]).toBe('testsrc.mp4@250+70');
    await call(page, 'undo');
    await call(page, 'undo');

    // Slipped: the clip shows what the pointer has asked for, and not that and somebody else's.
    await commit(
      page,
      [first, sounds[0]].map((c) => ({ op: 'updateClip', id: c.id, patch: { duration: 60 } })),
    );
    await page.keyboard.press('y');
    const s = await boxOf(page, first.id);
    await dragTo(page, [s.x + 60, s.y + 30], [s.x + 60 - 30 * ppf, s.y + 30]);
    await commit(
      page,
      [first, sounds[0]].map((c) => ({ op: 'updateClip', id: c.id, patch: { sourceIn: 0.5 } })),
    );
    await page.mouse.up();
    expect((await clipsOn(page, 'V1'))[0].sourceIn).toBeCloseTo(1, 2);
    expect((await clipsOn(page, 'A1'))[0].sourceIn).toBeCloseTo(1, 2);
  });

  test('what somebody else does to a clip that is held ends the drag with a word', async ({
    page,
    browser,
  }) => {
    await threeShots(page);
    test.skip(!(await online(page)), 'no collaboration server, or it is not taking new projects');
    const { other, close } = await joined(page, browser, 'editor');
    const [first, second, third] = await clipsOn(page, 'V1');
    const ppf = 1.5;
    await setUi(page, { snapping: false, ppf });
    const lock = (locked: boolean) =>
      commit(other, [{ op: 'updateTrack', id: first.trackId, patch: { locked } }]);
    const drag = async (id: string, by: number, edge = false) => {
      const b = await boxOf(page, id);
      const x = edge ? b.x + b.width - 2 : b.x + 30;
      const y = edge ? b.y + 40 : b.y + 8;
      await dragTo(page, [x, y], [x + by * ppf, y]);
      await expect.poll(() => shown(page, 'V1')).not.toBeNull();
    };

    // Locked while it is moved: it goes back to where it was, and the reason is said.
    await drag(third.id, 90);
    await lock(true);
    await expect(toast(page, 'V1 is locked now. Nothing was changed.')).toBeVisible();
    expect(await shown(page, 'V1')).toBeNull();
    await page.mouse.move(700, 500);
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(THREE);
    await lock(false);
    await expect.poll(() => page.locator('.lane[data-locked="true"]').count()).toBe(0);

    // Taken away while it is trimmed.
    await drag(third.id, -40, true);
    await other.evaluate((id) => {
      const { ui, cmd } = (window as any).tandem;
      ui.getState().select([id]);
      cmd.delete();
    }, third.id);
    await expect(
      toast(page, '“testsrc.mp4” is no longer on this timeline. Nothing was changed.'),
    ).toBeVisible();
    expect(await shown(page, 'V1')).toBeNull();
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(THREE.slice(0, 2));

    // The cut that is rolled is one no longer, because the clip behind it was moved away. That clip
    // begins a second into its file, so that there is something for the roll to show.
    const [, sound] = await clipsOn(page, 'A1');
    const behind = (patch: object) =>
      commit(
        other,
        [second, sound].map((c) => ({ op: 'updateClip', id: c.id, patch })),
      );
    await behind({ sourceIn: 1, duration: 90 });
    await expect.poll(() => row(page, 'A1')).toEqual(['testsrc.mp4@0+120', 'testsrc.webm@120+90']);
    await page.keyboard.down('Control');
    await drag(first.id, -20, true);
    expect(await shown(page, 'V1')).toEqual(['testsrc.mp4@0+100', 'testsrc.webm@100+110']);
    await behind({ start: 200 });
    await expect(toast(page, 'That cut is no longer there. Nothing was changed.')).toBeVisible();
    await page.mouse.up();
    await page.keyboard.up('Control');
    expect(await row(page, 'V1')).toEqual(['testsrc.mp4@0+120', 'testsrc.webm@200+90']);

    // A press that has not gone anywhere is let go of without a word.
    const said = await page.locator('.toast').count();
    const b = await boxOf(page, first.id);
    await page.mouse.move(b.x + 30, b.y + 8);
    await page.mouse.down();
    await lock(true);
    await expect.poll(() => page.locator('.lane[data-locked="true"]').count()).toBe(1);
    await page.mouse.up();
    expect(await page.locator('.toast').count()).toBeLessThanOrEqual(said);
    await close();
  });
});
