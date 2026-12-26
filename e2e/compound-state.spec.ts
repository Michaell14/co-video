import { expect, test, type Page } from '@playwright/test';
import {
  DEFAULT_SHAPE,
  MAIN,
  everySequence,
  makeClip,
  makeTrack,
  tracksOf,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '../packages/core/src/index';
import { allSaid, another, watchToasts } from './compound-stage';
import { noReloads, trackErrors } from './helpers';

/**
 * What is left of one timeline when another one opens: a drag that was under way, a selection, the
 * path into a compound clip. None of it may reach the timeline that is open afterwards, in the
 * same project or in the next one.
 */

const inPage = <T>(page: Page, fn: string): Promise<T> =>
  page.evaluate(`(() => { const t = window.tandem; ${fn} })()`);
const rootOf = (page: Page): Promise<Project> => inPage(page, 'return t.session.store.root();');
const path = (page: Page): Promise<ID[]> =>
  inPage(page, 'return t.ui.getState().seqPath.map((level) => level.seq);');
const previewing = (page: Page): Promise<boolean> => inPage(page, 'return t.ui.getState().preview !== null;');

/**
 * Three solids on the first video track, the first made a compound clip. The project is in this
 * browser only, unless it is to be `shared` through the collaboration server.
 */
async function stage(page: Page, shared = false): Promise<{ seq: ID; pic: ID }> {
  if (!shared) await page.route('**/api/health', (route) => route.abort());
  await page.goto('/');
  await page.locator('.starter').first().click();
  await expect(page.locator('.tl')).toBeVisible();
  await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
  const p = await rootOf(page);
  const [v1] = tracksOf(p).video;
  const solid = (id: ID, start: number, fill: string): Clip =>
    makeClip('solid', v1.id, {
      id,
      start,
      duration: 60,
      name: id,
      fit: 'stretch',
      shape: { ...DEFAULT_SHAPE, kind: 'rect', w: 1, h: 1, fill },
    });
  const edits: Edit[] = [
    solid('red', 0, '#ff0000'),
    solid('blue', 100, '#0000ff'),
    solid('green', 200, '#00ff00'),
  ].map((clip) => ({ op: 'addClip', clip }));
  await page.evaluate((edits) => (window as any).tandem.session.store.commit(edits), edits);
  await inPage(
    page,
    "t.ui.getState().set({ ppf: 4, scrollX: 0 }); t.ui.getState().select(['red']); t.cmd.makeCompound();",
  );
  const made = await rootOf(page);
  const [seq] = Object.keys(made.sequences).filter((id) => id !== MAIN);
  const pic = Object.values(made.clips).find((c) => c.seqId === seq)!.id;
  await inPage(page, 't.ui.getState().select([]);');
  return { seq, pic };
}

/** Press on the clip `id` at `at` of its width and pull it `dx` to the side, without letting go. */
async function pull(page: Page, id: ID, at: number, dx: number): Promise<void> {
  const box = (await page.locator(`[data-clip="${id}"]`).boundingBox())!;
  const x = box.x + box.width * at;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 4 });
  await page.mouse.move(x + dx, y, { steps: 4 });
}

