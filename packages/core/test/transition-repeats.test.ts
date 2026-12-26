import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  clipEnd,
  crossfadeInto,
  makeTransition,
  resolveFrame,
  transitionRepeats,
  type Clip,
  type Project,
} from '../src';
import { addClip, fixture } from './helpers';

/** Two clips of the 60-second file that meet at frame 90, with a transition of `length` frames there. */
function cut(length: number, before: Partial<Clip> = {}, after: Partial<Clip> = {}) {
  const f = fixture();
  const a = addClip(f.p, f.v1.id, 0, 90, { sourceIn: 10, ...before });
  const b = addClip(a.p, f.v1.id, 90, 90, {
    sourceIn: 20,
    transIn: makeTransition('crossDissolve', length),
    ...after,
  });
  return { ...f, p: b.p, a: a.clip, b: b.clip };
}

/** The frames of the transition on which a clip shows the end of its file once more, read off what is drawn. */
function counted(p: Project, b: Clip): { head: number; tail: number } {
  const shown: { head: number[]; tail: number[] } = { head: [], tail: [] };
  for (let frame = b.start - 60; frame < b.start + 60; frame++) {
    const [layer] = resolveFrame(p, frame).layers;
    if (layer?.kind !== 'transition' || !layer.a || !layer.b) continue;
    shown.head.push(layer.b.sourceTime);
    shown.tail.push(layer.a.sourceTime);
  }
  // Second 0 is a frame of its own, shown again by its neighbours; second 60 has none any more.
  const again = (times: number[], towards: number): number =>
    times.filter((t, i) => (t === 0 ? times[i + towards] === 0 : t > 59.998)).length;
  return { head: again(shown.head, 1), tail: again(shown.tail, -1) };
}

describe('a transition on a cut', () => {
  it('repeats nothing where both files go on past the cut', () => {
    const { p, b } = cut(18);
    expect(transitionRepeats(p, b)).toBeNull();
    expect(counted(p, b)).toEqual({ head: 0, tail: 0 });
  });

  it('repeats the first frames of a file that begins at the cut, and the last of one that ends there', () => {
    const whole = cut(18, { sourceIn: 57 }, { sourceIn: 0 });
    expect(transitionRepeats(whole.p, whole.b)).toEqual({ head: 9, tail: 9 });
    const some = cut(19, { sourceIn: 57 - 4 / 30 }, { sourceIn: 0.1 });
    expect(transitionRepeats(some.p, some.b)).toEqual({ head: 6, tail: 6 });
    for (const { p, b } of [whole, some]) expect(counted(p, b)).toEqual(transitionRepeats(p, b));
  });

  it('counts at the speed of the clip, and from the other end of one that plays backwards', () => {
    const cases = [
      cut(20, { speed: 2, sourceIn: 53.8 }, { speed: 0.5, sourceIn: 0.05 }),
      cut(20, { reverse: true, sourceIn: 0.1 }, { reverse: true, sourceIn: 56.8 }),
    ];
    for (const { p, b } of cases) {
      const repeats = transitionRepeats(p, b);
      expect(repeats).not.toBeNull();
      expect(repeats).toEqual(counted(p, b));
    }
  });

  it('counts from where the picture ends in a file that was cut off, and not from its length', () => {
    const at = (videoEnds: number, before: Partial<Clip>, after: Partial<Clip> = {}) => {
      const { p, b } = cut(18, before, after);
      const assets = Object.fromEntries(
        Object.entries(p.assets).map(([id, a]) => [id, { ...a, videoEnds, audioEnds: 1 }]),
      );
      return transitionRepeats({ ...p, assets }, b);
    };
    // The clip before the cut ends at second 13, and has nine frames to go on for behind it.
    expect(at(13.3, {})).toBeNull();
    expect(at(13.1, {})).toEqual({ head: 0, tail: 6 });
    expect(at(13, {})).toEqual({ head: 0, tail: 9 });
    expect(at(12, {})).toEqual({ head: 0, tail: 9 });
    // Backwards it is the clip behind the cut that comes from there: it goes up to second 23.
    expect(at(23.1, {}, { reverse: true })).toEqual({ head: 6, tail: 0 });
  });

  it('repeats nothing of a sound, which crossfades with what its file has', () => {
    const f = fixture();
    const a = addClip(f.p, f.a1.id, 0, 90, { type: 'audio', sourceIn: 57 });
    const transIn = makeTransition('crossfade', 18);
    const b = addClip(a.p, f.a1.id, 90, 90, { type: 'audio', sourceIn: 0, transIn });
    expect(crossfadeInto(b.p, b.clip)).toMatchObject({ fade: { wanted: { before: 9, after: 9 } } });
    expect(transitionRepeats(b.p, b.clip)).toBeNull();
  });

  it('has nothing to say of a still, of an open side, or of a clip that is switched off', () => {
    const still = cut(18, { type: 'image' }, { type: 'image' });
    expect(transitionRepeats(still.p, still.b)).toBeNull();
    const frozen = cut(18, { freeze: true, sourceIn: 60 }, { freeze: true, sourceIn: 0 });
    expect(transitionRepeats(frozen.p, frozen.b)).toBeNull();
    const { p, a, b } = cut(18, {}, { sourceIn: 0 });
    const apart = applyEdits(p, [{ op: 'updateClip', id: b.id, patch: { start: clipEnd(b) } }]);
    expect(transitionRepeats(apart, apart.clips[b.id])).toBeNull();
    const off = applyEdits(p, [{ op: 'updateClip', id: a.id, patch: { enabled: false } }]);
    expect(transitionRepeats(off, b)).toBeNull();
    expect(transitionRepeats(p, a)).toBeNull();
  });
});
