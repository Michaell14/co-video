import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MASK,
  applyEdits,
  changeFrameRate,
  doubtPath,
  doubtsOf,
  followPath,
  followedUntil,
  hideArea,
  hideThereToo,
  isDoubtPath,
  layoutOfProject,
  removeEffect,
  setSpeed,
  splitClips,
  withoutDoubt,
  withoutMask,
  worthALook,
} from '../src';
import type { Clip, FollowGoal, ID, PathStep, Project, Sight } from '../src';
import { addClip, fixture } from './helpers';

const FPS = 30;
/** A thing that goes across the picture, seen in the seconds `seen` of the file but not in `behind`. */
const looked = (seen: [number, number], behind: [number, number][] = []): PathStep[] => {
  const out: PathStep[] = [];
  for (let n = Math.ceil(seen[0] * FPS - 0.01); n < seen[1] * FPS - 0.01; n++) {
    const t = n / FPS;
    const sure = !behind.some(([from, to]) => t >= from - 0.001 && t < to - 0.001);
    out.push({ t, x: 0.2 + t / 20, y: 0.5, size: 1, turn: 0, sure });
  }
  return out;
};

/** A clip of four seconds from the second 2 of its file, with a hidden area, and a title over its second half. */
function stage(init: Partial<Clip> = {}) {
  const f = fixture();
  const a = addClip(f.p, f.v1.id, 0, 120, { sourceIn: 2, mask: { ...DEFAULT_MASK }, ...init });
  const b = addClip(a.p, f.v2.id, 60, 120, { type: 'text', assetId: undefined });
  const hid = hideArea(b.p, a.clip.id, 0, { area: { x: 0.3, y: 0.5, w: 0.1, h: 0.2 } });
  const area: FollowGoal = { kind: 'area', id: a.clip.id, effectId: hid.effectId! };
  return { p: applyEdits(b.p, hid.edits), v: a.clip.id, t: b.clip.id, area };
}
const follow = (p: Project, v: ID, goal: FollowGoal, steps: PathStep[], frame = 0): Project => {
  const r = followPath(p, v, steps, goal, frame);
  expect(r.why).toBeNull();
  return applyEdits(p, r.edits);
};
const told = (c: Clip) => doubtsOf(c).map(({ from, to, kind }) => `${kind} ${from}-${to}`);

