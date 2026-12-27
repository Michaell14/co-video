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

/**
 * Have the page count which components React draws. What is asked for is the hook that React looks
 * for before it starts, so this comes before the page is opened.
 */
async function countRenders(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const drew: Record<string, number> = ((window as any).__drew = {});
    /** What React marks a component with that it has called. */
    const CALLED = 1;
    const look = (fiber: any): void => {
      for (let f = fiber; f; f = f.sibling) {
        // One with a comparison of its own has a second fiber around it, which is not counted.
        const name = f.type?.compare ? null : (f.type?.type ?? f.type)?.name;
        if (name && (!f.alternate || f.flags & CALLED)) drew[name] = (drew[name] ?? 0) + 1;
        if (f.child && f.child !== f.alternate?.child) look(f.child);
      }
    };
    (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      renderers: new Map(),
      supportsFiber: true,
      inject: () => 1,
      onScheduleFiberRoot() {},
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      onCommitFiberRoot: (_: number, root: any) => look(root.current.child),
    };
  });
}

/** Have the page write down which stretches of its lanes are painted, as shares of a lane. */
const watchPainting = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const painted: number[] = ((window as any).__painted = []);
    const proto = CanvasRenderingContext2D.prototype;
    const { clearRect } = proto;
    proto.clearRect = function (...args) {
      if (this.canvas.classList.contains('lane__canvas')) painted.push(args[2] / this.canvas.clientWidth);
      return clearRect.apply(this, args);
    };
  });

test.beforeEach(({ page }) => noReloads(page));

/** What somebody takes hold of, what is selected then, and how far each of six steps moves it. */
interface Held {
  what: string;
  select?: 'pictures' | 'dusk' | 'title' | 'music';
  workspace?: 'edit' | 'color' | 'audio';
  take: (page: Page) => Locator;
  /** The tool and the key it is done with. */
  tool?: 'slip';
  key?: string;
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
  {
    what: 'a cut',
    key: 'ControlOrMeta',
    take: (p) => p.locator('.clip[data-type="video"] .clip__trim--l').nth(1),
    by: [5, 0],
  },
  {
    what: 'what a clip shows of its file',
    tool: 'slip',
    take: (p) => p.locator('.clip[data-type="video"]').nth(1),
    by: [5, 0],
  },
  {
    what: 'a clip between its neighbours',
    tool: 'slip',
    key: 'ControlOrMeta',
    take: (p) => p.locator('.clip[data-type="video"]').nth(1),
    by: [5, 0],
  },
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
      (t, { select, workspace, tool }) => {
        const clips = Object.values(t.session.store.get().clips) as any[];
        const wanted: Record<string, (c: any) => boolean> = {
          pictures: (c) => c.type === 'video',
          dusk: (c) => c.name === 'dusk.mp4',
          title: (c) => c.type === 'text',
          music: (c) => c.type === 'audio',
        };
        t.ui.getState().set({
          workspace: workspace ?? 'edit',
          tool: tool ?? 'select',
          selection: select ? clips.filter(wanted[select]).map((c) => c.id) : [],
        });
        t.cmd.seek(40);
      },
      { select: row.select, workspace: row.workspace, tool: row.tool },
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
    if (row.key) await page.keyboard.down(row.key);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(x + row.by[0] * i, y + row.by[1] * i);
      await drawn(page);
    }
    await page.mouse.up();
    if (row.key) await page.keyboard.up(row.key);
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