test.describe('compound clips: what one timeline leaves behind', () => {
  test.beforeEach(({ page }) => noReloads(page));

  test('a drag that is begun on one timeline and let go on another moves nothing', async ({ page }) => {
    const errors = trackErrors(page);
    const { seq, pic } = await stage(page);
    const staged = everySequence(await rootOf(page));

    // What these pulls do when they are let go where they began: the clip moves, or gets shorter.
    await pull(page, 'blue', 0.5, 120);
    await page.mouse.up();
    expect((await rootOf(page)).clips.blue.start).toBe(130);
    await page.keyboard.press('ControlOrMeta+z');
    await pull(page, 'green', 0.98, -60);
    await page.mouse.up();
    expect((await rootOf(page)).clips.green.duration).toBe(45);
    await page.keyboard.press('ControlOrMeta+z');
    expect(everySequence(await rootOf(page))).toEqual(staged);

    // Inside, a clip is pulled along its track. Before it is let go, the person goes back out.
    await inPage(page, `t.cmd.openSequence(${JSON.stringify(seq)});`);
    expect(await path(page)).toEqual([seq]);
    await pull(page, 'red', 0.5, 120);
    expect(await previewing(page)).toBe(true);
    await page.keyboard.press('u');
    expect(await path(page)).toEqual([]);
    expect(await previewing(page)).toBe(false);
    await page.mouse.up();
    expect(await previewing(page)).toBe(false);
    expect(everySequence(await rootOf(page))).toEqual(staged);

    // On the main timeline a clip is pulled, and the compound clip is opened before it is let go.
    await pull(page, 'blue', 0.5, 120);
    expect(await previewing(page)).toBe(true);
    await inPage(page, `t.cmd.openCompound(${JSON.stringify(pic)});`);
    expect(await path(page)).toEqual([seq]);
    await page.mouse.up();
    expect(await previewing(page)).toBe(false);
    expect(everySequence(await rootOf(page))).toEqual(staged);

    // The same for a clip pulled by its end: inside, then out before it is let go.
    await pull(page, 'red', 0.98, -60);
    await page.keyboard.press('u');
    await page.mouse.up();
    expect(await path(page)).toEqual([]);
    expect(everySequence(await rootOf(page))).toEqual(staged);
    // And on the main timeline, then in.
    await pull(page, 'green', 0.98, -60);
    await inPage(page, `t.cmd.openCompound(${JSON.stringify(pic)});`);
    await page.mouse.up();
    expect(everySequence(await rootOf(page))).toEqual(staged);
    await page.keyboard.press('u');

    // The drags that came to nothing left no step behind and hold no later edit to themselves:
    // the next edit is one step, and undo takes back that and nothing more.
    await inPage(page, "t.ui.getState().select(['blue']); t.cmd.moveTo(300);");
    expect((await rootOf(page)).clips.blue.start).toBe(300);
    await page.keyboard.press('ControlOrMeta+z');
    expect(everySequence(await rootOf(page))).toEqual(staged);
    expect(errors.filter((e) => !e.includes('net::ERR_FAILED'))).toEqual([]);
  });

  test('a drag that goes on after another timeline has opened changes nothing on either', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    const { seq, pic } = await stage(page);
    const staged = everySequence(await rootOf(page));
    /** Pull a clip, change timelines, pull on with the button still down, and only then let go. */
    const pullAcross = async (
      id: ID,
      at: number,
      leave: () => Promise<unknown>,
      now: ID[],
    ): Promise<void> => {
      await pull(page, id, at, 60);
      await leave();
      expect(await path(page)).toEqual(now);
      const box = (await page.locator('.lanes').boundingBox())!;
      await page.mouse.move(box.x + 500, box.y + 20, { steps: 5 });
      await page.mouse.move(box.x + 300, box.y + 20, { steps: 5 });
      expect(await previewing(page)).toBe(false);
      await page.mouse.up();
      expect(await previewing(page)).toBe(false);
      expect(everySequence(await rootOf(page))).toEqual(staged);
    };
    const enter = () => inPage(page, `t.cmd.openCompound(${JSON.stringify(pic)});`);
    const back = () => page.keyboard.press('u');
    for (const at of [0.5, 0.98]) {
      await pullAcross('blue', at, enter, [seq]);
      await pullAcross('red', at, back, []);
    }
    expect(errors.filter((e) => !e.includes('net::ERR_FAILED'))).toEqual([]);
  });

  test('the next project opens on its main timeline, with nothing of the last one', async ({ page }) => {
    const errors = trackErrors(page);
    const { seq } = await stage(page);
    await inPage(page, `t.cmd.openSequence(${JSON.stringify(seq)}); t.ui.getState().select(['red']);`);
    expect(await path(page)).toEqual([seq]);
    const first = await inPage<string>(page, 'return t.session.id;');

    // Back to the projects and into a new one, in the same page.
    await page.evaluate(() => void (location.hash = '#/'));
    await expect(page.locator('.starter').first()).toBeVisible();
    await page.locator('.starter').first().click();
    await page.waitForFunction((first) => {
      const s = (window as any).tandem?.session;
      return !!s?.player && s.id !== first;
    }, first);
    expect(await path(page)).toEqual([]);
    expect(await inPage(page, 'return t.session.store.looking();')).toBe(MAIN);
    expect(await inPage(page, 'return t.ui.getState().selection;')).toEqual([]);
    expect(await inPage(page, 'return t.session.awareness?.getLocalState()?.seq ?? null;')).toBeNull();
    expect(Object.keys((await rootOf(page)).sequences)).toEqual([MAIN]);
    // Going back is the main timeline's answer here, and an edit lands on the main timeline.
    await page.keyboard.press('u');
    await expect(page.locator('.toast', { hasText: 'You are on the main timeline.' })).toBeVisible();
    await expect(page.locator('.toast', { hasText: 'was removed' })).toHaveCount(0);
    await inPage(page, 't.cmd.addSolid("#123456");');
    const now = await rootOf(page);
    expect(Object.values(now.clips)).toHaveLength(1);
    expect(now.seq).toBe(MAIN);

    // And the first project again: it too opens on its main timeline, the compound clip closed.
    await page.evaluate((first) => void (location.hash = `#/p/${first}`), first);
    await page.waitForFunction((first) => {
      const s = (window as any).tandem?.session;
      return !!s?.player && s.id === first;
    }, first);
    expect(await path(page)).toEqual([]);
    expect(await inPage(page, 'return t.session.store.looking();')).toBe(MAIN);
    expect(Object.keys((await rootOf(page)).sequences)).toHaveLength(2);
    await expect(page.locator('.toast', { hasText: 'was removed' })).toHaveCount(0);
    expect(errors.filter((e) => !e.includes('net::ERR_FAILED'))).toEqual([]);
  });

  test('a version is not said to be restored into a project that stopped taking edits while the question stood', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    // The server puts a number it does not know back as soon as it hears of it. From the moment
    // `held` is set it hears nothing more from this page.
    let held = false;
    await page.routeWebSocket(/\/ws\//, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        if (!held) server.send(message);
      });
    });
    await page.goto('/');
    await page.locator('.starter').first().click();
    await expect(page.locator('.tl')).toBeVisible();
    await page.waitForFunction(() => !!(window as any).tandem?.session?.player);
    const meta = await inPage<{ online: boolean; shared: boolean }>(page, 'return t.session.getMeta();');
    test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
    await inPage(page, 't.cmd.addSolid("#ff0000");');
    await expect(page.locator('.conn')).toContainText('All changes synced');
    await page.evaluate(async () => {
      const s = (window as any).tandem.session;
      const res = await fetch(`/api/projects/${s.id}/versions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}` },
        body: JSON.stringify({ name: 'One solid', author: 'Test' }),
      });
      if (!res.ok) throw new Error(`version not saved (${res.status})`);
    });
    await inPage(page, 't.cmd.addSolid("#00ff00");');
    const before = everySequence(await rootOf(page));
    expect(Object.keys(before[MAIN].clips)).toHaveLength(2);

    await inPage(page, "t.ui.getState().set({ dialog: 'versions' });");
    await page.locator('.version', { hasText: 'One solid' }).getByRole('button', { name: 'Restore' }).click();
    const yes = page.getByRole('button', { name: 'Restore version' });
    await expect(yes).toBeVisible();
    // While the question stands, the project becomes one that only a later version writes.
    held = true;
    await inPage(page, "t.session.store.doc.getMap('meta').set('schema', 9999);");
    await page.waitForFunction(() => (window as any).tandem.session.canEdit === false);
    await yes.click();
    await expect(
      page.locator('.toast', {
        hasText: 'This project was changed by a newer version of Tandem. Reload to edit it.',
      }),
    ).toBeVisible();
    await expect(page.locator('.toast', { hasText: 'Restored' })).toHaveCount(0);
    expect(everySequence(await rootOf(page))).toEqual(before);
    expect(errors).toEqual([]);
  });
});

