import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';
import { openKit } from './picture-kit';

/**
 * Taking the shaking out: found out in a worker (packages/engine/src/media/steady.ts) and drawn by the
 * compositor, with a film that the engine wrote itself just before. In it a picture with patches of colour
 * trembles by keyframes and goes slowly to the right.
 */
const FRAMES = 75;
test.beforeEach(async ({ page }) => {
  await openKit(page, 640, 360);
  await page.evaluate(async (frames) => {
    const { lab, kit } = window as any;
    const dice = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const room = await kit.still('room', 960, 540, (g: CanvasRenderingContext2D, w: number, h: number) => {
      const r = dice(5);
      for (let i = 0; i < 320; i++) {
        g.fillStyle = `hsl(${r() * 360} ${20 + r() * 50}% ${15 + r() * 70}%)`;
        const s = 150 * (1 - i / 380);
        g.fillRect(r() * (w + s) - s, r() * (h + s) - s, s * (0.3 + r()), s * (0.3 + r()));
      }
    });
    const hand = (n: number) => ({
      x: 0.012 * Math.sin(n * 1.1) + 0.009 * Math.sin(n * 0.63 + 2) + (n - frames / 2) * 0.0007,
      y: 0.014 * Math.sin(n * 0.9 + 1) + 0.008 * Math.sin(n * 0.5),
      rotation: 0.8 * Math.sin(n * 0.8 + 0.5),
    });
    const line = (key: 'x' | 'y' | 'rotation') =>
      Array.from({ length: frames }, (_, t) => ({ t, v: hand(t)[key], e: 'hold' }));
    const settings = {
      ...{ container: 'webm', videoCodec: 'vp9', audioCodec: 'opus', width: 640, height: 360 },
      ...{ fpsNum: 30, fpsDen: 1, videoBitrate: 6_000_000, audioBitrate: 96_000, range: null },
      ...{ includeVideo: true, includeAudio: false, dynamicRange: 'sdr', keyFrameInterval: 1 },
    };
    const written = async (id: string, project: any): Promise<any> => {
      const { blob } = await lab.engine.exportProject(project, lab.resolver, settings);
      return { asset: await lab.addFile(id, URL.createObjectURL(blob), `${id}.webm`), blob };
    };
    const { core } = lab;
    const project = (assets: any[], clip: object) =>
      kit.project(assets, [{ type: 'video', duration: frames, ...clip }], { fpsNum: 30, fpsDen: 1 });
    const { asset, blob } = await written(
      'shaky',
      project([room], {
        ...{ type: 'image', assetId: 'room', scaleX: 1.25, scaleY: 1.25 },
        keyframes: { x: line('x'), y: line('y'), rotation: line('rotation') },
      }),
    );
    const steadied = await lab.engine.watch({ blob }, { what: 'steady', from: 0, to: asset.duration });
    /** A project with the film, as it was filmed or steady, and what else the clip has. */
    const shows = (steady: boolean, clip: object = {}) => {
      const p = project([asset], { assetId: 'shaky', ...clip });
      return steady ? core.applyEdits(p, core.steadyClip(p, 'clip0', [steadied.path])) : p;
    };
    /** By how much what is drawn changes from frame to frame. */
    const change = async (p: any, at: readonly number[]): Promise<number> => {
      let sum = 0;
      for (const n of at)
        sum += kit.apart((await kit.shoot(p, n)).px, (await kit.shoot(p, n + 1)).px).mean / at.length;
      return sum;
    };
    Object.assign(kit, { steadied, shows, change, written });
  }, FRAMES);
});

test('the picture stands steady, with no edge to be seen, at every strength', async ({ page }) => {
  const errors = trackErrors(page);
  const r = await page.evaluate(async () => {
    const { kit, lab } = window as any;
    const at = [12, 25, 40, 58];
    const p = kit.shows(true);
    const { steady } = p.clips.clip0;
    const less = lab.core.applyEdits(p, [
      { op: 'updateClip', id: 'clip0', patch: { steady: { ...steady, strength: 0.5 } } },
    ]);
    const off = lab.core.applyEdits(p, [
      { op: 'updateClip', id: 'clip0', patch: { steady: { ...steady, enabled: false } } },
    ]);
    const plain = kit.shows(false);
    return {
      raw: await kit.change(plain, at),
      half: await kit.change(less, at),
      whole: await kit.change(p, at),
      off: kit.apart((await kit.shoot(off, 25)).px, (await kit.shoot(plain, 25)).px).most,
      zoom: steady.zoom,
      size: steady.path.length / kit.steadied.path.frames.length,
      found: { cuts: kit.steadied.cuts, blind: kit.steadied.blind, held: kit.steadied.held },
    };
  });
  expect(r.found).toEqual({ cuts: [], blind: 0, held: 0 });
  expect(r.whole).toBeLessThan(r.raw * 0.2);
  expect(r.half).toBeLessThan(r.raw * 0.75);
  expect(r.half).toBeGreaterThan(r.whole * 1.5);
  expect(r.off).toBe(0);
  expect(r.zoom).toBeGreaterThan(1.03);
  expect(r.zoom).toBeLessThan(1.15);
  expect(r.size).toBeLessThan(14);
  expect(errors).toEqual([]);
});

