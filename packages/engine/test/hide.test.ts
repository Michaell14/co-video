import { describe, expect, it } from 'vitest';
import {
  ASSET_DEFAULTS,
  applyEdits,
  emptyProject,
  hiddenAt,
  hideArea,
  intoPicture,
  makeClip,
  makeTrack,
  moveHidden,
  outOfPicture,
  resolveFrame,
} from '@tandem/core';
import type { Asset, Clip, ClipLayer, FilmArea, Project } from '@tandem/core';
import { layerPoint, layoutLayer, measureClip } from '../src/gl/layout';

/**
 * Where a hidden area is said to be against where the compositor draws that place of the picture:
 * somebody who draws a frame round a face in the viewer goes by the one, and the film by the other.
 */

let seed = 7;
const random = (lo = 0, hi = 1): number => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return lo + (hi - lo) * (seed / 0x7fffffff);
};
const one = <T>(list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(random() * list.length))];

/** A picture as somebody may have left it, moving or not, in a film of any shape. */
function any(): { p: Project; clip: Clip; size: [number, number] } {
  const [W, H] = one([
    [1920, 1080],
    [1080, 1920],
    [1000, 1000],
  ]);
  const [width, height] = one([
    [1920, 1080],
    [1080, 1920],
    [4000, 3000],
    [900, 300],
  ]);
  const track = makeTrack('video', 0);
  const asset: Asset = { ...ASSET_DEFAULTS, id: 'a', name: 'p.png', kind: 'image', width, height };
  const scale = random(0.4, 2);
  const line = (a: number, b: number) => [
    { t: 0, v: a, e: 'linear' as const },
    { t: 40, v: b, e: 'easeInOut' as const },
  ];
  const clip = makeClip('image', track.id, {
    assetId: 'a',
    start: 10,
    duration: 60,
    fit: one(['contain', 'cover', 'none', 'stretch'] as const),
    x: random(-0.2, 0.2),
    y: random(-0.2, 0.2),
    scaleX: scale,
    scaleY: scale,
    rotation: one([0, 0, 90, -37, 180, 12]),
    anchorX: one([0.5, 0.5, 0, 0.8]),
    anchorY: one([0.5, 0.5, 1, 0.3]),
    flipH: random() < 0.4,
    flipV: random() < 0.3,
    keyframes:
      random() < 0.5
        ? { x: line(0, 0.3), scaleX: line(1, 1.8), scaleY: line(1, 1.8), rotation: line(0, 50) }
        : {},
  });
  const p = applyEdits(emptyProject(), [
    { op: 'settings', patch: { width: W, height: H } },
    { op: 'addTrack', track },
    { op: 'addAsset', asset },
    { op: 'addClip', clip },
  ]);
  return { p, clip: p.clips[clip.id], size: [width, height] };
}

function drawnAt(p: Project, id: string, frame: number, u: number, v: number): [number, number] {
  const found = resolveFrame(p, frame).layers.find((l) => l.kind === 'clip' && l.layer.clip.id === id);
  const L = (found as { layer: ClipLayer }).layer;
  const size = measureClip(L.clip, p) as { w: number; h: number };
  const { width: W, height: H } = p.settings;
  // A flipped picture is laid out as it is, and read from the other side.
  const [x, y] = layerPoint(
    layoutLayer(L, size.w, size.h, W, H, 1),
    L.clip.flipH ? 1 - u : u,
    L.clip.flipV ? 1 - v : v,
  );
  return [x / W, y / H];
}