describe('where what follows is to be looked at', () => {
  it('is where its way is guessed, and nowhere else', () => {
    const { p, v, area } = stage();
    expect(doubtsOf(p.clips[v])).toEqual([]);
    const all = follow(p, v, area, looked([0, 20]));
    expect(told(all.clips[v])).toEqual([]);
    const some = follow(
      p,
      v,
      area,
      looked(
        [0, 20],
        [
          [3, 3.5],
          [4, 4.2],
        ],
      ),
    );
    expect(told(some.clips[v])).toEqual(['guessed 30-45', 'guessed 60-66']);
    // Asked again, it is the same list: it is asked for with every picture of a lane.
    expect(doubtsOf(some.clips[v])).toBe(doubtsOf(some.clips[v]));
  });

  it('leaves out what is over in one frame, and takes those together that are hardly apart', () => {
    const n = (row: string): Sight[] => [...row].map((v) => Number(v) as Sight);
    expect(worthALook(n('0010000'))).toEqual(n('0000000'));
    expect(worthALook(n('1000000'))).toEqual(n('1000000'));
    expect(worthALook(n('0110000110000001100'))).toEqual(n('0111111110000001100'));
    expect(worthALook(n('0112211000'))).toEqual(n('0112211000'));
    const { p, v, area } = stage();
    const blink = looked([0, 20], [[3, 3 + 1 / FPS]]);
    expect(told(follow(p, v, area, blink).clips[v])).toEqual([]);
    expect(followPath(p, v, blink, area, 0).guessed).toEqual([]);
    expect(followPath(p, v, looked([0, 20], [[3, 3.5]]), area, 0).guessed).toEqual([{ from: 30, to: 45 }]);
  });

  it('is also where nothing followed: an area stays there, and what it hides may be elsewhere', () => {
    const { p, v, area } = stage();
    const lost = follow(p, v, area, looked([2.5, 5]), 30);
    expect(told(lost.clips[v])).toEqual(['lost 0-15', 'lost 90-120']);
    // Gone on with from further on, what was found before stays, and so does the gap.
    const on = follow(lost, v, area, looked([5.4, 20]), 105);
    expect(told(on.clips[v])).toEqual(['lost 0-15', 'lost 90-102']);
    expect(followedUntil(on, area, 105)).toBeGreaterThan(80);
  });

  it('is there when the clip is pulled out beyond what was looked at', () => {
    const { p, v, area } = stage();
    const q = follow(p, v, area, looked([1, 7]));
    expect(told(q.clips[v])).toEqual([]);
    const longer = applyEdits(q, [{ op: 'updateClip', id: v, patch: { duration: 180 } }]);
    expect(told(longer.clips[v])).toEqual(['lost 150-180']);
  });

  it('is of a title only where the two are there together', () => {
    const { p, v, t } = stage();
    const goal: FollowGoal = { kind: 'clip', id: t };
    expect(told(follow(p, v, goal, looked([0, 20]), 70).clips[t])).toEqual([]);
    // The video ends with the frame 120, the title goes on and stays where it is.
    expect(told(follow(p, v, goal, looked([0, 5]), 70).clips[t])).toEqual(['lost 30-60']);
    expect(told(follow(p, v, goal, looked([4.5, 20]), 90).clips[t])).toEqual(['lost 0-15']);
  });

  it('does not doubt what was moved by hand before', () => {
    const { p, v, t } = stage();
    const by = [0, 10].map((at) => ({ t: at, v: at / 100, e: 'linear' as const }));
    const q = applyEdits(p, [{ op: 'updateClip', id: t, patch: { keyframes: { x: by } } }]);
    expect(told(follow(q, v, { kind: 'clip', id: t }, looked([4.5, 20]), 90).clips[t])).toEqual([]);
  });

  it('goes with the clip through a cut, another speed, the other direction and another frame rate', () => {
    const { p, v, area } = stage();
    const q = follow(p, v, area, looked([0, 20], [[3, 3.5]]));
    const cut = splitClips(q, [v], 40);
    const pieces = applyEdits(q, cut.edits);
    expect(told(pieces.clips[v])).toEqual(['guessed 30-40']);
    expect(told(pieces.clips[cut.created[0]])).toEqual(['guessed 0-5']);

    expect(told(applyEdits(q, setSpeed(q, [v], 2)).clips[v])).toEqual(['guessed 15-23']);
    expect(told(applyEdits(q, setSpeed(q, [v], 1, true)).clips[v])).toEqual(['guessed 75-90']);
    const slow = applyEdits(q, changeFrameRate(q, 60, 1));
    expect(told(slow.clips[v])).toEqual(['guessed 60-90']);
  });

  it('goes over to the other clips of the recording, with what nobody has looked at there', () => {
    const { p, v, area } = stage();
    const f = Object.values(p.tracks).find((t) => t.kind === 'video')!;
    const other = addClip(p, f.id, 200, 120, { assetId: p.clips[v].assetId, sourceIn: 4 });
    const q = follow(other.p, v, area, looked([1, 7], [[5, 5.5]]));
    const { edits } = hideThereToo(q, v, (area as { effectId: ID }).effectId, [other.clip.id]);
    // It shows the seconds 4 to 8, and was followed up to the second 7.
    expect(told(applyEdits(q, edits).clips[other.clip.id])).toEqual(['guessed 30-45', 'lost 90-120']);
  });

  it('is said to be right by somebody who has looked', () => {
    const { p, v, area } = stage();
    const q = follow(p, v, area, looked([0, 5], [[3, 3.5]]));
    const c = q.clips[v];
    expect(told(c)).toEqual(['guessed 30-45', 'lost 90-120']);
    const one = { ...c, ...withoutDoubt(c, doubtsOf(c)[0]) };
    expect(told(one)).toEqual(['lost 90-120']);
    const both = { ...one, ...withoutDoubt(one, doubtsOf(one)[0]) };
    expect(told(both)).toEqual([]);
    // What nobody has seen yet is not said to be right with it.
    expect(told({ ...both, duration: 150 })).toEqual(['lost 120-150']);
  });

  it('goes with what it is about', () => {
    const { p, v, area } = stage();
    const q = follow(p, v, area, looked([0, 5]));
    const { effectId } = area as { effectId: ID };
    const c = q.clips[v];
    expect(told({ ...c, ...removeEffect(c, effectId) })).toEqual([]);
    expect(Object.keys(removeEffect(c, effectId).keyframes!)).toEqual([]);
    // One that hides nothing, or that does not move any more, leaves nothing to look at.
    expect(told({ ...c, effects: c.effects.map((e) => ({ ...e, enabled: false })) })).toEqual([]);
    expect(told({ ...c, keyframes: { [doubtPath(area)]: c.keyframes[doubtPath(area)] } })).toEqual([]);

    const masked = follow(p, v, { kind: 'mask', id: v }, looked([0, 5])).clips[v];
    expect(told(masked)).toEqual(['lost 90-120']);
    expect(Object.keys(withoutMask(masked).keyframes!)).toEqual([]);
    const slow = applyEdits(q, setSpeed(applyEdits(p, [{ op: 'updateClip', id: v, patch: masked }]), [v], 2));
    expect(told(slow.clips[v])).toEqual(['lost 45-60']);
  });

  it('is read by the builds there are: they keep a path they do not know', () => {
    const { p, v, area } = stage();
    const before = layoutOfProject(p);
    expect(layoutOfProject(follow(p, v, area, looked([0, 5])))).toBe(before);
    for (const goal of [area, { kind: 'mask' }, { kind: 'clip' }] as const)
      expect(isDoubtPath(doubtPath(goal))).toBe(true);
    for (const path of ['x', 'mask:x', 'fx:one:x', 'opacity']) expect(isDoubtPath(path)).toBe(false);
  });
});
