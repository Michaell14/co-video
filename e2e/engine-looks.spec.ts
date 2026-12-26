import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';
import { openKit } from './picture-kit';

/** Looks as they are drawn. What they are in the document is held by `looks.test.ts` of the core. */
test.describe('render engine: looks', () => {
  test('each is seen and is like no other, is not there at no strength, and is halfway at half of it', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const pic = await kit.still('scene', 320, 180, kit.scene);
      const shot = async (effects: any[]) =>
        kit.shoot(kit.project([pic], [{ assetId: 'scene', effects }]), 7);
      const bare = await shot([]);
      const whole = new Map<string, Uint8Array>();
      const looks = [];
      for (const { id } of core.LOOKS) {
        const none = await shot([kit.look(id, 0)]);
        const half = await shot([kit.look(id, 0.5)]);
        const full = await shot([kit.look(id)]);
        whole.set(id, full.px);
        let off = 0;
        // Where a look goes over white, halfway there may be white already.
        for (let i = 0; i < full.px.length; i++)
          if (full.px[i] < 255) off = Math.max(off, Math.abs(half.px[i] - (bare.px[i] + full.px[i]) / 2));
        looks.push({
          id,
          none: kit.apart(bare.px, none.px).most,
          passes: none.passes - bare.passes,
          seen: kit.apart(bare.px, full.px).mean,
          off,
        });
      }
      let nearest = { pair: '', mean: Infinity };
      for (const [a, one] of whole)
        for (const [b, other] of whole) {
          const { mean } = kit.apart(one, other);
          if (a < b && mean < nearest.mean) nearest = { pair: `${a}, ${b}`, mean };
        }
      return { looks, nearest };
    });
    expect(r.looks).toHaveLength(20);
    for (const look of r.looks) {
      expect(look.none, look.id).toBe(0);
      expect(look.passes, look.id).toBe(0);
      expect(look.seen, look.id).toBeGreaterThan(4);
      // One step of rounding in each of the three pictures.
      expect(look.off, look.id).toBeLessThanOrEqual(2);
    }
    expect(r.nearest.mean, r.nearest.pair).toBeGreaterThan(4);
    expect(errors).toEqual([]);
  });

  test('a look lies over the grade of its clip, as over a picture that came that way', async ({ page }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const pic = await kit.still('scene', 320, 180, kit.scene);
      const grade = { ...core.DEFAULT_GRADE, exposure: -0.4, saturation: 0.7, temperature: 0.2 };
      const graded = await kit.shoot(kit.project([pic], [{ assetId: 'scene', grade }]));
      const again = await kit.still('graded', 320, 180, (g: CanvasRenderingContext2D) =>
        g.putImageData(new ImageData(new Uint8ClampedArray(graded.px), 320, 180), 0, 0),
      );
      const out = [];
      for (const { id } of core.LOOKS) {
        const effects = [kit.look(id)];
        const both = await kit.shoot(kit.project([pic], [{ assetId: 'scene', grade, effects }]), 7);
        const over = await kit.shoot(kit.project([again], [{ assetId: 'graded', effects }]), 7);
        out.push({ id, ...kit.apart(both.px, over.px) });
      }
      return {
        out,
        graded: kit.apart(graded.px, (await kit.shoot(kit.project([pic], [{ assetId: 'scene' }]))).px),
      };
    });
    expect(r.graded.mean).toBeGreaterThan(4);
    // The picture that came that way was dithered to whole numbers once more, which steep curves spread.
    for (const { id, mean } of r.out) expect(mean, id).toBeLessThan(1.2);
  });

  test('it comes after what is done to the picture and before what is done in the frame, wherever it stands', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit } = window as any;
      const pic = await kit.still('green', 320, 180, (g: CanvasRenderingContext2D) => {
        g.fillStyle = '#00d000';
        g.fillRect(0, 0, 320, 180);
        g.fillStyle = '#c08a68';
        g.fillRect(120, 40, 80, 100);
      });
      const [look, key, bars] = [
        kit.look('dreamy'),
        kit.fx('chromaKey', { color: '#00d000' }),
        kit.fx('letterbox'),
      ];
      const shots = [];
      for (const effects of [
        [key, look, bars],
        [look, key, bars],
        [key, bars, look],
        [look, bars, key],
      ])
        shots.push(await kit.shoot(kit.project([pic], [{ assetId: 'green', effects }])));
      const [first, ...others] = shots;
      // An adjustment layer is drawn in the frame altogether, and keeps to the same order.
      const over = await kit.shoot(
        kit.project([pic], [{ assetId: 'green' }, { type: 'adjustment', effects: [bars, look] }]),
      );
      return {
        over: kit.at(over.px, 0.5, 0.02),
        others: others.map((o) => kit.apart(first.px, o.px).most),
        // The green is gone, which it is only if the key saw it as it was filmed, and the bars are
        // black, which this look would have made grey.
        ground: kit.at(first.px, 0.1, 0.5),
        bar: kit.at(first.px, 0.5, 0.02),
        face: kit.at(first.px, 0.5, 0.5),
      };
    });
    expect(r.others).toEqual([0, 0, 0]);
    expect(r.ground).toEqual([0, 0, 0]);
    expect(r.bar).toEqual([0, 0, 0]);
    expect(r.over).toEqual([0, 0, 0]);
    expect(Math.min(...r.face)).toBeGreaterThan(60);
  });

  test('on an adjustment layer it covers what is below, and shows as it does on the clip itself', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const pic = await kit.still('scene', 320, 180, kit.scene);
      const out = [];
      for (const { id, effects: own } of core.LOOKS) {
        // Grain and tape lines fall differently on every clip.
        if (own.some((e: any) => ['filmGrain', 'vhs'].includes(e.type))) continue;
        const effects = [kit.look(id)];
        const on = await kit.shoot(kit.project([pic], [{ assetId: 'scene', effects }]));
        const over = await kit.shoot(
          kit.project([pic], [{ assetId: 'scene' }, { type: 'adjustment', effects }]),
        );
        out.push({ id, ...kit.apart(on.px, over.px) });
      }
      const title = (effects: any[]) => ({
        type: 'text',
        text: { ...core.DEFAULT_TEXT, content: 'Red', color: '#ff2020', size: 0.3 },
        effects,
      });
      const plain = await kit.shoot(kit.project([], [title([])]));
      const grey = await kit.shoot(kit.project([], [title([kit.look('classicMono')])]));
      let colour = 0;
      for (let i = 0; i < grey.px.length; i += 4)
        colour = Math.max(colour, Math.abs(grey.px[i] - grey.px[i + 1]));
      return { out, title: { seen: kit.apart(plain.px, grey.px).mean, colour } };
    });
    expect(r.out.length).toBeGreaterThan(6);
    for (const { id, most } of r.out) expect(most, id).toBeLessThanOrEqual(1);
    // A title has a look of its own as well.
    expect(r.title.seen).toBeGreaterThan(1);
    expect(r.title.colour).toBeLessThanOrEqual(1);
  });

  test('one that is unknown, switched off or no look of the clip is not drawn', async ({ page }) => {
    const errors = trackErrors(page);
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { kit } = window as any;
      const pic = await kit.still('scene', 320, 180, kit.scene);
      const shot = async (...effects: any[]) =>
        kit.shoot(kit.project([pic], [{ assetId: 'scene', effects }]));
      const bare = await shot();
      const out = [];
      for (const effect of [
        kit.look('fromANewerBuild'),
        kit.look('winter', 1, { enabled: false }),
        kit.look('winter', 1, { id: 'stray' }),
        kit.look('winter', 1, { params: {} }),
      ]) {
        const { px, passes } = await shot(effect);
        out.push([kit.apart(bare.px, px).most, passes - bare.passes]);
      }
      // Beside a stray one, the look of the clip is drawn, once.
      const one = await shot(kit.look('winter'));
      const two = await shot(kit.look('boldMono', 1, { id: 'stray' }), kit.look('winter'));
      return { out, stray: [kit.apart(one.px, two.px).most, two.passes - one.passes] };
    });
    expect(r.out).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    expect(r.stray).toEqual([0, 0]);
    expect(errors).toEqual([]);
  });

  test('its strength moves by keyframes, and stays between nothing and whole', async ({ page }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const pic = await kit.still('scene', 320, 180, kit.scene);
      const effects = [kit.look('winter', 0.3)];
      const path = lab.core.LOOK_AMOUNT_PATH;
      const animated = (v0: number, v1: number) =>
        kit.project(
          [pic],
          [
            {
              assetId: 'scene',
              effects,
              keyframes: {
                [path]: [
                  { t: 0, v: v0, e: 'linear' },
                  { t: 20, v: v1, e: 'linear' },
                ],
              },
            },
          ],
        );
      const at = async (amount: number) =>
        kit.shoot(kit.project([pic], [{ assetId: 'scene', effects: [kit.look('winter', amount)] }]));
      const same = async (p: any, frame: number, amount: number) =>
        kit.apart((await kit.shoot(p, frame)).px, (await at(amount)).px).most;
      return {
        start: await same(animated(0, 1), 0, 0),
        middle: await same(animated(0, 1), 10, 0.5),
        end: await same(animated(0, 1), 20, 1),
        over: await same(animated(-3, 5), 20, 1),
        under: await same(animated(-3, 5), 0, 0),
      };
    });
    expect(r).toEqual({ start: 0, middle: 0, end: 0, over: 0, under: 0 });
  });

  test('skin keeps its order from light to dark and its hue, and cloth its folds', async ({ page }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const pic = await kit.still('scene', 320, 180, kit.scene);
      const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      const cube = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
      const light = (rgb: number[]) => {
        const [r, g, b] = rgb.map((v) => linear(v / 255));
        const [x, y, z] = [
          cube((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505),
          cube(0.2126 * r + 0.7152 * g + 0.0722 * b),
          cube((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089),
        ];
        const [a, c] = [500 * (x - y), 200 * (y - z)];
        return { l: 116 * y - 16, chroma: Math.hypot(a, c), hue: (Math.atan2(c, a) * 180) / Math.PI };
      };
      /** The share of the three pieces of cloth in which a channel is at nothing, though not all are. */
      const flat = (px: Uint8Array) => {
        let n = 0;
        let all = 0;
        for (let y = 95; y < 140; y++)
          for (let i = 0; i < 3; i++)
            for (let x = 40 + i * 90; x < 90 + i * 90; x++) {
              const c = px.subarray((y * 320 + x) * 4, (y * 320 + x) * 4 + 3);
              all++;
              if (Math.min(...c) <= 1 && Math.max(...c) > 60) n++;
            }
        return n / all;
      };
      const measure = (px: Uint8Array) => ({
        faces: [65, 155, 245].map((x) => light(kit.at(px, x / 320, 60 / 180))),
        flat: flat(px),
      });
      const shot = async (effects: any[]) =>
        measure((await kit.shoot(kit.project([pic], [{ assetId: 'scene', effects }]), 7)).px);
      const looks = [];
      for (const { id, group } of lab.core.LOOKS) looks.push({ id, group, ...(await shot([kit.look(id)])) });
      return { bare: await shot([]), looks };
    });
    expect(r.bare.flat).toBe(0);
    for (const { id, group, faces, flat } of r.looks) {
      const [light, medium, dark] = faces;
      expect(light.l - medium.l, `${id}: light and medium`).toBeGreaterThan(5);
      expect(medium.l - dark.l, `${id}: medium and dark`).toBeGreaterThan(8);
      expect(dark.l, `${id}: dark skin is not black`).toBeGreaterThan(12);
      // Everything by moonlight is blue, faces too.
      if (group !== 'mono' && id !== 'moonlight')
        for (const f of faces) {
          expect(f.hue, `${id}: hue of skin`).toBeGreaterThan(20);
          expect(f.hue, `${id}: hue of skin`).toBeLessThan(85);
        }
      expect(flat, `${id}: cloth without folds`).toBeLessThan(0.03);
    }
  });

  test('in an HDR project a ramp of grey becomes what it does in any other, and goes on above white', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const pic = await kit.still('ramp', 320, 180, (g: CanvasRenderingContext2D) => {
        const ramp = g.createLinearGradient(0, 0, 320, 0);
        ramp.addColorStop(0, '#000');
        ramp.addColorStop(1, '#fff');
        g.fillStyle = ramp;
        g.fillRect(0, 0, 320, 180);
      });
      /** The light of each column in the picture as it was composed, in which 1 is white. */
      const ramp = async (look: string, exposure: number, colorMode: string): Promise<number[]> => {
        const grade = { ...core.DEFAULT_GRADE, exposure };
        const clip = { assetId: 'ramp', grade, effects: [kit.look(look)] };
        await kit.shoot(kit.project([pic], [clip], { colorMode }));
        const { glx, last } = lab.compositor;
        glx.bind(last);
        const px = new Float32Array(320 * 4);
        glx.gl.readPixels(0, 90, 320, 1, glx.gl.RGBA, glx.gl.FLOAT, px);
        return Array.from({ length: 320 }, (_, x) => {
          const [r, g, b] = px.subarray(x * 4, x * 4 + 3);
          return 0.2627 * r + 0.678 * g + 0.0593 * b;
        });
      };
      const out = [];
      for (const look of core.LOOKS) {
        // What it does with grain, a dark edge or a glow is not a matter of steps of grey.
        const { effects } = look;
        look.effects = [];
        const sdr = await ramp(look.id, 0, 'sdr');
        const hdr = await ramp(look.id, 0, 'hdr-pq');
        // Two stops up, so that the right half of it is brighter than white.
        const bright = await ramp(look.id, 2, 'hdr-pq');
        look.effects = effects;
        out.push({
          id: look.id,
          off: Math.max(...hdr.map((v, x) => Math.abs(v - sdr[x]))),
          back: Math.max(...bright.map((v, x) => (x ? bright[x - 1] - v : 0))),
          above: bright[319] - bright[230],
        });
      }
      return out;
    });
    expect(r).toHaveLength(20);
    for (const { id, off, back, above } of r) {
      expect(off, `${id}: another picture`).toBeLessThan(0.03);
      expect(back, `${id}: a step back`).toBeLessThan(0.002);
      expect(above, `${id}: what is brighter than white`).toBeGreaterThan(0.1);
    }
  });

  test('one that is tried on shows on its clips what putting it on would, and nowhere else', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const pic = await kit.still('scene', 320, 180, kit.scene);
      const half = { cropR: 0.5 };
      const clips = (a: any[], b: any[]) =>
        kit.project(
          [pic],
          [
            { assetId: 'scene', effects: b },
            { assetId: 'scene', effects: a, ...half },
          ],
        );
      const trial = (look: string | null, ...ids: string[]) => ({ trial: { clips: new Set(ids), look } });
      const winter = [kit.look('winter', 0.4)];
      const p = clips(winter, winter);
      const is = async (opts: object, a: any[], b: any[], q = p) =>
        kit.apart((await kit.shoot(q, 3, opts)).px, (await kit.shoot(clips(a, b), 3)).px).most;
      const { core } = lab;
      const c = p.clips.clip1;
      return {
        other: await is(trial('silver', 'clip1'), core.withLook(c, 'silver').effects, winter),
        bare: await is(trial(null, 'clip1'), [], winter),
        both: await is(trial(null, 'clip0', 'clip1'), [], []),
        nobody: await is(trial('silver'), winter, winter),
        // A clip that has none shows it whole.
        first: await is(trial('silver', 'clip1'), [kit.look('silver')], [], clips([], [])),
        after: await is({}, winter, winter),
      };
    });
    expect(r).toEqual({ other: 0, bare: 0, both: 0, nobody: 0, first: 0, after: 0 });
  });

  test('the curves of a look are worked out once, also with another look in the same frame', async ({
    page,
  }) => {
    await openKit(page);
    const uploads = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const solid = (id: string, more: object = {}) => ({ type: 'solid', effects: [kit.look(id)], ...more });
      const p = kit.project([], [solid('winter'), solid('fadedFilm', { cropL: 0.5 })]);
      const { gl } = lab.compositor;
      let count = 0;
      const upload = gl.texImage2D.bind(gl);
      gl.texImage2D = (...args: any[]) => {
        count++;
        upload(...args);
      };
      const out = [];
      for (const frame of [0, 1, 2]) {
        count = 0;
        await kit.shoot(p, frame);
        out.push(count);
      }
      delete gl.texImage2D;
      return out;
    });
    expect(uploads[0]).toBeGreaterThanOrEqual(2);
    expect(uploads.slice(1)).toEqual([0, 0]);
  });

  test('a tile shows a picture with a look over it as the look is on a clip', async ({ page }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const pic = await kit.still('scene', 320, 180, kit.scene);
      const canvas = new OffscreenCanvas(320, 180);
      const stage = new engine.Compositor(canvas);
      stage.setSize(320, 180);
      let uploads = 0;
      const { gl } = stage;
      const upload = gl.texImage2D.bind(gl);
      const shown = (picture: ImageData, look: any): Uint8Array => {
        gl.texImage2D = (...args: any[]) => {
          if (args.at(-1) === picture) uploads++;
          upload(...args);
        };
        if (!stage.showLook(picture, look)) throw new Error('nothing to draw on');
        delete gl.texImage2D;
        const g = new OffscreenCanvas(320, 180).getContext('2d')!;
        g.drawImage(canvas, 0, 0);
        return new Uint8Array(g.getImageData(0, 0, 320, 180).data.buffer);
      };
      const shot = async (effects: any[]) =>
        (await kit.shoot(kit.project([pic], [{ assetId: 'scene', effects }]))).px;
      const picture = new ImageData(new Uint8ClampedArray(await shot([])), 320, 180);
      const out = [];
      for (const look of core.LOOKS)
        out.push([look.id, kit.apart(shown(picture, look), await shot([kit.look(look.id)])).mean]);
      const bare = kit.apart(shown(picture, null), picture.data).most;
      const once = uploads;
      const grey = new ImageData(new Uint8ClampedArray(320 * 180 * 4).fill(128), 320, 180);
      const next = Array.from(shown(grey, null).subarray(0, 3));
      stage.gl.getExtension('WEBGL_lose_context').loseContext();
      const lost = stage.showLook(picture, null);
      return { out, bare, uploads: once, next, lost };
    });
    expect(r.out).toHaveLength(20);
    // The seeds of grain differ, and the picture is dithered.
    for (const [id, mean] of r.out) expect(mean as number, id as string).toBeLessThan(6);
    expect(r.out.filter(([, mean]) => (mean as number) < 1.2).length).toBeGreaterThan(10);
    expect(r.bare).toBe(0);
    expect(r.uploads).toBe(1);
    expect(r.next).toEqual([128, 128, 128]);
    expect(r.lost).toBe(false);
  });

  test('of a picture in another shape a tile shows the middle, of a tall one a little above it', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(() => {
      const { engine, core } = (window as any).lab;
      const canvas = new OffscreenCanvas(192, 108);
      const stage = new engine.Compositor(canvas);
      stage.setSize(192, 108);
      /** A picture whose colour says where in it one is: red from the left, green from the top. */
      const chart = (w: number, h: number): ImageData => {
        const data = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++)
            data.set([((x + 0.5) / w) * 250, ((y + 0.5) / h) * 250, 40, 255], (y * w + x) * 4);
        return new ImageData(data, w, h);
      };
      /** Where in the picture the corners of the tile are, in hundredths, and what is left empty. */
      const seen = (w: number, h: number, look: any = null) => {
        stage.showLook(chart(w, h), look);
        const g = new OffscreenCanvas(192, 108).getContext('2d')!;
        g.drawImage(canvas, 0, 0);
        const { data } = g.getImageData(0, 0, 192, 108);
        const at = (x: number, y: number) => [0, 1].map((c) => Math.round(data[(y * 192 + x) * 4 + c] / 2.5));
        let empty = 0;
        for (let i = 2; i < data.length; i += 4) if (data[i] < 25) empty++;
        return { corners: [at(0, 0), at(191, 107)], empty };
      };
      return {
        tall: seen(192, 341),
        square: seen(192, 192),
        broad: seen(192, 82),
        nearly: seen(192, 109),
        // With a look over it, it is the same part.
        looked: seen(192, 341, core.getLook('fadedFilm')).empty,
      };
    });
    const close = (is: number[][], to: number[][]) =>
      is.flat().forEach((v, i) => expect(Math.abs(v - to.flat()[i]), JSON.stringify(is)).toBeLessThan(2));
    // Two fifths down is the middle of what is seen: 108 of 341 rows, 24 to 56 hundredths.
    close(r.tall.corners, [
      [0, 24],
      [100, 56],
    ]);
    close(r.square.corners, [
      [0, 12],
      [100, 68],
    ]);
    close(r.broad.corners, [
      [12, 0],
      [88, 100],
    ]);
    close(r.nearly.corners, [
      [0, 0],
      [100, 100],
    ]);
    for (const { empty } of [r.tall, r.square, r.broad, r.nearly]) expect(empty).toBe(0);
    expect(r.looked).toBe(0);
  });
});

