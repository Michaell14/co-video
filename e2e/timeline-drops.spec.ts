import { expect, test, type Browser, type JSHandle, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURES, importFixtures, newProject, noReloads, timelineHeight } from './helpers';
import { shot } from './people';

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
  const scrolled = await page.evaluate(() => (window as any).tandem.ui.getState().scrollX);
  return [lane.x + frame * (await ppfOf(page)) - scrolled, lane.y + lane.height / 2];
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
async function joined(page: Page, browser: Browser, role: 'editor' | 'commenter' | 'viewer') {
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

const TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  ogg: 'audio/ogg',
  png: 'image/png',
  cube: '',
};

/** Files as the browser carries them when they are dragged in from the computer. */
const fromComputer = (page: Page, names: string[]): Promise<JSHandle<DataTransfer>> =>
  page.evaluateHandle(
    (files) => {
      const carried = new DataTransfer();
      for (const { name, type, data } of files) {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        carried.items.add(new File([bytes], name, { type }));
      }
      return carried;
    },
    names.map((name) => ({
      name,
      type: TYPES[name.split('.').pop()!],
      data: readFileSync(join(FIXTURES, name)).toString('base64'),
    })),
  );

/** One event of such a drag, which the browser sends to what is under the pointer. */
const carry = (
  page: Page,
  type: 'dragenter' | 'dragover' | 'dragleave' | 'drop',
  files: JSHandle<DataTransfer>,
  [x, y]: [number, number],
  ctrlKey = false,
): Promise<void> =>
  page.evaluate(
    ({ type, files, x, y, ctrlKey }) => {
      const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, ctrlKey };
      document.elementFromPoint(x, y)!.dispatchEvent(new DragEvent(type, { ...init, dataTransfer: files }));
    },
    { type, files, x, y, ctrlKey },
  );

const assets = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (Object.values((window as any).tandem.session.store.get().assets) as any[]).map((a) => a.name).sort(),
  );