test('a step paints of a lane what it changes, and nothing for what no lane shows', async ({ page }) => {
  const errors = trackErrors(page);
  await countRenders(page);
  await sample(page);
  await watchPainting(page);
  /** Commit `edit` five times, a frame apart, and say what was painted and how much was rendered. */
  const steps = (edit: string) =>
    page.evaluate(
      `(async () => {
        const { session } = window.tandem;
        const clips = Object.values(session.store.get().clips);
        const [title, dusk] = [clips.find((c) => c.type === 'text'), clips.find((c) => c.name === 'dusk.mp4')];
        const edit = ${edit};
        const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        await frame();
        window.__painted.length = 0;
        window.__drew.ClipView = window.__drew.LaneCanvas = 0;
        for (let i = 1; i <= 5; i++) {
          session.store.commit([edit(i, { title, dusk })]);
          await frame();
        }
        const { ClipView, LaneCanvas } = window.__drew;
        return { painted: window.__painted.slice(), clips: ClipView, lanes: LaneCanvas };
      })()`,
    ) as Promise<{ painted: number[]; clips: number; lanes: number }>;

  // The first of the three shots on the first track, which together are the whole width.
  const label = await steps(
    `(i, { dusk }) => ({ op: 'updateClip', id: dusk.id, patch: { label: i % 2 ? '#f97316' : '#22c55e' } })`,
  );
  expect(label.painted).toHaveLength(5);
  for (const share of label.painted) expect(share).toBeLessThan(0.6);
  expect(label.clips).toBe(5);
  // The lane of the shot, and none of the others.
  expect(label.lanes).toBe(5);

  const master = await steps(`(i) => ({ op: 'settings', patch: { masterVolume: -i } })`);
  expect(master).toEqual({ painted: [], clips: 0, lanes: 0 });
  // The shape of the picture does show: the title's label says what size it is drawn at.
  const shape = await steps(`(i) => ({ op: 'settings', patch: { width: 1920 - 2 * i } })`);
  expect(shape.painted.length).toBeGreaterThanOrEqual(5);
  expect(errors).toEqual([]);
});

test('a card of the pool is drawn when something changes about its own file', async ({ page }) => {
  await countRenders(page);
  await sample(page);
  const cards = page.locator('.asset');
  const files = await cards.count();
  expect(files).toBeGreaterThan(3);
  /** Do something to the project or the session, and say how many cards were drawn for it. */
  const drew = (what: string): Promise<number> =>
    page.evaluate(
      `(async () => {
        const { session } = window.tandem;
        const { store, media } = session;
        const [first, second] = [...document.querySelectorAll('.asset')].map((el) => el.dataset.asset);
        const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        await frame();
        window.__drew.AssetCard = 0;
        ${what};
        await frame();
        return window.__drew.AssetCard;
      })()`,
    ) as Promise<number>;
  // How far a file has got on its way to the server, as each step of it is told of.
  expect(await drew(`media.patch(first, { uploading: 0.5 })`)).toBe(1);
  await expect(cards.first().locator('.asset__progress')).toHaveCount(1);
  expect(await drew(`media.patch(first, { uploading: null })`)).toBe(1);
  expect(await drew(`store.commit([{ op: 'updateAsset', id: second, patch: { size: 7 } }])`)).toBe(1);
  // An edit on the timeline that uses the same files.
  expect(
    await drew(`const id = Object.keys(store.get().clips)[0];
      store.commit([{ op: 'updateClip', id, patch: { label: '#f97316' } }])`),
  ).toBe(0);
});

test('the add button of a card says how many files it takes, whichever of them was chosen last', async ({
  page,
}) => {
  await sample(page);
  const cards = page.locator('.asset');
  const says = () =>
    page
      .locator('.asset[aria-selected="true"] .asset__add')
      .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')!));
  const name = (i: number) => cards.nth(i).locator('.asset__name');
  await name(0).click();
  expect(await says()).toEqual([`Add ${(await name(0).textContent())!.trim()} to timeline`]);
  await name(1).click({ modifiers: ['ControlOrMeta'] });
  expect(await says()).toEqual(Array(2).fill('Add 2 selected files to timeline'));
  await name(2).click({ modifiers: ['ControlOrMeta'] });
  expect(await says()).toEqual(Array(3).fill('Add 3 selected files to timeline'));
  await name(0).click({ modifiers: ['ControlOrMeta'] });
  expect(await says()).toEqual(Array(2).fill('Add 2 selected files to timeline'));
});