test.describe('compound clips: where the timeline inside one begins', () => {
  test.beforeEach(({ page }) => noReloads(page));

  test('Home, the previous edit and playing again go to the first frame of the contents', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await stage(page);
    const frame = (): Promise<number> => inPage(page, 'return t.session.player.getFrame();');
    const seek = (at: number) => inPage(page, `t.cmd.seek(${at});`);
    // What is inside keeps the frames it had outside: these contents are frames 100 to 160.
    await inPage(page, "t.ui.getState().select(['blue']); t.cmd.makeCompound();");
    await page.keyboard.press('Home');
    expect(await frame()).toBe(0);
    await inPage(page, 't.cmd.seek(110); t.cmd.openCompound(t.ui.getState().selection[0]);');
    expect(await path(page)).toHaveLength(1);

    await page.keyboard.press('Home');
    expect(await frame()).toBe(100);
    await page.keyboard.press('ArrowUp');
    expect(await frame()).toBe(100);
    await seek(130);
    await page.keyboard.press('ArrowUp');
    expect(await frame()).toBe(100);
    await seek(20);
    await page.keyboard.press('ArrowUp');
    expect(await frame()).toBe(100);

    // Every frame the playhead passes from here on.
    await inPage(
      page,
      't.passed = []; t.session.player.onFrame(() => t.passed.push(t.session.player.getFrame()));',
    );
    const passed = (): Promise<number[]> => inPage(page, 'return t.passed;');
    const playing = (): Promise<boolean> => inPage(page, 'return t.session.player.getState().playing;');
    await page.keyboard.press('End');
    const end = await frame();
    expect(end).toBeGreaterThan(150);
    await inPage(page, 't.passed.length = 0;');
    // Playing from the end is playing from the start again, which here is not the first frame.
    await page.keyboard.press('Space');
    await expect.poll(async () => Math.max(...(await passed()).slice(0, -1), 0)).toBeGreaterThan(110);
    await expect.poll(playing).toBe(false);
    expect(Math.min(...(await passed()))).toBeGreaterThanOrEqual(100);
    expect(Math.min(...(await passed()))).toBeLessThan(150);

    // On the main timeline all of this goes to the first frame, as it always did.
    await page.keyboard.press('u');
    expect(await path(page)).toEqual([]);
    await page.keyboard.press('Home');
    expect(await frame()).toBe(0);
    expect(errors.filter((e) => !e.includes('net::ERR_FAILED'))).toEqual([]);
  });
});

