/**
 * What the editor does not do. These tests count: how often a project is written, how much of a
 * lane is painted, how many frames are asked for. No test here looks at a clock to say that
 * something is quick, because a machine that is busy with something else would say otherwise.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { lanesDrawn, newProject, noReloads, trackErrors } from './helpers';

/** Run `fn` in the page with what the editor hands out for tests, and with `arg`. */
const inPage = <R, A = undefined>(page: Page, fn: (t: any, arg: A) => R, arg?: A): Promise<Awaited<R>> =>
  page.evaluate(`(${fn})(window.tandem, ${JSON.stringify(arg)})`) as Promise<Awaited<R>>;

/**
 * The bundled sample edit: dusk, fractal and aurora on V1 with transitions between them, a title on
 * V2, music on A1 and a marker on the first cut. Every file is stored and every thumbnail there.
 */
async function sample(page: Page): Promise<void> {
  await newProject(page);
  await inPage(page, (t) => void t.cmd.loadSample());
  await expect(page.locator('.clip')).toHaveCount(5, { timeout: 60_000 });
  await lanesDrawn(page);
}

/** Wait until the page has drawn what was done to it. */
const drawn = (page: Page): Promise<void> =>
  page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );

test.beforeEach(({ page }) => noReloads(page));

/** What somebody takes hold of, what is selected then, and how far each of six steps moves it. */
interface Held {
  what: string;
  select?: 'pictures' | 'dusk' | 'title' | 'music';
  workspace?: 'edit' | 'color' | 'audio';
  take: (page: Page) => Locator;
  /** What brings it into view. */
  first?: (page: Page) => Promise<unknown>;
  /** Where on it, as shares of its size. The middle without. */
  at?: [x: number, y: number];
  by: [x: number, y: number];
}

const slider = (page: Page, name: string): Locator =>
  page.getByRole('slider', { name, exact: true }).first().locator('xpath=..');
const mark = (page: Page, name: string): Locator => page.locator(`.clip .${name}`).first();

const HELD: Held[] = [
  { what: 'opacity', select: 'pictures', take: (p) => slider(p, 'Opacity'), by: [-4, 0] },
  { what: 'scale', select: 'pictures', take: (p) => slider(p, 'Scale'), by: [4, 0] },
  {
    what: 'scale, by its number',
    select: 'pictures',
    take: (p) => p.getByRole('textbox', { name: 'Scale', exact: true }),
    by: [4, 0],
  },
  { what: 'rotation', select: 'pictures', take: (p) => slider(p, 'Rotation'), by: [4, 0] },
  { what: 'the strength of a look', select: 'pictures', take: (p) => slider(p, 'Strength'), by: [-4, 0] },
  { what: 'a layer in the viewer', select: 'title', take: (p) => p.locator('.gizmo__body'), by: [9, 7] },
  { what: 'the height of a track', take: (p) => p.locator('.th__resize').first(), by: [0, 3] },
  { what: 'a marker', take: (p) => p.locator('[data-marker]').first(), by: [9, 0] },
  { what: 'a clip', take: (p) => p.locator('.clip[data-type="text"]'), by: [9, 0] },
  { what: 'an edge', take: (p) => p.locator('.clip[data-type="text"] .clip__trim--r'), by: [-9, 0] },
  { what: 'a fade', select: 'music', take: (p) => mark(p, 'clip__fade--in'), by: [9, 0] },
  { what: 'a transition', take: (p) => mark(p, 'clip__trans--in'), at: [0.98, 0.5], by: [3, 0] },
  {
    what: 'a volume point',
    first: (p) =>
      inPage(p, (t) => {
        const tracks = Object.values(t.session.store.get().tracks) as any[];
        t.cmd.showTrackLine(tracks.find((track) => track.volumeKeys?.length).id, true);
      }),
    take: (p) => p.locator('.track-line__point').first(),
    by: [9, 2],
  },
  { what: 'a volume', workspace: 'audio', take: (p) => p.locator('.fader').first(), by: [0, 4] },
  { what: 'a pan', workspace: 'audio', take: (p) => p.locator('.strip__pan .slider').first(), by: [2, 0] },
  {
    what: 'the volume of it all',
    workspace: 'audio',
    take: (p) => p.locator('.strip--master .fader'),
    by: [0, 4],
  },
  { what: 'a colour wheel', workspace: 'color', take: (p) => p.locator('.wheel__disc').first(), by: [3, 2] },
  { what: 'exposure', workspace: 'color', take: (p) => slider(p, 'Exposure'), by: [4, 0] },
  {
    what: 'a curve',
    workspace: 'color',
    first: (p) => p.getByRole('tab', { name: 'Curves' }).click(),
    take: (p) => p.locator('svg.curve'),
    by: [3, 4],
  },
];