/** The labels of the lanes that show where files would be laid down. */
const targets = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('.lane')).flatMap((lane, i) =>
      lane.hasAttribute('data-target') ? [document.querySelectorAll('.th__tag')[i].textContent!] : [],
    ),
  );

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
    expect(await mode(page)).toBe('Overwrite');
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(['testsrc.mp4@0+60', 'testsrc.mp4@60+120', 'testsrc.webm@180+60']);
    expect(await row(page, 'A1')).toEqual(await row(page, 'V1'));
    // Half of each is left: that is seen, and no notice is needed.
    await expect(toast(page, 'replaced')).toHaveCount(0);
    await call(page, 'undo');

    // With snapping off there is only the very frame, and Shift lets go of a cut that pulls.
    await page.keyboard.down('Shift');
    await dragTo(page, grip, [to(120)[0] + 6, grip[1]]);
    expect(await mode(page)).toBe('Overwrite');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.keyboard.up('Shift');
    expect(await row(page, 'V1')).toEqual(THREE);
  });

  test('the first thing on an empty timeline begins at its start, wherever it is dropped', async ({
    page,
  }) => {
    await newProject(page);
    await importFixtures(page, ['testsrc.mp4']);
    const from = await card(page, 'testsrc.mp4');
    const lane = await laneBox(page, 'V1');
    const middle: [number, number] = [lane.x + lane.width / 2, lane.y + lane.height / 2];
    await dragTo(page, from, middle);
    expect(await shown(page, 'V1')).toEqual(['testsrc.mp4@0+120']);
    await page.mouse.up();
    await expect.poll(() => row(page, 'V1')).toEqual(['testsrc.mp4@0+120']);
    await call(page, 'undo');
    const files = await fromComputer(page, ['testsrc.webm']);
    await carry(page, 'dragenter', files, middle);
    await carry(page, 'dragover', files, middle);
    await carry(page, 'drop', files, middle);
    await expect.poll(() => row(page, 'V1')).toEqual(['testsrc.webm@0+120']);
    await call(page, 'undo');
    await expect.poll(() => row(page, 'V1')).toEqual([]);

    // Somebody who has set a marker has planned where things go.
    await page.evaluate(() =>
      (window as any).tandem.session.store.commit([
        { op: 'setMarker', marker: { id: 'beat', frame: 60, label: '', color: '#ff0000' } },
      ]),
    );
    await dragTo(page, from, await at(page, 60, 'V1'));
    expect(await shown(page, 'V1')).toEqual(['testsrc.mp4@60+120']);
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });

  test('what will happen stands beside the pointer, clear of the name of what is carried', async ({
    page,
  }) => {
    await threeShots(page);
    const apart = async (): Promise<void> => {
      const [name, words] = [await box(page, '.drag-ghost'), await box(page, '.drop-mode')];
      expect(words.y >= name.y + name.height || words.y + words.height <= name.y).toBe(true);
    };
    const from = await card(page, 'testsrc.webm');
    await dragTo(page, from, await at(page, 120, 'V1'));
    expect(await mode(page)).toBe('Insert');
    await apart();
    // Over a part of a shot, which would lose it.
    const [x, y] = await at(page, 30, 'V1');
    await page.mouse.move(x, y, { steps: 4 });
    expect(await mode(page)).toBe('Overwrite');
    await expect(page.locator('.drop-mode')).toHaveAttribute('data-or', /^(Ctrl|⌘) inserts$/);
    await apart();
    await page.keyboard.down('ControlOrMeta');
    await expect.poll(() => mode(page)).toBe('Insert');
    await page.keyboard.up('ControlOrMeta');
    // And over a sound track, the last one in view, where the words go above the pointer.
    const last = await page.locator('.th__tag').last().textContent();
    const [x2, y2] = await at(page, 30, last!);
    await page.mouse.move(x2, y2, { steps: 4 });
    if (await mode(page)) await apart();
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });

  test('a song that is dropped on the sound of the film goes to a track of its own', async ({ page }) => {
    await threeShots(page, ['tone.ogg']);
    const from = await card(page, 'tone.ogg');
    const film = async () => {
      expect(await shown(page, 'V1')).toEqual(THREE);
      expect(await shown(page, 'A1')).toEqual(THREE);
    };
    // Exactly at a cut, where a shot would go in between. The lane it goes to shows it meanwhile.
    await dragTo(page, from, await at(page, 120, 'A1'));
    expect(await mode(page)).toBe('Add on a free track');
    await expect(page.locator('.drop-mode')).toHaveAttribute('data-or', 'Ctrl overwrites');
    await film();
    expect(await shown(page, 'A2')).toEqual(['tone.ogg@120+90']);
    // The key replaces what is under the pointer, and lets go of that again.
    await page.keyboard.down('Control');
    await expect.poll(() => mode(page)).toBe('Overwrite');
    expect(await shown(page, 'A1')).toEqual([
      'testsrc.mp4@0+120',
      'tone.ogg@120+90',
      'testsrc.webm@210+30',
      'testsrc.mp4@240+120',
    ]);
    await page.keyboard.up('Control');
    await expect.poll(() => mode(page)).toBe('Add on a free track');
    await page.mouse.up();
    expect([await row(page, 'V1'), await row(page, 'A1')]).toEqual([THREE, THREE]);
    expect(await row(page, 'A2')).toEqual(['tone.ogg@120+90']);

    // In the middle of a shot, with the next track taken as well: a new one, and one alone.
    const lanes = await page.locator('.lane').count();
    const [near, there] = [await at(page, 140, 'A1'), await at(page, 160, 'A1')];
    await dragTo(page, from, near);
    await page.mouse.move(...there, { steps: 5 });
    expect(await mode(page)).toBe('Add on a new track');
    await film();
    expect(await shown(page, 'A3')).toEqual(['tone.ogg@160+90']);
    await expect(page.locator('.lane')).toHaveCount(lanes + 1);
    // It is brought into view, and leaves with what was to lie on it.
    await expect(page.locator('.lane').last()).toBeInViewport({ ratio: 0.9 });
    await page.mouse.move(...from, { steps: 5 });
    await expect(page.locator('.lane')).toHaveCount(lanes);
    await page.mouse.move(...there, { steps: 5 });
    await page.mouse.up();
    expect([await row(page, 'V1'), await row(page, 'A1')]).toEqual([THREE, THREE]);
    expect(await row(page, 'A3')).toEqual(['tone.ogg@160+90']);
    await expect(page.locator('.lane')).toHaveCount(lanes + 1);
    await expect(page.locator('.toast')).toHaveCount(0);
    await call(page, 'undo');
    await expect(page.locator('.lane')).toHaveCount(lanes);

    // From the computer it is the same.
    const files = await fromComputer(page, ['tone.ogg']);
    const cut = await at(page, 120, 'A1');
    await carry(page, 'dragenter', files, cut);
    await carry(page, 'dragover', files, cut);
    expect(await mode(page)).toBe('Add on a free track');
    await carry(page, 'drop', files, cut);
    await expect.poll(() => row(page, 'A3')).toEqual(['tone.ogg@120+90']);
    expect([await row(page, 'V1'), await row(page, 'A1')]).toEqual([THREE, THREE]);
  });

  test('pieces of a voice change places on their own track, and nothing else moves', async ({
    page,
    browser,
  }) => {
    await threeShots(page, ['tone.ogg']);
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      const voice = (Object.values(session.store.get().assets) as any[]).find((a) => a.name === 'tone.ogg');
      const of = (order: number) =>
        (Object.values(session.store.get().tracks) as any[]).find(
          (t) => t.kind === 'audio' && t.order === order,
        ).id;
      [2, 1, 3].forEach((seconds, i) =>
        cmd.addAsset(voice, { frame: [30, 90, 120][i], sourceOut: seconds, audioTrackId: of(1) }),
      );
      cmd.seek(60);
    });
    const before = ['tone.ogg@30+60', 'tone.ogg@90+30', 'tone.ogg@120+90'];
    expect(await row(page, 'A2')).toEqual(before);
    const second = (await online(page)) ? await joined(page, browser, 'editor') : null;
    const [a, b, c] = await clipsOn(page, 'A2');

    // The last one is taken to the cut between the first two.
    const ppf = await ppfOf(page);
    const held = await boxOf(page, c.id);
    const grip: [number, number] = [held.x + 30, held.y + 8];
    await dragTo(page, grip, [grip[0] - 30 * ppf + 3, grip[1]]);
    expect(await mode(page)).toBe('Insert');
    const swapped = ['tone.ogg@30+60', 'tone.ogg@90+90', 'tone.ogg@180+30'];
    expect(await shown(page, 'A2')).toEqual(swapped);
    expect([await shown(page, 'V1'), await shown(page, 'A1')]).toEqual([THREE, THREE]);
    await page.mouse.up();
    expect((await clipsOn(page, 'A2')).map((x) => x.id)).toEqual([a.id, c.id, b.id]);
    expect([await row(page, 'V1'), await row(page, 'A1')]).toEqual([THREE, THREE]);
    if (second) {
      await expect.poll(() => row(second.other, 'A2')).toEqual(swapped);
      expect(await row(second.other, 'V1')).toEqual(THREE);
    }
    await call(page, 'undo');
    expect(await row(page, 'A2')).toEqual(before);

    // Into the middle of another it goes to a track of its own, and back when somebody makes room.
    await dragTo(page, grip, [grip[0] - 60 * ppf, grip[1]]);
    expect(await mode(page)).toBe('Move to a new track');
    expect(await shown(page, 'A3')).toEqual(['tone.ogg@60+90']);
    if (second) {
      const ids = [a.id, b.id];
      await second.other.evaluate(
        (ids) => (window as any).tandem.session.store.commit(ids.map((id) => ({ op: 'removeClip', id }))),
        ids,
      );
      await expect.poll(() => shown(page, 'A2')).toEqual(['tone.ogg@60+90']);
      expect(await mode(page)).toBeNull();
      await expect(page.locator('.lane')).toHaveCount(4);
      await page.mouse.up();
      expect(await row(page, 'A2')).toEqual(['tone.ogg@60+90']);
      await second.close();
    } else await page.mouse.up();
  });

  test('music and a title across the place stay whole, in the preview and for everybody', async ({
    page,
    browser,
  }) => {
    await threeShots(page, ['tone.ogg']);
    // Both lie across the first cut, on tracks of their own, and are linked to nothing.
    await page.evaluate(() => {
      const { session, cmd } = (window as any).tandem;
      const of = (kind: string) =>
        (Object.values(session.store.get().tracks) as any[]).find((t) => t.kind === kind && t.order === 1).id;
      const music = (Object.values(session.store.get().assets) as any[]).find((a) => a.name === 'tone.ogg');
      cmd.addAsset(music, { frame: 75, trackId: of('audio') });
      cmd.seek(90);
      cmd.addText({ content: 'Across' });
      const title = (Object.values(session.store.get().clips) as any[]).find((c) => c.text);
      session.store.commit([
        { op: 'updateClip', id: title.id, patch: { trackId: of('video'), start: 90, duration: 100 } },
      ]);
      cmd.seek(60);
    });
    const music = ['tone.ogg@75+90'];
    const title = await row(page, 'V2');
    expect(await row(page, 'A2')).toEqual(music);
    expect(title).toHaveLength(1);
    expect(title[0]).toMatch(/@90\+100$/);
    const second = (await online(page)) ? await joined(page, browser, 'editor') : null;
    const everybody = second ? [page, second.other] : [page];

    // One of the shots is brought to the cut.
    const [, , third] = await clipsOn(page, 'V1');
    const from = await boxOf(page, third.id);
    const x = from.x + 30 - 120 * (await ppfOf(page));
    await dragTo(page, [from.x + 30, from.y + 8], [x + 3, from.y + 8]);
    expect(await mode(page)).toBe('Insert');
    const between = ['testsrc.mp4@0+120', 'testsrc.mp4@120+120', 'testsrc.webm@240+120'];
    expect(await shown(page, 'V1')).toEqual(between);
    expect([await shown(page, 'A2'), await shown(page, 'V2')]).toEqual([music, title]);
    await shot(page, 'music-stays-held');
    await page.mouse.up();
    for (const person of everybody) {
      await expect.poll(() => row(person, 'V1')).toEqual(between);
      expect(await row(person, 'A1')).toEqual(between);
      expect([await row(person, 'A2'), await row(person, 'V2')]).toEqual([music, title]);
      await shot(person, `music-stays-${person === page ? 'dropped' : 'at-the-other'}`);
    }
    await call(page, 'undo');
    expect([await row(page, 'V1'), await row(page, 'A2')]).toEqual([THREE, music]);

    // A file from the pool, by the hand and by the key.
    const opened = [THREE[0], 'testsrc.webm@120+120', 'testsrc.webm@240+120', 'testsrc.mp4@360+120'];
    const cut = await at(page, 121, 'V1');
    await dragTo(page, await card(page, 'testsrc.webm'), cut, 14);
    expect(await mode(page)).toBe('Insert');
    expect(await shown(page, 'V1')).toEqual(opened);
    expect([await shown(page, 'A2'), await shown(page, 'V2')]).toEqual([music, title]);
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(opened);
    expect([await row(page, 'A2'), await row(page, 'V2')]).toEqual([music, title]);
    await call(page, 'undo');
    await page.locator('.asset[aria-label="testsrc.webm"]').dblclick();
    await expect(page.locator('.source')).toBeVisible();
    await call(page, 'seek', 120);
    await page.keyboard.press('F9');
    for (const person of everybody) {
      await expect.poll(() => row(person, 'V1')).toEqual(opened);
      expect(await row(person, 'A1')).toEqual(opened);
      expect([await row(person, 'A2'), await row(person, 'V2')]).toEqual([music, title]);
    }
    await second?.close();
  });

  test('a shot that goes in where S cut everything leaves no hole in the music', async ({ page }) => {
    await threeShots(page, ['tone.ogg']);
    await page.evaluate(() => {
      const { session, cmd, ui } = (window as any).tandem;
      const { assets, tracks } = session.store.get();
      const music = (Object.values(assets) as any[]).find((a) => a.name === 'tone.ogg');
      const a2 = (Object.values(tracks) as any[]).find((t) => t.kind === 'audio' && t.order === 1);
      cmd.addAsset(music, { frame: 150, trackId: a2.id });
      ui.getState().clearSelection();
      cmd.seek(180);
    });
    await page.keyboard.press('s');
    // S goes through the shot, its sound and the music under it.
    const halves = ['testsrc.webm@120+60', 'testsrc.webm@180+60'];
    expect(await row(page, 'V1')).toEqual([THREE[0], ...halves, THREE[2]]);
    const music = ['tone.ogg@150+30', 'tone.ogg@180+60'];
    expect(await row(page, 'A2')).toEqual(music);
    await call(page, 'seek', 60);

    await dragTo(page, await card(page, 'testsrc.mp4'), await at(page, 181, 'V1'), 14);
    expect(await mode(page)).toBe('Insert');
    const between = [
      THREE[0],
      halves[0],
      'testsrc.mp4@180+120',
      'testsrc.webm@300+60',
      'testsrc.mp4@360+120',
    ];
    expect(await shown(page, 'V1')).toEqual(between);
    expect(await shown(page, 'A2')).toEqual(music);
    await shot(page, 'cut-music-stays-held');
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(between);
    expect(await row(page, 'A1')).toEqual(between);
    expect(await row(page, 'A2')).toEqual(music);
    await call(page, 'undo');
    expect(await row(page, 'V1')).toEqual([THREE[0], ...halves, THREE[2]]);
    expect(await row(page, 'A2')).toEqual(music);
  });

  test('a shot that goes in before the first one leaves the music at the start of the film', async ({
    page,
  }) => {
    await threeShots(page, ['tone.ogg']);
    // Music that is heard on past the first shot, which is cut down for that.
    await page.evaluate(() => {
      const { session, cmd, ui } = (window as any).tandem;
      const { assets, tracks, clips } = session.store.get();
      const music = (Object.values(assets) as any[]).find((a) => a.name === 'tone.ogg');
      const a2 = (Object.values(tracks) as any[]).find((t) => t.kind === 'audio' && t.order === 1);
      const first = (Object.values(clips) as any[]).filter((c) => c.start === 0);
      session.store.commit(first.map((c) => ({ op: 'updateClip', id: c.id, patch: { duration: 60 } })));
      cmd.addAsset(music, { frame: 0, trackId: a2.id });
      ui.getState().clearSelection();
      cmd.seek(200);
    });
    const music = ['tone.ogg@0+90'];
    expect(await row(page, 'A2')).toEqual(music);
    await dragTo(page, await card(page, 'testsrc.webm'), await at(page, 1, 'V1'), 14);
    expect(await mode(page)).toBe('Insert');
    const film = ['testsrc.webm@0+120', 'testsrc.mp4@120+60', 'testsrc.webm@240+120', 'testsrc.mp4@360+120'];
    expect([await shown(page, 'V1'), await shown(page, 'A2')]).toEqual([film, music]);
    await shot(page, 'music-from-the-start');
    await page.mouse.up();
    expect([await row(page, 'V1'), await row(page, 'A1'), await row(page, 'A2')]).toEqual([
      film,
      film,
      music,
    ]);
  });

  test('a drop that begins where a shot does makes room, also behind a gap, and one that ends there fills that', async ({
    page,
  }) => {
    await threeShots(page);
    // A gap of six seconds in front of the second shot.
    await page.evaluate(() => {
      const { store } = (window as any).tandem.session;
      const late = (Object.values(store.get().clips) as any[]).filter((c) => c.start >= 120);
      store.commit(late.map((c) => ({ op: 'updateClip', id: c.id, patch: { start: c.start + 180 } })));
      (window as any).tandem.cmd.zoomFit();
    });
    const gap = ['testsrc.mp4@0+120', 'testsrc.webm@300+120', 'testsrc.mp4@420+120'];
    await expect.poll(() => row(page, 'V1')).toEqual(gap);
    const film = await card(page, 'testsrc.webm');

    // It begins where the shot behind the gap does: that one makes room, and the gap stays.
    const edge = await at(page, 301, 'V1');
    await dragTo(page, film, edge, 14);
    expect(await mode(page)).toBe('Insert');
    const room = [gap[0], 'testsrc.webm@300+120', 'testsrc.webm@420+120', 'testsrc.mp4@540+120'];
    expect(await shown(page, 'V1')).toEqual(room);
    await shot(page, 'room-behind-a-gap');
    await page.keyboard.down('Control');
    await expect.poll(() => mode(page)).toBe('Overwrite');
    expect(await shown(page, 'V1')).toEqual(gap);
    await page.keyboard.up('Control');
    await expect.poll(() => mode(page)).toBe('Insert');
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(room);
    expect(await row(page, 'A1')).toEqual(room);
    await call(page, 'undo');
    expect(await row(page, 'V1')).toEqual(gap);

    // It ends where that shot begins: it fills some of the gap, and nothing moves.
    await dragTo(page, film, await at(page, 181, 'V1'), 14);
    expect(await mode(page)).toBeNull();
    await shot(page, 'fills-the-gap');
    await page.mouse.up();
    const filled = [gap[0], 'testsrc.webm@180+120', ...gap.slice(1)];
    expect(await row(page, 'V1')).toEqual(filled);
    expect(await row(page, 'A1')).toEqual(filled);
  });

  test('shots change places from one end of the film to the other, and none is lost', async ({ page }) => {
    await threeShots(page);
    /** Take a shot by a point of it and bring its beginning to `frame`, or as near as it can go. */
    const take = async (index: number, frame: number): Promise<void> => {
      const { id, start } = (await clipsOn(page, 'V1'))[index];
      const from = await boxOf(page, id);
      // The timeline stays fitted to its view, so its scale changes with its length.
      const ppf = await ppfOf(page);
      await dragTo(page, [from.x + 30, from.y + 8], [from.x + 30 + (frame - start) * ppf, from.y + 8]);
    };

    // To the very front, further than there is: it goes before the first shot, which makes room.
    await take(2, -40);
    expect(await mode(page)).toBe('Insert');
    // Nobody would look for the key that replaces, so it stands beside the word until it is held.
    const tip = page.locator('.drop-mode');
    await expect(tip).toHaveAttribute('data-or', /^(Ctrl|⌘) overwrites$/);
    await page.keyboard.down('Control');
    await expect.poll(() => mode(page)).toBe('Overwrite');
    await expect(tip).not.toHaveAttribute('data-or');
    await page.keyboard.up('Control');
    await expect.poll(() => mode(page)).toBe('Insert');
    await page.mouse.up();
    const front = ['testsrc.mp4@0+120', 'testsrc.mp4@120+120', 'testsrc.webm@240+120'];
    expect(await row(page, 'V1')).toEqual(front);
    expect(await row(page, 'A1')).toEqual(front);
    await expect(toast(page, 'replaced')).toHaveCount(0);
    await call(page, 'undo');
    expect(await row(page, 'V1')).toEqual(THREE);

    // To the end: the others stay where they are, and the place it leaves can be closed at once.
    await take(0, 360);
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual([...THREE.slice(1), 'testsrc.mp4@360+120']);
    await toast(page, 'That left a gap in the picture.').getByRole('button', { name: 'Close gap' }).click();
    const end = ['testsrc.webm@0+120', 'testsrc.mp4@120+120', 'testsrc.mp4@240+120'];
    expect(await row(page, 'V1')).toEqual(end);
    expect(await row(page, 'A1')).toEqual(end);

    // A shot that is pulled away from the others is to have the room: nothing is offered.
    await expect(toast(page, 'That left a gap')).toHaveCount(0);
    await take(2, 300);
    await page.mouse.up();
    expect((await row(page, 'V1'))[2]).toBe('testsrc.mp4@300+120');
    await expect(toast(page, 'That left a gap')).toHaveCount(0);
  });

  test('in a narrow window the words beside the pointer and the notice after it fit', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    await threeShots(page);
    const [first, , third] = await clipsOn(page, 'V1');
    // A copy of the last shot, held by its end and before the shot itself: the pointer is at the edge.
    const last = await boxOf(page, third.id);
    const grip: [number, number] = [last.x + last.width - 14, last.y + 8];
    const lanes = await box(page, '.lanes');
    expect(lanes.x + lanes.width - grip[0]).toBeLessThan(120);
    await page.keyboard.down('Alt');
    await dragTo(page, grip, [grip[0] + 6, grip[1]]);
    await expect.poll(() => mode(page)).toBe('Insert a copy');
    const tip = await box(page, '.drop-mode');
    expect(tip.x + tip.width).toBeLessThanOrEqual(lanes.x + lanes.width);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.keyboard.up('Alt');

    await select(page, [first.id]);
    await call(page, 'delete', false);
    const notice = toast(page, 'That left a gap in the picture.');
    await expect(notice).toBeVisible();
    // It is one line, and not three in half of the window.
    expect((await notice.locator('span').boundingBox())!.height).toBeLessThan(20);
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
    // High enough for the four tracks, so that nothing scrolls while a hand is on its way.
    await timelineHeight(page, 340);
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

    // Two pictures go up a track, one of them to a new one, and the other finds no room because the
    // sound of what would have to move is locked: nothing is changed, and no empty track is left.
    const [above, over] = await page.evaluate((from) => {
      const { session } = (window as any).tandem;
      const p = session.store.get();
      const v2 = (Object.values(p.tracks) as any[]).find((t) => t.kind === 'video' && t.order === 1);
      const copies = [0, 240].map((start) => ({
        ...p.clips[from],
        id: `above-${start}`,
        trackId: v2.id,
        linkId: null,
        start,
      }));
      session.store.commit(copies.map((clip) => ({ op: 'addClip', clip })));
      return copies.map((c) => c.id);
    }, first.id);
    await page
      .getByRole('button', { name: /^Lock, / })
      .nth(2)
      .click();
    await select(page, [first.id, over]);
    const upper = await boxOf(page, over);
    const lanes = await box(page, '.lanes');
    await dragTo(page, [upper.x + 60, upper.y + 8], [upper.x + 60, lanes.y - 20]);
    await expect.poll(() => mode(page)).toBe('No room to insert');
    await page.mouse.up();
    await expect(toast(page, 'Unlock A1 to insert here')).toBeVisible();
    const tracks = await page.evaluate(
      () => Object.keys((window as any).tandem.session.store.get().tracks).length,
    );
    expect(tracks).toBe(4);
    expect(await row(page, 'V1')).toEqual(THREE);
    expect((await clipsOn(page, 'V2')).map((c) => c.id)).toEqual([above, over]);
  });

  test('several files go in one after another, in one step, and show all of it before', async ({ page }) => {
    await threeShots(page, ['tone.ogg']);
    await page.locator('.asset[aria-label="testsrc.webm"]').click();
    await page.locator('.asset[aria-label="testsrc.mp4"]').click({ modifiers: ['Control'] });
    await dragTo(page, await card(page, 'testsrc.webm'), await at(page, 121, 'V1'), 14);
    await expect(page.locator('.drag-ghost')).toHaveText('2 files');
    await expect.poll(() => mode(page)).toBe('Insert');
    // In the order the pool shows them in, whichever was picked first.
    const placed = [
      'testsrc.mp4@0+120',
      'testsrc.mp4@120+120',
      'testsrc.webm@240+120',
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

  test('an effect and a look held over a sound say that they are for pictures', async ({ page }) => {
    await threeShots(page);
    const [first] = await clipsOn(page, 'A1');
    for (const [tab, name, said] of [
      ['Effects', 'Vignette', 'Effects are for pictures, and this clip is a sound.'],
      ['Looks', 'Teal', 'Looks are for pictures, and this clip is a sound.'],
    ]) {
      await page.getByRole('tab', { name: tab }).click();
      const tile = page.locator('.fx', { hasText: name }).first();
      await tile.scrollIntoViewIfNeeded();
      const from = (await tile.boundingBox())!;
      const [x, y] = await at(page, first.start + 40, 'A1');
      await dragTo(page, [from.x + from.width / 2, from.y + 20], [x, y], 14);
      // What is carried shows it before it is let go.
      await expect(page.locator('.drag-ghost')).toHaveAttribute('data-refused', 'true');
      await page.mouse.up();
      await expect(page.locator('.toast', { hasText: said })).toBeVisible();
    }
    expect((await clipsOn(page, 'A1')).every((c) => c.effects.length === 0)).toBe(true);
    expect((await clipsOn(page, 'V1')).every((c) => c.effects.length === 0)).toBe(true);
  });

  test('a shot that is cut where its sound has not begun keeps the sound with the piece it is under', async ({
    page,
  }) => {
    await threeShots(page);
    const [first, second] = await clipsOn(page, 'V1');
    const sound = (await clipsOn(page, 'A1'))[1];
    // The picture of the second shot begins under the last words of the first.
    await commit(page, [
      { op: 'updateClip', id: first.id, patch: { duration: 90 } },
      { op: 'updateClip', id: second.id, patch: { start: 90 } },
      { op: 'updateClip', id: sound.id, patch: { duration: 90, sourceIn: 1 } },
    ]);
    const press = async (frame: number) => {
      const [x, y] = await at(page, frame, 'V1');
      await page.mouse.click(x, y - 20);
    };
    await press(150);
    await call(page, 'seek', 105);
    await page.keyboard.press('s');
    expect((await row(page, 'V1')).slice(1, 3)).toEqual(['testsrc.webm@90+15', 'testsrc.webm@105+105']);
    // The piece before the sound is a clip of its own, and takes nothing along when it goes.
    await press(97);
    expect(await selected(page)).toHaveLength(1);
    await page.keyboard.press('Delete');
    expect((await row(page, 'A1'))[1]).toBe('testsrc.webm@120+90');
    const rest = (await clipsOn(page, 'V1'))[1];
    await press(150);
    expect(await selected(page)).toEqual([rest.id, sound.id].sort());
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

    // Held over a track that somebody removes: what is shown then is where it would land.
    const tracks: any[] = await page.evaluate(() =>
      Object.values((window as any).tandem.session.store.get().tracks),
    );
    const v2 = tracks.find((t) => t.kind === 'video' && t.order === 1);
    const above = await laneBox(page, 'V2');
    await dragTo(page, grip, [grip[0] + 40 * ppf, above.y + above.height / 2]);
    expect(await shown(page, 'V2')).toEqual(['testsrc.mp4@280+120']);
    await commit(page, [{ op: 'removeTrack', id: v2.id }]);
    const lands = await shown(page, 'V1');
    expect(lands).toEqual([...THREE.slice(0, 2), 'testsrc.mp4@280+120']);
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(lands);
    await call(page, 'undo');
    await call(page, 'undo');
    expect(await row(page, 'V1')).toEqual(THREE);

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
    // That is told by the one notice that knows who did it.
    await expect(toast(page, /^\S.* removed “testsrc.mp4”\.$/)).toBeVisible();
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

test.describe('files from the computer', () => {
  test.beforeEach(({ page }) => noReloads(page));

  test('are laid down on the timeline where they are dropped, in one step with their import', async ({
    page,
  }) => {
    await threeShots(page);
    const pool = await assets(page);
    const files = await fromComputer(page, ['tone.ogg', 'green.png']);
    const cover = page.locator('.dropzone');
    const cut = await at(page, 121, 'V1');

    await carry(page, 'dragenter', files, cut);
    await carry(page, 'dragover', files, cut);
    // What covers the page ends above the timeline, where the frame and the track are shown.
    await expect(cover).toContainText('Drop to import');
    const timeline = await box(page, '.panel--timeline');
    const covered = await box(page, '.dropzone');
    expect(covered.y + covered.height).toBeLessThanOrEqual(timeline.y);
    expect(covered.y + covered.height).toBeGreaterThan(timeline.y - 20);
    await expect.poll(() => mode(page)).toBe('Insert');
    expect(await targets(page)).toEqual(['V1']);
    const line = await box(page, '.snapline');
    expect(line.x).toBeCloseTo((await at(page, 120, 'V1'))[0], 0);
    // Nothing is carried by the editor: the browser draws the files that are.
    await expect(page.locator('.drag-ghost')).toHaveCount(0);
    // In the middle of a clip they would go to a track that is free, and with Ctrl in between.
    const middle = await at(page, 60, 'V1');
    await carry(page, 'dragover', files, [middle[0] + 30, middle[1]]);
    await expect.poll(() => mode(page)).toBe('Add on a free track');
    expect(await targets(page)).toEqual([]);
    await carry(page, 'dragover', files, [middle[0] + 30, middle[1]], true);
    await expect.poll(() => mode(page)).toBe('Insert');

    // Back on the cut they are let go of, and lie there one after another.
    await carry(page, 'dragover', files, cut);
    await carry(page, 'drop', files, cut);
    await expect(cover).toHaveCount(0);
    expect(await mode(page)).toBeNull();
    expect(await targets(page)).toEqual([]);
    await expect(toast(page, 'Added 2 files to the timeline')).toBeVisible();
    // The song goes beside the sound of the film.
    const all = [...(await clipsOn(page, 'V1')), ...(await clipsOn(page, 'A2'))];
    const tone = all.find((c) => c.name === 'tone.ogg');
    const still = all.find((c) => c.name === 'green.png');
    expect(Math.min(tone.start, still.start)).toBe(120);
    expect(await selected(page)).toEqual([tone.id, still.id].sort());
    expect((await row(page, 'V1'))[0]).toBe(THREE[0]);
    expect(await row(page, 'V1')).toHaveLength(4);
    expect(await assets(page)).toEqual([...pool, 'green.png', 'tone.ogg'].sort());
    // One step back takes the clips and the files.
    await call(page, 'undo');
    expect(await row(page, 'V1')).toEqual(THREE);
    expect(await row(page, 'A1')).toEqual(THREE);
    expect(await assets(page)).toEqual(pool);

    // Dropped anywhere else they are imported, and taken away again they leave nothing behind.
    const picture = await box(page, '.panel--viewer');
    const away: [number, number] = [picture.x + 100, picture.y + 100];
    await carry(page, 'dragenter', files, cut);
    await carry(page, 'dragover', files, cut);
    await expect.poll(() => mode(page)).toBe('Insert');
    await carry(page, 'dragover', files, away);
    await expect.poll(() => mode(page)).toBeNull();
    await expect(page.locator('.snapline')).toHaveCount(0);
    await carry(page, 'dragleave', files, away);
    await expect(cover).toHaveCount(0);
    await carry(page, 'dragenter', files, away);
    await carry(page, 'drop', files, away);
    await expect(toast(page, 'Imported 2 files')).toBeVisible();
    await expect.poll(() => assets(page)).toHaveLength(4);
    expect(await row(page, 'V1')).toEqual(THREE);
  });

  test('lie on an empty timeline, which says until then how something gets there', async ({ page }) => {
    await newProject(page);
    const hint = page.locator('.tl__hint');
    await expect(hint).toContainText('Your timeline is empty');
    await expect(hint.getByRole('button')).toHaveCount(0);
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ ppf: 2, scrollX: 0 }));
    const files = await fromComputer(page, ['testsrc.mp4', 'testsrc.webm']);
    const start = await at(page, 2, 'V1');
    await carry(page, 'dragenter', files, start);
    await carry(page, 'dragover', files, start);
    await expect.poll(() => mode(page)).toBe('Add here');
    expect(await targets(page)).toEqual(['V1']);
    await carry(page, 'drop', files, start);
    const both = ['testsrc.mp4@0+120', 'testsrc.webm@120+120'];
    await expect.poll(() => row(page, 'V1')).toEqual(both);
    expect(await row(page, 'A1')).toEqual(both);
    await expect(hint).toHaveCount(0);
    await call(page, 'undo');
    await expect(hint).toBeVisible();
    expect(await assets(page)).toEqual([]);

    // Imported and not placed, they can all be put on with one press, from the keyboard too.
    await importFixtures(page, ['testsrc.mp4', 'testsrc.webm']);
    await expect(hint).toContainText('Drag your files here, or put them on one after another.');
    const all = hint.getByRole('button', { name: 'Add all to the timeline' });
    await all.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => row(page, 'V1')).toEqual(both);
    await expect(hint).toHaveCount(0);
    // The button is gone with the hint, and the keyboard is at the clips.
    await expect(page.locator('.clip:focus')).toHaveCount(1);
    expect(await page.evaluate(() => (window as any).tandem.session.player.getFrame())).toBe(0);
    await call(page, 'undo');
    expect(await row(page, 'V1')).toEqual([]);
    expect(await assets(page)).toHaveLength(2);
    // Something held over the hint is held over the lane behind it.
    const lane = await laneBox(page, 'V1');
    const over = await box(page, '.tl__hint b');
    await dragTo(page, await card(page, 'testsrc.mp4'), [over.x + 10, lane.y + lane.height / 2], 12);
    expect(await shown(page, 'V1')).toHaveLength(1);
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });

  test('are one step with their clips, whatever is done and by whom while they are read', async ({
    page,
    browser,
  }) => {
    await threeShots(page);
    test.skip(!(await online(page)), 'no collaboration server, or it is not taking new projects');
    const { other, close } = await joined(page, browser, 'editor');
    // A picture is read when the test says so.
    await page.evaluate(() => {
      const read = window.createImageBitmap.bind(window);
      const waiting: (() => void)[] = ((window as any).__waiting = []);
      window.createImageBitmap = (async (...args: Parameters<typeof read>) => {
        if (args[0] instanceof File) await new Promise<void>((go) => waiting.push(go));
        return read(...args);
      }) as typeof window.createImageBitmap;
    });
    const readOn = async () => {
      await page.waitForFunction(() => (window as any).__waiting.length === 1);
      await page.evaluate(() => (window as any).__waiting.pop()());
    };
    const pool = await assets(page);
    const files = await fromComputer(page, ['tone.ogg', 'green.png']);
    const end = await at(page, 361, 'V1');
    const drop = async () => {
      await carry(page, 'dragenter', files, end);
      await carry(page, 'dragover', files, end);
      await carry(page, 'drop', files, end);
      await expect.poll(async () => (await assets(page)).length).toBe(pool.length + 1);
    };
    await drop();

    // The sound is there and the picture is being read: a shot is dragged on, and somebody else
    // makes another one fainter. The files come in while it is still held.
    const [first, , third] = await clipsOn(page, 'V1');
    await setUi(page, { snapping: false });
    const held = await boxOf(page, third.id);
    await dragTo(page, [held.x + 30, held.y + 8], [held.x + 30 + 60 * (await ppfOf(page)), held.y + 8]);
    await commit(other, [{ op: 'updateClip', id: first.id, patch: { opacity: 0.5 } }]);
    const faint = async () => (await clipsOn(page, 'V1')).find((c) => c.id === first.id).opacity;
    await expect.poll(faint).toBe(0.5);
    await readOn();
    await expect(toast(page, 'Added 2 files to the timeline')).toBeVisible();
    await page.mouse.up();
    const moved = [...THREE.slice(0, 2), 'testsrc.mp4@300+120'];
    const shots = async () => (await row(page, 'V1')).filter((c) => c.startsWith('testsrc'));
    expect(await shots()).toEqual(moved);

    // First the shot goes back, then the files with their clips, and nothing else with either.
    await call(page, 'undo');
    expect(await shots()).toEqual(THREE);
    expect(await assets(page)).toEqual([...pool, 'tone.ogg', 'green.png'].sort());
    await call(page, 'undo');
    expect([await row(page, 'V1'), await row(page, 'A1'), await assets(page)]).toEqual([THREE, THREE, pool]);
    expect(await faint()).toBe(0.5);

    // Undone while a file is still being read, the import is over, and says so.
    await drop();
    await call(page, 'undo');
    await readOn();
    await expect(toast(page, 'The import was undone, so 1 more file was not imported.')).toBeVisible();
    expect([await row(page, 'V1'), await assets(page)]).toEqual([THREE, pool]);
    await expect.poll(() => row(other, 'V1')).toEqual(THREE);
    expect(await assets(other)).toEqual(pool);
    await close();
  });

  test('go into the compound clip that is open, and into the library when another timeline is open by then', async ({
    page,
  }) => {
    await threeShots(page);
    const [, , third] = await clipsOn(page, 'V1');
    await select(page, [third.id, (await clipsOn(page, 'A1'))[2].id]);
    await page.evaluate(() => {
      const { cmd, session } = (window as any).tandem;
      cmd.makeCompound();
      const { clips } = session.store.root();
      cmd.openSequence((Object.values(clips) as any[]).find((c) => c.seqId).seqId);
    });
    await expect.poll(() => row(page, 'V1')).toEqual(['testsrc.mp4@240+120']);
    const files = await fromComputer(page, ['green.png']);
    const end = await at(page, 361, 'V1');
    await carry(page, 'dragenter', files, end);
    await carry(page, 'dragover', files, end);
    await carry(page, 'drop', files, end);
    await expect.poll(() => row(page, 'V1')).toEqual(['testsrc.mp4@240+120', 'green.png@360+150']);
    await call(page, 'undo');
    expect(await row(page, 'V1')).toEqual(['testsrc.mp4@240+120']);

    // While they are being read the person goes back to the main timeline. That is another one.
    await carry(page, 'dragenter', files, end);
    await carry(page, 'dragover', files, end);
    await page.evaluate(
      ({ files, x, y }) => {
        const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: files };
        document.elementFromPoint(x, y)!.dispatchEvent(new DragEvent('drop', init));
        (window as any).tandem.cmd.openSequence('main');
      },
      { files, x: end[0], y: end[1] },
    );
    await expect(
      toast(page, 'They were dropped on another timeline, so they were not placed.'),
    ).toBeVisible();
    await expect.poll(() => assets(page)).toContain('green.png');
    expect((await row(page, 'V1')).filter((c) => c.startsWith('green'))).toEqual([]);
  });

  test('are turned down in words for someone who may only look', async ({ page, browser }) => {
    await threeShots(page);
    test.skip(!(await online(page)), 'no collaboration server, or it is not taking new projects');
    const { other, close } = await joined(page, browser, 'viewer');
    const files = await fromComputer(other, ['green.png']);
    const cut = await at(other, 120, 'V1');
    await carry(other, 'dragenter', files, cut);
    await carry(other, 'dragover', files, cut);
    await expect(other.locator('.dropzone')).toContainText('You have view-only access to this project.');
    expect(await mode(other)).toBeNull();
    expect(await targets(other)).toEqual([]);
    await carry(other, 'drop', files, cut);
    await expect(toast(other, 'You have view-only access to this project.')).toBeVisible();
    expect(await assets(other)).toHaveLength(2);
    expect(await row(other, 'V1')).toEqual(THREE);
    await close();
  });

  test('are turned down once, in the words that were on the cover, whatever is among them', async ({
    page,
    browser,
  }) => {
    await threeShots(page);
    test.skip(!(await online(page)), 'no collaboration server, or it is not taking new projects');
    const { other, close } = await joined(page, browser, 'commenter');
    const files = await fromComputer(other, ['captions.srt', 'green.png', 'captions.srt']);
    const pool = (await other.locator('.lib').boundingBox())!;
    const over: [number, number] = [pool.x + pool.width / 2, pool.y + pool.height / 2];
    await carry(other, 'dragenter', files, over);
    const said = await other.locator('.dropzone__card > div').last().innerText();
    expect(said).toBe('You have comment-only access to this project.');
    await carry(other, 'drop', files, over);
    await expect(other.locator('.dropzone')).toHaveCount(0);
    await expect(toast(other, said).first()).toBeVisible();
    // Captions are read before anything is said of them, which takes a moment.
    await other.waitForTimeout(500);
    expect(await toast(other, '').allInnerTexts()).toEqual([said]);
    expect(await assets(other)).toHaveLength(2);
    await close();
  });
});