test.describe('compound clips: what others have open', () => {
  test('unused ones that someone else is in are kept until they leave', async ({ page, browser }) => {
    const errors = trackErrors(page);
    await noReloads(page);
    const { seq } = await stage(page, true);
    const meta = await inPage<{ online: boolean; shared: boolean }>(page, 'return t.session.getMeta();');
    test.skip(!meta.online || !meta.shared, 'collaboration server not reachable');
    // A second one, which nothing on the main timeline shows.
    const copy = await inPage<ID>(page, `return t.cmd.duplicateSequence(${JSON.stringify(seq)});`);

    const link = await inPage<string>(page, "return t.session.inviteLink('editor');");
    const context = await browser.newContext();
    await noReloads(context);
    const guest = await context.newPage();
    const guestErrors = trackErrors(guest);
    await guest.goto(link);
    await guest.waitForFunction((copy) => {
      const s = (window as any).tandem?.session;
      return !!s?.player && Object.hasOwn(s.store.root().sequences, copy);
    }, copy);
    await inPage(guest, `t.cmd.openSequence(${JSON.stringify(copy)});`);
    expect(await path(guest)).toEqual([copy]);
    const where = (): Promise<(ID | null)[]> =>
      inPage(page, 'return t.session.peers.get().map((p) => p.seq ?? null);');
    await expect.poll(where).toEqual([copy]);

    const compounds = async (): Promise<ID[]> =>
      Object.keys((await rootOf(page)).sequences)
        .filter((id) => id !== MAIN)
        .sort();
    await inPage(page, 't.cmd.deleteUnusedSequences();');
    await expect(
      page.locator('.toast', { hasText: 'Unused compound clips are kept while someone has them open.' }),
    ).toBeVisible();
    expect(await compounds()).toEqual([seq, copy].sort());
    expect(await path(guest)).toEqual([copy]);

    // Back on the main timeline, the guest holds nothing any more.
    await guest.keyboard.press('u');
    await expect.poll(where).toEqual([null]);
    await inPage(page, 't.cmd.deleteUnusedSequences();');
    await expect(page.locator('.toast', { hasText: 'Deleted 1 unused compound clip.' })).toBeVisible();
    expect(await compounds()).toEqual([seq]);
    await expect(guest.locator('.toast', { hasText: 'removed' })).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(guestErrors).toEqual([]);
    await context.close();
  });

  test('someone inside is told when nothing shows it any more', async ({ page, browser }) => {
    const errors = trackErrors(page);
    await noReloads(page);
    const { seq, pic } = await stage(page, true);
    const guest = await another(page, browser);
    await watchToasts(guest.page);
    await inPage(guest.page, `t.cmd.openCompound(${JSON.stringify(pic)});`);
    expect(await path(guest.page)).toEqual([seq]);

    await inPage(page, `t.ui.getState().select([${JSON.stringify(pic)}]);`);
    await page.keyboard.press('Alt+Shift+g');
    await expect.poll(async () => (await rootOf(guest.page)).clips[pic]).toBeUndefined();
    const notice = '“Compound 1” is no longer used on any timeline. What you change here is not shown.';
    await expect(guest.page.locator('.toast', { hasText: notice })).toBeVisible();
    // They are left where they are, and what they do there is no news.
    expect(await path(guest.page)).toEqual([seq]);
    await inPage(guest.page, "t.ui.getState().select(t.session.store.get().clips ? ['red'] : []);");
    await inPage(guest.page, 't.cmd.nudge(1);');
    expect(await allSaid(guest.page)).toEqual([notice]);

    // Whoever opens it from the library now knows that it is unused.
    await inPage(guest.page, 't.cmd.backToParent();');
    await inPage(guest.page, `t.cmd.openSequence(${JSON.stringify(seq)});`);
    expect(await path(guest.page)).toEqual([seq]);
    expect(await allSaid(guest.page)).toEqual([notice]);
    expect(errors).toEqual([]);
    expect(guest.errors).toEqual([]);
    await guest.context.close();
  });

  test('following someone out of compound clips and on leaves a way back that leads outwards', async ({
    page,
    browser,
  }) => {
    const errors = trackErrors(page);
    await noReloads(page);
    const { seq: inner, pic } = await stage(page, true);
    await inPage(page, `t.ui.getState().select([${JSON.stringify(pic)}, 'blue']); t.cmd.makeCompound();`);
    const outer = Object.keys((await rootOf(page)).sequences).find((id) => id !== MAIN && id !== inner)!;
    const ben = await another(page, browser);
    await watchToasts(ben.page);
    // Ann is inside, and Ben joins her there.
    await inPage(
      page,
      `t.cmd.openSequence(${JSON.stringify(outer)}); t.cmd.openCompound(${JSON.stringify(pic)});`,
    );
    expect(await path(page)).toEqual([outer, inner]);
    const ann = await inPage<number>(page, 'return t.session.doc.clientID;');
    await expect
      .poll(() => inPage(ben.page, 'return t.session.peers.get().map((p) => p.seq ?? null);'))
      .toEqual([inner]);
    await inPage(ben.page, `t.cmd.follow(${ann});`);
    await expect.poll(() => path(ben.page)).toEqual([inner]);
    // She steps out, and goes in again.
    await page.keyboard.press('u');
    await expect.poll(() => path(ben.page)).toEqual([outer]);
    await inPage(page, `t.cmd.openCompound(${JSON.stringify(pic)});`);
    await expect.poll(() => path(ben.page)).toEqual([outer, inner]);
    await page.keyboard.press('u');
    await expect.poll(() => path(ben.page)).toEqual([outer]);

    // The compound clip that both have open goes. He is told that it was her, and stays with her.
    await inPage(page, "t.session.renameUser('Ann');");
    await expect
      .poll(() => inPage(ben.page, 'return t.session.peers.get().map((p) => p.user.name);'))
      .toEqual(['Ann']);
    await inPage(
      page,
      `t.session.store.commit([...Object.values(t.session.store.root().clips)
        .filter((c) => c.seqId === ${JSON.stringify(outer)})
        .map((c) => ({ op: 'removeClip', id: c.id })), { op: 'removeSequence', id: ${JSON.stringify(outer)} }]);`,
    );
    await expect.poll(() => path(ben.page)).toEqual([]);
    await expect(ben.page.locator('.toast', { hasText: 'Ann removed “Compound 2”.' })).toBeVisible();
    await inPage(page, `t.cmd.openSequence(${JSON.stringify(inner)});`);
    await expect.poll(() => path(ben.page)).toEqual([inner]);
    expect(await inPage(ben.page, 'return t.ui.getState().following;')).toBe(ann);
    expect((await allSaid(ben.page)).filter((t) => t.includes('removed'))).toEqual([
      'Ann removed “Compound 2”.',
    ]);
    expect(errors).toEqual([]);
    expect(ben.errors).toEqual([]);
    await ben.context.close();
  });
});

