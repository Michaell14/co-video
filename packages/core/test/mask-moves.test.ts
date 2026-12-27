/**
 * Masks that move. What is asked of every edit is that the mask is over the same thing in the picture
 * at the same moment as before, which is why most of these compare what `resolveFrame` hands to the
 * renderer and not the keyframes that are written.
 */
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MASK,
  MASK_KEYS,
  ProjectStore,
  applyEdits,
  baseValue,
  changeFrameRate,
  clearKeyframes,
  evalKeyframes,
  freezeFrame,
  makeCompound,
  makeEffect,
  maskAt,
  maskKeyOf,
  maskPath,
  parseProjectFile,
  pasteClips,
  resolveFrame,
  rippleTrim,
  serializeProject,
  setRamp,
  setSpeed,
  slipClips,
  sourceTimeAt,
  splitClips,
  takeApart,
  toggleKeyframe,
  trimClips,
  withoutMask,
  writeProp,
} from '../src';
import type { Clip, ClipLayer, Easing, Edit, FrameDesc, ID, Keyframe, Mask, Project } from '../src';
import { addClip, fixture } from './helpers';

const mask: Mask = { ...DEFAULT_MASK, type: 'ellipse', x: 0.3, y: 0.4, w: 0.2, h: 0.3, rotation: 0 };
const line = (a: number, b: number, e: Easing = 'linear', from = 0, to = 90): Keyframe[] => [
  { t: from, v: a, e },
  { t: to, v: b, e: 'linear' },
];
/** A mask that goes across, grows and turns, all in its own time. */
const moving: Clip['keyframes'] = {
  'mask:x': line(0.2, 0.8),
  'mask:y': line(0.3, 0.6, 'easeIn', 10, 70),
  'mask:w': line(0.2, 0.4, [0.2, 0.1, 0.6, 0.9]),
  'mask:h': [
    { t: 20, v: 0.2, e: 'hold' },
    { t: 50, v: 0.5, e: 'linear' },
    { t: 80, v: 0.3, e: 'linear' },
  ],
  'mask:rotation': line(0, 45),
  opacity: line(0, 1),
};

/** A film of 90 frames from the second 10 on, with a mask that moves, at frame 30 of V1. */
function one(init: Partial<Clip> = {}): { p: Project; id: ID } {
  const f = fixture();
  const { p, clip } = addClip(f.p, f.v1.id, 30, 90, { sourceIn: 10, mask, keyframes: moving, ...init });
  return { p, id: clip.id };
}

/** The picture of the file on screen at `frame`, however deep it is in compound clips. */
function shown(p: Project, frame: number): ClipLayer | null {
  const find = (d: FrameDesc): ClipLayer | null => {
    for (const l of d.layers) {
      if (l.kind !== 'clip') continue;
      if (l.layer.clip.assetId) return l.layer;
      const inside = l.layer.inner && find(l.layer.inner);
      if (inside) return inside;
    }
    return null;
  };
  return find(resolveFrame(p, frame));
}

/** What the mask was at each second of the file in the project `one`. */
const { p: ONE, id: ONE_ID } = one();
const atSecond = (s: number): Mask =>
  // Seconds come back with their last bits off, and a value that is held jumps on a whole frame.
  maskAt(ONE.clips[ONE_ID], Math.round((s - 10) * 30e6) / 1e6)!;

/** That the mask is where it was over the picture that is shown, on every frame of `from`…`to`. */
function follows(p: Project, from: number, to: number, places = 6, seen = 0): void {
  for (let f = from; f < to; f++) {
    const layer = shown(p, f);
    if (!layer) continue;
    seen++;
    const want = atSecond(layer.sourceTime);
    for (const key of MASK_KEYS) expect(layer.mask![key], `${key} at ${f}`).toBeCloseTo(want[key], places);
  }
  expect(seen).toBeGreaterThan(5);
}
const after = (p: Project, edits: Edit[]): Project => applyEdits(p, edits);

