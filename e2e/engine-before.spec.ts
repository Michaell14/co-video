import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { openLab, trackErrors } from './helpers';

/**
 * The picture of a project from before there were compound clips. The project is the one that the
 * code of that time wrote. Its film is not at hand, and how one is decoded is up to the browser, so
 * its clips are shapes here, with an effect, an animation, a grade or a transition each, and its
 * title is switched off. What the frames of it look like is held against what they looked like
 * then, stored as the average colour of each field of a coarse grid.
 *
 * Its sound is held by `packages/engine/test/before-sequences.test.ts`.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => JSON.parse(readFileSync(join(HERE, path), 'utf8'));

const [WIDTH, HEIGHT] = [320, 180];
/** The side of a field of the grid, in pixels. */
const FIELD = 20;
/** One inside each stretch in which the same clips are seen, one in each transition, and one of nothing. */
const FRAMES = [5, 15, 26, 40, 67, 72, 110, 118, 153, 158, 300, 404, 430];

/** The colours of the grid at each of `FRAMES`: a string for each row of it, six hexadecimal digits a field. */
function grids(page: Page): Promise<Record<number, string[]>> {
  return page.evaluate(
    async ({ file, W, H, FIELD, FRAMES }) => {
      const { lab } = window as any;
      const { core } = lab;
      lab.init(W, H);
      let p = core.parseProjectFile(file);
      const tracks = Object.values<any>(p.tracks)
        .filter((t) => t.kind === 'video')
        .sort((a, b) => a.order - b.order);
      const on = (n: number): any[] =>
        Object.values<any>(p.clips)
          .filter((c) => c.trackId === tracks[n].id)
          .sort((a, b) => a.start - b.start);
      const effect = (type: string, params: object) => {
        const made = core.makeEffect(type);
        return { ...made, id: type, params: { ...made.params, ...params } };
      };
      const shape = (kind: string, w: number, h: number, more: object) => ({
        ...core.DEFAULT_SHAPE,
        ...{ kind, w, h, ...more },
      });
      const key = (t: number, v: number, e = 'linear') => ({ t, v, e });
      const [cut, after, later] = on(0);
      const [[second], [third], [title]] = [on(1), on(2), on(3)];
      const gradient = { enabled: true, from: '#ff8800', to: '#2266ee', angle: 30 };
      const looks: [any, object][] = [
        // The two that meet at a cut, below the others, and one that stands alone.
        [
          cut,
          {
            shape: shape('rect', 1, 1, { fill: '#305070' }),
            transIn: core.makeTransition('crossDissolve', 8),
          },
        ],
        [
          after,
          {
            shape: shape('polygon', 0.9, 0.9, { fill: '#c04030', sides: 6 }),
            transIn: core.makeTransition('wipe', 12),
            transOut: core.makeTransition('dipToBlack', 10),
            effects: [effect('hueSaturation', { hue: 40 })],
          },
        ],
        [
          later,
          {
            shape: shape('ellipse', 0.8, 0.7, { gradient }),
            transIn: core.makeTransition('slide', 12),
            grade: { ...core.DEFAULT_GRADE, exposure: 0.4, contrast: 0.2, saturation: 1.3 },
          },
        ],
        [
          second,
          {
            shape: shape('rect', 0.4, 0.4, { gradient }),
            effects: [effect('gaussianBlur', { radius: 30 })],
            keyframes: {
              x: [key(0, -0.3), key(150, 0.3)],
              rotation: [key(0, 0, 'easeInOut'), key(120, 180)],
            },
          },
        ],
        [
          third,
          {
            shape: shape('star', 0.5, 0.8, { fill: '#66cc44', stroke: '#ffffff', strokeWidth: 0.02 }),
            blend: 'screen',
            x: 0.2,
            scaleX: 0.8,
            opacity: 0.8,
            duration: 110,
            effects: [effect('dropShadow', { distance: 40 })],
            keyframes: { opacity: [key(0, 0.2), key(60, 1)] },
          },
        ],
      ];
      p = core.applyEdits(p, [
        { op: 'updateClip', id: title.id, patch: { enabled: false } },
        ...looks.flatMap(([c, look]) => [
          { op: 'removeClip', id: c.id },
          { op: 'addClip', clip: { ...c, type: 'shape', assetId: null, linkId: null, fit: 'none', ...look } },
        ]),
        // One that the third dissolves into.
        {
          op: 'addClip',
          clip: core.makeClip('shape', third.trackId, {
            id: 'fourth',
            start: 120,
            duration: 40,
            shape: shape('ellipse', 0.5, 0.5, { fill: '#cc6644' }),
            blend: 'screen',
            transIn: core.makeTransition('crossDissolve', 12),
          }),
        },
        // One over all of them for a while, which has no picture and changes theirs.
        {
          op: 'addClip',
          clip: core.makeClip('adjustment', tracks[3].id, {
            id: 'over',
            start: 100,
            duration: 40,
            effects: [effect('vignette', { amount: 0.8 })],
          }),
        },
      ]);

      const out: Record<number, string[]> = {};
      for (const frame of FRAMES) {
        const { pixels } = await lab.renderFrame(p, frame);
        out[frame] = Array.from({ length: H / FIELD }, (_, row) =>
          Array.from({ length: W / FIELD }, (_, col) =>
            lab
              .sample(pixels, W, col * FIELD, row * FIELD, FIELD, FIELD)
              .slice(0, 3)
              .map((v: number) => v.toString(16).padStart(2, '0'))
              .join(''),
          ).join(' '),
        );
      }
      return out;
    },
    {
      file: read('../packages/core/test/fixtures/before-sequences.json').file,
      W: WIDTH,
      H: HEIGHT,
      FIELD,
      FRAMES,
    },
  );
}

/** The numbers of a row of the grid. */
const levels = (row: string): number[] =>
  row.split(' ').flatMap((field) => [0, 2, 4].map((i) => parseInt(field.slice(i, i + 2), 16)));

test('a project from before there were compound clips looks as it did', async ({ page }) => {
  const errors = trackErrors(page);
  await openLab(page);
  const now = await grids(page);
  const then: Record<number, string[]> = read('before-sequences-picture.json');
  expect(Object.keys(now)).toEqual(Object.keys(then));
  // The stored colours do show something, but for the frame at which no clip lies.
  const seen = (rows: string[]) => new Set(rows.join(' ').split(' ')).size;
  expect(FRAMES.filter((frame) => seen(then[frame]) < 20)).toEqual([5, 300]);
  for (const frame of FRAMES) {
    const apart = now[frame].map((row, i) => {
      const was = levels(then[frame][i]);
      return Math.max(...levels(row).map((v, k) => Math.abs(v - was[k])));
    });
    expect(Math.max(...apart), `frame ${frame}, row by row: ${apart.join(' ')}`).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});
