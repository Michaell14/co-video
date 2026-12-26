/**
 * Crossfades between two sounds that touch: how long they are, what is played for them on either
 * side of the cut, and where they are in the plan of what a project sounds like. The mixer plays
 * the clips it is given with the fades they have, so what is held here is what is heard.
 */
import { describe, expect, it } from 'vitest';
import {
  BARE_CUT,
  animated,
  applyEdits,
  asWritten,
  audioPlan,
  clipEnd,
  clipGainAt,
  clipsOnTrack,
  crossfadeAt,
  crossfadeInto,
  cutTransitionWindow,
  dbToGain,
  heardFades,
  makeTransition,
  mediaExtent,
  placeClips,
  playsOn,
  sourceTimeAt,
  splitClips,
  withCrossfades,
} from '../src';
import type { Clip, ID, Project, RampPoint, Transition } from '../src';
import { MEDIA, clip, make, put, stage } from './compound-helpers';

const RAMP: RampPoint[] = [
  { m: 8, v: 1 },
  { m: 14, v: 3 },
];

/** A crossfade of so many frames. */
const fade = (duration: number, type = 'crossfade'): Transition => ({ type, duration, params: {} });

/** `a` over the frames 100 to 160 and `b` over 160 to 230 of one track, far apart in their file. */
function two(length: number, a: Partial<Clip> = {}, b: Partial<Clip> = {}): Project {
  return put(
    stage(),
    clip('a', 'audio', 'a1', 100, 60, { sourceIn: 20, ...a }),
    clip('b', 'audio', 'a1', 160, 70, { sourceIn: 300, transIn: fade(length), ...b }),
  );
}
/** What is played for the clip `id` of `p`. */
const played = (p: Project, id: ID): Clip =>
  withCrossfades(clipsOnTrack(p, p.clips[id].trackId), p).find((c) => c.id === id)!;
const at = (p: Project, a = 'a', b = 'b') => crossfadeAt(p.clips[a], p.clips[b], p);
const gain = (c: Clip, frame: number): number =>
  frame < c.start || frame > clipEnd(c) ? 0 : clipGainAt(c, frame - c.start);
const patch = (p: Project, id: ID, change: Partial<Clip>): Project =>
  applyEdits(p, [{ op: 'updateClip', id, patch: change }]);

