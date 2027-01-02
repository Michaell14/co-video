import { describe, expect, it } from 'vitest';
import { applyEdits, hideArea, hiddenAt, makeClip, steadyClip, type Clip, type Project } from '@tandem/core';
import { areaSeen, areaWritten, fileBox } from '../src/features/viewer/areaOnPicture';
import { gripAt } from '../src/features/viewer/boxOnPicture';
import { boxOf } from '../src/features/viewer/picking';
import { layerOf } from '../src/features/viewer/selectedLayers';
import { clip, stage, track } from './watch-stage';

const CLIPS: [string, Partial<Clip>][] = [
  ['as it came', {}],
  ['smaller and turned', { scaleX: 0.5, scaleY: 0.4, x: 0.1, y: -0.05, rotation: 20 }],
  ['mirrored', { flipH: true, scaleX: 0.6, scaleY: 0.6, x: -0.1 }],
  ['upside down and turned', { flipV: true, rotation: -35, scaleX: 0.7, scaleY: 0.7 }],
  ['mirrored, turned about a corner', { flipH: true, flipV: true, rotation: 30, anchorX: 0.2, anchorY: 0.9 }],
  ['stretched', { fit: 'stretch', scaleX: 1.2, scaleY: 0.5, flipH: true, flipV: true }],
  ['cropped', { cropL: 0.2, cropT: 0.1 }],
];

const project = (more: Partial<Clip>): Project =>
  stage([track('v1', 0)], [clip('one', 'v1', 0, 100, more)]).p;

/** The middle of the hidden area on the film, as its handles have it. */
function middle(p: Project, id: string): [number, number] {
  const layer = layerOf(p, 10, 'one')!;
  const box = boxOf(p, layer)!;
  const fx = p.clips.one.effects.find((e) => e.id === id)!;
  const [x, y] = gripAt(fileBox(p, p.clips.one, box), areaSeen(p, p.clips.one, fx, 10), { x: 0, y: 0 });
  return [x / p.settings.width, y / p.settings.height];
}

describe('the handles of a hidden area', () => {
  it.each(CLIPS)('lie where the area is seen: %s', (_name, more) => {
    const p = project(more);
    const { edits, effectId } = hideArea(p, 'one', 10, { area: { x: 0.55, y: 0.45, w: 0.1, h: 0.15 } });
    const now = applyEdits(p, edits);
    const at = hiddenAt(now, now.clips.one, effectId!, 10)!;
    const [x, y] = middle(now, effectId!);
    expect(x).toBeCloseTo(at.x, 4);
    expect(y).toBeCloseTo(at.y, 4);
    expect(x).toBeCloseTo(0.55, 4);
    expect(y).toBeCloseTo(0.45, 4);
  });

  it('of a layer over the film is laid out on the film', () => {
    const p = project({});
    const layer = makeClip('adjustment', 'v1', { id: 'over', start: 0, duration: 50 });
    const box = boxOf(p, layerOf(p, 10, 'one')!)!;
    expect(fileBox(p, layer, { ...box, px: 3 })).toMatchObject({ boxW: 1920, boxH: 1080, px: 960, py: 540 });
  });
});

describe('an area of a picture whose shaking was taken out', () => {
  /** The picture turned and moved by a shaking hand, and steadied again. */
  function steadied(more: Partial<Clip>): Project {
    const p = project(more);
    const frames = Array.from({ length: 200 }, (_, n) => ({
      ...{ t: n / 30, x: 0.03 * Math.sin(n), y: 0.02 * Math.cos(n), turn: 0.02 * Math.sin(n * 0.7) },
      ...{ size: 1, leanX: 0, leanY: 0 },
    }));
    return applyEdits(p, steadyClip(p, 'one', [{ from: 0, to: 6, rows: 0, frames }]));
  }

  it('has its handles where it is seen, and is seen where they were put', () => {
    for (const more of [{}, { flipH: true, rotation: 15, scaleX: 0.7, scaleY: 0.7 }]) {
      const p = steadied(more);
      const { edits, effectId } = hideArea(p, 'one', 10, { area: { x: 0.45, y: 0.5, w: 0.1, h: 0.2 } });
      const now = applyEdits(p, edits);
      const c = now.clips.one;
      const fx = c.effects.find((e) => e.id === effectId)!;
      const [x, y] = middle(now, effectId!);
      expect(x).toBeCloseTo(0.45, 3);
      expect(y).toBeCloseTo(0.5, 3);

      const seen = areaSeen(now, c, fx, 10);
      // The file shakes, so it is not kept as it is seen.
      expect(Math.abs(seen.x - Number(fx.params.x))).toBeGreaterThan(0.002);
      const to = { x: 0.3, y: 0.62, w: 0.2, h: 0.15, turn: 12 };
      const written = areaWritten(now, c, 10, seen, to);
      const after = areaSeen(now, c, { ...fx, params: { ...fx.params, ...written } }, 10);
      for (const [key, v] of Object.entries(to)) expect(after[key as keyof typeof to]).toBeCloseTo(v, 4);
      // Only what the hand has moved is written.
      expect(Object.keys(areaWritten(now, c, 10, seen, { w: 0.2 }))).toEqual(['w']);
      expect(Object.keys(areaWritten(now, c, 10, seen, { x: 0.2 })).sort()).toEqual(['x', 'y']);
    }
  });
});