test('a lane that was painted in pieces is the picture of one that is painted whole', async ({ page }) => {
  await sample(page);
  // Cut into short pieces, so that the stretches have neighbours that go on beyond them.
  await inPage(page, (t) => {
    const { store } = t.session;
    for (let at = 20; at < 300; at += 23) {
      const ids = (Object.values(store.get().clips) as any[])
        .filter((c) => c.type !== 'text' && c.start < at && at < c.start + c.duration)
        .map((c) => c.id);
      t.cmd.seek(at);
      t.ui.getState().set({ selection: ids });
      t.cmd.split();
    }
    t.ui.getState().set({ selection: [] });
  });
  await lanesDrawn(page);
  /** Change some of the clips one after the other, and count the pixels of each lane that are not as painted anew. */
  const differing = () =>
    page.evaluate(`(async () => {
    const { session, ui } = window.tandem;
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const pictures = () =>
      [...document.querySelectorAll('.lane__canvas')].map(
        (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data,
      );
    const clips = Object.values(session.store.get().clips).filter((c) => c.type !== 'text');
    for (let i = 0; i < 24; i++) {
      const c = clips[(i * 7) % clips.length];
      const patch = [
        { label: '#f97316' },
        { enabled: false },
        { volume: -9 },
        { duration: Math.max(2, c.duration - 6) },
        { fadeIn: 5 },
      ][i % 5];
      session.store.commit([{ op: 'updateClip', id: c.id, patch }]);
      await frame();
      if (i % 3) continue;
      ui.getState().select([c.id, clips[(i * 5) % clips.length].id]);
      await frame();
    }
    const settled = async () => {
      const { film, wave } = session.thumbs;
      while (film.busy || film.pending.size || wave.busy || wave.queue.length) await frame();
      await frame();
    };
    await settled();
    const pieces = pictures();
    const { scrollX } = ui.getState();
    ui.getState().set({ scrollX: scrollX + 1 });
    await frame();
    ui.getState().set({ scrollX });
    await settled();
    // Laid on the ground of the lane, as somebody sees it.
    const seen = (d, k, j) => d[k + j] * (d[k + 3] / 255) + 13 * (1 - d[k + 3] / 255);
    return pictures().map((whole, lane) => {
      let n = 0;
      for (let k = 0; k < whole.length; k += 4)
        if ([0, 1, 2].some((j) => Math.abs(seen(whole, k, j) - seen(pieces[lane], k, j)) > 8)) n++;
      return n;
    });
  })()`) as Promise<number[]>;
  expect(await inPage(page, (t) => Object.keys(t.session.store.get().clips).length)).toBeGreaterThan(15);
  // Rounded corners and the ends of a waveform are softened a little otherwise at the end of a stretch.
  for (const n of await differing()) expect(n).toBeLessThanOrEqual(40);
  // And from so far away that the clips are bars, some of which touch.
  await inPage(page, (t) => t.ui.getState().set({ ppf: 0.12, scrollX: 0, selection: [] }));
  await expect(page.locator('.clip')).toHaveCount(1);
  const bars = await differing();
  // The title has an element, so on its lane there is nothing to paint.
  expect(bars).toHaveLength(2);
  for (const n of bars) expect(n).toBeLessThanOrEqual(40);
});

/** Three hundred shots of the sample's files side by side on V1, looked at as a whole. */
async function manyBars(page: Page): Promise<void> {
  await sample(page);
  await inPage(page, (t) => {
    const { store } = t.session;
    const clips = Object.values(store.get().clips) as any[];
    const shots = clips.filter((c) => c.type === 'video');
    const plain = { transIn: null, transOut: null, linkId: null, name: 'shot' };
    store.commit([
      ...clips.map((c) => ({ op: 'removeClip', id: c.id })),
      ...Array.from({ length: 300 }, (_, i) => {
        const clip = {
          ...shots[i % 3],
          ...plain,
          id: `bar${String(i).padStart(3, '0')}`,
          start: i * 40,
          duration: 30,
        };
        return { op: 'addClip', clip };
      }),
    ]);
    t.cmd.zoomFit();
  });
  await expect(page.locator('.clip')).toHaveCount(1);
  await lanesDrawn(page);
}