describe('a crossfade between two sounds', () => {
  it('has the same power at every frame, from the first sound to the second', () => {
    for (const length of [18, 17, 2, 60]) {
      const p = two(length);
      const [a, b] = [played(p, 'a'), played(p, 'b')];
      for (let frame = 100; frame <= 230; frame += 0.1)
        expect(gain(a, frame) ** 2 + gain(b, frame) ** 2, `${length}: ${frame}`).toBeCloseTo(1, 9);
      // In the middle of it both are 3 dB down, and at its ends one of them is there alone.
      const { before, after } = at(p)!;
      expect(gain(a, 160 - before)).toBeCloseTo(1, 9);
      expect(gain(b, 160 - before)).toBeCloseTo(0, 9);
      expect(gain(a, 160 + after)).toBeCloseTo(0, 9);
      expect(gain(a, 160 + (after - before) / 2)).toBeCloseTo(Math.SQRT1_2, 9);
    }
  });

  it('takes half of its frames on either side, and no more than the shorter clip has', () => {
    const halves = (p: Project): number[] => [at(p)!.before, at(p)!.after];
    expect(halves(two(18))).toEqual([9, 9]);
    expect(halves(two(17))).toEqual([8, 9]);
    expect(halves(two(18, { start: 156, duration: 4 }))).toEqual([2, 2]);
    expect(at(two(18))).toMatchObject({ through: false, wanted: { before: 9, after: 9 } });
  });

  it('plays the same place of the file at every frame a clip had before', () => {
    for (const init of [
      {},
      { speed: 2 },
      { speed: 0.8, keepPitch: true },
      { reverse: true },
      { sourceIn: 9, ramp: RAMP },
      { sourceIn: 9, ramp: RAMP, reverse: true },
    ]) {
      const p = two(18, init, init);
      for (const id of ['a', 'b']) {
        const [was, is] = [p.clips[id], played(p, id)];
        expect(is.duration).toBe(was.duration + 9);
        for (let frame = was.start; frame < clipEnd(was); frame += 7)
          expect(sourceTimeAt(is, frame - is.start, p), `${JSON.stringify(init)} ${id} ${frame}`).toBeCloseTo(
            sourceTimeAt(was, frame - was.start, p),
            6,
          );
      }
    }
  });

  it('lets both fades of a short clip meet and not overlap', () => {
    const p = put(
      two(18, {}, { duration: 10 }),
      clip('c', 'audio', 'a1', 170, 60, { sourceIn: 500, transIn: fade(18) }),
    );
    const b = played(p, 'b');
    expect([b.start, clipEnd(b), b.fadeIn, b.fadeOut]).toEqual([155, 175, 10, 10]);
    const [a, c] = [played(p, 'a'), played(p, 'c')];
    for (let frame = 140; frame <= 200; frame += 0.5)
      expect(gain(a, frame) ** 2 + gain(b, frame) ** 2 + gain(c, frame) ** 2).toBeCloseTo(1, 9);
  });

  it('is not of any type, and whatever stands there is read as one or as none', () => {
    for (const type of ['crossfade', 'dissolve', 'nobody', ''])
      expect(
        crossfadeAt(two(18).clips.a, { ...two(18).clips.b, transIn: fade(18, type) }, two(18)),
      ).toMatchObject({
        before: 9,
        after: 9,
      });
    for (const duration of [0, -5, NaN, 1e9]) {
      const p = two(duration);
      const f = at(p)!;
      expect(() => audioPlan(p)).not.toThrow();
      if (Number.isNaN(duration)) continue;
      expect(f.before + f.after, `${duration}`).toBe(duration > 0 ? 60 : 1);
    }
  });

  it('leaves the clips of the document and the ones nothing touches as they are', () => {
    const p = put(two(18), clip('far', 'audio', 'a1', 400, 30, { transIn: fade(18) }));
    const list = clipsOnTrack(p, 'a1');
    const heard = withCrossfades(list, p);
    expect(heard.map((c) => c.id)).toEqual(['a', 'b', 'far']);
    expect(heard[2]).toBe(p.clips.far);
    expect(heard.slice(0, 2).map(asWritten)).toEqual([p.clips.a, p.clips.b]);
    expect(asWritten(heard[0])).toBe(p.clips.a);
    const plain = put(stage(), clip('a', 'audio', 'a1', 0, 30), clip('b', 'audio', 'a1', 30, 30));
    expect(withCrossfades(clipsOnTrack(plain, 'a1'), plain)).toBe(clipsOnTrack(plain, 'a1'));
  });
});

