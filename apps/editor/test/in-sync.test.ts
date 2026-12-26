import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  ASSET_DEFAULTS,
  clipEnd,
  emptyProject,
  makeClip,
  makeTrack,
  sourceTimeAt,
  splitClips,
  type Clip,
  type Edit,
  type Project,
} from '@tandem/core';
import { driftOf, driftSpoken, driftText, syncEdits } from '../src/state/inSync';

const v1 = { ...makeTrack('video', 0), id: 'v1' };
const a1 = { ...makeTrack('audio', 0), id: 'a1' };

/** A ten-second take at 30 fps, its picture and its sound over 100–200, two seconds into the file. */
function take(picture: Partial<Clip> = {}, sound: Partial<Clip> = {}): Project {
  const both = { assetId: 'take', linkId: 'pair', start: 100, duration: 100, sourceIn: 2 };
  return applyEdits(emptyProject({ fpsNum: 30, fpsDen: 1 }), [
    { op: 'addTrack', track: v1 },
    { op: 'addTrack', track: a1 },
    {
      op: 'addAsset',
      asset: { ...ASSET_DEFAULTS, id: 'take', name: 'take.mp4', kind: 'video', duration: 10, hasAudio: true },
    },
    { op: 'addClip', clip: makeClip('video', 'v1', { ...both, id: 'picture', ...picture }) },
    { op: 'addClip', clip: makeClip('audio', 'a1', { ...both, id: 'sound', ...sound }) },
  ]);
}
const drift = (p: Project, id: string) => driftOf(p, p.clips[id])?.frames ?? 0;
/** The second of the take that a clip shows on a frame of the timeline. */
const shows = (p: Project, id: string, frame: number) =>
  sourceTimeAt(p.clips[id], frame - p.clips[id].start, p);

describe('picture and sound of one take', () => {
  it('are in sync as they come, and stay so when either is trimmed or both are cut', () => {
    expect(drift(take(), 'picture')).toBe(0);
    // A split edit: the sound begins half a second before the picture.
    expect(drift(take({}, { start: 85, duration: 115, sourceIn: 1.5 }), 'sound')).toBe(0);
    const p = take();
    const cut = applyEdits(p, splitClips(p, ['picture', 'sound'], 150).edits);
    for (const c of Object.values(cut.clips)) expect(driftOf(cut, c)).toBeNull();
  });

  it('say by how much one lies later than the other, and the other earlier', () => {
    const moved = take({}, { start: 105 });
    expect(drift(moved, 'sound')).toBe(5);
    expect(drift(moved, 'picture')).toBe(-5);
    // Slipped, a clip stays where it is and shows what comes later in the file: that is earlier than it was.
    const slipped = take({}, { sourceIn: 2 + 7 / 30 });
    expect(drift(slipped, 'sound')).toBe(-7);
    // Half a frame is none.
    expect(drift(take({}, { sourceIn: 2 + 0.4 / 30 }), 'sound')).toBe(0);
  });

  it('count at the speed they play at, forwards and backwards', () => {
    const fast = { speed: 2, duration: 50 };
    expect(drift(take(fast, { ...fast, start: 104 }), 'sound')).toBe(4);
    const back = { reverse: true };
    expect(drift(take(back, { ...back, start: 104 }), 'sound')).toBe(4);
    expect(drift(take(back, { ...back, start: 100, duration: 80, sourceIn: 2 + 20 / 30 }), 'sound')).toBe(0);
  });

  it('are measured only where the question makes sense', () => {
    const later = { start: 105 };
    expect(drift(take({}, { ...later, linkId: null }), 'sound')).toBe(0);
    expect(drift(take({}, { ...later, assetId: 'music' }), 'sound')).toBe(0);
    expect(drift(take({}, { ...later, speed: 1.5 }), 'sound')).toBe(0);
    expect(drift(take({}, { ...later, reverse: true }), 'sound')).toBe(0);
    expect(drift(take({ freeze: true }, later), 'sound')).toBe(0);
    const ramp = {
      points: [
        { t: 0, v: 1 },
        { t: 5, v: 2 },
      ],
    } as unknown as Clip['ramp'];
    expect(drift(take({ ramp }, { ...later, ramp }), 'sound')).toBe(0);
  });

  it('of a sound that is cut, the picture counts from the piece that is nearest to it', () => {
    const cut = (first: number, second: number) =>
      applyEdits(take({}, { start: 100 + first, duration: 50 }), [
        {
          op: 'addClip',
          clip: makeClip('audio', 'a1', {
            id: 'rest',
            assetId: 'take',
            linkId: 'pair',
            start: 150 + second,
            duration: 50,
            sourceIn: 2 + 50 / 30,
          }),
        },
      ]);
    for (const p of [cut(0, 9), cut(-9, 0)]) expect(driftOf(p, p.clips.picture)).toBeNull();
    expect(driftOf(cut(-9, 4), cut(-9, 4).clips.picture)).toEqual({ frames: -4, other: 'rest' });
    expect(driftOf(cut(-3, 4), cut(-3, 4).clips.picture)).toEqual({ frames: 3, other: 'sound' });
    expect(drift(cut(-9, 0), 'sound')).toBe(-9);
  });

  it('follow the frame rate: the same half second is twice the frames at 60', () => {
    const p = take({}, { sourceIn: 2.5 });
    expect(drift(p, 'sound')).toBe(-15);
    const at60 = { ...p, settings: { ...p.settings, fpsNum: 60 } };
    expect(driftOf(at60, at60.clips.sound)?.frames).toBe(-30);
  });
});

