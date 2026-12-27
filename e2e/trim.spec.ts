import { expect, test, type Browser, type Page } from '@playwright/test';
import { countDrawings, drawings, drawingsAtRest } from './drawings';
import { importFixtures, newProject, noReloads, openLab, trackErrors } from './helpers';

/**
 * Trimming as it is seen while the mouse is held: what is said beside the pointer, the two pictures in
 * the viewer when a cut is rolled or a clip is slipped or slid, and what is left of all that afterwards.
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

/** `start+duration@second of the file` for every clip of a track, in order. */
const row = async (page: Page, label: string): Promise<string[]> =>
  (await clipsOn(page, label)).map((c) => `${c.start}+${c.duration}@${c.sourceIn.toFixed(2)}`);

const commit = (page: Page, edits: unknown[]): Promise<void> =>
  page.evaluate((edits) => (window as any).tandem.session.store.commit(edits), edits);

/** Three shots of two seconds, one behind the other, with a second of their files left on both sides. */
const THREE = ['0+60@1.00', '60+60@1.00', '120+60@1.00'];

/** A new project with those on V1 and their sound on A1, large enough to be got hold of anywhere. */
async function threeShots(page: Page): Promise<void> {
  await newProject(page);
  await importFixtures(page, ['testsrc.mp4', 'testsrc.webm']);
  await page.evaluate(() => {
    const { session, cmd, ui } = (window as any).tandem;
    const assets = Object.values(session.store.get().assets) as any[];
    for (const name of ['testsrc.mp4', 'testsrc.webm', 'testsrc.mp4'])
      cmd.addAsset(assets.find((a) => a.name === name));
    const clips = (Object.values(session.store.get().clips) as any[]).sort((a, b) => a.start - b.start);
    session.store.commit(
      clips.map((c) => ({
        op: 'updateClip',
        id: c.id,
        patch: { start: c.start / 2, duration: 60, sourceIn: 1 },
      })),
    );
    ui.getState().set({ ppf: 4, scrollX: 0, snapping: false });
    // Away from every cut, and in the shot that is taken hold of below.
    cmd.seek(75);
    ui.getState().clearSelection();
  });
  await expect.poll(() => row(page, 'V1')).toEqual(THREE);
  await expect.poll(() => row(page, 'A1')).toEqual(THREE);
}

async function boxOf(page: Page, id: string): Promise<Box> {
  const b = await page.locator(`.clip[data-clip="${id}"]`).boundingBox();
  if (!b) throw new Error(`${id} is not on screen`);
  return b;
}

/** Press at `from` and move sideways by so many frames, leaving the button down. */
async function drag(page: Page, from: [number, number], frames: number, steps = 6): Promise<void> {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  await page.mouse.move(from[0] + frames * 4, from[1], { steps });
}
/** The point in the middle of the picture of a clip, and those just inside its two edges. */
async function grips(page: Page, id: string) {
  const b = await boxOf(page, id);
  const y = b.y + b.height * 0.6;
  return {
    body: [b.x + b.width / 2, y] as [number, number],
    head: [b.x + 2, y] as [number, number],
    tail: [b.x + b.width - 2, y] as [number, number],
  };
}

/** What stands beside the pointer, and whether it says that there is no more. */
const label = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('.drop-mode')!;
    if (getComputedStyle(el).visibility !== 'visible') return null;
    return (el.dataset.limit === undefined ? '' : '! ') + el.textContent;
  });

/** The titles over the two pictures, or null while there is one. */
const titles = (page: Page): Promise<string[] | null> =>
  page.evaluate(() => {
    const pair = document.querySelector('.viewer__frame[data-pair] .pair');
    return pair && Array.from(pair.querySelectorAll('.pair__title'), (el) => el.textContent ?? '');
  });

const playhead = (page: Page): Promise<number> =>
  page.evaluate(() => Math.round((window as any).tandem.session.player.getFrame()));

