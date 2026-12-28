import { describe, expect, it } from 'vitest';
import {
  EFFECTS,
  FACE,
  HIDE_AREA,
  applyEdits,
  clipsOnTrack,
  defaultParams,
  evalKeyframes,
  getEffectDef,
  hiddenAt,
  hideArea,
  hideOverAll,
  hideThereToo,
  makeClip,
  makeCompound,
  makeEffect,
  moveHidden,
  outOfPicture,
  resolveParams,
  setSpeed,
  shownElsewhere,
  sourceTimeAt,
  splitClips,
  tracksOf,
  viewOf,
} from '../src';
import type { Clip, EffectInstance, ID, Keyframe, PassContext, Project, ResolvedParams } from '../src';
import { addClip, fixture } from './helpers';

const line = (a: number, b: number, to = 100): Keyframe[] => [
  { t: 0, v: a, e: 'linear' },
  { t: to, v: b, e: 'linear' },
];
function one(init: Partial<Clip> = {}): { p: Project; id: ID; f: ReturnType<typeof fixture> } {
  const f = fixture();
  const { p, clip } = addClip(f.p, f.v1.id, 0, 100, { sourceIn: 5, ...init });
  return { p, id: clip.id, f };
}
const area = { x: 0.3, y: 0.4, w: 0.1, h: 0.2 };
const hidden = (p: Project, id: ID, more = {}): { q: Project; fx: ID } => {
  const r = hideArea(p, id, 0, { area, ...more });
  return { q: applyEdits(p, r.edits), fx: r.effectId! };
};
const fxOf = (p: Project, id: ID): EffectInstance => p.clips[id].effects.find((e) => e.type === HIDE_AREA)!;

describe('hiding an area of a clip', () => {
  it('puts it where it was drawn, before the other effects, with what was asked for', () => {
    const blur = makeEffect('gaussianBlur')!;
    const { p, id } = one({ effects: [blur] });
    const { q } = hidden(p, id, { style: 'solid', shape: 'rect', strength: 7 });
    expect(q.clips[id].effects.map((e) => e.type)).toEqual([HIDE_AREA, 'gaussianBlur']);
    expect(fxOf(q, id)).toMatchObject({
      enabled: true,
      params: {
        x: 0.3,
        y: 0.4,
        w: 0.1,
        h: 0.2,
        turn: 0,
        style: 'solid',
        shape: 'rect',
        strength: 1,
        soft: 0,
      },
    });
    // Every setting is one of the effect, and nothing else of the clip changes.
    expect(Object.keys(fxOf(q, id).params).sort()).toEqual(
      Object.keys(defaultParams(getEffectDef(HIDE_AREA)!.params)).sort(),
    );
    expect({ ...q.clips[id], effects: [] }).toEqual({ ...p.clips[id], effects: [] });
  });

  it('hides something at once, also when it is picked from the library', () => {
    const { p, id } = one();
    const r = hideArea(p, id, 0);
    const q = applyEdits(p, r.edits);
    expect(hiddenAt(q, q.clips[id], r.effectId!, 0)).toMatchObject(
      Object.fromEntries(Object.entries(FACE).map(([k, v]) => [k, expect.closeTo(v, 9)])),
    );
    const { w, h, soft, strength } = makeEffect(HIDE_AREA)!.params as Record<string, number>;
    expect([w > 0.1, h > 0.1, soft, strength > 0]).toEqual([true, true, 0, true]);
    // Without strength the control would be off, and at its lowest nobody is known either.
    expect(getEffectDef(HIDE_AREA)!.neutral).toBeUndefined();
  });

  it('says why it did not: a locked track, a clip without a picture, a place beside the picture', () => {
    const { p, id, f } = one();
    const locked = applyEdits(p, [{ op: 'updateTrack', id: f.v1.id, patch: { locked: true } }]);
    const nothing = { edits: [], clipId: null, effectId: null };
    expect(hideArea(locked, id, 0)).toEqual({ ...nothing, why: 'locked' });
    expect(hideArea(p, 'nobody', 0)).toEqual({ ...nothing, why: 'no picture' });
    for (const type of ['audio', 'text', 'shape'] as const) {
      const clip = makeClip(type, f.v2.id, { start: 0, duration: 9 });
      expect(hideArea(applyEdits(p, [{ op: 'addClip', clip }]), clip.id, 0).why, type).toBe('no picture');
    }
    const small = one({ scaleX: 0.4, scaleY: 0.4 });
    expect(hideArea(small.p, small.id, 0, { area: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 } }).why).toBe('outside');
    expect(hideArea(small.p, small.id, 0, { area: { x: 0.28, y: 0.5, w: 0.1, h: 0.1 } }).why).toBeNull();
    expect(hideArea(p, id, 0, { area: { x: 0.5, y: 1.2, w: 0.1, h: 0.1 } }).why).toBe('outside');
    // Turned by half a right angle, its corner reaches into the picture.
    const turned = one({ rotation: 45, scaleX: 0.5, scaleY: 0.5 });
    const [x, y] = outOfPicture(turned.p, turned.p.clips[turned.id], 0, [-0.1, 0.5]);
    expect(hideArea(turned.p, turned.id, 0, { area: { x, y, w: 0.01, h: 0.4 } }).why).toBeNull();
    expect(hideArea(turned.p, turned.id, 0, { area: { x, y, w: 0.01, h: 0.05 } }).why).toBe('outside');
  });

  it('is dragged at the frame it is seen at: a keyframe where it moves, all along the clip where it does not', () => {
    const { p, id } = one();
    const { q, fx } = hidden(p, id);
    const moves = applyEdits(q, [
      { op: 'updateClip', id, patch: { keyframes: { [`fx:${fx}:x`]: line(0.3, 0.8) } } },
    ]);
    const patch = moveHidden(moves, moves.clips[id], fx, 50, { x: 0.6, y: 0.5, w: 0.2, h: 0.2 });
    const r = applyEdits(moves, [{ op: 'updateClip', id, patch }]);
    expect(r.clips[id].keyframes[`fx:${fx}:x`].map((k) => [k.t, k.v])).toEqual([
      [0, 0.3],
      [50, expect.closeTo(0.6, 9)],
      [100, 0.8],
    ]);
    const now = fxOf(r, id).params as Record<string, number>;
    expect([now.x, now.y, now.w, now.h]).toEqual([0.3, 0.5, 0.2, 0.2].map((v) => expect.closeTo(v, 9)));
    expect(moveHidden(moves, moves.clips[id], 'nobody', 50, area)).toEqual({});
  });
});