/** Where the middle of the `i`th of them is on the page. */
const barAt = (page: Page, i: number): Promise<{ x: number; y: number }> =>
  inPage(
    page,
    (t, start) => {
      const { ppf, scrollX } = t.ui.getState();
      const { trackId } = t.session.store.get().clips.bar000;
      const lane = document.querySelector(`.lane[data-track="${trackId}"]`)!.getBoundingClientRect();
      return { x: lane.left + (start + 15) * ppf - scrollX, y: lane.top + lane.height / 2 };
    },
    i * 40,
  );

/** The clip that has the keyboard. */
const onClip = (page: Page): Promise<string | undefined> =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.clip);

test('three hundred clips seen as a whole are one element, and are pressed, dragged and stepped through as ever', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await manyBars(page);
  const clipOf = (id: string) => inPage(page, (t, clip) => t.session.store.get().clips[clip], id);
  const selection = () => inPage(page, (t) => t.ui.getState().selection as string[]);

  // Taken hold of in its middle it is moved, and it is as long as it was.
  const from = await barAt(page, 120);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  expect(await selection()).toEqual(['bar120']);
  expect(await onClip(page)).toBe('bar120');
  await inPage(page, (t) => t.ui.getState().set({ snapping: false }));
  // Onto the clip three further on: it goes there, and what it is laid over makes way.
  for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + i * 12, from.y);
  await page.mouse.up();
  const moved = await clipOf('bar120');
  expect(moved.start).toBeGreaterThan(120 * 40 + 100);
  expect(moved.duration).toBe(30);
  await page.keyboard.press('ControlOrMeta+z');
  expect((await clipOf('bar120')).start).toBe(120 * 40);

  // The keyboard goes from one to the next, and there is one element wherever it is.
  const at = await barAt(page, 200);
  await page.mouse.click(at.x, at.y);
  expect(await onClip(page)).toBe('bar200');
  await page.locator('.clip').blur();
  await page.locator('.clip').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  expect(await onClip(page)).toBe('bar200');
  for (const next of ['bar201', 'bar202']) {
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => onClip(page)).toBe(next);
    expect(await selection()).toEqual([next]);
  }
  const clip = page.locator('.clip');
  await expect(clip).toHaveCount(1);
  await expect(clip).toHaveAttribute('aria-posinset', '203');
  await expect(clip).toHaveAttribute('aria-setsize', '300');
  // On it a press moves it, wherever it is.
  await expect(clip.locator('.clip__trim')).toHaveCount(0);

  // The menu of a bar, by its key and by the right button, gives the keyboard back.
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect.poll(() => onClip(page)).toBe('bar202');
  const other = await barAt(page, 40);
  await page.mouse.click(other.x, other.y, { button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
  expect(await selection()).toEqual(['bar040']);
  await page.keyboard.press('Escape');
  await expect.poll(() => onClip(page)).toBe('bar040');

  // Selecting all of them makes no elements: the rings are painted.
  const white = () =>
    page.evaluate(
      ({ x, y }) => {
        const canvas = document
          .elementsFromPoint(x, y)
          .find((el) => el.classList.contains('lane'))!.firstElementChild;
        const c = canvas as HTMLCanvasElement;
        const r = c.getBoundingClientRect();
        const k = c.width / r.width;
        const { data } = c.getContext('2d')!.getImageData((x - r.left) * k, 0, 1, 1);
        return data.slice(0, 3).every((v) => v > 200);
      },
      { x: at.x, y: at.y },
    );
  expect(await white()).toBe(false);
  await page.keyboard.press('ControlOrMeta+a');
  await expect.poll(white).toBe(true);
  expect(await selection()).toHaveLength(300);
  await expect(clip).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('a bar with transitions and keyframes is moved by every press, not only by the first', async ({
  page,
}) => {
  await manyBars(page);
  await inPage(page, (t) => {
    const cut = { type: 'dissolve', duration: 20 };
    const opacity = [0, 15, 29].map((at) => ({ t: at, v: 1, ease: 'linear' }));
    const patch = { transIn: cut, transOut: cut, keyframes: { opacity } };
    t.session.store.commit([{ op: 'updateClip', id: 'bar120', patch }]);
    t.ui.getState().set({ snapping: false });
  });
  const start = () => inPage(page, (t) => t.session.store.get().clips.bar120.start as number);
  const { x, y } = await barAt(page, 120);
  for (let i = 0; i < 2; i++) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= 4; step++) await page.mouse.move(x + step * 12, y);
    await page.mouse.up();
    expect(await start()).toBeGreaterThan(120 * 40 + 100);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await start()).toBe(120 * 40);
    // It has an element from the first press on, with all of that on it.
    await expect(page.locator('.clip[data-clip="bar120"] .clip__trans')).toHaveCount(2);
    await expect(page.locator('.clip[data-clip="bar120"] .clip__kf')).toHaveCount(3);
  }
  // Beside it a press is for what lies there, as far as the transition may reach over it.
  const next = await barAt(page, 119);
  await page.mouse.click(next.x, next.y);
  expect(await inPage(page, (t) => t.ui.getState().selection)).toEqual(['bar119']);
});

