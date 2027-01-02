import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MASK,
  doubtPath,
  doubtsOf,
  fxPath,
  maskPath,
  type Clip,
  type FollowGoal,
  type Keyframe,
} from '@tandem/core';
import { hasCurve, stretchesOf } from '../src/features/inspector/curve';
import { describeClip } from '../src/features/timeline/describe';
import { keyframeTimes, moveKeyframes, removeKeyframes } from '../src/features/timeline/keyframes';
import { barFaults } from '../src/features/timeline/laneBars';
import { attributePatch, copiedAttributes } from '../src/state/attributes';
import { placeBeside, stilled } from '../src/state/followCommands';
import {
  boxAt,
  boxBetween,
  boxTimes,
  calledAs,
  doubtsTip,
  goalAt,
  inWords,
  isOffered,
  LEAST,
  moves,
  NO_VIDEO_HERE,
  placesToCheck,
  videoFor,
} from '../src/state/followFrame';
import { FOLLOW_INSIDE } from '../src/state/following';
import { hideIn } from '../src/state/hiding';
import { NOT_ON_THIS } from '../src/state/zoomFrame';
import { clip, stage, track } from './watch-stage';

const held = (...marks: [t: number, v: number][]): Keyframe[] => marks.map(([t, v]) => ({ t, v, e: 'hold' }));
const way = (...at: [t: number, v: number][]): Keyframe[] => at.map(([t, v]) => ({ t, v, e: 'linear' }));
const ofClip = doubtPath({ kind: 'clip' });
const ofMask = doubtPath({ kind: 'mask' });
/** Goes across the picture, guessed for ten frames and lost for the last twenty. */
const followed = {
  x: way([0, -0.2], [50, 0.1], [80, 0.2]),
  y: way([0, 0], [50, 0.1], [80, 0]),
  [ofClip]: held([-1, 0], [30, 1], [40, 0], [80, 2]),
};

const film = () =>
  stage(
    [track('v1', 0), track('v2', 1), track('v3', 2)],
    [
      clip('talk', 'v1', 0, 100),
      clip('inside', 'v1', 100, 200, { assetId: null, seqId: 'seq' }),
      clip('small', 'v2', 0, 60, { scaleX: 0.3, scaleY: 0.3, x: 0.3, y: 0.3 }),
      clip('name', 'v3', 0, 100, { type: 'text' }),
      clip('photo', 'v2', 300, 400, { type: 'image' }),
    ],
  );
const title = { kind: 'clip', id: 'name' } as const;

describe('in which video something is followed', () => {
  it('is for a title the one on top whose picture the box lies in', () => {
    const { p } = film();
    expect(videoFor(p, title, 10)).toEqual({ id: 'small', why: null });
    expect(videoFor(p, title, 10, { x: 0.8, y: 0.8, w: 0.1, h: 0.1 }).id).toBe('small');
    expect(videoFor(p, title, 10, { x: 0.2, y: 0.3, w: 0.1, h: 0.1 }).id).toBe('talk');
    // The small one has ended.
    expect(videoFor(p, title, 70, { x: 0.8, y: 0.8, w: 0.1, h: 0.1 }).id).toBe('talk');
  });

  it('is for a mask and a hidden area the clip they are on', () => {
    const { p } = film();
    expect(videoFor(p, { kind: 'mask', id: 'talk' }, 10).id).toBe('talk');
    expect(videoFor(p, { kind: 'area', id: 'inside', effectId: 'any' }, 110).why).toBe(FOLLOW_INSIDE);
    expect(videoFor(p, { kind: 'area', id: 'photo', effectId: 'any' }, 310).why).toMatch(/stands still/);
  });

  it('or it is said why there is none', () => {
    const s = film();
    expect(videoFor(s.p, title, 100).why).toBe(NOT_ON_THIS);
    s.store.commit([{ op: 'updateClip', id: 'name', patch: { start: 100, duration: 250 } }]);
    expect(videoFor(s.p, title, 120).why).toBe(FOLLOW_INSIDE);
    expect(videoFor(s.p, title, 220).why).toBe(NO_VIDEO_HERE);
    // A track that is not shown has nothing to go along with.
    s.store.commit([
      { op: 'updateClip', id: 'name', patch: { start: 0, duration: 100 } },
      { op: 'updateTrack', id: 'v1', patch: { hidden: true } },
      { op: 'updateTrack', id: 'v2', patch: { hidden: true } },
    ]);
    expect(videoFor(s.p, title, 10).why).toBe(NO_VIDEO_HERE);
  });

  it('is offered for titles, and for a picture or a video that lies over another one', () => {
    const { p } = film();
    expect(['name', 'small', 'talk', 'photo'].map((id) => isOffered(p, p.clips[id]))).toEqual([
      ...[true, true, false, false],
    ]);
    expect(videoFor(p, { kind: 'clip', id: 'small' }, 10).id).toBe('talk');
    // It is never offered to go along with what lies over it.
    expect(videoFor(p, { kind: 'clip', id: 'talk' }, 10).id).toBe(null);
    expect(['name', 'small', 'photo'].map((id) => calledAs(p.clips[id]))).toEqual([
      'title',
      'video',
      'picture',
    ]);
  });
});