describe('hiding an area of the film', () => {
  const layers = (p: Project): string[] =>
    tracksOf(p).video.map((t) =>
      clipsOnTrack(p, t.id)
        .map((c) => c.type)
        .join('+'),
    );

  it('lies over everything, or under the titles over the pictures, for the stretch that was asked for', () => {
    const { p, f } = one();
    const text = makeClip('text', f.v2.id, { start: 20, duration: 30 });
    const t = applyEdits(p, [{ op: 'addClip', clip: text }]);
    const all = applyEdits(t, hideOverAll(t, 10, 60, { area }).edits);
    expect(layers(all)).toEqual(['video', 'text', 'adjustment']);
    const seen = hideOverAll(t, 10, 60, { area, titles: 'seen', style: 'solid' });
    const under = applyEdits(t, seen.edits);
    expect(layers(under)).toEqual(['video', 'adjustment', 'text']);
    expect(under.clips[seen.clipId!]).toMatchObject({ start: 10, duration: 50, name: 'Hidden area' });
    expect(fxOf(under, seen.clipId!)).toMatchObject({
      id: seen.effectId,
      params: { ...area, style: 'solid' },
    });
    expect(hiddenAt(under, under.clips[seen.clipId!], seen.effectId!, 20)).toMatchObject(
      Object.fromEntries(Object.entries(area).map(([k, v]) => [k, expect.closeTo(v, 9)])),
    );
    // Nothing that was there is moved or cut.
    for (const c of Object.values(t.clips)) expect(under.clips[c.id]).toEqual(c);
  });

  it('is over the highest picture, wherever titles lie, and takes a track that is free only when it is there', () => {
    const { p, f } = one();
    // A title under the picture of V2, and nothing above it.
    const q = applyEdits(p, [
      { op: 'addClip', clip: makeClip('text', f.v1.id, { start: 200, duration: 50 }) },
      { op: 'addClip', clip: makeClip('video', f.v2.id, { assetId: 'asset1', start: 200, duration: 50 }) },
    ]);
    const r = applyEdits(q, hideOverAll(q, 200, 250, { titles: 'seen' }).edits);
    expect(tracksOf(r).video).toHaveLength(3);
    expect(clipsOnTrack(r, tracksOf(r).video[2].id).map((c) => c.type)).toEqual(['adjustment']);
    // V2 is free there and is the highest, so it is used, unless it is hidden or locked.
    const free = applyEdits(p, hideOverAll(p, 0, 50).edits);
    expect(tracksOf(free).video).toHaveLength(2);
    for (const patch of [{ hidden: true }, { locked: true }]) {
      const s = applyEdits(p, [{ op: 'updateTrack', id: f.v2.id, patch }]);
      const made = applyEdits(s, hideOverAll(s, 0, 50).edits);
      expect(tracksOf(made).video).toHaveLength(3);
    }
  });
});

