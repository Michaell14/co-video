import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';
import { openKit } from './picture-kit';

/** A clip that is shown whole, on a soft and darker copy of itself that fills the frame. */
test.describe('render engine: a clip on a blurred copy of itself', () => {
  test('nothing of the frame is left free, the clip itself is as it was, and one that fills the frame costs nothing', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page, 180, 320);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const wide = await kit.still('wide', 320, 180, kit.scene);
      const photo = await kit.still(
        'photo',
        180,
        320,
        (g: CanvasRenderingContext2D) => {
          g.fillStyle = '#a04020';
          g.fillRect(0, 0, 180, 320);
        },
        'image/jpeg',
      );
      const shot = (pic: any, clip: object, frame = 0) =>
        kit.shoot(kit.project([pic], [{ assetId: pic.id, ...clip }]), frame);
      const bars = await shot(wide, { fit: 'contain' });
      const blur = await shot(wide, { fit: 'blur' });
      const filled = await shot(wide, { fit: 'cover' });
      // The rows of the clip itself, without the two in which its edge is.
      const rows = (px: Uint8Array) => px.subarray(180 * 4 * 112, 180 * 4 * 208);
      const dark = (px: Uint8Array) => {
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] < 24) n++;
        return n / (px.length / 4);
      };
      /** How fine the picture is above the clip: how far neighbours in a row are apart. */
      const fine = (px: Uint8Array) => {
        let most = 0;
        for (let i = 180 * 4 * 80; i < 180 * 4 * 81 - 4; i++)
          most = Math.max(most, Math.abs(px[i] - px[i + 4]));
        return most;
      };
      const same = [await shot(photo, { fit: 'contain' }), await shot(photo, { fit: 'blur' })];
      return {
        bars: dark(bars.px),
        blur: dark(blur.px),
        clip: kit.apart(rows(bars.px), rows(blur.px)).most,
        fine: [fine(filled.px), fine(blur.px)],
        // As a clip that fills the frame, but darker.
        light: [filled, blur].map(({ px }) => kit.at(px, 0.5, 0.05).reduce((a: number, b: number) => a + b)),
        cost: blur.passes - bars.passes,
        filled: [same[1].passes - same[0].passes, kit.apart(same[0].px, same[1].px).most],
        engine: typeof lab.compositor,
      };
    });
    expect(r.bars).toBeGreaterThan(0.6);
    // The ramp in the scene begins at black.
    expect(r.blur).toBeLessThan(0.01);
    expect(r.clip).toBeLessThanOrEqual(1);
    expect(r.fine[1]).toBeLessThan(r.fine[0] / 4);
    expect(r.light[1] / r.light[0]).toBeGreaterThan(0.6);
    expect(r.light[1] / r.light[0]).toBeLessThan(0.9);
    // Its picture has mipmaps here: it is not taken down in steps as well.
    expect(r.cost).toBeLessThanOrEqual(4);
    expect(r.filled).toEqual([0, 0]);
    expect(errors).toEqual([]);
  });

  test('the copy stands still, turns by quarters, is mirrored and cropped, and has the look of the clip', async ({
    page,
  }) => {
    await openKit(page, 180, 320);
    const r = await page.evaluate(async () => {
      const { kit } = window as any;
      // A picture whose left third is red, whose right one is blue and which is green between them.
      const pic = await kit.still('three', 320, 180, (g: CanvasRenderingContext2D) => {
        for (const [i, c] of ['#c03030', '#30a040', '#3040c0'].entries()) {
          g.fillStyle = c;
          g.fillRect(i * 107, 0, 107, 180);
        }
      });
      const shot = (clip: object, frame = 0) =>
        kit.shoot(kit.project([pic], [{ assetId: 'three', fit: 'blur', ...clip }]), frame);
      /** Which of the three colours a point has the most of. */
      const colour = (px: Uint8Array, x: number, y: number) => {
        const c = kit.at(px, x, y);
        return ['red', 'green', 'blue'][c.indexOf(Math.max(...c))];
      };
      const key = (from: number, to: number) => [
        { t: 0, v: from, e: 'linear' },
        { t: 20, v: to, e: 'linear' },
      ];
      const corner = (px: Uint8Array) => px.subarray(0, 180 * 4 * 90);
      const plain = await shot({});
      const moved = await shot(
        { keyframes: { x: key(0, 0.3), scaleX: key(1, 0.6), scaleY: key(1, 0.6) } },
        20,
      );
      const crop = await shot({ cropR: 0.7 });
      const cropping = await shot({ keyframes: { cropR: key(0, 0.7) } }, 20);
      const turned = await shot({ rotation: 90, scaleX: 0.4, scaleY: 0.4 });
      const tilted = await shot({ rotation: 20, scaleX: 0.4, scaleY: 0.4 });
      const grey = await shot({ effects: [kit.look('classicMono')] });
      const [g0, g1] = kit.at(grey.px, 0.5, 0.05);
      return {
        // What fills a tall frame of a wide picture is its middle.
        plain: colour(plain.px, 0.5, 0.05),
        moved: kit.apart(corner(plain.px), corner(moved.px)).most,
        crop: colour(crop.px, 0.5, 0.05),
        cropping: kit.apart(corner(plain.px), corner(cropping.px)).most,
        // Lying on its side it stands as the clip does: what is left of it is above.
        turned: [colour(turned.px, 0.5, 0.05), colour(turned.px, 0.5, 0.95)],
        tilted: colour(tilted.px, 0.5, 0.05),
        mirrored: await (async () => {
          const half = { cropL: 0.1, cropR: 0.1 };
          const wide = async (more: object) => {
            const { px } = await shot({ ...half, scaleX: 0.3, scaleY: 0.3, rotation: 90, ...more });
            return [colour(px, 0.5, 0.05), colour(px, 0.5, 0.95)];
          };
          return [
            await wide({ flipH: true }),
            await wide({ scaleX: -0.3 }),
            await wide({ flipH: true, scaleX: -0.3 }),
          ];
        })(),
        grey: Math.abs(g0 - g1),
      };
    });
    expect(r.plain).toBe('green');
    expect(r.moved).toBeLessThanOrEqual(1);
    expect(r.crop).toBe('red');
    expect(r.cropping).toBeLessThanOrEqual(1);
    expect(r.turned).toEqual(['red', 'blue']);
    expect(r.tilted).toBe('green');
    expect(r.mirrored).toEqual([
      ['blue', 'red'],
      ['blue', 'red'],
      ['red', 'blue'],
    ]);
    expect(r.grey).toBeLessThanOrEqual(1);
  });

  test('clip and copy fade as one, and what is done in the frame is done to the clip alone', async ({
    page,
  }) => {
    await openKit(page, 180, 320);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const pic = await kit.still('scene', 320, 180, kit.scene);
      const shot = (clip: object, frame = 0, below: object[] = []) =>
        kit.shoot(kit.project([pic], [...below, { assetId: 'scene', fit: 'blur', ...clip }]), frame);
      const whole = await shot({});
      const half = await shot({ opacity: 0.5 });
      let off = 0;
      for (let i = 0; i < whole.px.length; i++)
        if (i % 4 < 3) off = Math.max(off, Math.abs(half.px[i] - whole.px[i] / 2));
      const red = { type: 'solid', shape: { ...core.DEFAULT_SHAPE, fill: '#ff0000' } };
      // A blend mode works with the two together too: over white, "multiply" gives them back.
      const white = { type: 'solid', shape: { ...core.DEFAULT_SHAPE, fill: '#ffffff' } };
      const multiplied = await shot({ blend: 'multiply' }, 0, [white]);
      const covered = await shot({}, 0, [red]);
      const shadow = await shot({
        effects: [kit.fx('dropShadow', { distance: 60, angle: 90, blur: 0, opacity: 1, color: '#000000' })],
      });
      const bare = [shadow, whole].map(({ px }) => kit.at(px, 0.5, 0.05).join());
      // Fading from nothing, both sides of a transition are whole pictures.
      const v1 = core.makeTrack('video', 0);
      const clip = (id: string, start: number, more: object) =>
        core.makeClip('image', v1.id, { id, assetId: 'scene', fit: 'blur', start, duration: 40, ...more });
      const p = core.applyEdits(core.emptyProject({ width: 180, height: 320 }), [
        { op: 'addTrack', track: v1 },
        { op: 'addAsset', asset: pic },
        { op: 'addClip', clip: clip('a', 0, {}) },
        { op: 'addClip', clip: clip('b', 40, { transIn: core.makeTransition('crossDissolve', 20) }) },
      ]);
      const dissolve = await kit.shoot(p, 40);
      return {
        off,
        multiplied: kit.apart(whole.px, multiplied.px).most,
        covered: kit.apart(whole.px, covered.px).most,
        shadow: kit.at(shadow.px, 0.5, 0.7),
        below: kit.at(whole.px, 0.5, 0.7),
        bare,
        dissolve: kit.apart(whole.px, dissolve.px).mean,
      };
    });
    expect(r.off).toBeLessThanOrEqual(2);
    expect(r.multiplied).toBeLessThanOrEqual(2);
    expect(r.covered).toBeLessThanOrEqual(1);
    expect(Math.max(...r.shadow)).toBeLessThan(6);
    expect(Math.min(...r.below)).toBeGreaterThan(20);
    expect(r.bare[0]).toBe(r.bare[1]);
    expect(r.dissolve).toBeLessThan(1);
  });

  test('a clip with a hole in it keeps its copy however large it is', async ({ page }) => {
    await openKit(page, 320, 180);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const paint = (g: CanvasRenderingContext2D) => {
        g.fillStyle = '#c08a68';
        g.fillRect(0, 0, 320, 180);
      };
      const photo = await kit.still('photo', 320, 180, paint, 'image/jpeg');
      const logo = await kit.still('logo', 320, 180, (g: CanvasRenderingContext2D) => {
        paint(g);
        g.clearRect(0, 0, 60, 60);
      });
      const { DEFAULT_MASK } = lab.core;
      const mask = { ...DEFAULT_MASK, type: 'ellipse', x: 0.5, y: 0.5, w: 0.5, h: 0.5, feather: 0 };
      const out: Record<string, number[]> = {};
      for (const [name, pic, clip] of [
        ['nothing', photo, {}],
        ['a mask', photo, { mask }],
        ['a crop', photo, { cropL: 0.2 }],
        ['round corners', photo, { effects: [kit.fx('roundCorners', { radius: 0.6 })] }],
        ['a picture with a clear corner', logo, {}],
      ] as [string, any, object][]) {
        out[name] = [];
        // On either side of the size at which its box covers the frame.
        for (const scale of [0.98, 1, 1.02]) {
          const shot = (fit: string) =>
            kit.shoot(kit.project([pic], [{ assetId: pic.id, fit, scaleX: scale, scaleY: scale, ...clip }]));
          const [px, passes] = await shot('blur').then((s: any) => [s.px, s.passes]);
          const plain = await shot('contain');
          // How much light the copy gives where the clip lets it be seen, near the upper left corner.
          let light = 0;
          for (let y = 5; y < 60; y++)
            for (let x = 5; x < 60; x++) {
              const o = (y * 320 + x) * 4;
              light = Math.max(light, px[o] - plain.px[o]);
            }
          out[name].push(light > 15 ? 1 : 0, passes > plain.passes ? 1 : 0);
        }
      }
      return out;
    });
    expect(r).toEqual({
      // Seen near the corner, and drawn: of a clip that fills the frame there is nothing to draw.
      nothing: [0, 1, 0, 0, 0, 0],
      'a mask': [1, 1, 1, 1, 1, 1],
      'a crop': [1, 1, 1, 1, 1, 1],
      'round corners': [1, 1, 1, 1, 1, 1],
      'a picture with a clear corner': [1, 1, 1, 1, 1, 1],
    });
  });

  test('a film that is see-through in places keeps its copy, and one that is not costs nothing', async ({
    page,
  }) => {
    await openKit(page, 320, 240);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      // Clear on the left, half red in the middle, red on the right, in the shape of the frame.
      const overlay = await lab.addFile('overlay', '/fixtures/overlay.webm', 'overlay.webm');
      const film = await lab.addFile('film', '/fixtures/testsrc.mp4', 'testsrc.mp4');
      const shot = (asset: any, clip: object) =>
        kit.shoot(kit.project([asset], [{ type: 'video', assetId: asset.id, ...clip }]));
      const out: { clear: number[]; more: number }[] = [];
      for (const [asset, clip] of [
        [overlay, {}],
        [film, { scaleX: 1.4, scaleY: 1.4 }],
      ]) {
        const plain = await shot(asset, { ...clip, fit: 'contain' });
        const blur = await shot(asset, { ...clip, fit: 'blur' });
        out.push({ clear: kit.at(blur.px, 0.3, 0.5), more: blur.passes - plain.passes });
        if (asset === overlay) out[0].clear.push(...kit.at(plain.px, 0.3, 0.5));
      }
      return out;
    });
    const [[red, green, blue, ...plain], { more }] = [r[0].clear, r[0]];
    expect(plain).toEqual([0, 0, 0]);
    expect(red).toBeGreaterThan(20);
    expect([green, blue]).toEqual([0, 0]);
    expect(more).toBeGreaterThan(0);
    expect(r[1].more).toBe(0);
  });

  test('a fine pattern is an even field in the copy, not broad bands', async ({ page }) => {
    await openKit(page, 640, 360);
    const r = await page.evaluate(async () => {
      const { kit } = window as any;
      const out: number[][] = [];
      // Stripes about as wide as one pixel of the copy, seen once through a grade as well: that is
      // another way for the picture to come.
      for (const [i, wide] of [4.02, 4.1, 2.01].entries()) {
        const pic = await kit.still(`stripes${i}`, 640, 360, (g: CanvasRenderingContext2D) => {
          for (let x = 0; x < 640; x++) {
            const v = Math.round(127.5 + 100 * Math.sin((2 * Math.PI * x) / wide));
            g.fillStyle = `rgb(${v},${v},${v})`;
            g.fillRect(x, 0, 1, 360);
          }
        });
        for (const effects of [[], [kit.look('classicMono')]]) {
          const clip = { assetId: pic.id, fit: 'blur', scaleX: 0.8, scaleY: 0.8, effects };
          const { px } = await kit.shoot(kit.project([pic], [clip]));
          // A row above the clip.
          const row = Array.from({ length: 600 }, (_, x) => px[(12 * 640 + 20 + x) * 4]);
          out.push([Math.max(...row) - Math.min(...row), Math.round(row[300])]);
        }
      }
      return out;
    });
    for (const [apart, light] of r) {
      expect(apart).toBeLessThan(10);
      expect(light).toBeGreaterThan(40);
    }
  });

  test('it is the same picture at every size of the preview, and in an export', async ({ page }) => {
    await openKit(page, 180, 320);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { engine } = lab;
      const pic = await kit.still('scene', 640, 360, kit.scene);
      const p = kit.project([pic], [{ assetId: 'scene', fit: 'blur' }], { width: 720, height: 1280 });
      const shrunk = async (w: number, h: number) => {
        lab.compositor.setSize(w, h);
        const { px } = await kit.shoot(p);
        const from = new OffscreenCanvas(w, h);
        from.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(px), w, h), 0, 0);
        const to = new OffscreenCanvas(90, 160).getContext('2d')!;
        to.imageSmoothingQuality = 'high';
        to.drawImage(from, 0, 0, 90, 160);
        return new Uint8Array(to.getImageData(0, 0, 90, 160).data.buffer);
      };
      const small = await shrunk(180, 320);
      const large = await shrunk(720, 1280);
      const png: Blob = await engine.renderStill(p, lab.resolver, 0);
      const g = new OffscreenCanvas(90, 160).getContext('2d')!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(await createImageBitmap(png), 0, 0, 90, 160);
      const still = new Uint8Array(g.getImageData(0, 0, 90, 160).data.buffer);
      return { sizes: kit.apart(small, large).mean, still: kit.apart(large, still).mean };
    });
    expect(r.sizes).toBeLessThan(3);
    expect(r.still).toBeLessThan(1);
  });
});