describe('the box', () => {
  it('stays in the film and never gets too small', () => {
    const box = { x: 0.5, y: 0.5, w: 0.2, h: 0.4 };
    expect(boxAt(box, -1, 2)).toEqual({ x: 0.1, y: 0.8, w: 0.2, h: 0.4 });
    expect(boxTimes(box, 10)).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 1 });
    expect(boxTimes(box, 0.0001).w).toBeCloseTo(LEAST);
    const drawn = boxBetween([0.6, 1.4], [0.2, 0.5]);
    expect([drawn.x, drawn.y, drawn.w, drawn.h].map((v) => Number(v.toFixed(6)))).toEqual([
      0.4, 0.75, 0.4, 0.5,
    ]);
    const least = boxBetween([1, 1], [1, 1]);
    expect(least.x + least.w / 2).toBeCloseTo(1);
    expect(least.w).toBeCloseTo(LEAST);
    expect(inWords(box)).toBe('Middle 50 % from the left and 50 % from the top, 20 % wide and 40 % high');
  });
});

describe('the places that are to be looked at', () => {
  const s = film();
  s.store.commit([
    { op: 'updateClip', id: 'name', patch: { start: 20, duration: 90, keyframes: followed } },
    {
      op: 'updateClip',
      id: 'talk',
      patch: {
        mask: DEFAULT_MASK,
        keyframes: {
          ...{ [maskPath('x')]: way([0, 0.2], [50, 0.6]), [maskPath('y')]: way([0, 0.2], [50, 0.6]) },
          [ofMask]: held([-1, 0], [10, 1], [12, 0]),
        },
      },
    },
  ]);
  const places = placesToCheck(s.p);

  it('are in the order of the film, each with what it is about', () => {
    expect(places.map(({ id, from, to, doubt }) => [id, from, to, doubt.kind])).toEqual([
      ['talk', 10, 12, 'guessed'],
      ['name', 50, 60, 'guessed'],
      ['name', 100, 110, 'lost'],
    ]);
    expect(places.map(({ id, doubt }) => goalAt(s.p.clips[id], doubt.path).kind)).toEqual([
      'mask',
      'clip',
      'clip',
    ]);
  });

  it('follow one another round and round', () => {
    expect([0, 10, 55, 100, 400].map((at) => placeBeside(places, at, 1)?.from)).toEqual([
      10, 50, 100, 10, 10,
    ]);
    expect([0, 10, 55, 100, 400].map((at) => placeBeside(places, at, -1)?.from)).toEqual([
      100, 100, 50, 50, 100,
    ]);
    expect(placeBeside([], 0, 1)).toBeUndefined();
  });

  it('are said of the clip, and marked on one that is too narrow to say so', () => {
    const { name, small } = s.p.clips;
    expect(describeClip(name, 'V3', s.p.settings)).toContain('its way is to be checked in 2 places');
    expect(describeClip(small, 'V2', s.p.settings)).not.toContain('checked');
    expect(doubtsTip(1)).toMatch(/^1 place to check/);
    const media = { fault: () => null, soundLost: () => [], pictureLost: () => [] };
    const bars = barFaults(s.p, new Set(), media, new Set(), 0.02);
    expect([bars.get('name'), bars.get('small')]).toEqual(['warn', undefined]);
  });

  it('have no diamonds and no curve of their own, and a diamond leaves them alone', () => {
    const { name } = s.p.clips;
    expect(keyframeTimes(name)).toEqual([0, 50, 80]);
    expect(stretchesOf({ ...name, keyframes: { [ofClip]: followed[ofClip] } })).toEqual([]);
    expect(hasCurve(name)).toBe(true);
    // One of them is at frame 80 as well.
    expect(moveKeyframes(name, 80, 85).keyframes![ofClip]).toEqual(followed[ofClip]);
    expect(moveKeyframes(name, 80, 85).keyframes!.x.at(-1)!.t).toBe(85);
    expect(removeKeyframes(name, 80).keyframes![ofClip]).toEqual(followed[ofClip]);
    expect(moveKeyframes(name, 30, 35)).toEqual({});
    expect(removeKeyframes(name, 30)).toEqual({});
  });
});

