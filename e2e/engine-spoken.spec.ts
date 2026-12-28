import { expect, test } from '@playwright/test';
import { trackErrors } from './helpers';
import { openKit } from './picture-kit';

/**
 * Titles whose words are shown as they are spoken, measured by what is drawn. What a word has to look
 * like is taken from the same title drawn whole, in the colour of the word or without it: that is one
 * line of type to the browser, and knows nothing of words.
 */
test.describe('render engine: words as they are spoken', () => {
  test.beforeEach(async ({ page }) => {
    await openKit(page, 640, 360);
    await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      for (const face of [
        '/src/fonts.ts',
        '/@id/@fontsource-variable/inter',
        '/@id/@fontsource-variable/jetbrains-mono',
      ])
        await import(face);
      const [W, H] = [640, 360];
      kit.RED = '#ff2010';
      /** A title in which a word begins with every frame. */
      kit.text = (more: any = {}): any => {
        const t = { ...core.DEFAULT_TEXT, size: 0.1, content: 'Words that light up', ...more };
        const said = core.spelled(t.content);
        return {
          ...t,
          spoken: { style: 'light', color: kit.RED, ...more.spoken },
          words: said.map((word: string, i: number) => [i, word]),
        };
      };
      kit.film = (t: any, more: object = {}, under: any[] = []): any =>
        kit.project([], [...under, { type: 'text', id: 'title', text: t, ...more }]);
      kit.draw = async (t: any, frame = 0, more: object = {}): Promise<Uint8Array> => {
        await engine.titleFonts([t]);
        return (await kit.shoot(kit.film(t, more), frame)).px;
      };
      kit.plain = (t: any): any => ({ ...t, spoken: core.DEFAULT_TEXT.spoken, words: null });
      /** Where the words of a title are in the frame it stands in the middle of, in pixels. */
      kit.words = (t: any): any => {
        const layout = engine.layoutText(t, W, H);
        const parts = engine.layoutWords(t, layout);
        const [dx, dy] = [(W - layout.width) / 2, (H - layout.height) / 2];
        const there = ([x0, y0, x1, y1]: number[]) => [x0 + dx, y0 + dy, x1 + dx, y1 + dy];
        const count = core.spelled(t.content).length;
        return Array.from({ length: count }, (_, word) => ({
          rects: parts
            .filter((p: any) => p.word === word)
            .map((p: any) => {
              const y = layout.y + p.line * layout.lineHeight;
              return there([p.x, y, p.x + p.width, y + layout.lineHeight]);
            }),
          boxes: engine.areasOf(t, layout, parts, word).boxes.map(there),
        }));
      };
      /** How far `a` and `b` are apart in the pixels `where` says, on average and at the most. */
      kit.within = (a: Uint8Array, b: Uint8Array, where: (x: number, y: number) => boolean): any => {
        let [n, sum, most] = [0, 0, 0];
        for (let y = 0; y < H; y++)
          for (let x = 0; x < W; x++) {
            if (!where(x + 0.5, y + 0.5)) continue;
            const o = (y * W + x) * 4;
            const d = Math.max(...[0, 1, 2].map((c) => Math.abs(a[o + c] - b[o + c])));
            n++;
            sum += d;
            most = Math.max(most, d);
          }
        return { n, mean: n ? sum / n : 0, most };
      };
      kit.inside =
        (rects: number[][], room = 0) =>
        (x: number, y: number) =>
          rects.some(([x0, y0, x1, y1]) => x > x0 - room && x < x1 + room && y > y0 - room && y < y1 + room);
    });
  });

  const CASES: [string, object][] = [
    ['plain', {}],
    [
      'with an outline, a shadow and a background',
      {
        stroke: { enabled: true, color: '#103050', width: 0.1 },
        shadow: { enabled: true, color: '#00ff00', blur: 0.2, x: 0.05, y: 0.1, opacity: 0.8 },
        bg: { enabled: true, color: '#404040', opacity: 0.7, padX: 0.4, padY: 0.3, radius: 0.3 },
      },
    ],
    ['with a gradient', { gradient: { enabled: true, from: '#40ff40', to: '#4040ff', angle: 30 } }],
    [
      'wrapped, close lines, wide letters',
      {
        content: 'Several words, that go over some lines (quite a few)',
        ...{ boxWidth: 0.6, lineHeight: 0.95, letterSpacing: 0.05, align: 'left', size: 0.11 },
      },
    ],
    [
      'in italics and capitals, from the right',
      { italic: true, uppercase: true, align: 'right', content: 'fly off\nif Jo Y.' },
    ],
    ['a word broken over lines', { content: 'an extraordinarily long word', boxWidth: 0.35, size: 0.14 }],
    ['Hebrew with a name', { content: 'שלום לכולם, Tandem Editor (2026) בא', size: 0.09 }],
    ['Arabic with numbers', { content: 'مرحبا بكم في Tandem، 10-20 34 وداعا', size: 0.09, boxWidth: 0.7 }],
    ['English with a Hebrew name', { content: 'Say שלום עולם (12) now, please', size: 0.09 }],
    ['Chinese', { content: '你好世界，「编辑」很简单。', size: 0.1 }],
    ['Thai', { content: 'สวัสดีชาวโลก วันนี้', size: 0.1 }],
    ['another typeface', { font: 'JetBrains Mono', weight: 400, content: 'const word = 1;' }],
  ];
  for (const [name, more] of CASES)
    test(`the word that is said has its colour and no other changes: ${name}`, async ({ page }) => {
      const errors = trackErrors(page);
      const r = await page.evaluate(async (init) => {
        const { kit } = window as any;
        const t = kit.text(init);
        const plain = await kit.draw(kit.plain(t));
        const red = await kit.draw({
          ...kit.plain(t),
          color: kit.RED,
          gradient: { ...t.gradient, enabled: false },
        });
        const out: any[] = [];
        for (const [word, { rects }] of kit.words(t).entries()) {
          const now = await kit.draw(t, word);
          // Under half the space between words nothing of a neighbour hangs over in upright type.
          const near = kit.inside(rects, 0.1 * 0.12 * 360);
          out.push({
            word,
            own: kit.within(now, red, kit.inside(rects)),
            others: kit.within(now, plain, (x: number, y: number) => !near(x, y)),
            differs: kit.within(plain, red, kit.inside(rects)).mean,
          });
        }
        return out;
      }, more);
      expect(r.length).toBeGreaterThan(2);
      for (const { word, own, others, differs } of r) {
        const say = `${name}, word ${word}: ${JSON.stringify({ own, others, differs })}`;
        expect(differs, say).toBeGreaterThan(5);
        // Letters of another colour are a little heavier or lighter at their edges to the browser.
        expect(own.mean, say).toBeLessThan(2.5);
        // All the others are as they are in the title drawn whole, to the pixel, but for a mark that
        // stands over its neighbour.
        expect(others.mean, say).toBeLessThan(0.05);
        if (name !== 'Thai') expect(others.most, say).toBe(0);
      }
      expect(errors).toEqual([]);
    });

  test('a box stands behind the word and under every letter, on the background and the shadow of the title', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    const r = await page.evaluate(async () => {
      const { kit } = window as any;
      const out: any[] = [];
      const spoken = { style: 'box', color: '#2050ff' };
      for (const [name, more] of [
        ['bare', {}],
        [
          'dressed',
          {
            stroke: { enabled: true, color: '#103050', width: 0.12 },
            shadow: { enabled: true, color: '#00ff00', blur: 0.2, x: 0.05, y: 0.1, opacity: 0.8 },
            bg: { enabled: true, color: '#404040', opacity: 0.7, padX: 0.4, padY: 0.3, radius: 0.3 },
          },
        ],
        ['wrapped', { content: 'one or two or three', boxWidth: 0.3 }],
        ['broken', { content: 'an extraordinary word', boxWidth: 0.35, size: 0.12 }],
        ['Hebrew', { content: 'שלום לכולם, Tandem', size: 0.09 }],
      ] as [string, object][]) {
        const t = kit.text({ ...more, spoken });
        const plain = await kit.draw(kit.plain(t));
        for (const [word, { rects, boxes }] of kit.words(t).entries()) {
          const now = await kit.draw(t, word);
          const at = (x: number, y: number): number[] => {
            const o = (Math.floor(y) * 640 + Math.floor(x)) * 4;
            return [now[o], now[o + 1], now[o + 2]];
          };
          const inner = kit.inside(boxes, -5);
          // Where the title is black or its background there is the box now, and where it is white its letters.
          let [box, wrong, white, lost] = [0, 0, 0, 0];
          for (let y = 0; y < 360; y++)
            for (let x = 0; x < 640; x++) {
              if (!inner(x + 0.5, y + 0.5)) continue;
              const o = (y * 640 + x) * 4;
              const was = Math.min(plain[o], plain[o + 1], plain[o + 2]);
              const [red, green, blue] = at(x, y);
              if (was > 250) {
                white++;
                if (Math.min(red, green, blue) < 248) lost++;
              }
              if (name === 'bare' && plain[o] + plain[o + 1] + plain[o + 2] === 0) {
                box++;
                if (Math.abs(red - 0x20) + Math.abs(green - 0x50) + Math.abs(blue - 0xff) > 6) wrong++;
              }
            }
          const middles = boxes.map(([x0, y0, x1]: number[]) => at((x0 + x1) / 2, y0 + 3));
          out.push({
            name,
            word,
            ...{ box, wrong, white, lost, middles, lines: rects.length },
            outside: kit.within(now, plain, (x: number, y: number) => !kit.inside(boxes, 1)(x, y)),
          });
        }
      }
      return out;
    });
    expect(r.length).toBe(4 + 4 + 5 + 3 + 3);
    for (const { name, word, box, wrong, white, lost, middles, outside, lines } of r) {
      const say = `${name}, word ${word}`;
      expect(outside.most, say).toBe(0);
      expect(white, say).toBeGreaterThan(50);
      expect(lost, say).toBe(0);
      if (name === 'bare') expect(box, say).toBeGreaterThan(200);
      expect(wrong, say).toBe(0);
      expect(middles.length, say).toBe(lines);
      for (const [red, green, blue] of middles) {
        expect(Math.abs(red - 0x20), `${say}: ${red}, ${green}, ${blue}`).toBeLessThan(4);
        expect(Math.abs(blue - 0xff), say).toBeLessThan(4);
      }
    }
    expect(errors).toEqual([]);
  });

  test('one by one, there is what a title of the words so far looks like, and the last one has the colour', async ({
    page,
  }) => {
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const dressed = {
        align: 'left',
        boxWidth: 0.8,
        stroke: { enabled: true, color: '#103050', width: 0.12 },
        shadow: { enabled: true, color: '#00ff00', blur: 0.3, x: 0.05, y: 0.1, opacity: 0.8 },
      };
      const out: any[] = [];
      for (const more of [{ align: 'left', boxWidth: 0.8 }, dressed]) {
        const white = kit.text({ ...more, spoken: { style: 'one', color: '#ffffff' } });
        const red = kit.text({ ...more, spoken: { style: 'one', color: kit.RED } });
        const said = core.spelled(white.content);
        const words = kit.words(white);
        for (const word of said.keys()) {
          const now = await kit.draw(white, word);
          const upTo = await kit.draw(kit.plain({ ...white, content: said.slice(0, word + 1).join(' ') }));
          const lit = await kit.draw(red, word);
          const { rects } = words[word];
          out.push({
            same: kit.within(now, upTo, () => true),
            last: kit.within(now, lit, kit.inside(rects)).mean,
            others: kit.within(now, lit, (x: number, y: number) => !kit.inside(rects, 6)(x, y)).most,
          });
        }
      }
      const none = await kit.draw({ ...kit.text({ spoken: { style: 'one' } }), words: [[9, 'Words']] }, 3);
      return { out, none: none.some((v: number, i: number) => i % 4 < 3 && v > 8) };
    });
    expect(r.out).toHaveLength(8);
    for (const { same, last, others } of r.out) {
      expect(same.most).toBe(0);
      expect(last).toBeGreaterThan(20);
      expect(others).toBe(0);
    }
    // Before the first word there is nothing.
    expect(r.none).toBe(false);
  });

  test('a frame is the same however it is come to, in both halves of a cut and in a compound clip', async ({
    page,
  }) => {
    const errors = trackErrors(page);
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const out: any = {};
      for (const style of ['light', 'box', 'one']) {
        for (const words of ['given', 'spread']) {
          const t = {
            ...kit.text({
              content: 'Some words that somebody says in the film',
              size: 0.06,
              spoken: { style },
            }),
            animIn: { type: 'slideUp', duration: 6 },
          };
          t.words = words === 'given' ? t.words.map(([, w]: any, i: number) => [i * 4 + (i % 3), w]) : null;
          const film = kit.film(t, { scaleX: 1.3, rotation: 4, duration: 36 });
          const frames = [0, 3, 7, 12, 13, 20, 21, 28, 35];
          const first: Uint8Array[] = [];
          for (const f of frames) first.push((await kit.shoot(film, f)).px);
          const apart = async (p: any, order: number[]): Promise<number> => {
            let most = 0;
            for (const f of order) {
              const { px } = await kit.shoot(p, f);
              most = Math.max(most, kit.apart(px, first[frames.indexOf(f)]).most);
            }
            return most;
          };
          const cut = core.applyEdits(film, core.splitClips(film, ['title'], 13).edits);
          const twice = core.applyEdits(cut, core.splitClips(cut, Object.keys(cut.clips), 21).edits);
          const packed = core.applyEdits(film, core.makeCompound(film, ['title'], { now: 1 }).edits);
          out[`${style}, ${words}`] = {
            backwards: await apart(film, [...frames].reverse()),
            cut: await apart(twice, frames),
            packed: await apart(packed, frames),
            clips: Object.keys(twice.clips).length,
            differ: kit.apart(first[3], first[5]).most,
          };
        }
      }
      return out;
    });
    expect(Object.keys(r)).toHaveLength(6);
    for (const [name, { backwards, cut, packed, clips, differ }] of Object.entries<any>(r)) {
      expect(clips, name).toBe(3);
      expect(differ, name).toBeGreaterThan(100);
      expect(backwards, name).toBe(0);
      expect(cut, name).toBe(0);
      expect(packed, name).toBeLessThanOrEqual(2);
    }
    expect(errors).toEqual([]);
  });

  test('the same words twice on one screen, each at a word of its own', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const { kit } = window as any;
      const out: Record<string, number[]> = {};
      for (const style of ['light', 'box', 'one']) {
        const t = kit.text({ size: 0.08, spoken: { style } });
        const [upper, lower] = [
          { type: 'text', id: 'upper', text: t, y: -0.25, start: 0, duration: 30 },
          { type: 'text', id: 'lower', text: t, y: 0.25, start: 2, duration: 28 },
        ];
        const shoot = async (...clips: any[]): Promise<Uint8Array> =>
          (await kit.shoot(kit.project([], clips), 3)).px.slice();
        const both = await shoot(upper, lower);
        const half = (a: Uint8Array, from: number): number =>
          kit.within(both, a, (_: number, y: number) => y > from && y < from + 180).most;
        out[style] = [half(await shoot(upper), 0), half(await shoot(lower), 180)];
        // The two are at different words: what is below is not what is above.
        const later = await shoot({ ...lower, start: 0 });
        out[style].push(half(later, 180));
      }
      return out;
    });
    for (const [style, [upper, lower, other]] of Object.entries(r)) {
      expect([upper, lower], style).toEqual([0, 0]);
      expect(other, style).toBeGreaterThan(100);
    }
  });

  test('another way of showing them is what it is at first, whatever was drawn of the title before', async ({
    page,
  }) => {
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const budget = lab.sources.genBudget;
      const forget = (): void => {
        lab.sources.genBudget = 0;
        lab.sources.collect();
        lab.sources.collect();
        lab.sources.genBudget = budget;
      };
      const styles = ['light', 'box', 'one', 'together'];
      const shoot = async (style: string): Promise<Uint8Array> =>
        // Lines that stand close, so that the box of a word reaches beyond the letters.
        (await kit.draw(kit.text({ lineHeight: 0.8, spoken: { style } }), 1)).slice();
      const first: Record<string, Uint8Array> = {};
      for (const style of styles) {
        forget();
        first[style] = await shoot(style);
      }
      const left = lab.sources.stats().drawings;
      const out: Record<string, number> = {};
      for (const before of styles)
        for (const style of styles) {
          if (before === style) continue;
          forget();
          await shoot(before);
          out[`${style} after ${before}`] = kit.apart(await shoot(style), first[style]).most;
        }
      return { left, out };
    });
    expect(r.left).toBe(1);
    expect(Object.keys(r.out)).toHaveLength(12);
    for (const [name, most] of Object.entries(r.out)) expect(most, name).toBe(0);
  });

  test('typed letter by letter, drawn small, at rest and where the shader fails it is what it should be', async ({
    page,
  }) => {
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const t = kit.text({});
      const out: any = {};
      // Half typed: no letter of a word that is not there yet, and the colour on the one that is said.
      const typed = {
        ...t,
        animIn: { type: 'typewriter', duration: 30 },
        words: [
          [0, 'Words'],
          [90, 'that'],
        ],
      };
      const half = await kit.draw(typed, 5);
      const whole = await kit.draw({ ...kit.plain(typed), color: kit.RED }, 5);
      out.typed = kit.apart(half, whole);
      out.shown = kit.apart(half, new Uint8Array(half.length)).mean;
      // Small enough for the smaller copies of the texture, which have to be made again for each word.
      const small = { scaleX: 0.2, scaleY: 0.2 };
      const big = kit.text({ size: 0.4 });
      const reds = async (frame: number): Promise<number[]> => {
        const px = await kit.draw(big, frame, small);
        const xs: number[] = [];
        for (let i = 0; i < px.length; i += 4) if (px[i] > px[i + 1] + 80) xs.push((i / 4) % 640);
        return [Math.min(...xs), Math.max(...xs)];
      };
      out.small = [await reds(0), await reds(1), await reds(3)];
      // While somebody types into it, it is drawn whole.
      lab.compositor.atRest = 'title';
      out.rest = kit.apart(await kit.draw(t, 1), await kit.draw(kit.plain(t))).most;
      lab.compositor.atRest = null;
      const { glx } = lab.compositor;
      const real = glx.tryProgram;
      glx.tryProgram = (key: string, fs: () => string) => (key === 'spoken' ? null : real.call(glx, key, fs));
      out.broken = kit.apart(
        await kit.draw({ ...t, content: 'Words that light' }, 1),
        await kit.draw(kit.plain({ ...t, content: 'Words that light' })),
      ).most;
      glx.tryProgram = real;
      return out;
    });
    expect(r.shown).toBeGreaterThan(0.2);
    expect(r.typed.mean).toBeLessThan(0.1);
    expect(r.small[0][1]).toBeLessThan(r.small[1][0]);
    expect(r.small[1][1]).toBeLessThan(r.small[2][0]);
    expect(r.rest).toBe(0);
    expect(r.broken).toBe(0);
  });

  test('the exported film has every word at its frame, for every style and in a compound clip', async ({
    page,
  }) => {
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core, engine } = lab;
      const settings = {
        container: 'webm',
        videoCodec: 'vp9',
        audioCodec: 'opus',
        width: 640,
        height: 360,
        fpsNum: 30,
        fpsDen: 1,
        videoBitrate: 6_000_000,
        audioBitrate: 96_000,
        range: null,
        includeVideo: true,
        includeAudio: false,
        dynamicRange: 'sdr',
        keyFrameInterval: 1,
        hardwareAcceleration: 'no-preference',
      };
      const out: Record<string, { own: number; other: number }> = {};
      for (const style of ['light', 'box', 'one', 'packed']) {
        const t = kit.text({ spoken: { style: style === 'packed' ? 'light' : style } });
        // Two frames before the first word, and four for each.
        t.words = t.words.map(([, word]: [number, string], i: number) => [2 + 4 * i, word]);
        await engine.titleFonts([t]);
        let p = kit.film(t, { duration: 20 });
        if (style === 'packed') p = core.applyEdits(p, core.makeCompound(p, ['title'], { now: 1 }).edits);
        const done = await lab.exportBase64(p, settings);
        const id = `film-${style}`;
        const file = await lab.addFile(id, `data:${done.mimeType};base64,${done.base64}`, `${id}.webm`);
        const seen = kit.project([file], [{ type: 'video', assetId: id, duration: 20 }]);
        // Each frame of the film is like the preview of that frame, and unlike that of the word before.
        const [film, own] = [[] as Uint8Array[], [] as Uint8Array[]];
        for (let frame = 0; frame < 20; frame++) {
          film.push((await kit.shoot(seen, frame)).px.slice());
          own.push((await kit.shoot(p, frame)).px.slice());
        }
        const all = () => true;
        const far = (a: number, b: number): number => kit.within(film[a], own[b], all).mean;
        out[style] = {
          own: Math.max(...film.map((_, i) => far(i, i))),
          other: Math.min(...[2, 6, 10, 14].flatMap((i) => [far(i, i - 1), far(i - 1, i)])),
        };
      }
      return out;
    });
    for (const [style, { own, other }] of Object.entries(r)) expect(other, style).toBeGreaterThan(own * 1.5);
  });

  test('a title is drawn once for all of its words, and two hundred captions are not kept', async ({
    page,
  }) => {
    const r = await page.evaluate(async () => {
      const { lab, kit } = window as any;
      const { core } = lab;
      const held = () => lab.sources.stats();
      const out: any = {};
      for (const style of ['light', 'box']) {
        const film = kit.film(
          kit.text({ content: `Eight words of ${style} and all are one drawing`, spoken: { style } }),
        );
        await kit.shoot(film, 0);
        const before = held().drawings;
        for (let f = 1; f < 8; f++) await kit.shoot(film, f);
        out[style] = held().drawings - before;
      }
      const tracks = [core.makeTrack('video', 0)];
      const clips = Array.from({ length: 200 }, (_, i) =>
        core.makeClip('text', tracks[0].id, {
          start: i * 10,
          duration: 10,
          text: { ...kit.text({ content: `Caption number ${i} says it` }), words: null },
        }),
      );
      const p = core.applyEdits(core.emptyProject({ width: 640, height: 360 }), [
        { op: 'addTrack', track: tracks[0] },
        ...clips.map((clip) => ({ op: 'addClip', clip })),
      ]);
      lab.sources.genBudget = 8 * 1024 * 1024;
      out.most = { drawings: 0, bytes: 0 };
      for (let f = 0; f < 2000; f += 5) {
        await kit.shoot(p, f);
        // As the player and an export do after every frame.
        lab.sources.collect();
        const { drawings, drawingBytes } = held();
        out.most = {
          drawings: Math.max(out.most.drawings, drawings),
          bytes: Math.max(out.most.bytes, drawingBytes),
        };
      }
      // However little may be kept, the frame that is shown keeps what it is made of: the title, its
      // letters, and the two put together.
      lab.sources.genBudget = 0;
      await kit.shoot(p, 5);
      lab.sources.collect();
      out.shown = held().drawings;
      return out;
    });
    expect(r.light).toBe(0);
    expect(r.box).toBe(0);
    expect(r.most.drawings).toBeLessThanOrEqual(99);
    expect(r.most.bytes).toBeLessThan(10 * 1024 * 1024);
    expect(r.most.bytes).toBeGreaterThan(1024 * 1024);
    expect(r.shown).toBe(3);
  });
});