describe('a hidden area', () => {
  it('is said to be where the compositor draws that place of the picture, and the way back is the same', () => {
    for (let i = 0; i < 300; i++) {
      const { p, clip } = any();
      const frame = 10 + Math.floor(random(0, 60));
      const [u, v] = [random(), random()];
      const seen = outOfPicture(p, clip, frame, [u, v]);
      const drawn = drawnAt(p, clip.id, frame, u, v);
      expect(seen[0], `${i}`).toBeCloseTo(drawn[0], 6);
      expect(seen[1], `${i}`).toBeCloseTo(drawn[1], 6);
      const [a, b] = intoPicture(p, clip, frame, seen);
      expect(a).toBeCloseTo(u, 6);
      expect(b).toBeCloseTo(v, 6);
    }
  });

  it('is put where it was drawn in the film, upright there, and goes along with the picture', () => {
    let moved = 0;
    for (let i = 0; i < 300; i++) {
      const { p, clip, size } = any();
      const at = 10 + Math.floor(random(0, 60));
      const [cx, cy] = outOfPicture(p, clip, at, [random(0.3, 0.7), random(0.3, 0.7)]);
      const area: FilmArea = { x: cx, y: cy, w: random(0.05, 0.12), h: random(0.05, 0.12) };
      const made = hideArea(p, clip.id, at, { area });
      expect(made).toMatchObject({ clipId: clip.id, why: null });
      const q = applyEdits(p, made.edits);
      const fx = q.clips[clip.id].effects[0];
      const seen = hiddenAt(q, q.clips[clip.id], fx.id, at)!;
      const { w, h, turn, x, y } = fx.params as Record<string, number>;
      // A picture that is stretched and turned makes a slanted frame of an upright one, and there is a
      // smallest and a largest size.
      if (
        clip.fit !== 'stretch' &&
        Math.max(w, h) < 1 &&
        Math.min(w, h) > 0.01 &&
        clip.keyframes.scaleX === undefined
      ) {
        moved++;
        const { width: W, height: H } = p.settings;
        const [l, r] = [cx - area.w / 2, cx + area.w / 2];
        const [t, b] = [cy - area.h / 2, cy + area.h / 2];
        for (const [X, Y] of [
          [l, t],
          [r, t],
          [r, b],
          [l, b],
        ])
          expect(
            Math.min(...seen.corners.map(([sx, sy]) => Math.hypot((sx - X) * W, (sy - Y) * H))),
            `${i}`,
          ).toBeLessThan(0.01);
      }
      expect([seen.x, seen.y]).toEqual([expect.closeTo(cx, 5), expect.closeTo(cy, 5)]);
      // At any other frame its corners are those of the same place of the picture.
      const later = 10 + Math.floor(random(0, 60));
      const then = hiddenAt(q, q.clips[clip.id], fx.id, later)!;
      const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
      const [dx, dy] = [(-w * size[0]) / 2, (-h * size[1]) / 2];
      const corner = drawnAt(
        q,
        clip.id,
        later,
        x + (c * dx - s * dy) / size[0],
        y + (s * dx + c * dy) / size[1],
      );
      expect(then.corners[0][0]).toBeCloseTo(corner[0], 6);
      expect(then.corners[0][1]).toBeCloseTo(corner[1], 6);
    }
    expect(moved).toBeGreaterThan(80);
  });

  it('is where it was dragged to, as large as it was drawn, and turned as it was', () => {
    for (let i = 0; i < 200; i++) {
      const { p, clip } = any();
      const made = hideArea(p, clip.id, 30, {
        area: {
          x: outOfPicture(p, clip, 30, [0.5, 0.5])[0],
          y: outOfPicture(p, clip, 30, [0.5, 0.5])[1],
          w: 0.06,
          h: 0.06,
        },
      });
      const q = applyEdits(p, made.edits);
      const fx = made.effectId!;
      const was = hiddenAt(q, q.clips[clip.id], fx, 40)!;
      const [x, y] = outOfPicture(q, q.clips[clip.id], 40, [0.6, 0.35]);
      const to = { x, y, w: was.w * 1.3, h: was.h * 0.8 };
      const patch = moveHidden(q, q.clips[clip.id], fx, 40, to);
      const r = applyEdits(q, [{ op: 'updateClip', id: clip.id, patch }]);
      const now = hiddenAt(r, r.clips[clip.id], fx, 40)!;
      const params = r.clips[clip.id].effects[0].params as Record<string, number>;
      expect(now.x).toBeCloseTo(x, 6);
      expect(now.y).toBeCloseTo(y, 6);
      if (params.w < 1) expect(now.w).toBeCloseTo(to.w, 6);
      if (params.h > 0.01) expect(now.h).toBeCloseTo(to.h, 6);
      expect(params.turn).toBe(q.clips[clip.id].effects[0].params.turn);
    }
  });
});