test.describe('a project of a newer layout, on the home screen', () => {
  test('is not given a name that is only on its card', async ({ page }) => {
    await noReloads(page);
    await stage(page);
    await inPage(page, "t.cmd.renameProject('Holiday');");
    // As it is after someone has worked on it with a newer version.
    await inPage(page, "t.session.store.doc.getMap('meta').set('schema', 9999);");
    // By what is on the cards: while a dialog is open, nothing outside it has a role.
    const card = (name: string) =>
      page.locator('.pcard', { has: page.locator('.pcard__name', { hasText: new RegExp(`^${name}$`) }) });
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('tandem.projects.v1')))
      .toContain('Holiday');
    await page.goto('/#/');
    await expect(card('Holiday')).toHaveCount(1);
    await card('Holiday').hover();
    await card('Holiday').getByRole('button', { name: 'Options for Holiday' }).click();
    await page.getByRole('menuitem', { name: 'Rename…' }).click();
    await expect(
      page.getByRole('dialog', { name: 'Rename project' }).getByLabel('Project name'),
    ).toBeFocused();
    await page.keyboard.type('Work');
    await page.keyboard.press('Enter');
    await expect(
      page.getByText('This project was changed by a newer version of Tandem. Reload to edit it.'),
    ).toBeVisible();
    await expect(card('Work')).toHaveCount(0);
    await expect(card('Holiday')).toHaveCount(1);
  });
});

