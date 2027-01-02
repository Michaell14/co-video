import { describe, expect, it } from 'vitest';
import { addGenerator, applyEasing, emptyProject, type Clip, type Easing, type Keyframe } from '@tandem/core';
import {
  curveLine,
  CURVES,
  dotOf,
  dragHandle,
  groupAtMark,
  groupsOf,
  handlesOf,
  hasCurve,
  keyHandle,
  nameOfCurve,
  nearerHandle,
  sameCurve,
  stretchesAt,
  stretchesOf,
  withHandle,
  type Bezier,
} from '../src/features/inspector/curve';

const key = (t: number, v: number, e: Easing = 'easeInOut'): Keyframe => ({ t, v, e });

/** A title of a hundred frames with these keyframes. */
function title(keyframes: Clip['keyframes'], more: Partial<Clip> = {}): Clip {
  const { edits } = addGenerator(emptyProject(), 'text', { frame: 0, duration: 100 });
  const added = edits.find((e) => e.op === 'addClip')!;
  return { ...(added as { clip: Clip }).clip, keyframes, ...more };
}

const about = (c: Clip, at: number, group: string | null = null): string[] =>
  stretchesAt(c, at, group).map((s) => `${s.path} ${s.t}-${s.to}`);

describe('which keyframes the curve is of', () => {
  const clip = title({
    x: [key(10, 0), key(40, 1), key(80, 0)],
    y: [key(10, 0), key(60, 1)],
    opacity: [key(20, 0), key(40, 1)],
  });

  it('are those the playhead stands between, and of these what began last', () => {
    expect(about(clip, 15)).toEqual(['x 10-40', 'y 10-60']);
    expect(about(clip, 20)).toEqual(['opacity 20-40']);
    expect(about(clip, 39)).toEqual(['opacity 20-40']);
    // On a keyframe it is the way that begins there.
    expect(about(clip, 40)).toEqual(['x 40-80']);
  });

  it('are the nearest where the playhead is beside them all', () => {
    expect(about(clip, 0)).toEqual(['x 10-40', 'y 10-60']);
    expect(about(clip, 80)).toEqual(['x 40-80']);
    expect(about(clip, 99)).toEqual(['x 40-80']);
  });

  it('are those of one property where that was chosen', () => {
    expect(about(clip, 30, 'Position')).toEqual(['x 10-40', 'y 10-60']);
    expect(about(clip, 50, 'Position')).toEqual(['x 40-80']);
    expect(about(clip, 50, 'Opacity')).toEqual(['opacity 20-40']);
    expect(about(clip, 50, 'Rotation')).toEqual([]);
  });

  it('are those that end at a mark where nothing begins, when they are asked for there', () => {
    expect(groupAtMark(clip, 10)).toBeNull();
    // Position goes on from here, opacity only ends.
    expect(groupAtMark(clip, 40)).toBeNull();
    expect(groupAtMark(clip, 60)).toBe('Position');
    const late = title({ x: [key(10, 0), key(60, 1)], opacity: [key(10, 0), key(40, 1)] });
    expect(about(late, 40, groupAtMark(late, 40))).toEqual(['opacity 10-40']);
  });

  it('do not begin at a last keyframe, nor lie outside the clip, nor belong to what is gone', () => {
    expect(hasCurve(title({ x: [key(10, 0)] }))).toBe(false);
    expect(hasCurve(title({}))).toBe(false);
    // Trimmed off at the end, and at the start.
    expect(stretchesOf(title({ x: [key(100, 0), key(140, 1)] }))).toEqual([]);
    expect(stretchesOf(title({ x: [key(-40, 0), key(0, 1)] }))).toEqual([]);
    expect(stretchesOf(title({ x: [key(-40, 0), key(20, 1)] }))).toHaveLength(1);
    expect(hasCurve(title({ 'fx:gone:amount': [key(0, 0), key(50, 1)] }))).toBe(false);
  });

  it('go by the names the panel gives them, in its order', () => {
    const effects = [{ id: 'a', type: 'gaussianBlur', enabled: true, params: { radius: 4 } }];
    const some = title(
      {
        opacity: [key(0, 0), key(50, 1)],
        'fx:a:radius': [key(0, 0), key(50, 1)],
        x: [key(0, 0), key(50, 1)],
        y: [key(0, 0), key(50, 1)],
        scaleX: [key(0, 0), key(50, 1)],
      },
      { effects },
    );
    expect(groupsOf([some]).map((g) => g.name)).toEqual([
      'Position',
      'Scale X',
      'Opacity',
      expect.stringMatching(/blur: /i),
    ]);
  });

  it('are called after the mask where it is the mask that moves, and only while there is one', () => {
    const mask = { type: 'ellipse', x: 0.5, y: 0.5, w: 0.5, h: 0.5, rotation: 0, feather: 0, invert: false };
    const moves = { 'mask:x': [key(0, 0), key(50, 1)], 'mask:w': [key(0, 0), key(50, 1)] };
    const names = (more: Partial<Clip>) => groupsOf([title(moves, more)]).map((g) => g.name);
    expect(names({ mask: mask as Clip['mask'] })).toEqual(['Mask X', 'Mask width']);
    expect(names({ mask: null })).toEqual([]);
  });
});