describe('a crossfade with nothing beyond the cut', () => {
  // The file is 600 s long, at 30 frames a second.
  const first = { sourceIn: 0 };
  const last = { sourceIn: 598 };

  it('lies on the side that has something, and has the same power there', () => {
    for (const [name, a, b, before, after] of [
      ['nothing before the second', {}, first, 0, 9],
      ['nothing after the first', last, {}, 9, 0],
      ['four frames before the second', {}, { sourceIn: 4 / 30 }, 4, 9],
      ['four frames at double speed', {}, { sourceIn: 8 / 30, speed: 2 }, 4, 9],
      ['four frames after the first, backwards', { sourceIn: 4 / 30, reverse: true }, {}, 9, 4],
      ['nothing before the second, backwards', {}, { sourceIn: 600 - 70 / 30, reverse: true }, 0, 9],
    ] as const) {
      const p = two(18, a, b);
      expect(at(p), name).toEqual({ before, after, through: false, wanted: { before: 9, after: 9 } });
      const [one, other] = [played(p, 'a'), played(p, 'b')];
      for (const frame of [150, 154, 156, 158, 160, 161, 164, 168, 175])
        expect(gain(one, frame) ** 2 + gain(other, frame) ** 2, `${name}: ${frame}`).toBeCloseTo(1, 9);
      // Neither is asked for what its file does not have.
      for (const c of [one, other]) {
        const { start, end } = mediaExtent(p, c)!;
        expect(sourceTimeAt(c, 0, p)).toBeGreaterThanOrEqual(start - 1e-6);
        expect(sourceTimeAt(c, c.duration - 1, p)).toBeLessThanOrEqual(end + 1e-6);
      }
    }
  });

  it('is counted to where the sound ends in a file that was cut off, and not to its length', () => {
    // The sound before the cut plays up to second 22 of the file.
    const p = two(18);
    const cutOff = (audioEnds: number, q = p) => {
      const [[id, asset]] = Object.entries(q.assets).filter(([key]) => key === q.clips.a.assetId);
      return at({ ...q, assets: { ...q.assets, [id]: { ...asset, videoEnds: 1, audioEnds } } });
    };
    expect(cutOff(22.4)).toMatchObject({ before: 9, after: 9 });
    expect(cutOff(22.1)).toMatchObject({ before: 9, after: 3, wanted: { before: 9, after: 9 } });
    for (const ends of [22, 21]) expect(cutOff(ends)).toMatchObject({ before: 9, after: 0 });
    // Backwards the sound behind the cut comes from there: it begins at the end of its stretch.
    const back = two(18, {}, { sourceIn: 300, reverse: true });
    expect(cutOff(300 + 70 / 30 + 0.1, back)).toMatchObject({ before: 3, after: 9 });
  });

  it('begins a file of unknown length no earlier than that begins', () => {
    for (const [name, a, b, before, after] of [
      ['at its start', {}, first, 0, 9],
      ['four frames into it', {}, { sourceIn: 4 / 30 }, 4, 9],
      ['four frames into it, on a ramp', {}, { sourceIn: 4 / 30, ramp: RAMP }, 4, 9],
      ['backwards, four frames from its start', { sourceIn: 4 / 30, reverse: true }, {}, 9, 4],
    ] as const) {
      const known = two(18, a, b);
      const assets = Object.fromEntries(
        Object.entries(known.assets).map(([id, asset]) => [id, { ...asset, duration: 0 }]),
      );
      const p = { ...known, assets };
      expect(at(p), name).toMatchObject({ before, after });
      // Asked for more than there is, a clip would begin at the start of the file and be late.
      for (const id of ['a', 'b']) {
        const [was, is] = [p.clips[id], played(p, id)];
        for (const frame of [is.start, 160, clipEnd(is)])
          expect(sourceTimeAt(is, frame - is.start, p), `${name}: ${id}`).toBeCloseTo(
            sourceTimeAt(was, frame - was.start, p),
            6,
          );
      }
    }
  });

  it('is counted on the clock of a ramp', () => {
    // At a third of a second before the place where the ramp begins, at the speed of its start.
    const p = two(18, {}, { sourceIn: 4 / 30, ramp: RAMP });
    expect(at(p)).toMatchObject({ before: 4, after: 9 });
  });

  it('goes out and comes in for a moment where neither side has anything, so that it does not click', () => {
    const p = two(18, last, first);
    expect(at(p)).toMatchObject({ before: 0, after: 0, through: false });
    const [a, b] = [played(p, 'a'), played(p, 'b')];
    expect([a.start, clipEnd(a), b.start, clipEnd(b)]).toEqual([100, 160, 160, 230]);
    expect(a.fadeOut).toBeCloseTo(BARE_CUT * 30, 9);
    expect(b.fadeIn).toBeCloseTo(BARE_CUT * 30, 9);
    expect(gain(a, 160)).toBeCloseTo(0, 9);
    expect(gain(a, 159)).toBe(1);
  });
});

