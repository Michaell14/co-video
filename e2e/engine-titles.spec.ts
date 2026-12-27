import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';
import { openKit } from './picture-kit';

/** Titles in frames of every shape, measured by what is drawn. */
test.describe('render engine: titles and the shape of the frame', () => {
  test.beforeEach(async ({ page }) => {
    await openKit(page);
    await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      // The typefaces of the editor: a title is as wide as its own letters are.
      for (const face of [
        '/src/fonts.ts',
        '/@id/@fontsource-variable/inter',
        '/@id/@fontsource-variable/jetbrains-mono',
      ])
        await import(face);
      /** A project of one title over nothing. */
      kit.title = (text: object, more: object = {}, settings: object = {}) =>
        kit.project(
          [],
          [{ type: 'text', id: 'title', text: { ...core.DEFAULT_TEXT, ...text }, ...more }],
          settings,
        );
      /** The upright rectangle around what is lit, as shares of the frame, or null when nothing is. */
      kit.lit = (px: Uint8Array, w: number, h: number) => {
        let [x0, y0, x1, y1] = [w, h, -1, -1];
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const o = (y * w + x) * 4;
            if (px[o] + px[o + 1] + px[o + 2] < 60) continue;
            [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
          }
        return x1 < 0 ? null : { x0: x0 / w, y0: y0 / h, x1: (x1 + 1) / w, y1: (y1 + 1) / h };
      };
    });
  });

  test('one that grows upwards ends where a single line does, however many it has', async ({ page }) => {
    const errors = trackErrors(page);
    const r = await page.evaluate(async () => {
      const { kit } = window as any;
      const lines = async (content: string, text: object, more: object = {}) =>
        kit.lit(
          (await kit.shoot(kit.title({ content, size: 0.08, ...text }, { y: 0.2, ...more }))).px,
          320,
          180,
        );
      const out: any = {};
      const box = { bg: { enabled: true, color: '#ffffff', opacity: 1, padX: 0.4, padY: 0.2, radius: 0 } };
      for (const [name, text, more] of [
        ['plain', {}, {}],
        ['in a box', box, {}],
        ['made larger', {}, { scaleX: 1.5, scaleY: 1.5 }],
        ['held by its upper edge', {}, { anchorY: 0, scaleX: 1.5, scaleY: 1.5 }],
      ] as [string, object, object][]) {
        const up = { ...text, grow: 'up' };
        const one = await lines('HHH', up, more);
        const three = await lines('HHH\nHHH\nHHH', up, more);
        const middle = [await lines('HHH', text, more), await lines('HHH\nHHH\nHHH', text, more)];
        out[name] = {
          ends: (three.y1 - one.y1) * 180,
          higher: (one.y0 - three.y0) * 180,
          // As before it grows on both sides.
          both: [(middle[0].y0 - middle[1].y0) * 180, (middle[1].y1 - middle[0].y1) * 180],
        };
      }
      const captions = kit.title({ content: 'HHH\nHHH\nHHH', size: 0.05 }, { y: 0.42 });
      const cut = kit.lit((await kit.shoot(captions)).px, 320, 180);
      return { out, cut: cut.y1 };
    });
    for (const [name, { ends, higher, both }] of Object.entries<any>(r.out)) {
      expect(Math.abs(ends), name).toBeLessThanOrEqual(1);
      expect(higher, name).toBeGreaterThan(20);
      if (name === 'held by its upper edge') continue;
      expect(both[0], name).toBeGreaterThan(10);
      expect(Math.abs(both[0] - both[1]), name).toBeLessThanOrEqual(2);
    }
    expect(r.cut).toBeGreaterThan(0.95);
    expect(errors).toEqual([]);
  });

  test('Hebrew and Arabic run from right to left, line by line, and are typed from there', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    const r = await page.evaluate(async () => {
      const { core, engine } = (window as any).lab;
      const [W, H] = [640, 360];
      const lit = (canvas: OffscreenCanvas): [number, number] => {
        const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
        const xs = [...data.keys()]
          .filter((i) => i % 4 === 3 && data[i] > 60)
          .map((i) => ((i - 3) / 4) % canvas.width);
        return [xs.reduce((a, b) => Math.min(a, b), W * 4), xs.reduce((a, b) => Math.max(a, b), -1)];
      };
      const out: any[] = [];
      for (const [content, dir] of [
        ['שלום, זה "Tandem" (2)!!!', 'rtl'],
        ['12. مرحبا بكم في Tandem، وداعا...', 'rtl'],
        ['Say שלום, please...', 'ltr'],
        ['7 (seven)!!!', 'ltr'],
      ] as const)
        for (const boxWidth of [null, 0.9]) {
          const t = { ...core.DEFAULT_TEXT, content, size: 0.06, boxWidth };
          t.shadow = { ...t.shadow, enabled: false };
          await engine.titleFonts([t]);
          const { canvas } = engine.rasterizeText(t, W, H);
          const l = engine.layoutText(t, W, H);
          // The same words as the browser sets them that way.
          const apart = (direction: CanvasDirection): number => {
            const own = new OffscreenCanvas(canvas.width, canvas.height);
            const g = own.getContext('2d')!;
            Object.assign(g, {
              font: l.font,
              letterSpacing: `${l.spacing}px`,
              textRendering: 'geometricPrecision',
            });
            Object.assign(g, { direction, textAlign: 'left', textBaseline: 'middle', fillStyle: t.color });
            g.fillText(content, l.x + (l.textWidth - l.widths[0]) / 2, l.y + l.lineHeight / 2);
            const [a, b] = [canvas, own].map(
              (c) => c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data,
            );
            return a.reduce((n: number, v: number, i: number) => n + Math.abs(v - b[i]), 0) / a.length;
          };
          out.push({
            ...{ content, dir, right: apart('rtl'), wrong: apart('ltr') },
            ...{ full: lit(canvas), begun: lit(engine.rasterizeText(t, W, H, 0.2).canvas) },
          });
        }
      // Each paragraph goes by its own first letter, and all of its lines by that.
      const text = 'one two\nשלום עולם hello world\n12 אבג';
      const layout = engine.layoutText(
        { ...core.DEFAULT_TEXT, content: text, size: 0.1, boxWidth: 0.3 },
        W,
        H,
      );
      return { out, lines: layout.lines, rtl: layout.rtl };
    });
    for (const { content, dir, right, wrong, full, begun } of r.out) {
      const [same, other] = dir === 'rtl' ? [right, wrong] : [wrong, right];
      expect(same, content).toBeLessThan(0.5);
      expect(other, content).toBeGreaterThan(1);
      const side = dir === 'rtl' ? 1 : 0;
      expect(Math.abs(begun[side] - full[side]), content).toBeLessThanOrEqual(2);
      expect(Math.abs(begun[1 - side] - full[1 - side]), content).toBeGreaterThan(40);
    }
    expect(r.lines).toEqual(['one two', 'שלום עולם', 'hello', 'world', '12 אבג']);
    expect(r.rtl).toEqual([false, true, true, true, true]);
    expect(errors).toEqual([]);
  });

  test('turning that on or off moves nothing, whatever is animated', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const frame = { width: 320, height: 180 };
      const text = { content: 'HHH\nHH', size: 0.1 };
      const key = (from: number, to: number) => [
        { t: 0, v: from, e: 'linear' },
        { t: 30, v: to, e: 'linear' },
      ];
      const out: any = {};
      for (const [name, more] of Object.entries({
        still: { y: 0.1 },
        larger: { y: 0.1, scaleX: 1.4, scaleY: 1.4 },
        moving: { keyframes: { y: key(-0.2, 0.2) } },
        growing: { y: 0.05, keyframes: { scaleY: key(1, 1.5), y: key(0.1, 0) } },
      })) {
        const p = kit.title(text, more);
        const clip = p.clips.title;
        const up = core.applyEdits(p, [
          { op: 'updateClip', id: clip.id, patch: engine.regrow(clip, 'up', frame) },
        ]);
        const back = core.applyEdits(up, [
          { op: 'updateClip', id: clip.id, patch: engine.regrow(up.clips.title, 'middle', frame) },
        ]);
        const far = [];
        for (const at of [0, 15, 30]) {
          const was = kit.lit((await kit.shoot(p, at)).px, 320, 180);
          const now = kit.lit((await kit.shoot(up, at)).px, 320, 180);
          far.push(Math.max(...Object.keys(was).map((k) => Math.abs(was[k] - now[k]))) * 180);
        }
        out[name] = {
          far: Math.max(...far),
          // And it did change what stands at its place.
          moved: up.clips.title.y - clip.y,
          back: Math.abs(back.clips.title.y - clip.y),
          again: Object.keys(engine.regrow(up.clips.title, 'up', frame)).length,
        };
      }
      return out;
    });
    for (const [name, one] of Object.entries<any>(r)) {
      expect(one.far, name).toBeLessThanOrEqual(1);
      expect(one.back, name).toBeLessThan(1e-9);
      expect(one.again, name).toBe(0);
      expect(one.moved, name).toBeGreaterThan(0.05);
    }
  });

  test('every title of the library is inside a frame of any shape, and in a wide one as it was', async ({
    page,
  }) => {
    test.slow();
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { engine } = lab;
      const { TEXT_PRESETS, titleFor } = await import('/src/features/library/titles.ts' as string);
      const out: any[] = [];
      for (const [width, height] of [
        [1920, 1080],
        [1080, 1920],
        [1080, 1080],
        [1080, 1350],
        [2560, 1080],
      ]) {
        const [w, h] = [Math.round((width * 320) / height / 2) * 2, 320];
        lab.compositor.setSize(w, h);
        for (const preset of TEXT_PRESETS) {
          await engine.titleFonts([{ ...lab.core.DEFAULT_TEXT, ...preset.text }]);
          const { text, init } = titleFor(preset, { width, height });
          // All of it at once, and in a colour that is seen on black.
          const { animIn } = lab.core.DEFAULT_TEXT;
          const seen = text.color === '#00000000' ? {} : { color: '#ffffff' };
          const p = kit.title({ ...text, ...seen, animIn }, init, { width, height });
          const lit = kit.lit((await kit.shoot(p)).px, w, h);
          out.push({
            name: `${preset.name} in ${width}×${height}`,
            wide: width > height,
            size: text.size,
            was: preset.text.size,
            y: init.y ?? 0,
            at: preset.y ?? 0,
            grow: text.grow,
            lit,
          });
        }
      }
      return out;
    });
    expect(r).toHaveLength(50);
    for (const one of r) {
      expect(one.lit, one.name).not.toBeNull();
      // What is left free is a rounding of the smallest picture of the test at the least.
      expect(one.lit.x0, one.name).toBeGreaterThan(0.03);
      expect(one.lit.x1, one.name).toBeLessThan(0.97);
      expect(one.lit.y0, one.name).toBeGreaterThan(0.03);
      expect(one.lit.y1, one.name).toBeLessThan(0.97);
      expect(one.size, one.name).toBeLessThanOrEqual(one.was);
      if (!one.wide) continue;
      expect(one.size, one.name).toBe(one.was);
      if (one.grow !== 'up') expect(one.y, one.name).toBe(one.at);
    }
    // Letters are smaller in a tall frame, and none is so small that nobody can read it.
    const tall = r.filter((one) => one.name.includes('1080×1920'));
    expect(tall.every((one) => one.size < one.was && one.size > 0.02)).toBe(true);
  });

  test('a film made upright keeps its titles inside, and its keyframes', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const wide = { width: 1920, height: 1080 };
      const tall = { width: 1080, height: 1920 };
      const slide = [
        { t: 0, v: -1, e: 'linear' },
        { t: 20, v: 0, e: 'linear' },
      ];
      const clips = [
        { id: 'long', text: { content: 'A weekend by the sea', size: 0.12, weight: 800 }, y: -0.2 },
        { id: 'corner', text: { content: 'Name Surname', size: 0.045 }, x: -0.3, y: 0.34 },
        {
          id: 'slides',
          text: { content: 'A title that slides in', size: 0.09 },
          y: 0.1,
          keyframes: { x: slide },
        },
        { id: 'small', text: { content: 'Hello', size: 0.06 }, y: 0.05 },
        {
          id: 'caption',
          text: {
            content: 'What is said in it, in two lines of text',
            size: 0.05,
            boxWidth: 0.6,
            grow: 'up',
          },
          y: engine.captionEdge(wide),
        },
      ].map((c) => ({ type: 'text', ...c, text: { ...core.DEFAULT_TEXT, ...c.text } }));
      const p = kit.project([], clips, wide);
      await engine.titleFonts(clips.map((c) => c.text));
      const placed = engine.placeTitles(
        clips.map(({ id }) => ({ clip: p.clips[id], from: wide })),
        tall,
      );
      lab.compositor.setSize(180, 320);
      const out: any = {};
      for (const { id } of clips) {
        const seen = async (place: object | null) => {
          const { size, x, y } = { ...(p.clips[id].text as any), ...p.clips[id], ...place } as any;
          const clip = { ...p.clips[id], x, y, text: { ...p.clips[id].text, ...(place ? { size } : {}) } };
          const one = core.applyEdits(core.emptyProject(tall), [
            { op: 'addTrack', track: p.tracks[clip.trackId] },
            { op: 'addClip', clip },
          ]);
          const lit = kit.lit((await kit.shoot(one, 25)).px, 180, 320);
          return lit && lit.x0 > 0.02 && lit.x1 < 0.98 && lit.y0 > 0.02 && lit.y1 < 0.98;
        };
        const place = placed.get(id);
        out[id] = { before: await seen(null), after: await seen(place), place };
      }
      return { out, edge: engine.captionEdge(tall), small: p.clips.small.text.size };
    });
    const { long, corner, slides, small, caption } = r.out;
    expect([long, corner, slides].map((t) => t.before)).toEqual([false, false, false]);
    for (const [name, t] of Object.entries<any>(r.out)) expect(t.after, name).toBe(true);
    // One that is inside anyway is left as it is.
    expect(small.place).toEqual({ size: 0.06, x: 0, y: 0.05 });
    // Moved by keyframes: made smaller, and not put anywhere else.
    expect([slides.place.x, slides.place.y]).toEqual([0, 0.1]);
    expect(slides.place.size).toBeLessThan(0.09);
    expect(corner.place.x).toBeGreaterThan(-0.3);
    expect(caption.place.y).toBe(r.edge);
  });

  test('a typeface is asked for once, and not at all when it is there', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const { lab } = window as any;
      const { core, engine } = lab;
      const pacifico = { ...core.DEFAULT_TEXT, font: 'Pacifico', weight: 400, content: 'Far' };
      const before = document.fonts.check(engine.fontSpec(pacifico, 16), 'Far');
      const loading = engine.titleFonts([pacifico, core.DEFAULT_TEXT, pacifico]);
      const waited = loading instanceof Promise;
      const answer = await loading;
      return {
        before,
        waited,
        answer: answer === undefined,
        after: document.fonts.check(engine.fontSpec(pacifico, 16), 'Far'),
        again: engine.titleFonts([pacifico]),
        none: engine.titleFonts([]),
        // One that nobody has is not waited for either.
        unknown: engine.titleFonts([{ ...pacifico, font: 'No Such Face' }]),
      };
    });
    expect(r).toEqual({
      before: false,
      waited: true,
      answer: true,
      after: true,
      again: null,
      none: null,
      unknown: null,
    });
  });
});
