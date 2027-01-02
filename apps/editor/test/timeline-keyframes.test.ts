import { describe, expect, it } from 'vitest';
import { makeClip, makeEffect, type Clip } from '@tandem/core';
import { hasCurve, stretchesOf } from '../src/features/inspector/curve';
import {
  keyframeRange,
  keyframeTimes,
  moveKeyframes,
  removeKeyframes,
} from '../src/features/timeline/keyframes';

const key = (t: number, v: number) => ({ t, v, e: 'easeInOut' as const });

/** A ducked music clip: the volume dips between frames 30 and 105, and the pan moves once. */
const ducked = (): Clip =>
  makeClip('audio', 'a1', {
    start: 100,
    duration: 200,
    volume: 0,
    keyframes: {
      volume: [key(30, 0), key(45, -12), key(90, -12), key(105, 0)],
      pan: [key(45, -0.5), key(150, 0.5)],
    },
  });

describe('keyframes on the timeline', () => {
  it('lists every time a path has a key at, once', () => {
    expect(keyframeTimes(ducked())).toEqual([30, 45, 90, 105, 150]);
  });

  it('has no mark for an effect that is gone, and one for the effect that is there', () => {
    const fx = { id: 'E', type: 'gaussianBlur', enabled: true, params: { radius: 5 } };
    const keyframes = { 'fx:E:radius': [key(20, 1)], 'fx:gone:radius': [key(60, 1)] };
    const clip = makeClip('video', 'v1', { duration: 100, effects: [fx], keyframes });
    expect(keyframeTimes(clip)).toEqual([20]);
  });

  it('leaves what is hidden on what it hides, whatever is done to the marks and the curves', () => {
    const hid = { ...makeEffect('hideArea'), id: 'H' };
    const way = [key(0, 0.2), key(20, 0.5), key(40, 0.9)];
    const scaleX = [key(0, 1), key(20, 2)];
    const clip = makeClip('video', 'v1', {
      duration: 100,
      effects: [hid],
      keyframes: { scaleX, 'fx:H:x': way },
    });
    // Its own keyframes have no marks: nobody could tell them from those of the zoom.
    expect(keyframeTimes(clip)).toEqual([0, 20]);
    expect(moveKeyframes(clip, 20, 30).keyframes).toEqual({
      scaleX: [key(0, 1), key(30, 2)],
      'fx:H:x': way,
    });
    expect(removeKeyframes(clip, 20).keyframes).toEqual({ scaleX: [key(0, 1)], 'fx:H:x': way });
    // A curve that is given to all there is, or to what begins together, is none of its business either.
    expect(stretchesOf(clip).map((s) => s.path)).toEqual(['scaleX']);
    expect(hasCurve({ ...clip, keyframes: { 'fx:H:x': way } })).toBe(false);
  });

  it('moves the keys of all paths at one time together', () => {
    const clip = ducked();
    const patch = moveKeyframes(clip, 45, 60);
    expect(patch.keyframes?.volume.map((k) => k.t)).toEqual([30, 60, 90, 105]);
    expect(patch.keyframes?.pan.map((k) => k.t)).toEqual([60, 150]);
    // Values and easing travel with the key.
    expect(patch.keyframes?.volume[1]).toEqual(key(60, -12));
  });

  it('stops a mark a frame short of the marks beside it, whichever paths they are on, and inside the clip', () => {
    const clip = ducked();
    expect(keyframeRange(clip, 45)).toEqual({ min: 31, max: 89 });
    // The pan has no key between 45 and 150, but the volume has: the marks do not change places.
    expect(keyframeRange(clip, 150)).toEqual({ min: 106, max: 199 });
    expect(keyframeRange(clip, 30)).toEqual({ min: 0, max: 44 });
    // Back where it was, or a time the clip has no key at: no edit.
    expect(moveKeyframes(clip, 45, 45)).toEqual({});
    expect(moveKeyframes(clip, 7, 12)).toEqual({});
  });

  it('removes the keys at a time, and a path left without any keeps its last value', () => {
    const clip = ducked();
    const patch = removeKeyframes(clip, 45);
    expect(patch.keyframes?.volume.map((k) => k.t)).toEqual([30, 90, 105]);
    expect(patch.keyframes?.pan.map((k) => k.t)).toEqual([150]);
    const last = removeKeyframes({ ...clip, ...patch }, 150);
    expect(last.keyframes?.pan).toBeUndefined();
    expect(last.pan).toBe(0.5);
    expect(removeKeyframes(clip, 7)).toEqual({});
  });
});