describe('a crossfade that no clip touches', () => {
  it('is not heard: the clip has its own fades and nothing else', () => {
    for (const [name, change] of [
      ['a gap of one frame', { start: 161 }],
      ['the clip before it is gone', { start: 400 }],
      ['laid over the clip before it', { start: 150 }],
    ] as const) {
      const p = patch(two(18), 'b', { ...change, fadeIn: 3 });
      expect(at(p), name).toBeNull();
      expect(crossfadeInto(p, p.clips.b)).toBeNull();
      expect(played(p, 'b'), name).toBe(p.clips.b);
      expect(played(p, 'a'), name).toBe(p.clips.a);
    }
    // Moved back, it is there again.
    const back = patch(patch(two(18), 'b', { start: 161 }), 'b', { start: 160 });
    expect(crossfadeInto(back, back.clips.b)).toMatchObject({ from: { id: 'a' }, fade: { before: 9 } });
  });

  it('is not made up by the length another crossfade gives a neighbour', () => {
    // `b` reaches 9 frames over its end for the crossfade with nobody: `c` begins right there.
    const p = put(
      two(18, {}, { transOut: fade(18) }),
      clip('c', 'audio', 'a1', 239, 40, { sourceIn: 400, transIn: fade(6) }),
    );
    expect(clipEnd(played(p, 'b'))).toBe(230);
    expect(played(p, 'c')).toBe(p.clips.c);
  });

  it('goes by the clips that are switched on, muted ones among them', () => {
    const between = clip('off', 'audio', 'a1', 155, 5, { enabled: false });
    expect(crossfadeInto(put(two(18), between), two(18).clips.b)).not.toBeNull();
    const off = patch(two(18), 'a', { enabled: false });
    expect(played(off, 'b')).toBe(off.clips.b);
    // The other one fades all the same, into silence.
    const mute = patch(two(18), 'a', { audioMuted: true });
    expect(played(mute, 'b')).toMatchObject({ start: 151, fadeIn: 18 });
    expect(audioPlan(mute).voices.map((v) => [v.key, v.from])).toEqual([['b', 151]]);
  });
});

describe('the fades of clips at a crossfade', () => {
  it('stay in the document and are not heard, and count again at an edge without one', () => {
    const p = two(18, { fadeIn: 5, fadeOut: 3 }, { fadeIn: 3, fadeOut: 7 });
    expect(played(p, 'a')).toMatchObject({ fadeIn: 5, fadeOut: 18 });
    expect(played(p, 'b')).toMatchObject({ fadeIn: 18, fadeOut: 7 });
    const [a, b] = [p.clips.a, p.clips.b];
    expect(heardFades(a, null, b)).toMatchObject({ fadeIn: 5, fadeOut: 0 });
    expect(heardFades(b, a, null)).toMatchObject({ fadeIn: 0, fadeOut: 7 });
    expect(heardFades(b, null, null)).toBe(b);
  });
});

