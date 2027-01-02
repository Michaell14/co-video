/** Moving masks, hidden areas and words that have a time, where clips are copied, slipped and rippled. */
import { describe, expect, it } from 'vitest';
import {
  animated,
  applyEdits,
  DEFAULT_MASK,
  DEFAULT_TEXT,
  hideArea,
  maskPath,
  slipClips,
  spelled,
  wordTimes,
  type Clip,
  type Edit,
  type Keyframe,
  type Project,
  type TextProps,
} from '@tandem/core';
import { keyframeTimes } from '../src/features/timeline/keyframes';
import { slipFrom } from '../src/features/timeline/holding';
import { attributePatch, copiedAttributes } from '../src/state/attributes';
import { trimEdge, type RippleSpan } from '../src/state/edits';
import { withMarkers } from '../src/state/follow';
import { reverseEdits, speedEdits, speedGesture, speedRippleEdits, speedStepped } from '../src/state/timing';
import { clip, stage, track } from './watch-stage';

const line = (a: number, b: number): Keyframe[] => [
  { t: 0, v: a, e: 'linear' },
  { t: 60, v: b, e: 'linear' },
];
const moving = { mask: { ...DEFAULT_MASK }, keyframes: { [maskPath('x')]: line(0.2, 0.8) } };

describe('a mask that moves', () => {
  const { p } = stage(
    [track('v1', 0)],
    [clip('one', 'v1', 0, 100, moving), clip('two', 'v1', 100, 200), clip('three', 'v1', 200, 300, moving)],
  );

  it('is copied with its keyframes, or stands where it was at the first of them', () => {
    const a = copiedAttributes([p.clips.one], 30)!;
    const all = attributePatch(p, p.clips.two, a, ['mask', 'keyframes'])!;
    expect(all.patch.keyframes).toEqual(moving.keyframes);
    const still = attributePatch(p, p.clips.two, a, ['mask'])!;
    expect(still.patch.mask).toMatchObject({ x: 0.2 });
    expect(still.patch.keyframes ?? {}).toEqual({});
    // Another mask is not led along the way of the one that was there.
    const plain = attributePatch(p, p.clips.three, copiedAttributes([p.clips.two], 30)!, ['mask'])!;
    expect(plain).toMatchObject({ patch: { mask: null, keyframes: {} }, parts: ['mask'], stilled: true });
  });

  it('is another one when it stands still where it moved, though it looks the same', () => {
    const still = { ...p.clips.two, mask: { ...DEFAULT_MASK } };
    const r = attributePatch(p, p.clips.three, copiedAttributes([still], 30)!, ['mask'])!;
    expect(r).toMatchObject({ parts: ['mask'], stilled: true, patch: { keyframes: {} } });
  });

  it('has its marks on the timeline for as long as there is a mask', () => {
    expect(keyframeTimes(p.clips.one)).toEqual([0, 60]);
    expect(keyframeTimes({ ...p.clips.one, mask: null })).toEqual([]);
  });

  it('goes back with a slip that is dragged on, and so does a hidden area', () => {
    const hid = hideArea(p, 'one', 0, {});
    let q = applyEdits(p, hid.edits);
    const path = `fx:${hid.effectId}:x`;
    const keyframes = { ...q.clips.one.keyframes, [path]: line(0.1, 0.9), opacity: line(1, 0) };
    q = applyEdits(q, [{ op: 'updateClip', id: 'one', patch: { sourceIn: 5, keyframes } }]);
    const was = q.clips.one;
    const slipped = applyEdits(q, slipClips(q, ['one'], 12));
    expect(slipped.clips.one.keyframes[path]).not.toEqual(was.keyframes[path]);
    // Somebody else fades it out meanwhile: that stays.
    const other = applyEdits(slipped, [
      {
        op: 'updateClip',
        id: 'one',
        patch: { keyframes: { ...slipped.clips.one.keyframes, opacity: line(1, 0.5) } },
      },
    ]);
    const back = slipFrom(other, [was]).clips.one;
    expect(back.sourceIn).toBe(5);
    expect(back.keyframes).toEqual({ ...was.keyframes, opacity: line(1, 0.5) });
  });
});