describe('back into sync', () => {
  const after = (p: Project, ids: string[], how: 'move' | 'slip') => {
    const r = syncEdits(p, ids, how);
    return { ...r, p: applyEdits(p, r.edits) };
  };

  it('moves the clip that is asked, and leaves the other where it is', () => {
    for (const reverse of [false, true]) {
      const p = take({ reverse }, { reverse, start: 105 });
      const sound = after(p, ['sound'], 'move');
      expect(sound.p.clips.sound.start).toBe(100);
      expect(sound.p.clips.picture).toBe(p.clips.picture);
      const picture = after(p, ['picture'], 'move');
      expect(picture.p.clips.picture.start).toBe(105);
      for (const r of [sound, picture]) expect(drift(r.p, 'sound')).toBe(0);
    }
  });

  it('slips what the clip shows, and leaves both where they are', () => {
    for (const reverse of [false, true]) {
      const p = take({ reverse }, { reverse, start: 105 });
      const r = after(p, ['sound'], 'slip');
      expect(r.p.clips.sound.start).toBe(105);
      expect(shows(r.p, 'sound', 150)).toBeCloseTo(shows(r.p, 'picture', 150));
      expect(r.refused).toBeNull();
    }
  });

  it('cuts back what a moved clip goes over, names a clip that is gone, and leaves its picture', () => {
    const next: Edit[] = (['v1', 'a1'] as const).map((track, i) => ({
      op: 'addClip',
      clip: makeClip(i ? 'audio' : 'video', track, {
        id: `next ${track}`,
        assetId: 'take',
        linkId: 'next',
        start: 200,
        duration: 20,
      }),
    }));
    const p = applyEdits(take({}, { sourceIn: 2 + 5 / 30 }), next);
    const r = after(p, ['sound'], 'move');
    expect(r.p.clips.sound.start).toBe(105);
    expect(r.p.clips['next a1']).toMatchObject({ start: 205, duration: 15 });
    expect(r.p.clips['next v1']).toMatchObject({ start: 200, duration: 20 });
    expect(r.lost).toEqual([]);
    // A picture that moves leaves the sound of the next one, or there would be a hole in that.
    const late = after(applyEdits(take({}, { sourceIn: 2 - 5 / 30 }), next), ['picture'], 'move');
    expect(late.p.clips.picture.start).toBe(105);
    expect(late.p.clips['next v1']).toMatchObject({ start: 205, duration: 15 });
    expect(late.p.clips['next a1']).toMatchObject({ start: 200, duration: 20 });
    const far = after(applyEdits(take({}, { sourceIn: 3 }), next), ['sound'], 'move');
    expect(far.lost.map(({ clip, whole }) => [clip.id, whole])).toEqual([['next a1', true]]);
  });

  it('refuses with the other way out where there is no room', () => {
    const early = after(take({ start: 0 }, { start: 0, sourceIn: 2.5 }), ['picture'], 'move');
    expect(early.p.clips.picture.start).toBe(0);
    expect(early.refused).toMatch(/before the start of the timeline/);
    // The sound begins at the start of the file: it cannot show what comes before that.
    const short = after(take({ sourceIn: 0 }, { sourceIn: 0, start: 90 }), ['sound'], 'slip');
    expect(short.edits).toEqual([]);
    expect(short.refused).toMatch(/not enough of the file/);
  });

  it('puts several right in one go, and passes over what is in sync', () => {
    const p = take({}, { start: 105 });
    const other: Edit[] = [
      {
        op: 'addClip',
        clip: { ...p.clips.picture, id: 'picture 2', linkId: 'other', start: 400 },
      },
      { op: 'addClip', clip: { ...p.clips.sound, id: 'sound 2', linkId: 'other', start: 390 } },
    ];
    const r = after(applyEdits(p, other), ['sound', 'sound 2', 'gone'], 'move');
    expect([r.p.clips.sound.start, r.p.clips['sound 2'].start]).toEqual([100, 400]);
    expect(syncEdits(take(), ['sound'], 'move').edits).toEqual([]);
    expect(clipEnd(r.p.clips['sound 2'])).toBe(500);
  });
});

describe('what is said of it', () => {
  const { settings } = take();
  it('is a number of frames, and seconds from the first one on', () => {
    expect(driftText(5, settings)).toBe('+5');
    expect(driftText(-29, settings)).toBe('−29');
    expect(driftText(30, settings)).toBe('+1:00');
    expect(driftText(-95, settings)).toBe('−3:05');
  });
  it('is read out with the half it is measured against', () => {
    const p = take();
    expect(driftSpoken(p.clips.sound, 1)).toBe('1 frame later than its picture');
    expect(driftSpoken(p.clips.picture, -12)).toBe('12 frames earlier than its sound');
  });
});