describe('one take that was cut in two', () => {
  /** One sound over the frames 100 to 220, cut at 160 with a crossfade put on the cut. */
  function cut(init: Partial<Clip> = {}, after: Partial<Clip> = {}): Project {
    const whole = put(stage(), clip('a', 'audio', 'a1', 100, 120, { sourceIn: 20, ...init }));
    const r = splitClips(whole, ['a'], 160);
    const p = applyEdits(whole, r.edits);
    const b = p.clips[r.created[0]];
    const { [b.id]: _, ...clips } = p.clips;
    const q: Project = put(
      { ...p, clips, sequences: { ...p.sequences, main: { ...p.sequences.main, clips } } },
      {
        ...b,
        id: 'b',
        transIn: fade(18),
        ...after,
      },
    );
    return q;
  }

  it('goes on in its file at every speed, both ways and on a ramp', () => {
    for (const init of [
      {},
      { speed: 1.5 },
      { speed: 0.8, keepPitch: true },
      { reverse: true },
      { sourceIn: 9, ramp: RAMP },
      { sourceIn: 9, ramp: RAMP, reverse: true, keepPitch: true },
    ]) {
      const p = cut(init);
      expect(playsOn(p.clips.a, p.clips.b, p), JSON.stringify(init)).toBe(true);
      expect(at(p)).toMatchObject({ before: 9, after: 9, through: true });
      // Nobody gets longer, and nothing fades: it is what is played without the crossfade.
      expect(played(p, 'a')).toBe(p.clips.a);
      expect(played(p, 'b')).toBe(p.clips.b);
    }
  });

  it('is not one any more when a piece plays from somewhere else, or in another way', () => {
    for (const change of [
      { sourceIn: 22 + 1 / 30 },
      { speed: 1.01 },
      { reverse: true },
      { audioMuted: true },
      { assetId: null },
      { ramp: RAMP },
    ]) {
      const p = cut({}, change);
      expect(playsOn(p.clips.a, p.clips.b, p), JSON.stringify(change)).toBe(false);
      expect(played(p, 'b').start).toBeLessThan(160);
    }
    // That the pitch is to be held means nothing at normal speed.
    expect(playsOn(cut().clips.a, cut({}, { keepPitch: true }).clips.b, cut())).toBe(true);
    // Two pieces of a compound clip that show the same frames go on, whatever fraction of a frame
    // stands in the document: the plan plays them in one go.
    const whole = make(two(18), ['a', 'b']);
    const { id, start } = whole.snd!;
    const halves = splitClips(whole.q, [id], start + 50);
    const q = applyEdits(whole.q, halves.edits);
    const other = q.clips[halves.created[0]];
    expect(playsOn(q.clips[id], other, q)).toBe(true);
    expect(playsOn(q.clips[id], { ...other, sourceIn: other.sourceIn + 0.004 }, q)).toBe(true);
    expect(playsOn(q.clips[id], { ...other, sourceIn: other.sourceIn + 1 / 30 }, q)).toBe(false);
    const held = cut({ speed: 2 }, { keepPitch: true });
    expect(playsOn(held.clips.a, held.clips.b, held)).toBe(false);
  });

  it('is not faded at the cut, whatever fades the two pieces have there', () => {
    const p = cut({ fadeIn: 4 }, { fadeIn: 3, fadeOut: 6 });
    const q = patch(p, 'a', { fadeOut: 3 });
    expect(played(q, 'a')).toMatchObject({ start: 100, duration: 60, fadeIn: 4, fadeOut: 0 });
    expect(played(q, 'b')).toMatchObject({ start: 160, duration: 60, fadeIn: 0, fadeOut: 6 });
  });

  it('goes from the level of the one piece to that of the other over the crossfade, in a straight line', () => {
    const p = cut({ volume: -6 }, { volume: 0 });
    const [a, b] = [played(p, 'a'), played(p, 'b')];
    const level = (frame: number): number =>
      frame < 160
        ? animated(a, 'volume', frame - 100, a.volume)
        : animated(b, 'volume', frame - 160, b.volume);
    for (const [frame, db] of [
      [100, -6],
      [151, -6],
      [154, -5],
      [157, -4],
      [160, -3],
      [163, -2],
      [169, 0],
      [200, 0],
    ])
      expect(level(frame), `${frame}`).toBeCloseTo(db, 9);
    expect(clipGainAt(a, 60)).toBeCloseTo(dbToGain(-3), 9);
    // The one piece is turned down, and the other comes from there, though nothing is changed about it.
    const down = patch(p, 'a', { volume: -12 });
    expect(played(down, 'b').keyframes.volume![0]).toMatchObject({ t: 0, v: -6 });
    expect(played(p, 'b').keyframes.volume![0]).toMatchObject({ t: 0, v: -3 });
    // What nobody can hear is left alone.
    const near = cut({ volume: -6 }, { volume: -6.04 });
    expect(played(near, 'a')).toBe(near.clips.a);
  });

  it('comes from the level of a piece that has no frame to go anywhere in', () => {
    // The window of one frame lies behind the cut, and all of the way with it.
    for (const change of [{ volume: 0, pan: 0.4 }, {}]) {
      const p = cut({ volume: -6, pan: -0.6 }, { volume: -6, pan: -0.6, ...change, transIn: fade(1) });
      const [a, b] = [played(p, 'a'), played(p, 'b')];
      expect(a).toBe(p.clips.a);
      expect(animated(b, 'volume', 0, b.volume)).toBeCloseTo(-6, 9);
      expect(animated(b, 'pan', 0, b.pan)).toBeCloseTo(-0.6, 9);
      expect(animated(b, 'volume', 1, b.volume)).toBeCloseTo(p.clips.b.volume, 9);
      expect(animated(b, 'pan', 1, b.pan)).toBeCloseTo(p.clips.b.pan, 9);
    }
  });

  it('goes from the one place between left and right to the other in the same way', () => {
    const p = cut({ pan: -0.6 }, { pan: 0.4 });
    const [a, b] = [played(p, 'a'), played(p, 'b')];
    expect(animated(a, 'pan', 51, a.pan)).toBeCloseTo(-0.6, 9);
    expect(animated(a, 'pan', 60, a.pan)).toBeCloseTo(-0.1, 9);
    expect(animated(b, 'pan', 0, b.pan)).toBeCloseTo(-0.1, 9);
    expect(animated(b, 'pan', 9, b.pan)).toBeCloseTo(0.4, 9);
    expect(a.keyframes.volume).toBeUndefined();
  });

  it('keeps the way the keyframes of a piece take outside of the crossfade, eased or held', () => {
    for (const e of ['linear', 'easeInOut', 'hold', 'easeIn'] as const) {
      const keyframes = {
        volume: [
          { t: 0, v: -20, e },
          { t: 40, v: -2, e },
          { t: 60, v: -10, e },
        ],
      };
      const p = cut({}, { keyframes });
      const q = patch(p, 'a', { keyframes, volume: 0 });
      for (const [id, inside] of [
        ['a', (t: number) => t > 51],
        ['b', (t: number) => t < 9],
      ] as const) {
        const [was, is] = [q.clips[id], played(q, id)];
        expect(is).not.toBe(was);
        for (let t = 0; t <= 60; t++) {
          if (inside(t)) continue;
          // In steps, a curved way is a little beside the curve.
          expect(
            Math.abs(animated(is, 'volume', t, 0) - animated(was, 'volume', t, 0)),
            `${e} ${id} ${t}`,
          ).toBeLessThan(e === 'linear' || e === 'hold' ? 1e-9 : 0.2);
        }
        const list = is.keyframes.volume;
        expect(list.every((k, i) => i === 0 || k.t > list[i - 1].t)).toBe(true);
      }
      expect(animated(played(q, 'a'), 'volume', 60, 0)).toBeCloseTo(-15, 9);
      expect(animated(played(q, 'b'), 'volume', 0, 0)).toBeCloseTo(-15, 9);
    }
  });
});