describe('a clip that is turned round', () => {
  it('plays its moving mask and what is hidden in it backwards with the picture, and nothing else', () => {
    const { p } = stage([track('v1', 0)], [clip('one', 'v1', 0, 61, moving)]);
    const hid = hideArea(p, 'one', 0, {});
    const path = `fx:${hid.effectId}:x`;
    const q = applyEdits(p, [
      ...hid.edits,
      {
        op: 'updateClip',
        id: 'one',
        patch: { keyframes: { ...moving.keyframes, [path]: line(0.1, 0.9), opacity: line(1, 0) } },
      },
    ]);
    const turned = applyEdits(q, reverseEdits(q, ['one'], true));
    const at = (r: Project, key: string, t: number): number => animated(r.clips.one, key, t, 0);
    for (const t of [0, 7, 30, 60]) {
      expect(at(turned, path, t)).toBeCloseTo(at(q, path, 60 - t), 6);
      expect(at(turned, maskPath('x'), t)).toBeCloseTo(at(q, maskPath('x'), 60 - t), 6);
      expect(at(turned, 'opacity', t)).toBe(at(q, 'opacity', t));
    }
    const back = applyEdits(turned, reverseEdits(turned, ['one'], false));
    for (const t of [0, 7, 30, 60]) expect(at(back, path, t)).toBeCloseTo(at(q, path, t), 6);
  });
});

describe('words that are spoken, under an edit that ripples', () => {
  const said = (content: string, words: TextProps['words']): Partial<Clip> => ({
    type: 'text',
    text: { ...DEFAULT_TEXT, content, words, spoken: { style: 'light', color: '#ffd60a' } },
  });
  const TIMED = said('one two three four', [
    [0, 'one'],
    [30, 'two'],
    [60, 'three'],
    [90, 'four'],
  ]);
  const film = (words: Partial<Clip>, start = 20) =>
    stage(
      [track('v1', 0), track('words', 1, { name: 'Captions' })],
      [
        clip('one', 'v1', 0, 60, { sourceIn: 10 }),
        clip('two', 'v1', 60, 200, { sourceIn: 20 }),
        clip('line', 'words', start, start + 120, words),
      ],
    ).p;
  const done = (p: Project, r: { edits: Edit[]; spans: RippleSpan[] }): Project =>
    applyEdits(p, withMarkers(p, r));
  /** The frame of the film each word begins at. */
  const at = (p: Project): number[] => {
    const c = p.clips.line;
    expect(spelled(c.text!.content)).toHaveLength(4);
    return wordTimes(c.text!, c.duration).map((t) => c.start + t);
  };

  it('are said over the same pictures as before', () => {
    const p = film(TIMED);
    expect(at(p)).toEqual([20, 50, 80, 110]);
    // The first shot loses its last 20 frames: the second word was said in there.
    const after = done(p, trimEdge(p, ['one'], 'end', -20, true));
    expect(at(after)).toEqual([20, 40, 60, 90]);
  });

  it('are written down where nobody knew their times, for else all of them would be said in what is left', () => {
    const p = film(said('one two three four', null));
    const before = at(p);
    const after = done(p, trimEdge(p, ['one'], 'end', -20, true));
    const now = at(after);
    expect(now[0]).toBe(20);
    expect(now[3]).toBe(before[3] - 20);
  });

  it('take as long as the shot does at another speed', () => {
    const p = film(TIMED, 70);
    const after = done(p, speedRippleEdits(p, ['two'], 0.5));
    expect(at(after)).toEqual([80, 140, 200, 260]);
  });

  it('are as they were when the speed is dragged there and back', () => {
    const p = film(TIMED, 70);
    let now = p;
    let g = speedGesture(null, p, ['two'], { ripple: true });
    const step = (speed: number): void => {
      now = applyEdits(now, speedEdits(g, now, { speed }));
      g = speedStepped(g, now, { speed });
    };
    for (const speed of [1.3, 7.7, 0.31, 0.5]) step(speed);
    expect(at(now)).toEqual([80, 140, 200, 260]);
    step(1);
    expect(now.clips.line).toEqual(p.clips.line);
  });
});