describe('a mask at a frame', () => {
  it('has each of its settings where the keyframes say, and the others as they are', () => {
    const { p, id } = one();
    for (const t of [-5, 0, 15, 49, 50, 89, 200]) {
      const at = maskAt(p.clips[id], t)!;
      for (const key of MASK_KEYS) expect(at[key]).toBe(evalKeyframes(moving[maskPath(key)], t));
      expect(at).toMatchObject({
        type: 'ellipse',
        feather: mask.feather,
        invert: mask.invert,
        radius: mask.radius,
      });
    }
    // The clip itself is not touched by asking.
    expect(p.clips[id].mask).toEqual(mask);
  });

  it('is the one of the clip while it does not move, and none without one, whatever the keyframes say', () => {
    const { p, id } = one({
      keyframes: { opacity: moving.opacity, 'mask:x': [], 'mask:feather': line(0, 1) },
    });
    expect(maskAt(p.clips[id], 40)).toBe(p.clips[id].mask);
    expect(maskAt({ ...p.clips[id], mask: null, keyframes: moving }, 40)).toBeNull();
    expect(resolveFrame(p, 40).layers.map((l) => l.kind === 'clip' && l.layer.mask)).toEqual([mask]);
  });

  it('knows its own paths and no others', () => {
    expect(MASK_KEYS.map((k) => maskKeyOf(maskPath(k)))).toEqual([...MASK_KEYS]);
    for (const path of ['x', 'mask', 'mask:', 'mask:feather', 'mask:type', 'fx:mask:x', 'Mask:x'])
      expect(maskKeyOf(path), path).toBeNull();
  });
});

describe('setting a mask that moves', () => {
  it('writes a keyframe where there are some and the mask itself where there are none', () => {
    const { p, id } = one({ keyframes: { 'mask:x': line(0.2, 0.8) } });
    const c = p.clips[id];
    const x = { ...c, ...writeProp(c, 'mask:x', 0.9, 45) };
    expect(x.mask).toEqual(mask);
    expect(x.keyframes['mask:x'].map((k) => [k.t, k.v])).toEqual([
      [0, 0.2],
      [45, 0.9],
      [90, 0.8],
    ]);
    const w = { ...c, ...writeProp(c, 'mask:w', 0.7, 45) };
    expect(w.mask).toEqual({ ...mask, w: 0.7 });
    expect(w.keyframes).toEqual(c.keyframes);
    expect(Object.keys(w)).toEqual(Object.keys(c));
  });

  it('puts in the first keyframe, takes out the last with the value it had, and all of them at once', () => {
    const { p, id } = one({ keyframes: {} });
    const c = p.clips[id];
    expect(baseValue(c, 'mask:x')).toBe(0.3);
    expect(baseValue({ ...c, mask: null }, 'mask:x')).toBeUndefined();
    const on = { ...c, ...toggleKeyframe(c, 'mask:x', 12, 0.5) };
    expect(maskAt(on, 80)!.x).toBe(0.5);
    const off = { ...on, ...toggleKeyframe(on, 'mask:x', 12, 0.5) };
    expect([off.keyframes, off.mask]).toEqual([{}, { ...mask, x: 0.5 }]);
    const moves = { ...c, keyframes: moving };
    const still = { ...moves, ...clearKeyframes(moves, 'mask:x', maskAt(moves, 45)!.x) };
    expect(still.mask!.x).toBeCloseTo(0.5, 9);
    expect(still.keyframes['mask:x']).toBeUndefined();
    expect(Object.keys(still)).toEqual(Object.keys(c));
    // No mask comes of a value for one that is not there.
    expect(writeProp({ ...c, mask: null }, 'mask:x', 0.5, 0)).toEqual({});
  });

  it('is taken off with its keyframes, and with no others', () => {
    const { p, id } = one();
    expect(withoutMask(p.clips[id])).toEqual({ mask: null, keyframes: { opacity: moving.opacity } });
  });
});

