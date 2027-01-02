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
  doubtsOf,
  followPath,
  followStretch,
  freezeFrame,
  fxPath,
  hideArea,
  hideThereToo,
  isHiding,
  planAlign,
  resolveFrame,
  setRamp,
  setSpeed,
  slipClips,
  sourceTimeAt,
  splitClips,
  trimClips,
} from '../src';
import { addClip, connect, fixture } from './helpers';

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

  it('in a clip that is lined up by its sound, by a part of a frame and with a clock of its own', () => {
    const { p: one, id, next } = hidden();
    const other = { ...Object.values(one.assets)[0], id: 'other', duration: 60 };
    const p = applyEdits(one, [
      { op: 'addAsset', asset: other },
      { op: 'updateClip', id: next, patch: { assetId: 'other', sourceIn: 0, duration: 600, start: 300 } },
    ]);
    const clock = (file: ID, at: number, rate: number) => ({
      id: file,
      runs: [{ from: 0, to: 60, at, rate }],
      uneven: 0,
      rough: false,
    });
    for (const rate of [1, 1.01]) {
      const { edits, moved } = planAlign(p, {
        clips: [id, next],
        groups: [[clock(p.clips[id].assetId!, 2.0104, rate), clock('other', 0, 1)]],
        speeds: true,
      });
      expect(moved).toEqual([id]);
      expect(off(applyEdits(p, edits)), `a clock of ${rate}`).toBeLessThan(UNSEEN);
    }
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

describe('what is hidden stays on its picture when that is seen at other frames', () => {
  const only = (rate = 30, init: Partial<Clip> = {}) => {
    const { p, next, ...rest } = hidden(rate, init);
    return { p: applyEdits(p, [{ op: 'removeClip', id: next }]), ...rest };
  };
  const RAMP = [
    { m: 3.7, v: 1 },
    { m: 4.6, v: 0.25 },
    { m: 5.6, v: 2 },
  ];

  it('after a change of speed or direction, and on a ramp', () => {
    for (const rate of [24, 30])
      for (const speed of [0.1, 0.37, 0.5, 1.7, 3]) {
        const { p, id } = only(rate);
        expect(off(applyEdits(p, setSpeed(p, [id], speed)), rate), `${rate} at ${speed}`).toBeLessThan(
          UNSEEN,
        );
        const back = applyEdits(p, setSpeed(p, [id], speed, true));
        expect(off(back, rate), `${rate} at ${speed}, backwards`).toBeLessThan(UNSEEN);
      }
    const { p, id } = only();
    const ramped = applyEdits(p, setRamp(p, [id], { ramps: { [id]: RAMP } }));
    expect(ramped.clips[id].ramp).not.toBeNull();
    expect(off(ramped)).toBeLessThan(UNSEEN);
  });

  it('after a change of the frame rate of the project', () => {
    for (const init of [{}, { reverse: true }, { speed: 0.4 }]) {
      const { p } = only(30, init);
      for (const [num, den] of [
        [24, 1],
        [25, 1],
        [30000, 1001],
        [60, 1],
      ])
        expect(off(applyEdits(p, changeFrameRate(p, num, den))), `${num}`).toBeLessThan(2 * UNSEEN);
    }
  });

  it('where it stands still, or goes slowly, with the keyframes it has', () => {
    const { p, id, effectId } = only();
    const path = fxPath(effectId, 'x');
    const slow: Clip['keyframes'] = {
      [path]: [
        { t: 0, v: 0.2, e: 'easeInOut' },
        { t: 90, v: 0.3, e: 'linear' },
      ],
    };
    const q = applyEdits(p, [{ op: 'updateClip', id, patch: { keyframes: slow } }]);
    const [{ patch }] = setSpeed(q, [id], 0.5) as [Extract<Edit, { op: 'updateClip' }>];
    expect(patch.keyframes).toEqual({
      [path]: [
        { t: 0, v: 0.2, e: 'easeInOut' },
        { t: 180, v: 0.3, e: 'linear' },
      ],
    });
  });

  it('in a picture that was frozen, and in another clip of the file at another speed', () => {
    const { p, id, effectId } = only();
    const still = freezeFrame(p, id, 60, 30);
    const alone = applyEdits(p, still.edits);
    const at = still.created[0];
    // The still came without the area, as it does when it was made before that.
    const bare = applyEdits(alone, [{ op: 'updateClip', id: at, patch: { effects: [], keyframes: {} } }]);
    const r = hideThereToo(bare, id, effectId, [at]);
    expect(r.changed).toEqual([at]);
    expect(off(applyEdits(bare, r.edits))).toBeLessThan(UNSEEN);

    const { p: two, id: first, effectId: area, next } = hidden();
    for (const patch of [{ speed: 0.3 }, { ramp: RAMP }, { reverse: true, speed: 0.6 }]) {
      const q = applyEdits(two, [
        { op: 'updateClip', id: next, patch: { sourceIn: 3.7, duration: 40, ...patch } },
      ]);
      expect(off(applyEdits(q, hideThereToo(q, first, area, [next]).edits))).toBeLessThan(UNSEEN);
    }
  });

  it('and is gone through picture by picture in no time worth mentioning, but not for hours of it', () => {
    const { p, id, effectId } = only(30, { duration: 1700 });
    const long = applyEdits(p, setSpeed(p, [id], 0.05));
    expect(long.clips[id].duration).toBe(34000);
    expect(off(long)).toBeLessThan(UNSEEN);
    const path = fxPath(effectId, 'x');
    const hours = { ...p.clips[id], duration: 30_000 };
    const q = { ...p, clips: { [id]: hours } };
    const slower = applyEdits(q, setSpeed(q, [id], 0.05));
    expect(slower.clips[id].duration).toBe(600_000);
    expect(slower.clips[id].keyframes[path]).toHaveLength(p.clips[id].keyframes[path].length);
  });
});

describe('the way of a hidden area and a frame rate that somebody else changes', () => {
  /** Two people in one project. The first has hidden something and had it followed, in two steps. */
  function two() {
    const { p, id, effectId } = hidden();
    const [a, b] = [new ProjectStore(new Y.Doc()), new ProjectStore(new Y.Doc())];
    a.replaceAll({ ...p, clips: { [id]: { ...p.clips[id], keyframes: {} } } });
    connect(a.doc, b.doc);
    a.undoManager.clear();
    a.commit([{ op: 'updateClip', id, patch: { opacity: 0.9 } }]);
    a.commit([{ op: 'updateClip', id, patch: { keyframes: p.clips[id].keyframes } }]);
    return { a, b, id, path: fxPath(effectId, 'x') };
  }

  it('is taken back by whoever made it, and that step alone', () => {
    for (const rate of [24, 25, 60]) {
      const { a, b, id, path } = two();
      b.commit(changeFrameRate(b.root(), rate, 1));
      expect(off(a.get())).toBeLessThan(2 * UNSEEN);
      a.undo();
      expect(a.get().clips[id].keyframes[path], `${rate}`).toBeUndefined();
      expect(a.get().clips[id].opacity).toBe(0.9);
      a.redo();
      expect(off(a.get())).toBeLessThan(2 * UNSEEN);
      expect(b.get()).toEqual(a.get());
    }
  });

  it('is not taken back once somebody has put the area somewhere else', () => {
    const { a, b, id, path } = two();
    b.commit(changeFrameRate(b.root(), 24, 1));
    const { keyframes } = b.get().clips[id];
    const moved = keyframes[path].map((k) => ({ ...k, v: k.v + 0.05 }));
    b.commit([{ op: 'updateClip', id, patch: { keyframes: { ...keyframes, [path]: moved } } }]);
    a.undo();
    expect(a.get().clips[id].keyframes[path]).toEqual(moved);
  });

  it('is on its picture in a clip that was deleted and comes back at the new rate', () => {
    const { a, b, id } = two();
    a.commit([{ op: 'removeClip', id }]);
    b.commit(changeFrameRate(b.root(), 24, 1));
    a.undo();
    expect(a.get().clips[id].duration).toBe(72);
    expect(off(a.get())).toBeLessThan(2 * UNSEEN);
    expect(b.get()).toEqual(a.get());
  });

  it('is on its picture when the other takes the change of rate back', () => {
    const { a, b, id } = two();
    b.commit(changeFrameRate(b.root(), 24, 1));
    // Set at the rate that is taken back, and no part of that step.
    const q = applyEdits(a.get(), [{ op: 'updateClip', id, patch: { keyframes: {} } }]);
    const effectId = q.clips[id].effects[0].id;
    a.commit([
      { op: 'updateClip', id, patch: { keyframes: follow(q, id, effectId, 32, 30).clips[id].keyframes } },
    ]);
    b.undo();
    expect(a.get().settings.fpsNum).toBe(30);
    expect(off(a.get())).toBeLessThan(2 * UNSEEN);
  });
});

describe('the beginning that was not followed', () => {
  it('is still marked as not followed when two frames fall on one', () => {
    for (const reverse of [false, true])
      for (const speed of [0.5, 1, 1.5, 2, 3, 4]) {
        const { p, id, effectId } = hidden();
        const at = applyEdits(p, [{ op: 'updateClip', id, patch: { keyframes: {} } }]);
        const followed = follow(at, id, effectId, 40, 30);
        const fast = applyEdits(followed, setSpeed(followed, [id], speed, reverse));
        // Three seconds of the file before those that were followed.
        const { sourceIn } = fast.clips[id];
        const by = Math.round((3 * 30) / speed);
        const before = [by, -by]
          .map((n) => applyEdits(fast, slipClips(fast, [id], n)))
          .find((q) => q.clips[id].sourceIn < sourceIn)!;
        const c = before.clips[id];
        const shown = Array.from({ length: c.duration }, (_, f) => sourceTimeAt(c, f, before));
        // It was followed from a second before the clip on.
        const unseen = shown.flatMap((t, f) => (t < 2 - 0.1 ? [f] : []));
        expect(unseen.length, `at ${speed}`).toBeGreaterThan(5);
        const lost = doubtsOf(c).filter((d) => d.kind === 'lost');
        for (const f of unseen)
          expect(
            lost.some((d) => f >= d.from && f < d.to),
            `frame ${f} at ${speed}, ${reverse ? 'back' : 'on'}`,
          ).toBe(true);
      }
  });
});

describe('the way of a hidden area and a step that somebody else takes back', () => {
  const RAMP = [
    { m: 3.7, v: 1 },
    { m: 4.6, v: 0.25 },
    { m: 5.6, v: 2 },
  ];
  /** What one of them does to the clip before the other has the area follow in it. */
  const STEPS: Record<string, (p: Project, id: ID) => Edit[]> = {
    'a slip': (p, id) => slipClips(p, [id], 11),
    'another speed': (p, id) => setSpeed(p, [id], 0.5),
    'a turn': (p, id) => setSpeed(p, [id], 1, true),
    'a ramp': (p, id) => setRamp(p, [id], { ramps: { [id]: RAMP } }),
    'a trimmed beginning': (p, id) => trimClips(p, [id], 'start', 20),
    'a cut': (p, id) => splitClips(p, [id], 50).edits,
  };
  /** Somebody does `step` and somebody else follows, in a clip that was `followed` before or not. */
  function two(
    step: (p: Project, id: ID) => Edit[],
    followed: boolean,
    first?: (p: Project, id: ID) => Edit[],
  ) {
    const { p, id, effectId } = hidden();
    const [a, b] = [new ProjectStore(new Y.Doc()), new ProjectStore(new Y.Doc())];
    const only = { ...p.clips[id], ...(!followed && { keyframes: {} }) };
    a.replaceAll({ ...p, clips: { [id]: only } });
    connect(a.doc, b.doc);
    a.undoManager.clear();
    for (const one of first ? [first, step] : [step]) {
      a.undoManager.stopCapturing();
      a.commit(one(a.root(), id));
    }
    const c = b.root().clips[id];
    const frame = c.start + Math.floor(c.duration / 2);
    const x = way(picture(sourceTimeAt(c, frame - c.start, p), 30));
    const effects = c.effects.map((e) => ({ ...e, params: { ...e.params, x } }));
    const still = applyEdits(b.root(), [{ op: 'updateClip', id, patch: { effects, keyframes: {} } }]);
    const { keyframes } = follow(still, id, effectId, frame, 30).clips[id];
    b.commit([{ op: 'updateClip', id, patch: { effects, keyframes } }]);
    /** The clip alone: the other piece of a cut one is not what was followed. */
    const seen = (): Project => ({ ...a.get(), clips: { [id]: a.get().clips[id] } });
    return { a, b, id, seen };
  }

  it('comes back onto its picture when the clip has changed while it was gone', () => {
    for (const [name, step] of Object.entries(STEPS)) {
      if (name === 'a cut') continue;
      // Following is taken back, then somebody else's step, and then it is followed again.
      const one = two(step, false);
      one.b.undo();
      one.a.undo();
      one.b.redo();
      expect(off(one.seen()), `followed again, ${name}`).toBeLessThan(UNSEEN);
      one.a.redo();
      expect(off(one.seen()), `followed again and ${name}`).toBeLessThan(UNSEEN);
      expect(one.b.get()).toEqual(one.a.get());

      // What is hidden is taken out, the other one changes the clip, and it is put back.
      const put = two(step, false);
      put.a.undo();
      const { id, a, b } = put;
      const without: Partial<Clip> = { effects: [], keyframes: {} };
      b.undoManager.stopCapturing();
      b.commit([{ op: 'updateClip', id, patch: without }]);
      expect(a.get().clips[id].keyframes).toEqual({});
      a.undoManager.stopCapturing();
      a.commit(step(a.root(), id));
      b.undo();
      expect(off(put.seen()), `put back after ${name}`).toBeLessThan(UNSEEN);
      b.redo();
      expect(a.get().clips[id].keyframes, name).toEqual({});
      expect(b.get()).toEqual(a.get());
    }
  });

  it('goes along through several steps, back and forth', () => {
    const steps = (p: Project, id: ID): Edit[] => slipClips(p, [id], 11);
    const { a, b, id, seen } = two(steps, true, (p, id) => setSpeed(p, [id], 0.5));
    for (let round = 0; round < 2; round++) {
      for (let n = 0; n < 2; n++) {
        a.undo();
        expect(off(seen()), `undo ${n}, round ${round}`).toBeLessThan(UNSEEN);
      }
      expect(a.get().clips[id].speed).toBe(1);
      for (let n = 0; n < 2; n++) {
        a.redo();
        expect(off(seen()), `redo ${n}, round ${round}`).toBeLessThan(UNSEEN);
      }
    }
    expect(b.get()).toEqual(a.get());
  });

  it('stays on its picture, and on it still when the step is made again', () => {
    for (const [name, step] of Object.entries(STEPS))
      for (const followed of [true, false]) {
        const { a, b, id, seen } = two(step, followed);
        const now = a.get().clips[id];
        expect(off(seen()), name).toBeLessThan(UNSEEN);
        a.undo();
        expect(a.get().clips[id].duration, name).toBe(90);
        // Nothing followed beyond the piece, and it says so.
        const [lost] = doubtsOf(a.get().clips[id]);
        expect(lost?.kind, name).toBe(name === 'a cut' ? 'lost' : undefined);
        const there = { ...a.get().clips[id], duration: lost?.from ?? 90 };
        expect(off({ ...a.get(), clips: { [id]: there } }), name).toBeLessThan(UNSEEN);
        a.redo();
        expect(a.get().clips[id], name).toEqual(now);
        expect(b.get()).toEqual(a.get());
      }
  });
});