test.describe('compound clips: more on one frame than is drawn', () => {
  test.beforeEach(({ page }) => noReloads(page));

  test('the viewer says that some are not drawn and what to do, and that helps', async ({ page }) => {
    const errors = trackErrors(page);
    await stage(page);
    // Made by hand: five clips that each show five clips that each show a hundred tracks.
    const showing: [ID, number, ID | null][] = [
      ['one', 5, 'two'],
      ['two', 5, 'three'],
      ['three', 100, null],
    ];
    const edits: Edit[] = showing.flatMap(([seq, tracks, shows]): Edit[] => [
      { op: 'addSequence', sequence: { id: seq, name: seq, createdAt: 0 } },
      ...Array.from({ length: tracks }, (_, i): Edit => ({
        op: 'addTrack',
        track: { ...makeTrack('video', i, undefined, seq), id: `${seq}-${i}` },
      })),
      ...Array.from({ length: shows ? tracks : 1 }, (_, i): Edit => {
        const init = shows
          ? { seqId: shows, assetId: null }
          : { shape: { ...DEFAULT_SHAPE, kind: 'rect' as const, w: 0.5, h: 0.5, fill: '#ffffff' } };
        const clip = makeClip(shows ? 'video' : 'solid', `${seq}-${i}`, { start: 0, duration: 300, ...init });
        return { op: 'addClip', clip };
      }),
    ]);
    const [, v2] = tracksOf(await rootOf(page)).video;
    const many = makeClip('video', v2.id, {
      id: 'many',
      seqId: 'one',
      assetId: null,
      start: 20,
      duration: 60,
    });
    await page.evaluate(
      (edits) => (window as any).tandem.session.store.commit(edits),
      [...edits, { op: 'addClip', clip: many } satisfies Edit],
    );

    const notice = page.locator('.viewer__media');
    await inPage(page, 't.cmd.seek(10);');
    await expect(notice).toHaveCount(0);
    await inPage(page, 't.cmd.seek(30);');
    await expect(notice).toHaveText(
      'Too many compound clips on this frame: some are not drawn. Disable or delete a few.',
    );
    await expect(notice).toHaveAttribute('role', 'status');
    // All of it can be read, however narrow the picture is.
    const [box, picture] = await Promise.all([notice.boundingBox(), page.locator('.viewer').boundingBox()]);
    expect(box!.x).toBeGreaterThanOrEqual(picture!.x);
    expect(box!.x + box!.width).toBeLessThanOrEqual(picture!.x + picture!.width);
    const words = notice.locator('span');
    expect(
      await words.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]),
    ).toEqual([0, 0]);

    await inPage(page, "t.ui.getState().select(['many']); t.cmd.toggleEnabled();");
    await expect(notice).toHaveCount(0);
    expect(errors.filter((e) => !e.includes('net::ERR_FAILED'))).toEqual([]);
  });
});