describe('a mask that moves stays on what it is on', () => {
  it('when its clip is cut, trimmed, copied and moved', () => {
    const { p, id } = one();
    follows(p, 30, 120);
    const cut = after(p, splitClips(p, [id], 71).edits);
    expect(Object.keys(cut.clips)).toHaveLength(2);
    follows(cut, 30, 120);
    follows(after(p, trimClips(p, [id], 'start', 25)), 55, 120);
    follows(after(p, trimClips(p, [id], 'end', -25)), 30, 95);
    follows(after(p, rippleTrim(p, [id], 'start', 25).edits), 30, 95);
    follows(after(p, trimClips(p, [id], 'start', -20)), 10, 120);
    follows(after(p, pasteClips(p, [p.clips[id]], 400).edits), 400, 490);
  });

  it('when it is made faster and slower, by one speed or a ramp', () => {
    const { p, id } = one({ keyframes: { ...moving, 'mask:h': line(0.2, 0.5) } });
    const close = (q: Project): void => {
      const c = Object.values(q.clips)[0];
      for (let f = c.start; f < c.start + c.duration; f++) {
        const layer = shown(q, f)!;
        // Keyframes stand on whole frames, so half a frame of the way is lost at each of them.
        const slack = 0.02 * Math.max(1, c.speed);
        expect(Math.abs(layer.mask!.x - atSecond(layer.sourceTime).x), `x at ${f}`).toBeLessThan(slack);
      }
    };
    for (const speed of [0.25, 0.5, 1.7, 3]) close(after(p, setSpeed(p, [id], speed)));
    const ramp = [
      { m: 10, v: 1 },
      { m: 11, v: 3 },
      { m: 12.5, v: 0.5 },
    ];
    const ramped = after(p, setRamp(p, [id], { ramps: { [id]: ramp } }));
    expect(ramped.clips[id].duration).not.toBe(90);
    // Between two keyframes the way is straight in time, and time bends on a ramp: at them it is right.
    for (const [path, kfs] of Object.entries(moving).filter(([path]) => maskKeyOf(path)))
      for (const [i, k] of ramped.clips[id].keyframes[path === 'mask:h' ? 'mask:x' : path].entries())
        expect(sourceTimeAt(ramped.clips[id], k.t, ramped)).toBeCloseTo(
          10 + (path === 'mask:h' ? moving['mask:x'] : kfs)[i].t / 30,
          1,
        );
  });

  it('when it plays backwards, and comes back when that is taken off', () => {
    const { p, id } = one();
    const back = after(p, setSpeed(p, [id], 1, true));
    expect(back.clips[id].reverse).toBe(true);
    follows(back, 30, 120);
    // Everything else on the clip goes by the timeline, as it always has.
    expect(back.clips[id].keyframes.opacity).toEqual(moving.opacity);
    follows(after(back, splitClips(back, [id], 66).edits), 30, 120);
    follows(after(back, trimClips(back, [id], 'start', 25)), 55, 120);
    const forth = after(back, setSpeed(back, [id], 1, false));
    follows(forth, 30, 120);
    // At another speed at the same time.
    const fast = after(p, setSpeed(p, [id], 3, true));
    expect(fast.clips[id].duration).toBe(30);
    for (const [key, kfs] of Object.entries(fast.clips[id].keyframes))
      if (maskKeyOf(key))
        for (const k of kfs) {
          const s = sourceTimeAt(fast.clips[id], k.t, fast);
          const [want, next] = [atSecond(s), atSecond(s + 0.05)];
          const near = Math.min(Math.abs(k.v - want[maskKeyOf(key)!]), Math.abs(k.v - next[maskKeyOf(key)!]));
          expect(near, `${key} ${k.t}`).toBeLessThan(0.05 * (key === 'mask:rotation' ? 45 : 1));
        }
  });

  it('when it goes backwards from a ramp', () => {
    const { p, id } = one();
    const ramp = [
      { m: 10, v: 1 },
      { m: 13, v: 1.0001 },
    ];
    const ramped = after(p, setRamp(p, [id], { ramps: { [id]: ramp } }));
    const back = after(ramped, setSpeed(ramped, [id], 1, true));
    expect(back.clips[id]).toMatchObject({ reverse: true, ramp: null });
    follows(back, 30, 120, 2);
  });

  it('when another stretch of the file is put under the clip', () => {
    for (const [init, delta] of [
      [{}, 24],
      [{}, -17],
      [{ speed: 2 }, 8],
      [{ reverse: true }, 12],
    ] as [Partial<Clip>, number][]) {
      const { p, id } = one(init);
      const q = after(p, slipClips(p, [id], delta));
      expect(q.clips[id].sourceIn).not.toBe(p.clips[id].sourceIn);
      const was = new Map<number, Mask>();
      for (let f = -60; f < 150; f++) {
        const s = Math.round(sourceTimeAt(p.clips[id], f, p) * 1000);
        was.set(s, maskAt(p.clips[id], f)!);
      }
      for (let f = 0; f < 90; f++) {
        const s = Math.round(sourceTimeAt(q.clips[id], f, q) * 1000);
        const now = maskAt(q.clips[id], f)!;
        for (const key of MASK_KEYS) expect(now[key], `${key} at ${f}`).toBeCloseTo(was.get(s)![key], 6);
      }
      // What goes by the timeline stays.
      expect(q.clips[id].keyframes.opacity).toEqual(moving.opacity);
    }
    // A clip that has neither is written as it always was.
    const { p, id } = one({ keyframes: { opacity: moving.opacity } });
    expect(slipClips(p, [id], 9)).toEqual([{ op: 'updateClip', id, patch: { sourceIn: 10.3 } }]);
  });

  it('when a frame of it is held', () => {
    const { p, id } = one();
    const q = after(p, freezeFrame(p, id, 75, 20).edits);
    const held = Object.values(q.clips).find((c) => c.freeze)!;
    expect(held.keyframes).toEqual({});
    for (const f of [75, 80, 94]) expect(shown(q, f)!.mask).toEqual(maskAt(p.clips[id], 45));
    follows(q, 95, 140);
  });

  it('in a compound clip, one inside another, and when it is taken apart', () => {
    const { p, id } = one();
    const NOW = 1;
    const pack = (q: Project, ids: ID[]): { q: Project; clip: ID } => {
      const made = makeCompound(q, ids, { now: NOW });
      if ('refused' in made) throw new Error(made.refused);
      const r = after(q, made.edits);
      return { q: r, clip: Object.values(r.clips).find((c) => c.seqId && c.type === 'video')!.id };
    };
    const once = pack(p, [id]);
    follows(once.q, 30, 120);
    const twice = pack(once.q, [once.clip]);
    follows(twice.q, 30, 120);
    follows(after(twice.q, splitClips(twice.q, [twice.clip], 64).edits), 30, 120);
    const apart = takeApart(once.q, once.clip);
    if ('refused' in apart) throw new Error(apart.refused);
    follows(after(once.q, apart.edits), 30, 120);
  });

  it('when the frame rate of the project changes', () => {
    const { p } = one({ keyframes: { 'mask:x': line(0.2, 0.8), 'mask:y': line(0.3, 0.6) } });
    for (const [num, den] of [
      [60, 1],
      [24, 1],
    ]) {
      const q = after(p, changeFrameRate(p, num, den));
      const c = Object.values(q.clips)[0];
      for (let f = c.start; f < c.start + c.duration; f++) {
        const layer = shown(q, f)!;
        expect(layer.mask!.x).toBeCloseTo(atSecond(layer.sourceTime).x, 3);
      }
    }
  });
});

