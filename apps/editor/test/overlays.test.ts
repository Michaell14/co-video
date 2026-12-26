import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  emptyProject,
  findClip,
  IDENTITY_ANIM,
  makeClip,
  makeTrack,
  visualStateAt,
  type Clip,
  type Edit,
  type Keyframe,
  type Project,
} from '@tandem/core';
import { layerCorners, layoutLayer, measureClip } from '@tandem/engine';
import { isSmall, overlayEdits } from '../src/state/overlays';
import { frameEdits, frameOf } from '../src/state/shape';
import { compound, storeOf } from './compound-stage';

const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };
const SQUARE = { width: 1080, height: 1080 };
const POST = { width: 1080, height: 1350 };

const file = (id: string, width: number, height: number): Edit => ({
  op: 'addAsset',
  asset: { ...ASSET_DEFAULTS, id, name: `${id}.png`, kind: 'image', duration: 0, width, height },
});
const put = (id: string, assetId: string, more: Partial<Clip> = {}): Clip =>
  makeClip('image', 'v1', { id, assetId, start: 0, duration: 60, ...more });
const project = (...clips: Clip[]): Project =>
  applyEdits(emptyProject(WIDE), [
    { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'v1' } },
    ...[
      file('round', 512, 512),
      file('banner', 1600, 400),
      file('huge', 4000, 3000),
      file('shot', 1920, 1080),
      file('phone', 1080, 1920),
    ],
    ...clips.map((clip): Edit => ({ op: 'addClip', clip })),
  ]);

/** How far a clip is from the left, the upper, the right and the lower edge, in pixels. Less than 0 hangs over. */
function gaps(p: Project, id: string): number[] {
  const { clip } = findClip(p, id)!;
  const { width, height } = p.settings;
  const m = measureClip(clip, p)!;
  const layer = { clip, v: visualStateAt(clip, 0), anim: IDENTITY_ANIM };
  const corners = layerCorners(layoutLayer(layer, m.w, m.h, width, height, 1));
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  return [Math.min(...xs), Math.min(...ys), width - Math.max(...xs), height - Math.max(...ys)];
}
const inside = (p: Project, id: string): boolean => gaps(p, id).every((g) => g >= -0.01);
const at = (p: Project, id: string): number[] => [p.clips[id].x, p.clips[id].y];
const reshape = (p: Project, to: typeof WIDE): Project => applyEdits(p, frameEdits(p, to)?.edits ?? []);