/** The preview: a look that is tried on, and the picture the tiles are drawn from. */
test.describe('player: trying looks on', () => {
  test('shows it at once, on these clips and for as long as it is asked for, also on a new graphics context', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const canvas = document.createElement('canvas');
      document.body.appendChild(canvas);
      const solid = (id: string, fill: string, more: object) => ({
        ...{ id, type: 'solid', shape: { ...core.DEFAULT_SHAPE, fill } },
        ...more,
      });
      const p = kit.project([], [solid('left', '#c02020', {}), solid('right', '#c02020', { cropL: 0.5 })]);
      const player = new engine.Player(canvas, p, lab.resolver);
      player.setViewport(320, 180, 1);
      const until = async (what: string, test: () => boolean) => {
        const t0 = performance.now();
        while (!test()) {
          if (performance.now() - t0 > 10_000) throw new Error(`timed out waiting for ${what}`);
          await new Promise((res) => setTimeout(res, 20));
        }
      };
      /** Left and right of the middle, as soon as another frame has been drawn: is it grey there? */
      const grey = async (work: () => void) => {
        const drawn = player.drawnFrames;
        work();
        await until('another frame', () => player.drawnFrames > drawn);
        const { compositor: c } = player;
        const px: Uint8Array = c.readPixels();
        return [0.25, 0.75].map((x) => {
          const [red, green] = kit.at(px, x, 0.5, c.width);
          return Math.abs(red - green) < 3;
        });
      };
      const first = await grey(() => player.invalidate());
      const right = await grey(() => player.tryLook(['right'], 'classicMono'));
      const both = await grey(() => player.tryLook(['left', 'right'], 'classicMono'));
      const lose = player.compositor.gl.getExtension('WEBGL_lose_context');
      lose.loseContext();
      await until('the loss to be noticed', () => player.contextLost);
      const lost = await player.picture([]);
      const back = await grey(() => lose.restoreContext());
      const ended = await grey(() => player.endTry());
      const drawn = player.drawnFrames;
      // Nothing to end, nothing to draw.
      player.endTry();
      await new Promise((res) => setTimeout(res, 200));
      const again = player.drawnFrames - drawn;
      player.dispose();
      canvas.remove();
      return { first, right, both, lost, back, ended, again };
    });
    expect(r).toEqual({
      first: [false, false],
      right: [false, true],
      both: [true, true],
      lost: null,
      back: [true, true],
      ended: [false, false],
      again: 0,
    });
    expect(errors).toEqual([]);
  });

  test('hands out the frame without the looks of some clips, and nobody sees it being made', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const canvas = document.createElement('canvas');
      document.body.appendChild(canvas);
      const solid = (id: string, more: object = {}) => ({
        ...{ id, type: 'solid', shape: { ...core.DEFAULT_SHAPE, fill: '#c02020' } },
        ...{ effects: [kit.look('classicMono')], ...more },
      });
      const late = solid('late', { start: 60, duration: 20 });
      const p = kit.project([], [solid('left'), solid('right', { cropL: 0.5 }), late]);
      const player = new engine.Player(canvas, p, lab.resolver);
      player.setViewport(320, 180, 1);
      const early = await player.picture(['left']);
      const until = async (what: string, test: () => boolean) => {
        const t0 = performance.now();
        while (!test()) {
          if (performance.now() - t0 > 10_000) throw new Error(`timed out waiting for ${what}`);
          await new Promise((res) => setTimeout(res, 20));
        }
      };
      await until('the first frame', () => player.drawnFrames > 0);
      await new Promise((res) => setTimeout(res, 200));
      const red = (data: ArrayLike<number>, w: number, h: number) =>
        [0.25, 0.75].map((x) => {
          const o = (Math.round(h / 2) * w + Math.round(x * w)) * 4;
          return data[o] - data[o + 1] > 60;
        });
      const seen = () => {
        const { compositor: c } = player;
        return red(c.readPixels(), c.width, c.height);
      };
      const drawn = player.drawnFrames;
      const scope = async () => {
        const s = await player.readScope(64);
        return s && red(s.data, s.width, s.height);
      };
      // While the scopes are reading as well, neither waits for the other.
      const [picture, scoped, both] = await Promise.all([
        player.picture(['left']),
        scope(),
        player.picture(['left', 'right']),
      ]);
      const out = {
        early,
        size: [picture.width, picture.height, picture instanceof ImageData],
        left: red(picture.data, 192, 108),
        both: red(both.data, 192, 108),
        opaque: picture.data.every((v: number, i: number) => i % 4 !== 3 || v === 255),
        scoped,
        afterwards: await scope(),
        seen: seen(),
        drawn: player.drawnFrames - drawn,
      };
      // A look somebody is trying on just then is not in it.
      player.tryLook(['left', 'right'], 'silver');
      const trying = red((await player.picture(['left', 'right'])).data, 192, 108);
      const at = async (frame: number, bare: string[]) => {
        const before = player.drawnFrames;
        player.seek(frame);
        await until(`frame ${frame}`, () => player.drawnFrames > before);
        return player.picture(bare);
      };
      // Between two clips there is nothing to put a look over.
      const empty = await at(50, []);
      // At the very end the viewer goes on showing the last picture, and this is the one.
      const last = red((await at(80, ['late'])).data, 192, 108);
      player.dispose();
      const gone = await player.picture([]);
      canvas.remove();
      return { ...out, trying, empty, last, gone };
    });
    expect(r).toEqual({
      early: null,
      size: [192, 108, true],
      left: [true, false],
      both: [true, true],
      opaque: true,
      scoped: [false, false],
      afterwards: [false, false],
      seen: [false, false],
      drawn: 0,
      trying: [true, true],
      empty: null,
      last: [true, true],
      gone: null,
    });
  });

  test('has every look ready once somebody chooses one, and draws a frame for none that was passed over', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const canvas = document.createElement('canvas');
      const shape = { ...core.DEFAULT_SHAPE, fill: '#c02020' };
      const player = new engine.Player(canvas, kit.project([], [{ type: 'solid', shape }]), lab.resolver);
      player.setViewport(320, 180, 1);
      const { gl } = player.compositor;
      let linked = 0;
      const link = gl.linkProgram.bind(gl);
      gl.linkProgram = (program: WebGLProgram) => {
        linked++;
        link(program);
      };
      const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
      const until = async (what: string, test: () => boolean) => {
        const t0 = performance.now();
        while (!test()) {
          if (performance.now() - t0 > 10_000) throw new Error(`timed out waiting for ${what}`);
          await wait(20);
        }
      };
      await until('the first frame', () => player.drawnFrames > 0);
      await wait(300);
      const before = linked;
      await player.picture([]);
      let count = -1;
      while (count !== linked) {
        count = linked;
        await wait(400);
      }
      const ready = linked;
      const settled = player.drawnFrames;
      // A pointer that runs over all the tiles, five times between two frames.
      for (let i = 0; i < 5; i++) for (const { id } of core.LOOKS) player.tryLook(['clip0'], id);
      await until('the look', () => player.drawnFrames > settled);
      await wait(300);
      const passed = player.drawnFrames - settled;
      for (const { id } of core.LOOKS) {
        const drawn = player.drawnFrames;
        player.tryLook(['clip0'], id);
        await until(id, () => player.drawnFrames > drawn);
      }
      const late = linked - ready;
      player.dispose();
      return { made: ready - before, passed, late };
    });
    expect(r.made).toBeGreaterThan(4);
    expect(r.passed).toBe(1);
    expect(r.late).toBe(0);
  });

  test('hands it out without turning a fine pattern into noise', async ({ page }) => {
    await openKit(page, 960, 540);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const pic = await kit.still('stripes', 960, 540, (g: CanvasRenderingContext2D) => {
        g.fillStyle = '#000';
        g.fillRect(0, 0, 960, 540);
        g.fillStyle = '#fff';
        for (let x = 0; x < 960; x += 4) g.fillRect(x, 0, 2, 540);
      });
      const canvas = document.createElement('canvas');
      const player = new lab.engine.Player(
        canvas,
        kit.project([pic], [{ assetId: 'stripes' }]),
        lab.resolver,
      );
      player.setViewport(960, 540, 1);
      let picture: ImageData | null = null;
      const t0 = performance.now();
      while (!picture) {
        if (performance.now() - t0 > 10_000) throw new Error('timed out waiting for the picture');
        await new Promise((res) => setTimeout(res, 20));
        picture = await player.picture([]);
      }
      const rendered = player.compositor.width;
      player.dispose();
      const row = Array.from({ length: 180 }, (_, x) => picture!.data[(50 * 192 + 6 + x) * 4]);
      return { rendered, apart: Math.max(...row) - Math.min(...row) };
    });
    expect(r.rendered).toBe(960);
    expect(r.apart).toBeLessThan(30);
  });

  test('hands it out as the viewer shows it in an HDR project, and not at all while a picture is missing', async ({
    page,
  }) => {
    await openKit(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { engine } = lab;
      const pic = await kit.still('scene', 320, 180, kit.scene);
      const canvas = document.createElement('canvas');
      const p = kit.project([pic], [{ assetId: 'scene' }], { colorMode: 'hdr-pq' });
      const seen = (await kit.shoot(p)).px;
      const player = new engine.Player(canvas, p, lab.resolver);
      player.setViewport(320, 180, 1);
      let picture: ImageData | null = null;
      const t0 = performance.now();
      while (!picture) {
        if (performance.now() - t0 > 10_000) throw new Error('timed out waiting for the picture');
        await new Promise((res) => setTimeout(res, 20));
        picture = await player.picture([]);
      }
      const colours = [
        [0.2, 0.1],
        [0.2, 0.3],
        [0.5, 0.3],
        [0.2, 0.65],
      ].map(([x, y]) => {
        const small = kit.at(new Uint8Array(picture!.data.buffer), x, y, 192);
        return Math.max(...kit.at(seen, x, y).map((v: number, i: number) => Math.abs(v - small[i])));
      });
      const next = async (project: any): Promise<ImageData | null> => {
        const before = player.drawnFrames;
        player.setProject(project);
        while (player.drawnFrames === before) await new Promise((res) => setTimeout(res, 20));
        return player.picture([]);
      };
      const shape = { ...lab.core.DEFAULT_SHAPE, fill: '#557799' };
      const even = await next(kit.project([], [{ type: 'solid', shape }], { colorMode: 'hdr-pq' }));
      const shades = new Set(new Uint32Array(even!.data.buffer)).size;
      const missing = await next(kit.project([{ ...pic, id: 'gone' }], [{ assetId: 'gone' }]));
      player.dispose();
      return { colours, shades, missing };
    });
    for (const off of r.colours) expect(off).toBeLessThan(6);
    // Without the fine noise the viewer hides steps with: a look with contrast would bring it out.
    expect(r.shades).toBe(1);
    expect(r.missing).toBeNull();
  });
});