describe('what is hidden in one clip and seen in others', () => {
  it('is told, on every timeline, and not of the pieces of the clip that hide it too', () => {
    const { p, id, f } = one();
    const more = addClip(p, f.v1.id, 200, 50, { sourceIn: 7 });
    const other = makeClip('video', f.v2.id, { assetId: 'another', start: 0, duration: 9 });
    const sound = makeClip('audio', f.a1.id, { assetId: 'asset1', start: 0, duration: 9 });
    const inside = addClip(more.p, f.v1.id, 400, 50);
    const q = applyEdits(inside.p, [
      { op: 'addClip', clip: other },
      { op: 'addClip', clip: sound },
    ]);
    const made = makeCompound(q, [inside.clip.id], { now: 1 });
    if ('refused' in made) throw new Error(made.refused);
    const { q: r, fx } = hidden(applyEdits(q, made.edits), id);
    expect(shownElsewhere(r, id, fx).sort()).toEqual([more.clip.id, inside.clip.id].sort());
    const cut = applyEdits(r, splitClips(r, [id], 40).edits);
    expect(shownElsewhere(cut, id, fx)).toHaveLength(2);
    // Switched off, it hides nothing there either.
    const [piece] = Object.values(cut.clips).filter((c) => c.start === 40 && c.type === 'video');
    const off = piece.effects.map((e) => ({ ...e, enabled: false }));
    const shows = applyEdits(cut, [{ op: 'updateClip', id: piece.id, patch: { effects: off } }]);
    expect(shownElsewhere(shows, id, fx)).toContain(piece.id);
    expect(shownElsewhere(r, id, 'nobody')).toEqual([]);
    expect(viewOf(r, made.seq).clips[inside.clip.id]).toBeDefined();
  });

  it('is hidden there too, at the same moments of the file, and only where that can be changed', () => {
    const { p, id, f } = one();
    // The file from second 6 on, forwards at twice the speed and backwards.
    const a = addClip(p, f.v1.id, 200, 40, { sourceIn: 6, speed: 2, effects: [makeEffect('mirror')!] });
    const b = addClip(a.p, f.v1.id, 300, 60, { sourceIn: 6, reverse: true });
    const c = addClip(b.p, f.v2.id, 0, 60, { sourceIn: 6 });
    const { q, fx } = hidden(c.p, id);
    const path = `fx:${fx}:x`;
    const r = applyEdits(q, [
      { op: 'updateClip', id, patch: { keyframes: { [path]: line(0.2, 0.7), opacity: line(0, 1) } } },
      { op: 'updateTrack', id: f.v2.id, patch: { locked: true } },
    ]);
    const done = hideThereToo(r, id, fx, [id, a.clip.id, b.clip.id, c.clip.id, 'elsewhere']);
    expect(done.changed).toEqual([a.clip.id, b.clip.id]);
    expect(done.left).toEqual([c.clip.id, 'elsewhere']);
    const s = applyEdits(r, done.edits);
    expect(shownElsewhere(s, id, fx)).toEqual([c.clip.id]);
    for (const at of [a.clip.id, b.clip.id]) {
      const now = s.clips[at];
      expect(now.effects[0]).toEqual(fxOf(s, id));
      expect(now.keyframes.opacity).toBeUndefined();
      for (let t = 0; t < now.duration; t++) {
        const second = sourceTimeAt(now, t, s);
        const want = evalKeyframes(r.clips[id].keyframes[path], (second - 5) * 30);
        expect(evalKeyframes(now.keyframes[path], t), `${at} ${t}`).toBeCloseTo(want, 6);
      }
    }
    expect(s.clips[a.clip.id].effects.map((e) => e.type)).toEqual([HIDE_AREA, 'mirror']);
    // Once more replaces what was there and puts no second one beside it.
    expect(applyEdits(s, hideThereToo(s, id, fx, done.changed).edits).clips[a.clip.id].effects).toHaveLength(
      2,
    );
    expect(hideThereToo(r, id, 'nobody', [a.clip.id]).edits).toEqual([]);
  });

  it('stays hidden in what is cut out of the clip and made faster afterwards', () => {
    const { p, id } = one();
    const { q, fx } = hidden(p, id);
    const r = applyEdits(q, [
      { op: 'updateClip', id, patch: { keyframes: { [`fx:${fx}:x`]: line(0.2, 0.7) } } },
    ]);
    const fast = applyEdits(r, setSpeed(r, [id], 2));
    const cut = applyEdits(fast, splitClips(fast, [id], 25).edits);
    for (const c of Object.values(cut.clips)) {
      const seen = hiddenAt(cut, c, fx, c.start + 5)!;
      expect(seen.x).toBeCloseTo(0.2 + (0.5 * (c.start + 5)) / 50, 9);
    }
  });
});