test('a finger takes the bar that is under it, and not one beside it that has an element', async ({
  page,
}) => {
  await manyBars(page);
  const selection = () => inPage(page, (t) => t.ui.getState().selection as string[]);
  const first = await barAt(page, 120);
  await page.mouse.click(first.x, first.y);
  expect(await selection()).toEqual(['bar120']);
  await expect(page.locator('.clip[data-clip="bar120"]')).toHaveCount(1);
  // The browser gives the press of a finger, which is as wide as several of them, to what it can.
  const finger = await page.context().newCDPSession(page);
  for (const i of [121, 122]) {
    const at = { ...(await barAt(page, i)), radiusX: 9, radiusY: 9 };
    await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(selection).toEqual([`bar${i}`]);
  }
});

test('a step of a drag paints a small part of a lane of bars', async ({ page }) => {
  await manyBars(page);
  await watchPainting(page);
  const from = await barAt(page, 150);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 6, from.y);
  await drawn(page);
  const shares: number[] = [];
  for (let i = 1; i <= 6; i++) {
    await page.evaluate(() => ((window as any).__painted.length = 0));
    await page.mouse.move(from.x + 6 + i * 3, from.y);
    await drawn(page);
    shares.push(
      await page.evaluate(() => (window as any).__painted.reduce((a: number, b: number) => a + b, 0)),
    );
  }
  await page.mouse.up();
  expect(Math.max(...shares)).toBeGreaterThan(0);
  expect(Math.max(...shares)).toBeLessThan(0.1);
});

test('what stands beside the pointer is written when it is something else, and not at every step', async ({
  page,
}) => {
  await manyBars(page);
  const from = await barAt(page, 150);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 6, from.y);
  const note = page.locator('.drop-mode');
  await expect(note).toHaveText('Insert');
  await note.evaluate((el) => {
    (window as any).__written = 0;
    new MutationObserver((all) => ((window as any).__written += all.length)).observe(el, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-or', 'data-limit'],
    });
  });
  const at = () => note.evaluate((el) => el.getBoundingClientRect().left);
  const before = await at();
  for (let i = 1; i <= 6; i++) {
    await page.mouse.move(from.x + 6 + i / 6, from.y);
    await drawn(page);
  }
  await expect(note).toHaveText('Insert');
  expect(await at()).toBeGreaterThan(before);
  expect(await page.evaluate(() => (window as any).__written)).toBe(0);
  await page.keyboard.press('Escape');
  await page.mouse.up();
});