test('one step of a control that is held is one change of the document', async ({ page }) => {
  const errors = trackErrors(page);
  await sample(page);
  await inPage(page, (t) => {
    const p = t.session.store.get();
    const clips = Object.values(p.clips) as any[];
    t.ui.getState().set({ selection: clips.filter((c) => c.type === 'video').map((c) => c.id) });
    t.cmd.applyLook('vivid');
    const { trackId } = clips.find((c) => c.type === 'audio');
    const volumeKeys = [2, 6].map((second) => ({ t: second, v: -6, e: 'linear' }));
    t.session.store.commit([{ op: 'updateTrack', id: trackId, patch: { volumeKeys } }]);
    (window as any).__changes = 0;
    t.session.doc.on('update', () => (window as any).__changes++);
  });
  const said: Record<string, number> = {};
  for (const row of HELD) {
    await inPage(
      page,
      (t, { select, workspace }) => {
        const clips = Object.values(t.session.store.get().clips) as any[];
        const wanted: Record<string, (c: any) => boolean> = {
          pictures: (c) => c.type === 'video',
          dusk: (c) => c.name === 'dusk.mp4',
          title: (c) => c.type === 'text',
          music: (c) => c.type === 'audio',
        };
        t.ui.getState().set({
          workspace: workspace ?? 'edit',
          selection: select ? clips.filter(wanted[select]).map((c) => c.id) : [],
        });
        t.cmd.seek(40);
      },
      { select: row.select, workspace: row.workspace },
    );
    await drawn(page);
    await row.first?.(page);
    const el = row.take(page);
    await el.scrollIntoViewIfNeeded({ timeout: 5000 });
    const box = (await el.boundingBox({ timeout: 5000 }))!;
    const [ax, ay] = row.at ?? [0.5, 0.5];
    const [x, y] = [box.x + box.width * ax, box.y + box.height * ay];
    await page.mouse.move(x, y);
    await inPage(page, () => ((window as any).__changes = 0));
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(x + row.by[0] * i, y + row.by[1] * i);
      await drawn(page);
    }
    await page.mouse.up();
    await drawn(page);
    said[row.what] = await inPage(page, () => (window as any).__changes);
  }
  for (const [what, n] of Object.entries(said)) {
    expect(n, what).toBeGreaterThanOrEqual(1);
    // The press may set a value of its own, and letting go may round it.
    expect(n, what).toBeLessThanOrEqual(8);
  }
  expect(errors).toEqual([]);
});

test('a clip that shows no ring has no box for one', async ({ page }) => {
  await sample(page);
  const rings = () =>
    page.locator('.clip').evaluateAll((els) =>
      els.map((el) => {
        const { content, borderRadius } = getComputedStyle(el, '::after');
        return content === 'none' ? null : borderRadius === getComputedStyle(el).borderRadius;
      }),
    );
  expect(await rings()).toEqual([null, null, null, null, null]);

  // One that is selected has it, with the corners of the clip, and so has a narrow one.
  const title = page.locator('.clip[data-type="text"]');
  await title.click();
  expect((await rings()).filter((ring) => ring !== null)).toEqual([true]);
  await inPage(page, (t) => t.ui.getState().set({ ppf: 0.15, scrollX: 0 }));
  await expect(title).toHaveAttribute('data-narrow', 'true');
  expect((await rings()).filter((ring) => ring !== null)).toEqual([true]);
});