test('the film that is exported shows what the preview shows, also of both halves of a cut, backwards and inside a compound clip', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const { kit, lab } = window as any;
    const { core } = lab;
    const p = kit.shows(true);
    const want = async (n: number): Promise<Uint8Array> => (await kit.shoot(p, n)).px;
    const { asset } = await kit.written('out', p);
    const out = kit.project([asset], [{ type: 'video', assetId: 'out', duration: 75 }], {
      fpsNum: 30,
      fpsDen: 1,
    });
    const cut = core.applyEdits(p, core.splitClips(p, ['clip0'], 33).edits);
    const back = core.applyEdits(p, [{ op: 'updateClip', id: 'clip0', patch: { reverse: true } }]);
    const made = core.makeCompound(p, ['clip0'], 'Inside');
    const inside = core.applyEdits(p, made.edits);
    const res: Record<string, number[]> = { out: [], cut: [], back: [], inside: [], next: [] };
    for (const n of [5, 31, 32, 33, 34, 60]) {
      const px = await want(n);
      const apart = async (q: any, at: number): Promise<number> =>
        kit.apart((await kit.shoot(q, at)).px, px).mean;
      res.out.push(await apart(out, n));
      res.cut.push(await apart(cut, n));
      res.back.push(await apart(back, 74 - n));
      res.inside.push(await apart(inside, n));
      // What a picture that is moved by what belongs to the frame after it looks like.
      const shifted = core.applyEdits(kit.shows(false), [
        {
          op: 'updateClip',
          id: 'clip0',
          patch: {
            steady: {
              ...p.clips.clip0.steady,
              path: core.packSteady({
                ...kit.steadied.path,
                frames: kit.steadied.path.frames.map((f: any, i: number, all: any[]) => ({
                  ...all[Math.min(all.length - 1, i + 1)],
                  t: f.t,
                })),
              }),
            },
          },
        },
      ]);
      res.next.push(await apart(shifted, n));
    }
    return { res, compound: made.edits.length };
  });
  expect(r.compound).toBeGreaterThan(0);
  const most = (list: number[]): number => Math.max(...list);
  expect(most(r.res.cut)).toBe(0);
  expect(most(r.res.back)).toBe(0);
  expect(most(r.res.inside)).toBeLessThan(0.6);
  expect(most(r.res.out)).toBeLessThan(2.5);
  // And that would be seen.
  expect(Math.min(...r.res.next)).toBeGreaterThan(most(r.res.out) * 1.5);
});

test('what is hidden stays hidden, and what an effect lays over the picture does not tremble', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const { kit, lab } = window as any;
    const { core } = lab;
    // A place of the room, covered in the film as it came, by a cover that goes along with the room.
    const vignette = { ...kit.fx('vignette'), params: { ...kit.fx('vignette').params, amount: 1 } };
    const white = await kit.still('white', 640, 360, (g: CanvasRenderingContext2D, w: number, h: number) => {
      g.fillStyle = '#fff';
      g.fillRect(0, 0, w, h);
    });
    // The path of the shaky film, laid over a white one: whatever moves in it is the effect.
    const { asset } = await kit.written(
      'plain',
      kit.project([white], [{ type: 'image', assetId: 'white', duration: 75 }], { fpsNum: 30, fpsDen: 1 }),
    );
    const plain = (effects: any[]) => {
      const p = kit.project([asset], [{ type: 'video', assetId: 'plain', duration: 75, effects }], {
        ...{ fpsNum: 30, fpsDen: 1 },
      });
      return core.applyEdits(p, core.steadyClip(p, 'clip0', [kit.steadied.path]));
    };
    const over = plain([vignette]);
    const hidden = core.hideArea(plain([]), 'clip0', 20, {
      style: 'solid',
      area: { x: 0.4, y: 0.55, w: 0.12, h: 0.2 },
    });
    const covered = core.applyEdits(plain([]), hidden.edits);
    const both = core.applyEdits(
      over,
      core.hideArea(over, 'clip0', 20, { style: 'solid', area: { x: 0.4, y: 0.55, w: 0.12, h: 0.2 } }).edits,
    );
    let still = 0;
    const off: number[] = [];
    for (const n of [8, 20, 21, 22, 50]) {
      still = Math.max(still, kit.apart((await kit.shoot(over, n)).px, (await kit.shoot(over, 20)).px).mean);
      for (const p of [covered, both]) {
        const { px } = await kit.shoot(p, n);
        const area = core.hiddenAt(
          p,
          p.clips.clip0,
          p.clips.clip0.effects.find((e: any) => e.type === 'hideArea').id,
          n,
        );
        // The middle of what is black.
        let [sx, sy, c] = [0, 0, 0];
        for (let y = 60; y < 300; y++)
          for (let x = 100; x < 480; x++)
            if (px[(y * 640 + x) * 4 + 1] < 60) [sx, sy, c] = [sx + x + 0.5, sy + y + 0.5, c + 1];
        off.push(Math.hypot(sx / c - area.x * 640, sy / c - area.y * 360));
      }
    }
    const [a, b] = [20, 22].map((n) => core.hiddenAt(covered, covered.clips.clip0, hidden.effectId, n));
    return { still, off: Math.max(...off), moves: Math.hypot((a.x - b.x) * 640, (a.y - b.y) * 360) };
  });
  expect(r.still).toBeLessThan(0.7);
  expect(r.off).toBeLessThan(1);
  // The cover does move in the frame: it goes along with the picture.
  expect(r.moves).toBeGreaterThan(3);
});

test('a frame that is shown while the decoder is on its way is moved by what belongs to it', async ({
  page,
}) => {
  const r = await page.evaluate(async () => {
    const { kit, lab } = window as any;
    const { core, compositor, sources } = lab;
    const p = kit.shows(true);
    const right = (await kit.shoot(p, 30)).px;
    // The frame 33 is asked for, and the decoder has the frame 30 still.
    const late = {
      getTexture: () => sources.getTexture(core.resolveFrame(p, 30).layers[0].layer, p, 640, 360),
      getLut: () => null,
    };
    compositor.render(p, core.resolveFrame(p, 33), late);
    return kit.apart(compositor.readPixels(), right).mean;
  });
  expect(r).toBe(0);
});