/** How large the canvas is, in its own pixels. */
const canvasSize = (page: Page): Promise<number[]> =>
  page.evaluate(() => {
    const { width, height } = document.querySelector<HTMLCanvasElement>('.viewer__canvas')!;
    return [width, height];
  });

const tool = (page: Page, name: 'select' | 'slip'): Promise<void> =>
  page.evaluate((name) => (window as any).tandem.cmd.setTool(name), name);

const toast = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });

test.describe('trimming with the mouse', () => {
  test.beforeEach(({ page }) => noReloads(page));

  test('an edge says by how much and how long the clip is then, and that there is no more', async ({
    page,
  }) => {
    await threeShots(page);
    const [, , third] = await clipsOn(page, 'V1');
    const { tail } = await grips(page, third.id);
    // A press alone says nothing.
    await page.mouse.move(...tail);
    await page.mouse.down();
    await page.mouse.move(tail[0] + 1, tail[1]);
    expect(await label(page)).toBeNull();
    await page.mouse.move(tail[0] - 48, tail[1], { steps: 4 });
    await expect.poll(() => label(page)).toBe('−12 frames, now 1 s 18 frames');
    // Back where it was it still says so: the drag is not over.
    await page.mouse.move(...tail);
    await expect.poll(() => label(page)).toBe('0 frames, now 2 s');
    await page.mouse.move(tail[0] + 45 * 4, tail[1], { steps: 4 });
    await expect.poll(() => label(page)).toBe('! +1 s, now 3 s, as far as it goes');
    // One picture, of the frame that is trimmed to, as before.
    expect(await titles(page)).toBeNull();
    expect(await playhead(page)).toBe(209);
    await page.keyboard.press('Escape');
    expect(await label(page)).toBeNull();
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(THREE);
    expect(await playhead(page)).toBe(75);

    // With everything that follows, and with a word of its own.
    const [first] = await clipsOn(page, 'V1');
    await page.keyboard.down('Alt');
    await drag(page, (await grips(page, first.id)).tail, -15);
    await expect.poll(() => label(page)).toBe('Ripple: −15 frames, now 1 s 15 frames');
    await page.mouse.up();
    await page.keyboard.up('Alt');
    expect(await label(page)).toBeNull();
    expect(await row(page, 'V1')).toEqual(['0+45@1.00', '45+60@1.00', '105+60@1.00']);
  });

  test('the words stay in the window, and the page is not laid out again to find room for them', async ({
    page,
  }) => {
    await threeShots(page);
    // The last clip ends just before the right edge of the lanes.
    const lanes = (await page.locator('.tl__lanes').boundingBox())!;
    await page.evaluate((ppf) => (window as any).tandem.ui.getState().set({ ppf }), (lanes.width - 8) / 180);
    const [, , third] = await clipsOn(page, 'V1');
    const { tail } = await grips(page, third.id);
    await page.mouse.move(...tail);
    await page.mouse.down();
    const step = async (by: number): Promise<void> => {
      await page.mouse.move(tail[0] - by, tail[1]);
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
    };
    await step(20);
    await expect.poll(() => label(page)).toMatch(/^−\d frames, now/);
    const words = (await page.locator('.drop-mode').boundingBox())!;
    expect(words.x + words.width).toBeLessThanOrEqual(lanes.x + lanes.width - 3);
    expect(words.x + words.width).toBeGreaterThan(lanes.x + lanes.width - 6);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const styled = async (): Promise<number> =>
      (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'RecalcStyleCount')!.value;
    const before = await styled();
    for (let i = 0; i < 40; i++) await step(20 + (i % 20) * 8);
    // Three times a step. Asking where to put the words, after they were written, made it five.
    expect((await styled()) - before).toBeLessThan(40 * 4);
    await page.mouse.up();
  });

  test('a cut that is rolled is seen from both sides, and the playhead stays where it is', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await threeShots(page);
    const [, second] = await clipsOn(page, 'V1');
    await page.evaluate((id) => (window as any).tandem.ui.getState().select([id]), second.id);
    const one = await canvasSize(page);
    const frame = (await page.locator('.viewer__frame').boundingBox())!;
    await expect(page.locator('.gizmo')).toBeVisible();
    await page.keyboard.down('Control');
    await drag(page, (await grips(page, second.id)).head, 10);
    await expect.poll(() => titles(page)).toEqual(['Before the cut', 'After the cut']);
    expect(await label(page)).toBe('Cut: +10 frames');
    // Two pictures of the shape that one has, and nothing over them that belongs to the one.
    const pair = (await page.locator('.viewer__frame').boundingBox())!;
    expect(pair.width / pair.height).toBeCloseTo((2 * frame.width) / frame.height, 1);
    const [w, h] = await canvasSize(page);
    expect(w / h).toBeCloseTo((2 * one[0]) / one[1], 1);
    await expect(page.locator('.gizmo')).toBeHidden();
    // They are not black. The pictures are read off the page, as somebody sees them.
    const light = async (half: 0 | 1): Promise<number> => {
      const clip = {
        x: pair.x + (half * pair.width) / 2 + 20,
        y: pair.y + pair.height / 2,
        width: 100,
        height: 40,
      };
      const png = (await page.screenshot({ clip })).toString('base64');
      return page.evaluate(async (png) => {
        const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const canvas = new OffscreenCanvas(img.width, img.height);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const { data } = ctx.getImageData(0, 0, img.width, img.height);
        return data.reduce((sum, v, i) => sum + (i % 4 < 3 ? v : 0), 0) / (img.width * img.height * 3);
      }, png);
    };
    expect(await light(0)).toBeGreaterThan(20);
    expect(await light(1)).toBeGreaterThan(20);
    expect(await playhead(page)).toBe(75);
    await page.mouse.move((await grips(page, second.id)).head[0] + 600, 500, { steps: 6 });
    await expect.poll(() => label(page)).toBe('! Cut: +1 s, as far as it goes');
    await page.mouse.up();
    await page.keyboard.up('Control');
    // The timeline is back, in its own size, and so is what lies over it.
    await expect.poll(() => canvasSize(page)).toEqual(one);
    expect(await titles(page)).toBeNull();
    expect(await label(page)).toBeNull();
    await expect(page.locator('.gizmo')).toBeVisible();
    expect(await playhead(page)).toBe(75);
    const rolled = ['0+90@1.00', '90+30@2.00', '120+60@1.00'];
    expect([await row(page, 'V1'), await row(page, 'A1')]).toEqual([rolled, rolled]);
    await page.keyboard.press('Control+z');
    expect([await row(page, 'V1'), await row(page, 'A1')]).toEqual([THREE, THREE]);
    expect(errors).toEqual([]);
  });

  test('a picture that was enlarged and moved about comes back where it was', async ({ page }) => {
    await threeShots(page);
    const [, second] = await clipsOn(page, 'V1');
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ viewerZoom: 1 }));
    const stage = page.locator('.viewer__stage');
    const place = () => stage.evaluate((el) => [el.scrollLeft, el.scrollTop]);
    await stage.evaluate((el) => el.scrollTo(300, 200));
    await expect.poll(place).toEqual([300, 200]);
    await page.keyboard.down('Control');
    await drag(page, (await grips(page, second.id)).head, 10);
    await expect.poll(() => titles(page)).not.toBeNull();
    // Both are seen whole.
    const [frame, room] = [
      (await page.locator('.viewer__frame').boundingBox())!,
      (await stage.boundingBox())!,
    ];
    expect(frame.width).toBeLessThanOrEqual(room.width);
    expect(frame.height).toBeLessThanOrEqual(room.height);
    expect(await stage.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await page.mouse.up();
    await page.keyboard.up('Control');
    await expect.poll(() => titles(page)).toBeNull();
    expect(await place()).toEqual([300, 200]);
  });

  test('a slip stops where the file does, with picture and sound in step', async ({ page }) => {
    await threeShots(page);
    const [, second] = await clipsOn(page, 'V1');
    const [, sound] = await clipsOn(page, 'A1');
    // Of the sound there is less left: the pair stops there, and does not come apart.
    await commit(page, [{ op: 'updateClip', id: sound.id, patch: { sourceIn: 0.5 } }]);
    await tool(page, 'slip');
    const { body } = await grips(page, second.id);
    await drag(page, body, -10);
    await expect.poll(() => titles(page)).toEqual(['First frame', 'Last frame']);
    expect(await label(page)).toBe('Slip: 10 frames later in the file');
    await page.mouse.move(body[0] + 50 * 4, body[1], { steps: 8 });
    await expect.poll(() => label(page)).toBe('! Slip: 15 frames earlier in the file, as far as it goes');
    expect(await playhead(page)).toBe(75);
    await page.mouse.up();
    expect(await titles(page)).toBeNull();
    expect((await row(page, 'V1'))[1]).toBe('60+60@0.50');
    expect((await row(page, 'A1'))[1]).toBe('60+60@0.00');
    await page.keyboard.press('Control+z');
    expect((await row(page, 'V1'))[1]).toBe('60+60@1.00');
    expect((await row(page, 'A1'))[1]).toBe('60+60@0.50');

    // What cannot be slipped says why, and shows the timeline.
    await commit(page, [{ op: 'updateClip', id: second.id, patch: { freeze: true } }]);
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ linkedSelection: false }));
    await drag(page, body, -10);
    await expect.poll(() => label(page)).toBe('A frozen frame has nothing to slip.');
    expect(await titles(page)).toBeNull();
    await page.mouse.up();
    expect(await label(page)).toBeNull();
    await page.evaluate(() => (window as any).tandem.ui.getState().set({ linkedSelection: true }));
  });

  test('a slide moves the clip and both cuts beside it, and Escape takes all of it back', async ({
    page,
  }) => {
    await threeShots(page);
    const [, second] = await clipsOn(page, 'V1');
    await tool(page, 'slip');
    const { body } = await grips(page, second.id);
    await page.keyboard.down('Control');
    await drag(page, body, 10);
    await expect.poll(() => titles(page)).toEqual(['Before the clip', 'After the clip']);
    expect(await label(page)).toBe('Slide: +10 frames');
    // The clip stays under the pointer.
    expect(Math.abs((await boxOf(page, second.id)).x - (body[0] - 120 + 40))).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    expect(await titles(page)).toBeNull();
    expect(await label(page)).toBeNull();
    await page.mouse.move(body[0] + 80, body[1]);
    expect(await titles(page)).toBeNull();
    await page.mouse.up();
    expect(await row(page, 'V1')).toEqual(THREE);

    await drag(page, body, 100);
    await expect.poll(() => label(page)).toBe('! Slide: +1 s, as far as it goes');
    await page.mouse.up();
    await page.keyboard.up('Control');
    // What it shows is what it showed; the shot before it goes on, the one after begins later.
    const slid = ['0+90@1.00', '90+60@1.00', '150+30@2.00'];
    expect([await row(page, 'V1'), await row(page, 'A1')]).toEqual([slid, slid]);
    expect(await playhead(page)).toBe(75);
    await page.keyboard.press('Control+z');
    expect([await row(page, 'V1'), await row(page, 'A1')]).toEqual([THREE, THREE]);
  });

  test('the viewer is laid out anew twice for a drag, however long it goes on', async ({ page }) => {
    await countDrawings(page, 'Viewer');
    await threeShots(page);
    const [, second] = await clipsOn(page, 'V1');
    await page.evaluate((id) => (window as any).tandem.ui.getState().select([id]), second.id);
    await tool(page, 'slip');
    const { body } = await grips(page, second.id);
    const was = await drawingsAtRest(page);
    expect(was).toBeGreaterThan(0);
    await drag(page, body, -20, 20);
    await expect.poll(() => titles(page)).not.toBeNull();
    await page.mouse.move(body[0] - 40, body[1], { steps: 20 });
    await expect.poll(() => label(page)).toBe('Slip: 10 frames later in the file');
    expect((await drawings(page)) - was).toBe(1);
    await page.mouse.up();
    await expect.poll(() => titles(page)).toBeNull();
    // The project has changed with the release, and the viewer goes by the project as ever.
    expect((await drawings(page)) - was).toBeLessThanOrEqual(3);
  });
});