test('a bar that lies on a wide clip can be seen and pressed', async ({ page }) => {
  await manyBars(page);
  // As it comes about when two people put clips on the same frames at the same moment.
  await inPage(page, (t) => {
    const { store } = t.session;
    const { bar000, bar299 } = store.get().clips;
    store.commit([
      { op: 'addClip', clip: { ...bar000, id: 'wide', start: bar299.start + 400, duration: 4000 } },
      { op: 'addClip', clip: { ...bar000, id: 'onTop', start: bar299.start + 2000, duration: 30 } },
      // Where the wide one is taken hold of to trim it.
      { op: 'addClip', clip: { ...bar000, id: 'atEdge', start: bar299.start + 430, duration: 30 } },
    ]);
    t.cmd.zoomFit();
  });
  const clip = (id: string) => page.locator(`.clip[data-clip="${id}"]`);
  await expect(clip('wide')).toHaveCount(1);
  for (const id of ['onTop', 'atEdge']) {
    await expect(clip(id)).toHaveCount(1);
    const { x, y, width, height } = (await clip(id).boundingBox())!;
    await page.mouse.click(x + width / 2, y + height / 2);
    expect(await inPage(page, (t) => t.ui.getState().selection)).toEqual([id]);
  }
});

/** Have the page write down who asks for a frame of the display. This comes before it is opened. */
const watchFrames = (page: Page): Promise<unknown> =>
  page.addInitScript(() => {
    const { requestAnimationFrame } = window;
    const asked: string[] = ((window as any).__asked = []);
    window.requestAnimationFrame = (fn) => {
      asked.push(new Error().stack!.split('\n').slice(2, 5).join('\n'));
      return requestAnimationFrame.call(window, fn);
    };
  });

/** Wait until three seconds have gone by in which the page asked for no frame. */
async function rests(page: Page): Promise<void> {
  // As long as files are on their way to the server there is something to be told of them.
  const stored = (t: any): boolean =>
    (Object.values(t.session.store.get().assets) as any[]).every((a) => a.uploaded);
  await expect.poll(() => inPage(page, stored), { timeout: 60_000 }).toBe(true);
  const asked = (): Promise<string[]> => page.evaluate(() => (window as any).__asked.splice(0));
  const quiet = async (): Promise<string[]> => {
    await asked();
    await page.waitForTimeout(3000);
    return asked();
  };
  await expect.poll(quiet, { intervals: [0], timeout: 45_000 }).toEqual([]);
}

test('a page at rest asks for no frame of the display', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = trackErrors(page);
  await watchFrames(page);
  await sample(page);
  await rests(page);
  await inPage(page, async (t) => {
    t.cmd.togglePlay();
    await new Promise((r) => setTimeout(r, 800));
    t.cmd.togglePlay();
  });
  await rests(page);
  await inPage(page, (t) => t.session.player.step(1));
  await rests(page);
  // The server is asked every few seconds whether it has anything new. Where it has not, the change
  // that comes of it is an empty one, and nobody looks for what it could have brought.
  const forNothing = await inPage(page, (t) => {
    const asked = (window as any).__asked as string[];
    asked.length = 0;
    t.session.doc.transact(() => {});
    return asked.splice(0);
  });
  expect(forNothing).toEqual([]);

  // A picture that is drawn at rest, for a file that has come by now, is on the tiles of the looks too.
  await inPage(page, (t) => t.cmd.openLibrary('looks'));
  await expect(page.getByLabel('Search looks')).toBeVisible();
  await rests(page);
  const pictures = await inPage(page, async (t) => {
    const { player } = t.session;
    const { picture } = player;
    let n = 0;
    player.picture = (...args: unknown[]) => (n++, picture.apply(player, args));
    player.invalidate();
    for (let i = 0; i < 50 && !n; i++) await new Promise((r) => setTimeout(r, 100));
    delete player.picture;
    return n;
  });
  expect(pictures).toBe(1);
  await rests(page);
  const scopes = { waveform: true, parade: true, vectorscope: true, histogram: true };
  await inPage(page, (t, all) => t.ui.getState().set({ workspace: 'color', scopes: all }), scopes);
  await expect(page.locator('.scope')).toHaveCount(4);
  await rests(page);

  // What is changed there is drawn, and the scopes follow it.
  const waveform = (): Promise<string> =>
    page.locator('.scope[data-kind="waveform"] canvas').evaluate((c: HTMLCanvasElement) => c.toDataURL());
  const before = await waveform();
  await inPage(page, (t) => {
    const clips = Object.values(t.session.store.get().clips) as any[];
    const { id } = clips.find((c) => c.type === 'video' && c.start === 0);
    t.session.store.commit([{ op: 'updateClip', id, patch: { opacity: 0.3 } }]);
    t.cmd.seek(10);
  });
  await expect.poll(waveform).not.toBe(before);
  await rests(page);
  // One that could not be read is tried again, since no other comes, but not for ever.
  const tries = await inPage(page, async (t) => {
    const { player } = t.session;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let n = 0;
    player.readScope = async () => {
      n++;
      return null;
    };
    player.invalidate();
    for (let i = 0; i < 100 && n < 3; i++) await wait(100);
    await wait(500);
    delete player.readScope;
    return n;
  });
  expect(tries).toBe(3);
  expect(errors).toEqual([]);
});

