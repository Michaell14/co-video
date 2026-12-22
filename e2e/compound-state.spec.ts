import { expect, test, type Page } from '@playwright/test';
import {
  DEFAULT_SHAPE,
  MAIN,
  everySequence,
  makeClip,
  tracksOf,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '../packages/core/src/index';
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

/** A project in this browser only: three solids on the first video track, the first made a compound clip. */
async function stage(page: Page): Promise<{ seq: ID; pic: ID }> {
  await page.route('**/api/health', (route) => route.abort());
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