describe('a mask that moves in the shared document', () => {
  it('is what everybody else has, after an edit to one of its keyframes too, and what a file gives back', () => {
    const { p, id } = one();
    const [a, b] = [new ProjectStore(), new ProjectStore()];
    a.replaceAll(p);
    const send = (): void => Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), 'remote');
    send();
    expect(b.get().clips[id]).toEqual(p.clips[id]);
    a.commit([{ op: 'updateClip', id, patch: writeProp(a.get().clips[id], 'mask:x', 0.55, 33) }]);
    send();
    expect(b.get().clips[id].keyframes['mask:x']).toHaveLength(3);
    expect(b.get().clips[id]).toEqual(a.get().clips[id]);
    expect(parseProjectFile(serializeProject(a.root()))!.clips[id]).toEqual(a.get().clips[id]);
  });

  it('keeps a move of one person and the size another sets at the same time', () => {
    const { p, id } = one({ keyframes: {} });
    const [a, b] = [new ProjectStore(), new ProjectStore()];
    a.replaceAll(p);
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), 'remote');
    a.commit([{ op: 'updateClip', id, patch: { keyframes: { 'mask:x': line(0.1, 0.9) } } }]);
    b.commit([{ op: 'updateClip', id, patch: writeProp(b.get().clips[id], 'mask:w', 0.6, 0) }]);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc), 'remote');
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), 'remote');
    for (const s of [a, b]) {
      expect(s.get().clips[id].mask).toEqual({ ...mask, w: 0.6 });
      expect(s.get().clips[id].keyframes).toEqual({ 'mask:x': line(0.1, 0.9) });
    }
  });
});

it('a hidden area is carried like a mask, and keyframes of other effects go by the timeline', () => {
  const hidden = { ...makeEffect('hideArea')!, id: 'h' };
  const blur = { ...makeEffect('gaussianBlur')!, id: 'b' };
  const { p, id } = one({
    effects: [blur, hidden],
    keyframes: { 'fx:h:x': line(0.2, 0.8), 'fx:b:radius': line(0, 9) },
  });
  const back = after(p, setSpeed(p, [id], 1, true)).clips[id];
  for (const t of [0, 30, 89])
    expect(evalKeyframes(back.keyframes['fx:h:x'], t)).toBeCloseTo(
      evalKeyframes(p.clips[id].keyframes['fx:h:x'], 89 - t),
      9,
    );
  expect(back.keyframes['fx:b:radius']).toEqual(line(0, 9));
  const slipped = after(p, slipClips(p, [id], 10)).clips[id];
  expect(evalKeyframes(slipped.keyframes['fx:h:x'], 20)).toBeCloseTo(
    evalKeyframes(p.clips[id].keyframes['fx:h:x'], 30),
    9,
  );
  expect(slipped.keyframes['fx:b:radius']).toEqual(line(0, 9));
});