describe('the handles of a curve', () => {
  it('lie where the curve has them, and a curve that waits has none', () => {
    expect(handlesOf([0.1, 1.2, 0.3, 0.4])).toEqual([0.1, 1.2, 0.3, 0.4]);
    expect(handlesOf('hold')).toBeNull();
    expect(nameOfCurve('easeInOut')).toBe('Ease in-out');
    expect(nameOfCurve([0.34, 1.5, 0.64, 1])).toBe('Overshoot');
    expect(nameOfCurve([0.1, 0.2, 0.3, 0.4])).toBe('A curve of your own');
    expect(sameCurve('hold', 'linear')).toBe(false);
  });

  it('are on the line of a linear one, which stays straight with them there', () => {
    const line = handlesOf('linear')!;
    for (const x of [0.1, 0.35, 0.5, 0.8]) expect(applyEasing(line, x)).toBeCloseTo(x, 2);
  });

  it('are known again for every ready-made one, so that it shows as chosen', () => {
    for (const { value, label } of CURVES) {
      const e = handlesOf(value) ?? value;
      expect(nameOfCurve(e)).toBe(label);
    }
  });

  const box = { width: 100, height: 200 };
  const from: Bezier = [0.4, 0, 0.6, 1];

  it('are taken by the nearer one', () => {
    expect(nearerHandle(from, 0, 200, box)).toBe(0);
    expect(nearerHandle(from, 100, 0, box)).toBe(1);
    // Where the second lies on the first it is the one to go on with.
    expect(nearerHandle([0.5, 0.5, 0.5, 0.5], 50, 100, box)).toBe(1);
  });

  it('follow the pointer, no further than they go', () => {
    expect(dragHandle(from, 0, 10, -30, box, true)).toEqual([0.5, 0.3, 0.6, 1]);
    expect(dragHandle(from, 0, -900, 900, box, true)).toEqual([0, -0.5, 0.6, 1]);
    expect(dragHandle(from, 1, 900, -900, box, true)).toEqual([0.4, 0, 1, 1.5]);
  });

  it('are drawn to where the movement starts or ends softly, unless Shift is held', () => {
    expect(dragHandle(from, 1, 0, 4, box, false)).toEqual([0.4, 0, 0.6, 1]);
    expect(dragHandle(from, 1, 0, 4, box, true)).toEqual([0.4, 0, 0.6, 0.96]);
    expect(dragHandle(from, 1, 0, 8, box, false)).toEqual([0.4, 0, 0.6, 0.92]);
  });

  it('go by a hundredth with the arrow keys and by a tenth with Shift', () => {
    expect(keyHandle(from, 0, 'ArrowRight', false)).toEqual([0.41, 0, 0.6, 1]);
    expect(keyHandle(from, 1, 'ArrowUp', true)).toEqual([0.4, 0, 0.6, 1.1]);
    expect(keyHandle(from, 1, 'ArrowDown', false)).toEqual([0.4, 0, 0.6, 0.99]);
    expect(keyHandle([0, 0, 1, 1], 0, 'ArrowLeft', true)).toEqual([0, 0, 1, 1]);
    expect(keyHandle(from, 0, 'Enter', false)).toBeUndefined();
    // Nothing of what binary numbers make of 0.1 + 0.2 is written into the project.
    expect(withHandle(from, 0, 0.1 + 0.2, -0.0001)).toEqual([0.3, 0, 0.6, 1]);
  });
});

describe('the drawing of a curve', () => {
  it('begins at the one value and ends at the other', () => {
    const box = { width: 10, height: 20 };
    expect(curveLine('easeInOut', box)).toBe('M0 15.00C4.20 15.00 5.80 5.00 10 5.00');
    expect(curveLine('hold', box)).toBe('M0 15.00H10V5.00');
  });

  it('has the playhead on it while that is between the two', () => {
    const s = { id: 'a', path: 'x', t: 10, to: 30, e: 'linear' as Easing };
    expect(dotOf(s, 20)).toEqual({ x: 0.5, y: 0.5 });
    expect(dotOf(s, 30)).toEqual({ x: 1, y: 1 });
    expect(dotOf({ ...s, e: 'hold' }, 29)).toEqual({ x: 0.95, y: 0 });
    expect(dotOf(s, 9)).toBeNull();
    expect(dotOf(s, 31)).toBeNull();
  });
});