describe('a small picture over the film when the frame gets another shape', () => {
  const corners = [
    put('logo', 'round', { scaleX: 0.18, scaleY: 0.18, x: 0.42, y: -0.36 }),
    put('name', 'banner', { scaleX: 0.3, scaleY: 0.3, x: -0.33, y: 0.42 }),
    put('face', 'shot', { scaleX: 0.3, scaleY: 0.3, x: 0.34, y: 0.34 }),
    put('turned', 'phone', { scaleX: 0.4, scaleY: 0.4, x: 0.28, y: 0.38, rotation: 90 }),
    // Only its middle is to be seen, and that stands at the edge.
    put('cut', 'shot', { scaleX: 0.3, scaleY: 0.3, x: 0.42, y: 0, cropL: 0.25, cropR: 0.25 }),
  ];

  it('stays inside, in the corner it was in', () => {
    const p = project(...corners);
    for (const to of [TALL, SQUARE, POST]) {
      const now = reshape(p, to);
      for (const id of ['logo', 'name', 'face', 'turned']) {
        expect(inside(p, id), id).toBe(true);
        expect(inside(now, id), `${id} ${to.height}`).toBe(true);
        // The nearer edge is still the nearer one, to the side and upwards.
        const [was, is] = [gaps(p, id), gaps(now, id)];
        for (const side of [0, 1]) expect(is[side] < is[side + 2]).toBe(was[side] < was[side + 2]);
      }
    }
    // The logo would hang over the edge where it stood: this is what it is moved for.
    const left = applyEdits(p, [{ op: 'settings', patch: TALL }]);
    expect(inside(left, 'logo')).toBe(false);
    expect(reshape(p, TALL).clips.logo.x).toBeCloseTo(0.383, 3);
  });

  it('goes by what is left of it by a crop', () => {
    const p = project(...corners);
    // The box of the clip is over the edge, what is seen of it is not, and stays as far along.
    expect(inside(p, 'cut')).toBe(false);
    expect(reshape(p, TALL).clips.cut.x).toBe(0.42);
    // Of this one the left half is seen, which ends 5 % before the edge in either frame.
    const half = project(put('half', 'round', { scaleX: 0.2, scaleY: 0.2, x: 0.45, cropR: 0.5 }));
    expect(reshape(half, TALL).clips.half.x).toBeCloseTo(0.452, 3);
  });

  it('may be shown at its own size too', () => {
    const p = project(put('own', 'round', { fit: 'none', scaleX: 0.5, scaleY: 0.5, x: 0.4, y: 0.35 }));
    const now = reshape(p, TALL);
    expect(inside(applyEdits(p, [{ op: 'settings', patch: TALL }]), 'own')).toBe(false);
    expect(inside(now, 'own')).toBe(true);
    expect(at(reshape(now, WIDE), 'own')).toEqual([0.4, 0.35]);
  });

  it('is where it was once the frame is, whatever was tried in between', () => {
    const p = project(...corners);
    let q = p;
    for (const to of [TALL, POST, SQUARE, TALL, { width: 2560, height: 1080 }, POST, WIDE])
      q = reshape(q, to);
    for (const { id } of corners) expect(at(q, id), id).toEqual(at(p, id));
  });

  it('is left alone in the middle, where it is animated, and where it is no small one', () => {
    const key = (t: number, v: number): Keyframe => ({ t, v, ease: 'linear' }) as Keyframe;
    const small = { scaleX: 0.18, scaleY: 0.18, x: 0.42, y: 0 };
    const p = project(
      put('middle', 'round', { ...small, x: 0 }),
      put('flies', 'round', { ...small, keyframes: { x: [key(0, 0.42), key(30, 0)] } }),
      put('grows', 'round', { ...small, keyframes: { scaleX: [key(0, 0.18), key(30, 0.4)] } }),
      put('film', 'shot', { x: 0.1 }),
      put('half', 'shot', { x: 0.25, scaleX: 0.5, scaleY: 0.5 }),
      // Two of these stand side by side, and are more of the film than something on it.
      put('person', 'phone', { x: 0.25, scaleX: 0.9, scaleY: 0.9 }),
      // Larger than the frame even at half its size: there is no room it could be somewhere in.
      put('huge', 'huge', { x: 0.1, scaleX: 0.5, scaleY: 0.5, fit: 'none' }),
      put('filled', 'round', { ...small, fit: 'cover' }),
    );
    expect(overlayEdits(p, TALL, frameOf(p))).toEqual([]);
  });

  it('is found inside a compound clip and on a locked track, as the titles are', () => {
    const store = storeOf(project(corners[0]));
    compound(store, ['logo']);
    store.commit([{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    store.commit(frameEdits(store.root(), TALL)!.edits);
    expect(findClip(store.root(), 'logo')!.clip.x).toBeCloseTo(0.383, 3);
  });

  it('stands still when the size changes and the shape does not', () => {
    const p = project(...corners);
    expect(reshape(p, { width: 3840, height: 2160 }).clips).toEqual(p.clips);
  });
});

describe('what is small on the film', () => {
  it('is what takes little of the frame, at the moment it is looked at', () => {
    const key = (t: number, v: number): Keyframe => ({ t, v, ease: 'linear' }) as Keyframe;
    const zoom = [key(0, 0.1), key(30, 1)];
    const p = project(
      put('logo', 'round', { scaleX: 0.18, scaleY: 0.18 }),
      put('banner', 'banner', { scaleX: 0.6, scaleY: 0.6 }),
      put('film', 'shot'),
      // An upright picture in a wide frame has bars at its sides and is still the film.
      put('phone', 'phone'),
      put('comes', 'shot', { start: 100, keyframes: { scaleX: zoom, scaleY: zoom } }),
      put('mirrored', 'shot', { scaleX: -1 }),
    );
    const small = (frame: number): string[] =>
      Object.values(p.clips)
        .filter((c) => isSmall(p, c, frame))
        .map((c) => c.id);
    expect(small(100).sort()).toEqual(['banner', 'comes', 'logo']);
    expect(small(130).sort()).toEqual(['banner', 'logo']);
  });
});