test('the decoders of the last moves are let go of at rest, all but the one of the picture', async ({
  page,
}) => {
  const errors = trackErrors(page);
  await watchFrames(page);
  await sample(page);
  const decoders = (): Promise<number> => inPage(page, (t) => t.session.player.sources.stats().decoders);
  const middles = await inPage(page, (t) =>
    (Object.values(t.session.store.get().clips) as any[])
      .filter((c) => c.type === 'video')
      .map((c) => c.start + Math.round(c.duration / 2)),
  );
  expect(middles).toHaveLength(3);
  for (const f of middles) {
    await inPage(page, (t, at) => t.cmd.seek(at), f);
    await expect.poll(decoders).toBeGreaterThan(0);
    await drawn(page);
  }
  expect(await decoders()).toBeGreaterThan(1);
  await expect.poll(decoders, { timeout: 15_000 }).toBe(1);
  await rests(page);
  expect(errors).toEqual([]);
});

test('the audio device sleeps when nothing sounds, and picture and sound wait for it together', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors = trackErrors(page);
  await page.addInitScript(() => {
    const w = window as any;
    const { resume } = AudioContext.prototype;
    // How long the device takes to wake, in milliseconds.
    w.__wakes = 0;
    AudioContext.prototype.resume = async function () {
      if (this.state !== 'running' && w.__wakes) await new Promise((r) => setTimeout(r, w.__wakes));
      await resume.call(this);
      w.__woke = performance.now();
    };
  });
  await sample(page);
  const state = (): Promise<string> => inPage(page, (t) => t.session.player.audioCtx?.state);
  const press = (): Promise<void> => inPage(page, (t) => void t.cmd.togglePlay());
  await inPage(page, (t) => t.cmd.seek(0));
  await press();
  await expect.poll(state).toBe('running');
  await press();
  await expect.poll(state, { timeout: 15_000 }).toBe('suspended');

  await page.evaluate(() => void ((window as any).__wakes = 100));
  const from = (): Promise<number> => inPage(page, (t) => t.session.player.graph.session?.startSec);
  // Longer than 0.3 s the picture does not wait. A busy machine can take that long to wake the device,
  // and then this says nothing of the two beginning together: once more, until it was there in time.
  for (let took = Infinity; took > 250;) {
    await inPage(page, (t) => t.cmd.seek(40));
    const pressed = await inPage(page, (t) => {
      const now = performance.now();
      t.cmd.togglePlay();
      return now;
    });
    // The button answers at once.
    expect(await inPage(page, (t) => t.session.player.getState().playing)).toBe(true);
    await expect.poll(from).toBeGreaterThan(0);
    took = (await page.evaluate(() => (window as any).__woke)) - pressed;
    // The mixer began on the frame that was seen, and not on the one the time had come for since.
    if (took <= 250) expect((await from()) * 30).toBeCloseTo(40, 6);
    await press();
    await expect.poll(state, { timeout: 15_000 }).toBe('suspended');
  }
  expect(errors).toEqual([]);
});