test.describe('trimming beside others', () => {
  /** Another person, in a browser of their own, who came by an invitation. */
  async function joined(page: Page, browser: Browser, role: 'editor' | 'viewer') {
    await expect(page.locator('.conn')).toContainText('All changes synced');
    const link: string = await page.evaluate((role) => (window as any).tandem.session.inviteLink(role), role);
    const context = await browser.newContext();
    await noReloads(context);
    const other = await context.newPage();
    await other.goto(link);
    await other.waitForFunction(
      () => Object.keys((window as any).tandem?.session?.store.get().clips ?? {}).length === 6,
    );
    return { other, close: () => context.close() };
  }

  const online = (page: Page): Promise<boolean> =>
    page.evaluate(() => {
      const { online, shared } = (window as any).tandem.session.getMeta();
      return online && shared;
    });

  test('a slide goes on beside what somebody else does, and ends when its clip is taken', async ({
    page,
    browser,
  }) => {
    await noReloads(page);
    await threeShots(page);
    test.skip(!(await online(page)), 'no collaboration server, or it is not taking new projects');
    const { other, close } = await joined(page, browser, 'editor');
    const [first, second] = await clipsOn(page, 'V1');
    const sounds = await clipsOn(page, 'A1');
    await tool(page, 'slip');
    const { body } = await grips(page, second.id);
    await page.keyboard.down('Control');
    await drag(page, body, -20);
    await expect.poll(() => titles(page)).toEqual(['Before the clip', 'After the clip']);
    // The shot in front is taken away: there is room there now, and what is seen is black on that side.
    await commit(
      other,
      [first.id, sounds[0].id].map((id) => ({ op: 'removeClip', id })),
    );
    await expect.poll(() => clipsOn(page, 'V1').then((c) => c.length)).toBe(2);
    await expect.poll(() => label(page)).toBe('Slide: −20 frames');
    expect(await titles(page)).toEqual(['Before the clip', 'After the clip']);
    // Nothing of the two pictures or of the words reaches the other screen.
    expect(await titles(other)).toBeNull();
    expect(await label(other)).toBeNull();
    // The track is locked: the drag is over, the reason is said, and nothing of it stays behind.
    await commit(other, [{ op: 'updateTrack', id: second.trackId, patch: { locked: true } }]);
    await expect(toast(page, 'V1 is locked now. Nothing was changed.')).toBeVisible();
    expect(await titles(page)).toBeNull();
    expect(await label(page)).toBeNull();
    await page.mouse.up();
    await page.keyboard.up('Control');
    expect(await row(page, 'V1')).toEqual(THREE.slice(1));
    await close();
  });

  test('somebody who may only look trims nothing, and can still go to a shot to look at its colours', async ({
    page,
    browser,
  }) => {
    await noReloads(page);
    await threeShots(page);
    test.skip(!(await online(page)), 'no collaboration server, or it is not taking new projects');
    const { other, close } = await joined(page, browser, 'viewer');
    await other.evaluate(() => (window as any).tandem.ui.getState().set({ ppf: 4, scrollX: 0 }));
    const [, , third] = await clipsOn(other, 'V1');
    await tool(other, 'slip');
    const { body } = await grips(other, third.id);
    for (const key of ['', 'Control']) {
      if (key) await other.keyboard.down(key);
      await drag(other, body, -10);
      expect(await titles(other)).toBeNull();
      expect(await label(other)).toBeNull();
      await other.mouse.up();
      if (key) await other.keyboard.up(key);
    }
    await other.keyboard.press('Alt+,');
    await expect(other.locator('.toast').last()).toBeVisible();
    expect(await titles(other)).toBeNull();
    expect(await row(other, 'V1')).toEqual(THREE);

    await tool(other, 'select');
    await other.evaluate(() => (window as any).tandem.ui.getState().set({ workspace: 'color' }));
    const before = await playhead(other);
    expect(before).toBeLessThan(third.start);
    await other.mouse.click(...(await grips(other, third.id)).body);
    await expect.poll(() => playhead(other)).toBeGreaterThanOrEqual(third.start);
    expect(await playhead(page)).toBe(75);
    await close();
  });
});