describe('standing still again', () => {
  const at = (c: Clip, goal: FollowGoal, t: number): Clip => ({ ...c, ...stilled(c, goal, t) });

  it('is where it is at the playhead, without anything left to check', () => {
    const s = film();
    s.store.commit([{ op: 'updateClip', id: 'name', patch: { keyframes: followed, scaleX: 2 } }]);
    const c = s.p.clips.name;
    expect(moves(c, title)).toBe(true);
    const still = at(c, title, 25);
    expect([still.x, still.y]).toEqual([expect.closeTo(-0.05), expect.closeTo(0.05)]);
    expect(still.keyframes).toEqual({});
    expect(still.scaleX).toBe(2);
    expect(moves(still, title)).toBe(false);
    expect(doubtsOf(still)).toEqual([]);
  });

  it('takes the size along where that was followed too, and leaves it where it was not', () => {
    const size = followed.x.map((k, i) => ({ ...k, v: 1 + i }));
    const c = (scaleX: Keyframe[]): Clip => ({
      ...film().p.clips.name,
      keyframes: { ...followed, scaleX, scaleY: scaleX },
    });
    const along = at(c(size), title, 50);
    expect([along.scaleX, along.keyframes.scaleX]).toEqual([2, undefined]);
    const own = way([0, 1], [20, 3]);
    expect(at(c(own), title, 50).keyframes).toEqual({ scaleX: own, scaleY: own });
  });

  it('is so of a mask and of a hidden area as well', () => {
    const s = film();
    const { effectId } = hideIn(s, 'talk', 0);
    const fx = (key: string): string => fxPath(effectId!, key);
    s.store.commit([
      {
        op: 'updateClip',
        id: 'talk',
        patch: {
          mask: DEFAULT_MASK,
          keyframes: {
            ...{ [maskPath('x')]: way([0, 0.2], [50, 0.6]), [maskPath('y')]: way([0, 0.2], [50, 0.6]) },
            ...{ [fx('x')]: way([0, 0.2], [50, 0.6]), [fx('y')]: way([0, 0.2], [50, 0.6]) },
            [doubtPath({ kind: 'area', effectId: effectId! })]: held([-1, 2], [0, 0]),
          },
        },
      },
    ]);
    const c = s.p.clips.talk;
    const masked = at(c, { kind: 'mask', id: 'talk' }, 25);
    expect(masked.mask!.x).toBeCloseTo(0.4);
    expect(Object.keys(masked.keyframes).every((path) => path.startsWith('fx:'))).toBe(true);
    const area = at(c, { kind: 'area', id: 'talk', effectId: effectId! }, 50);
    expect(area.effects.find((e) => e.id === effectId)!.params.x).toBeCloseTo(0.6);
    expect(Object.keys(area.keyframes)).toEqual([maskPath('x'), maskPath('y')]);
  });
});

describe('pasted attributes', () => {
  it('bring no doubts along, and take those away that were about the way they replace', () => {
    const s = film();
    s.store.commit([{ op: 'updateClip', id: 'name', patch: { keyframes: followed } }]);
    const { name, small } = s.p.clips;
    const copied = copiedAttributes([name], 30)!;
    expect(Object.keys(copied.look!.keyframes).sort()).toEqual(['x', 'y']);
    expect(attributePatch(s.p, small, copied, ['transform', 'keyframes'])!.patch.keyframes).toEqual({
      x: followed.x,
      y: followed.y,
    });
    const still = attributePatch(s.p, name, copiedAttributes([small], 30)!, ['transform'])!;
    expect(still.patch.keyframes).toEqual({});
    expect(still.stilled).toBe(true);
    // What is pasted over a way that had its doubts is no clip whose keyframes have gone.
    const other: Clip = { ...small, keyframes: { x: way([0, 0], [9, 1]), y: way([0, 0], [9, 1]) } };
    const onto = attributePatch(s.p, name, copiedAttributes([other], 30)!, ['transform', 'keyframes'])!;
    expect(onto.patch.keyframes).toEqual(other.keyframes);
    expect(onto.stilled).toBe(false);
  });

  it('are the same as what is there already, with doubts about it or without', () => {
    const s = film();
    s.store.commit([{ op: 'updateClip', id: 'name', patch: { keyframes: followed } }]);
    const { name } = s.p.clips;
    const again = attributePatch(s.p, name, copiedAttributes([name], 30)!, ['transform', 'keyframes']);
    expect(again?.parts ?? []).toEqual([]);

    const { effectId } = hideIn(s, 'talk', 10);
    const path = (key: string) => fxPath(effectId!, key);
    const keyframes = {
      [path('x')]: followed.x,
      [path('y')]: followed.y,
      [path('guessed')]: followed[ofClip],
    };
    s.store.commit([{ op: 'updateClip', id: 'talk', patch: { keyframes } }]);
    const { talk } = s.p.clips;
    const area = attributePatch(s.p, talk, copiedAttributes([talk], 30)!, ['effects', 'keyframes']);
    expect((area?.patch.effects ?? talk.effects).map((e) => e.id)).toEqual([effectId]);
  });
});
