import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  type Clip,
  type Edit,
  type ID,
  type PathStep,
  type Project,
  ProjectStore,
  animated,
  applyEdits,
  changeFrameRate,
  clipEnd,
  followPath,
  followStretch,
  freezeFrame,
  fxPath,
  hideArea,
  hideThereToo,
  isHiding,
  resolveFrame,
  setRamp,
  setSpeed,
  slipClips,
  sourceTimeAt,
  splitClips,
  trimClips,
} from '../src';
import { addClip, fixture } from './helpers';

/** What moves by a sixtieth of the picture from one frame of the file to the next, and more: a car, a runner. */
const way = (t: number): number => 0.5 + 0.3 * Math.sin(2 * Math.PI * 0.55 * t);

/** The last frame of a file of `rate` frames a second that has begun by the second `t`. */
const picture = (t: number, rate: number): number => Math.floor((t + 0.002) * rate) / rate;

/** The path as the engine gives it for the part of the file it is asked for: one step for each of its frames. */
const looked = ({ from, to }: { from: number; to: number }, rate: number): PathStep[] => {
  const out: PathStep[] = [];
  for (let n = Math.floor((from + 0.002) * rate); n <= (to + 0.002) * rate; n++)
    out.push({ t: n / rate, x: way(n / rate), y: 0.5, size: 1, turn: 0, sure: true });
  return out;
};

/** Two clips of one file, and in the first the thing is hidden and followed. */
function hidden(rate = 30, init: Partial<Clip> = {}): { p: Project; id: ID; effectId: ID; next: ID } {
  const f = fixture();
  const file = { ...f.asset, fps: rate };
  const a = addClip({ ...f.p, assets: { [file.id]: file } }, f.v1.id, 0, 90, { sourceIn: 3, ...init });
  const b = addClip(a.p, f.v1.id, 90, 90, { sourceIn: 20 });
  const { id } = a.clip;
  const x = way(picture(sourceTimeAt(a.clip, 40, b.p), rate));
  const h = hideArea(b.p, id, 40, { area: { x, y: 0.5, w: 0.1, h: 0.2 } });
  const p = applyEdits(b.p, h.edits);
  return { p: follow(p, id, h.effectId!, 40, rate), id, effectId: h.effectId!, next: b.clip.id };
}
function follow(p: Project, id: ID, effectId: ID, frame: number, rate: number): Project {
  const goal = { kind: 'area', id, effectId } as const;
  const plan = followPath(p, id, looked(followStretch(p, id, goal, frame)!, rate), goal, frame);
  expect(plan.why).toBeNull();
  return applyEdits(p, plan.edits);
}

/** How far a hidden area is from what it hides, at the worst of all frames, in pixels of a film 1920 wide. */
function off(p: Project, rate = 30): number {
  let most = 0;
  const end = Math.max(...Object.values(p.clips).map(clipEnd));
  for (let frame = 0; frame < end; frame++)
    for (const layer of resolveFrame(p, frame).layers)
      for (const l of layer.kind === 'transition' ? [layer.a, layer.b] : [layer.layer]) {
        const fx = l?.clip.effects.find(isHiding);
        if (!l || !fx) continue;
        const t = Math.min(l.sourceTime, 60 - 1 / rate);
        const x = animated(l.clip, fxPath(fx.id, 'x'), l.localFrame, fx.params.x as number);
        // Where one picture gives way to the next in that very moment, either is right.
        const at = [t - 1e-6, t + 1e-6].map((moment) => Math.abs(x - way(picture(moment, rate))));
        most = Math.max(most, Math.min(...at) * 1920);
      }
  return most;
}
/** What nobody sees of an area with a soft edge round something that goes 35 pixels a frame. */
const UNSEEN = 5;

describe('what is hidden and followed stays hidden at every frame', () => {
  it('in slow motion, where the picture stands and goes on by jumps', () => {
    for (const rate of [24, 30, 60])
      for (const speed of [0.1, 0.37, 0.5, 1.7])
        expect(off(hidden(rate, { speed }).p, rate), `${rate} at ${speed}`).toBeLessThan(UNSEEN);
    expect(off(hidden(24, { speed: 0.3, reverse: true }).p, 24)).toBeLessThan(UNSEEN);
  });

  it('through a transition, and in a clip that is made longer or slipped afterwards', () => {
    const { p, id, next } = hidden();
    const transIn = { type: 'crossDissolve', duration: 40, params: {} };
    const over = applyEdits(p, [{ op: 'updateClip', id: next, patch: { transIn } }]);
    expect(resolveFrame(over, 105).layers[0].kind).toBe('transition');
    expect(off(over)).toBeLessThan(UNSEEN);
    const alone = applyEdits(p, [{ op: 'removeClip', id: next }]);
    const longer = applyEdits(alone, trimClips(alone, [id], 'end', 25));
    expect(longer.clips[id].duration).toBe(115);
    expect(off(longer)).toBeLessThan(UNSEEN);
    expect(off(applyEdits(alone, slipClips(alone, [id], 20)))).toBeLessThan(UNSEEN);
  });

  it('through a transition longer than what is looked at anyway', () => {
    const { p, id, effectId, next } = hidden();
    const transIn = { type: 'crossDissolve', duration: 90, params: {} };
    const over = applyEdits(p, [{ op: 'updateClip', id: next, patch: { transIn } }]);
    expect(off(follow(over, id, effectId, 40, 30))).toBeLessThan(UNSEEN);
  });

  it('is told of nothing beyond the ends of the clip', () => {
    const { p, id, effectId } = hidden();
    const goal = { kind: 'area', id, effectId } as const;
    const plan = followPath(p, id, looked({ from: 0, to: 20 }, 30), goal, 40);
    expect([plan.from, plan.to]).toEqual([0, 90]);
    // Something that is only there beyond the end is not there at all.
    expect(followPath(p, id, looked({ from: 6.2, to: 8 }, 30), goal, 40).why).toBe('nothing seen');
  });
});