test('each of two pictures fills its half of the canvas with what it is alone', async ({ page }) => {
  await openLab(page);
  const r = await page.evaluate(async () => {
    const { lab } = window as any;
    const { core } = lab;
    lab.init(320, 180);
    const vid = await lab.addFile('vid', '/fixtures/testsrc.mp4', 'testsrc.mp4');
    const v1 = core.makeTrack('video', 0);
    const p = core.applyEdits(core.emptyProject({ width: 320, height: 180 }), [
      { op: 'addTrack', track: v1 },
      { op: 'addAsset', asset: vid },
      { op: 'addClip', clip: core.makeClip('video', v1.id, { assetId: 'vid', start: 0, duration: 120 }) },
    ]);
    const { compositor: c, sources } = lab;
    const { gl } = c;
    /** What is on the canvas now, before the browser has shown it and let go of it. */
    const read = (x: number, w: number): Uint8Array => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const px = new Uint8Array(w * 180 * 4);
      gl.readPixels(x, 0, w, 180, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const differ = (a: Uint8Array, b: Uint8Array): number => {
      let most = 0;
      for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i]));
      return most;
    };
    const alone: Uint8Array[] = [];
    for (const frame of [20, 75]) {
      const desc = core.resolveFrame(p, frame);
      await sources.prepare(p, desc, true, 320, 180);
      c.render(p, desc, sources, {});
      alone.push(read(0, 320));
    }
    // Both at once need a clip of their own each, or one decoder would run to and fro between them.
    const own = [20, 75].map((frame, i) => {
      const [layer] = core.resolveFrame(p, frame).layers;
      return { frame, layers: [{ ...layer, layer: { ...layer.layer, key: `side-${i}` } }] };
    });
    const both = { frame: 20, layers: own.flatMap((one) => one.layers) };
    await sources.prepare(p, both, true, 320, 180);
    c.setSize(320, 180, 640, 180);
    c.render(p, own[0], sources, { half: 0 });
    c.render(p, own[1], sources, { half: 1 });
    const out = {
      apart: differ(alone[0], alone[1]),
      left: differ(alone[0], read(0, 320)),
      right: differ(alone[1], read(320, 320)),
      emptied: 0,
      kept: 0,
      error: 0,
    };
    c.render(p, own[0], sources, { half: 0 });
    c.render(p, own[1], sources, { half: 1 });
    c.blank(0);
    out.emptied = read(0, 320).reduce((most, v, i) => (i % 4 < 3 ? Math.max(most, v) : most), 0);
    out.kept = differ(alone[1], read(320, 320));
    out.error = gl.getError();
    return out;
  });
  expect(r.apart).toBeGreaterThan(100);
  // One code value to either side for the dither, which goes by where on the canvas it is.
  expect(r.left).toBeLessThanOrEqual(2);
  expect(r.right).toBeLessThanOrEqual(2);
  expect(r).toMatchObject({ emptied: 0, error: 0 });
  expect(r.kept).toBeLessThanOrEqual(2);
});
