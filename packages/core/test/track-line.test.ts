import { describe, expect, it } from 'vitest';
import {
  HOLD_GLIDE,
  makeTrack,
  movedTrackKeys,
  trackKeyAt,
  trackLine,
  trackVolumeAt,
  tracksWithKeys,
  withTrackKey,
  withoutTrackKey,
} from '../src';
import type { Easing, Track, TrackKey } from '../src';
import { stage } from './compound-helpers';

const key = (t: number, v: number, e: Easing = 'linear'): TrackKey => ({ t, v, e });
const withKeys = (...volumeKeys: TrackKey[]): Track => ({ ...makeTrack('audio', 0), volume: -4, volumeKeys });

describe('the volume of a track over time', () => {
  it('is its fader without points, and goes through them where it has any', () => {
    expect(trackVolumeAt({ ...makeTrack('audio', 0), volume: -4 }, 7)).toBe(-4);
    expect(trackVolumeAt({ ...withKeys(), volumeKeys: [] }, 7)).toBe(-4);
    const t = withKeys(key(2, -10), key(4, 0, 'easeInOut'), key(6, -20));
    // Before the first and after the last it stays where they are.
    for (const [sec, v] of [
      [0, -10],
      [2, -10],
      [3, -5],
      [4, 0],
      [5, -10],
      [6, -20],
      [60, -20],
    ])
      expect(trackVolumeAt(t, sec), `${sec}`).toBeCloseTo(v, 9);
    // The way there is the one that is chosen: slow at first, then fast.
    expect(trackVolumeAt(t, 4.5)).toBeGreaterThan(-5);
    expect(trackVolumeAt(withKeys(key(2, -10)), 0)).toBe(-10);
  });

  it('lies on the timeline that is played where the compound clip has it', () => {
    const keys = [key(2, -10), key(4, 0)];
    const line = trackLine(keys, 45, 30);
    expect(line.marks).toEqual([3.5, 5.5]);
    expect(line.at(4.5)).toBeCloseTo(-5, 9);
    expect(trackLine(keys, 45, 30)).toBe(line);
    expect(trackLine(keys, 0, 30)).not.toBe(line);
    expect(trackLine([...keys], 45, 30)).not.toBe(line);
    for (let by = 0; by < 100; by++) trackLine(keys, by, 30);
    expect(trackLine(keys, 45, 30).marks).toEqual(line.marks);
  });

  it('goes to the next point at the last moment where the way there is "hold", and does not jump', () => {
    const line = trackLine([key(1, 0, 'hold'), key(2, -20), key(3, 0)], 0, 30);
    expect(line.marks).toEqual([1, 2 - HOLD_GLIDE, 2, 3]);
    expect(line.at(1.5)).toBe(0);
    expect(line.at(2 - HOLD_GLIDE)).toBe(0);
    expect(line.at(2 - HOLD_GLIDE / 2)).toBeCloseTo(-10, 6);
    expect(line.at(2)).toBe(-20);
    // Two points closer together than that.
    const close = trackLine([key(1, 0, 'hold'), key(1.002, -20)], 0, 30);
    expect(close.marks).toEqual([1, 1, 1.002]);
    expect(close.at(1)).toBe(0);
    expect(close.at(1.001)).toBeCloseTo(-10, 6);
  });
});

describe('the points of a track', () => {
  it('move together, and begin with the level they had where they are cut off', () => {
    const keys = [key(1, -10), key(3, 0, 'easeIn'), key(5, -20)];
    expect(movedTrackKeys(keys, 0)).toBe(keys);
    expect(movedTrackKeys(keys, 2)).toEqual([key(3, -10), key(5, 0, 'easeIn'), key(7, -20)]);
    expect(movedTrackKeys(keys, -2)).toEqual([key(0, -5), key(1, 0, 'easeIn'), key(3, -20)]);
    expect(movedTrackKeys(keys, -3)).toEqual([key(0, 0, 'easeIn'), key(2, -20)]);
    expect(movedTrackKeys(keys, -9)).toEqual([key(0, -20)]);
  });

  it('are set and taken away one at a time, and the fader is where the last one was', () => {
    const t = withKeys(key(1, -10), key(3, 0));
    expect(trackKeyAt(t, 2.9, 0.2)).toEqual(key(3, 0));
    expect(trackKeyAt(t, 2, 0.2)).toBeNull();
    expect(trackKeyAt(t, 2.1, 5)).toEqual(key(3, 0));
    expect(withTrackKey(t, key(2, -3))).toEqual([key(1, -10), key(2, -3), key(3, 0)]);
    // One that is there already keeps its place and its way on.
    expect(withTrackKey(withKeys(key(1, -10, 'hold')), key(1.01, -3), 1 / 60)).toEqual([key(1, -3, 'hold')]);
    expect(withTrackKey({ ...makeTrack('audio', 0), volume: -4 }, key(2, -4))).toEqual([key(2, -4)]);
    expect(withoutTrackKey(t, key(1, -10))).toEqual({ volumeKeys: [key(3, 0)] });
    expect(withoutTrackKey(withKeys(key(3, -7)), key(3, -7))).toEqual({ volumeKeys: null, volume: -7 });
  });

  it('are on the tracks that can be edited', () => {
    const volumeKeys = [key(1, 0)];
    const p = stage({
      a1: { volumeKeys },
      a2: { volumeKeys, locked: true },
      a3: { kind: 'audio', order: 2 },
    });
    expect(tracksWithKeys(p)).toEqual(['a1']);
  });
});