describe('crossfades in the plan of what a project sounds like', () => {
  it('play each sound over the cut, under the keys and in the order there were without', () => {
    const p = two(18);
    const plan = audioPlan(p);
    expect(plan.voices.map((v) => [v.key, v.from, v.to])).toEqual([
      ['a', 100, 169],
      ['b', 151, 230],
    ]);
    const without = audioPlan(patch(p, 'b', { transIn: null }));
    expect(without.voices.map((v) => v.key)).toEqual(['a', 'b']);
    expect(without.voices.map((v) => v.clip)).toEqual([p.clips.a, { ...p.clips.b, transIn: null }]);
  });

  it('hand out the same clips from one plan to the next while nothing changes about them', () => {
    const p = put(two(18), clip('else', 'audio', 'a2', 0, 50));
    const was = audioPlan(p).voices;
    // Somebody edits another clip, and then puts one behind the two on their own track.
    const q = placeClips(p, [{ id: 'else', start: 10, trackId: 'a2' }]);
    const elsewhere = applyEdits(p, q);
    const beside = put(elsewhere, clip('new', 'audio', 'a1', 300, 30));
    for (const project of [elsewhere, beside]) {
      const now = new Map(audioPlan(project).voices.map((v) => [v.key, v.clip]));
      for (const v of was) if (v.key !== 'else') expect(now.get(v.key), v.key).toBe(v.clip);
    }
    // An edit at the cut changes the two at the cut.
    const longer = patch(beside, 'b', { transIn: fade(30) });
    const now = new Map(audioPlan(longer).voices.map((v) => [v.key, v.clip]));
    expect(now.get('a')).not.toBe(was.find((v) => v.key === 'a')!.clip);
    expect(now.get('new')).toBe(longer.clips.new);
    // Plans that are made in turns, as for playing and for drawing, do not take each other's away.
    expect(audioPlan({ ...p }).voices.map((v) => v.clip)).toEqual(was.map((v) => v.clip));
    audioPlan({ ...p }).voices.forEach((v, i) => expect(v.clip).toBe(was[i].clip));
    // Nor is the list made anew for whoever asks for it again.
    const list = clipsOnTrack(p, 'a1');
    expect(withCrossfades(list, { ...p })).toBe(withCrossfades(list, p));
  });

  it('follow what the clips themselves do not say: the length of a file, the frame rate', () => {
    // The file of `a` has nothing behind the cut, and turns out to be longer.
    const p = put(
      stage(),
      clip('a', 'audio', 'a1', 100, 60, { sourceIn: MEDIA.duration - 2 }),
      clip('b', 'audio', 'a1', 160, 70, { sourceIn: 300, transIn: fade(18) }),
    );
    expect(clipEnd(played(p, 'a'))).toBe(160);
    const assets = { ...p.assets, [MEDIA.id]: { ...MEDIA, duration: MEDIA.duration + 10 } };
    expect(clipEnd(played({ ...p, assets }, 'a'))).toBe(169);
    // Nine frames before the cut are another stretch of the file at another rate.
    const slower = { ...p, settings: { ...p.settings, fpsNum: 15 } };
    expect(played(p, 'b').sourceIn).toBeCloseTo(300 - 9 / 30, 9);
    expect(played(slower, 'b').sourceIn).toBeCloseTo(300 - 9 / 15, 9);
    // The contents of a compound clip that shows all there is get longer.
    const m = make(two(18), ['a', 'b']);
    const { id, trackId, duration, start } = m.snd!;
    const q = put(
      m.q,
      clip('post', 'audio', trackId, start + duration, 60, { sourceIn: 70, transIn: fade(10) }),
    );
    expect(clipEnd(played(q, id))).toBe(start + duration);
    const { [m.seq]: seq } = q.sequences;
    const b = Object.values(seq.clips).find((c) => clipEnd(c) === start + duration)!;
    const clips = { ...seq.clips, [b.id]: { ...b, duration: b.duration + 40 } };
    const grown = { ...q, sequences: { ...q.sequences, [m.seq]: { ...seq, clips } } };
    expect(clipEnd(played(grown, id))).toBe(start + duration + 5);
  });

  it('are heard inside a compound clip as they are outside, and only within what it shows', () => {
    const m = make(two(18), ['a', 'b']);
    const inside = (p: Project) =>
      audioPlan(p).voices.map((v) => [v.key.split('/').at(-1), v.clip.start, v.from, v.to]);
    expect(inside(m.q)).toEqual([
      ['a', 100, 100, 169],
      ['b', 151, 151, 230],
    ]);
    // Trimmed to begin after the cut, it still has the end of the first sound.
    const id = m.snd!.id;
    const trimmed = patch(m.q, id, { start: 164, duration: 66, sourceIn: 164 / 30 });
    expect(inside(trimmed)).toEqual([
      ['a', 100, 164, 169],
      ['b', 151, 164, 230],
    ]);
    // And one that ends before the cut the beginning of the second.
    const early = patch(m.q, id, { duration: 55 });
    expect(inside(early)).toEqual([
      ['a', 100, 100, 155],
      ['b', 151, 151, 155],
    ]);
  });

  it('are heard at the edges of a compound clip, whole or cut in pieces, and what is inside is heard with it', () => {
    // `m` shows the frames 100 to 230; trimmed by 20 on both sides there is more on either side of it.
    const m = make(put(two(18), clip('z', 'audio', 'a2', 0, 1)), ['a', 'b']);
    const id = m.snd!.id;
    const trimmed = patch(m.q, id, { start: 120, duration: 90, sourceIn: 4, transIn: fade(10) });
    const p = put(
      trimmed,
      clip('pre', 'audio', m.snd!.trackId, 60, 60, { sourceIn: 50 }),
      clip('post', 'audio', m.snd!.trackId, 210, 60, { sourceIn: 70, transIn: fade(10) }),
    );
    const [send] = audioPlan(p).sends;
    expect([send.from, send.to, send.clip.fadeIn, send.clip.fadeOut]).toEqual([115, 215, 10, 10]);
    expect(
      audioPlan(p)
        .voices.filter((v) => v.key.includes('/'))
        .map((v) => [v.from, v.to]),
    ).toEqual([
      [115, 169],
      [151, 215],
    ]);
    const cut = splitClips(p, [id], 160);
    const q = applyEdits(p, cut.edits);
    for (const inner of [null, fade(12)]) {
      const plan = audioPlan(patch(q, cut.created[0], { transIn: inner }));
      // The two pieces are one run, which plays what is inside once.
      expect(plan.sends.map((s) => [s.from, s.to, s.clip.fadeIn, s.clip.fadeOut])).toEqual([
        [115, 160, 10, 0],
        [160, 215, 0, 10],
      ]);
      expect(plan.sends.map((s) => s.mix)).toEqual([id, id]);
      expect(plan.voices.filter((v) => v.key.includes('/')).map((v) => [v.from, v.to])).toEqual([
        [115, 169],
        [151, 215],
      ]);
      expect(plan.buses.filter((b) => b.into).map((b) => b.by)).toEqual([0]);
    }
  });

  it('do not reach over the edge of a compound clip that shows all there is', () => {
    const m = make(two(18), ['a', 'b']);
    const track = m.snd!.trackId;
    const p = put(
      patch(m.q, m.snd!.id, { transIn: fade(10) }),
      clip('pre', 'audio', track, 40, 60, { sourceIn: 50 }),
    );
    expect(audioPlan(p).sends.map((s) => [s.from, s.clip.fadeIn])).toEqual([[100, 5]]);
    expect(crossfadeInto(p, p.clips[m.snd!.id])!.fade).toEqual({
      before: 0,
      after: 5,
      through: false,
      wanted: { before: 5, after: 5 },
    });
  });

  it('say how far what a track plays lies from its own timeline', () => {
    const m = make(two(18), ['a', 'b']);
    const moved = patch(m.q, m.snd!.id, { start: 500 });
    expect(audioPlan(moved).buses.map((b) => b.by)).toEqual(
      [0, 0, 400].slice(0, audioPlan(moved).buses.length),
    );
    expect(audioPlan(moved).voices.map((v) => v.from)).toEqual([500, 551]);
  });

  it('take the same frames as the transition of the picture they are linked to', () => {
    for (const length of [18, 17, 300]) {
      const p = put(
        two(length),
        clip('va', 'video', 'v1', 100, 60),
        clip('vb', 'video', 'v1', 160, 70, { transIn: makeTransition('dissolve', length) }),
      );
      const { duration, before } = cutTransitionWindow(p.clips.va, p.clips.vb)!;
      expect(played(p, 'b').start).toBe(160 - before);
      expect(clipEnd(played(p, 'a'))).toBe(160 - before + duration);
    }
  });
});