describe('how much is left of what is hidden', () => {
  const def = EFFECTS.find((e) => e.id === HIDE_AREA)!;
  const params = (more: Record<string, number | string>): ResolvedParams =>
    resolveParams(def.params, { ...defaultParams(def.params), ...more });
  const cellOf = (p: ResolvedParams, c: PassContext): number =>
    def.passes[def.passes.length - 1].uniforms!(p, c).u_cell as number;

  it('is at most eight blocks along the longer side at any strength, and fewer the stronger it is', () => {
    const size = { width: 1920, height: 1080, px: 1 };
    let last = 9;
    for (const strength of [0, 0.25, 0.5, 0.75, 1]) {
      const blocks = (0.2 * 1920) / cellOf(params({ style: 'blocks', w: 0.2, h: 0.1, strength }), size);
      expect(Number.isInteger(blocks)).toBe(true);
      expect(blocks).toBeLessThan(last);
      last = blocks;
      // A blur is as wide as a block is, which takes two cells.
      const wide = (0.2 * 1920) / (2 * cellOf(params({ style: 'blur', w: 0.2, h: 0.1, strength }), size));
      expect(wide).toBeLessThanOrEqual(8);
      expect(wide).toBeGreaterThanOrEqual(3);
    }
    expect(last).toBe(3);
  });

  it('is the same in a small preview as in the film, and an upright area goes by its height', () => {
    const p = params({ w: 0.1, h: 0.5 });
    const large = cellOf(p, { width: 3840, height: 2160, px: 2 });
    expect(large).toBe(6 * cellOf(p, { width: 640, height: 360, px: 1 / 3 }));
    expect(large).toBe(1080 / 6);
  });

  it('is worked out from every pixel however large the area is, and from no more passes than it takes', () => {
    const drawn = (p: ResolvedParams, c: PassContext): number =>
      def.passes.filter((x) => !x.skip?.(p, c)).length;
    const small = { width: 640, height: 360, px: 1 / 3 };
    const large = { width: 3840, height: 2160, px: 2 };
    expect(drawn(params({ style: 'solid' }), large)).toBe(1);
    expect(drawn(params({ style: 'blocks', w: 0.1, h: 0.1 }), small)).toBe(2);
    expect(drawn(params({ style: 'blur', w: 0.1, h: 0.1 }), small)).toBe(3);
    expect(drawn(params({ style: 'blocks', w: 1, h: 1, strength: 1 }), large)).toBe(4);
  });
});
