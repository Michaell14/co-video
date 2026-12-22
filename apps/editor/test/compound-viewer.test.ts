import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAIN,
  applyEdits,
  emptyProject,
  makeClip,
  makeTrack,
  makeTransition,
  resolveFrame,
  viewOf,
  type Asset,
  type Clip,
  type ClipLayer,
  type ClipType,
  type FrameDesc,
  type ID,
  type Project,
} from '@tandem/core';
import { layerCorners, layerPoint, measureClip } from '@tandem/engine';
import { inside, openedBy, timelineOf } from '../src/features/collab/place';
import { pointInQuad } from '../src/features/viewer/geometry';
import {
  missingPictureAt,
  pictureGapsAt,
  pictureNotice,
  pictureWithin,
  type PictureFault,
} from '../src/features/viewer/mediaNotice';
import { boxOf, hides, shownAt } from '../src/features/viewer/picking';
import { compound, plain, staged, storeOf } from './compound-stage';

// The real functions, counted: what a press costs is how many clips it measures.
vi.mock('@tandem/engine', async (original) => {
  const engine = await original<typeof import('@tandem/engine')>();
  return { ...engine, measureClip: vi.fn(engine.measureClip) };
});

type Point = [number, number];

const W = 1920;
const H = 1080;

/** Numbers that look random and are the same on every run. */
function numbers(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** A project of 1920 × 1080 with `lanes` picture tracks, `v1` the lowest. */
const empty = (lanes = 3): Project =>
  applyEdits(
    emptyProject({ width: W, height: H, fpsNum: 30, fpsDen: 1 }),
    Array.from({ length: lanes }, (_, i) => ({
      op: 'addTrack' as const,
      track: { ...makeTrack('video', i), id: `v${i + 1}` },
    })),
  );

const add = (p: Project, id: ID, track: ID, init: Partial<Clip> = {}, type: ClipType = 'solid'): Project =>
  applyEdits(p, [{ op: 'addClip', clip: makeClip(type, track, { id, start: 0, duration: 100, ...init }) }]);

const patch = (p: Project, id: ID, patch: Partial<Clip>): Project =>
  applyEdits(p, [{ op: 'updateClip', id, patch }]);

/** Make a compound clip of `ids` and give its picture the id it is known by in the test. */
function group(p: Project, ids: ID[], name?: string): { p: Project; pic: ID; seq: ID } {
  const store = storeOf(p);
  const { seq, created } = compound(store, ids, name);
  return { p: store.get(), pic: created.find((id) => store.get().clips[id].type !== 'audio')!, seq };
}

const at = (p: Project, x: number, y: number, frame = 10): ID | null =>
  shownAt(p, resolveFrame(p, frame), x, y)?.layer.clip.id ?? null;

/**
 * The slow way to ask the same: every picture of every depth is carried out to the frame of the
 * timeline being drawn, corner by corner, and the point is held against each of them where it is.
 */
function slowly(p: Project, frame: number, x: number, y: number): ID | null {
  const out = (box: ReturnType<typeof boxOf>, clip: Clip, [px, py]: Point): Point =>
    layerPoint(box!, clip.flipH ? 1 - px / W : px / W, clip.flipV ? 1 - py / H : py / H);
  /** Whether a picture of `desc` has the point; `carry` takes a point of that frame out to the screen. */
  const has = (layer: ClipLayer, carry: (q: Point) => Point): boolean => {
    if (layer.clip.type === 'adjustment') return false;
    const box = boxOf(p, layer);
    if (!box) return false;
    if (!pointInQuad(layerCorners(box).map(carry), x, y)) return false;
    if (layer.inner === undefined) return true;
    if (layer.inner === null) return false;
    return flat(layer.inner).some((l) => has(l, (q) => carry(out(box, layer.clip, q))));
  };
  const top = flat(resolveFrame(p, frame)).filter((l) => !p.tracks[l.clip.trackId].locked);
  return top.find((l) => has(l, (q) => q))?.clip.id ?? null;
}

/** The clips of a frame, topmost first. */
const flat = (desc: FrameDesc): ClipLayer[] =>
  [...desc.layers]
    .reverse()
    .flatMap((l) => (l.kind === 'clip' ? [l.layer] : [l.b, l.a]))
    .filter((l): l is ClipLayer => !!l);

describe('which clip lies under the pointer', () => {
  it('takes a compound clip only where something inside it is', () => {
    let p = add(empty(), 'under', 'v1');
    // Two small boxes, left of the middle and right of it.
    p = add(p, 'left', 'v2', { x: -0.25, scaleX: 0.2, scaleY: 0.2 });
    p = add(p, 'right', 'v3', { x: 0.25, scaleX: 0.2, scaleY: 0.2 });
    const made = group(p, ['left', 'right']);
    p = made.p;
    expect(at(p, W * 0.25, H / 2)).toBe(made.pic);
    expect(at(p, W * 0.75, H / 2)).toBe(made.pic);
    // Between them, and in every corner, is the clip below.
    expect(at(p, W / 2, H / 2)).toBe('under');
    expect(at(p, 5, 5)).toBe('under');
    // Without one below there is nothing to take.
    p = patch(p, 'under', { enabled: false });
    expect(at(p, W / 2, H / 2)).toBeNull();
    // The box of the compound clip is that of its whole frame, whatever is inside.
    const layer = flat(resolveFrame(p, 10)).find((l) => l.clip.id === made.pic)!;
    expect(layerCorners(boxOf(p, layer)!)).toEqual([
      [0, 0],
      [W, 0],
      [W, H],
      [0, H],
    ]);
  });

  it('looks at the frame the compound clip shows, not at everything it holds', () => {
    let p = add(empty(), 'early', 'v1', { duration: 50, scaleX: 0.2, scaleY: 0.2, x: -0.25 });
    p = add(p, 'late', 'v1', { start: 50, duration: 50, scaleX: 0.2, scaleY: 0.2, x: 0.25 });
    const made = group(p, ['early', 'late']);
    expect(at(made.p, W * 0.25, H / 2, 10)).toBe(made.pic);
    expect(at(made.p, W * 0.75, H / 2, 10)).toBeNull();
    expect(at(made.p, W * 0.25, H / 2, 60)).toBeNull();
    expect(at(made.p, W * 0.75, H / 2, 60)).toBe(made.pic);
  });

  it('follows the way the compound clip is moved, sized, turned and mirrored', () => {
    let p = add(empty(), 'box', 'v1', { x: -0.4, y: -0.4, scaleX: 0.1, scaleY: 0.1 });
    p = add(p, 'far', 'v2', { x: 0.4, y: 0.4, scaleX: 0.01, scaleY: 0.01 });
    const { p: q, pic } = group(p, ['box', 'far']);
    // In the upper left corner, and nowhere else (but for the speck in the lower right one).
    expect(at(q, W * 0.1, H * 0.1)).toBe(pic);
    expect(at(q, W * 0.9, H * 0.1)).toBeNull();
    expect(at(patch(q, pic, { flipH: true }), W * 0.9, H * 0.1)).toBe(pic);
    expect(at(patch(q, pic, { flipH: true }), W * 0.1, H * 0.1)).toBeNull();
    expect(at(patch(q, pic, { flipV: true }), W * 0.1, H * 0.9)).toBe(pic);
    expect(at(patch(q, pic, { rotation: 180 }), W * 0.9, H * 0.9)).toBe(pic);
    // At half the size and moved to the right, the corner of its frame is at three quarters.
    const small = patch(q, pic, { scaleX: 0.5, scaleY: 0.5, x: 0.25 });
    expect(at(small, W * 0.55, H * 0.3)).toBe(pic);
    expect(at(small, W * 0.1, H * 0.1)).toBeNull();
    // Turned so that nothing of it is left to see, it is nowhere.
    expect(at(patch(q, pic, { scaleX: 0 }), W / 2, H * 0.1)).toBeNull();
  });

  it('leaves out what reaches beyond the frame of the compound clip, which is not drawn', () => {
    // Moved half a frame to the right inside, so half of it lies outside the compound clip's frame.
    const { p, pic } = group(add(empty(), 'wide', 'v1', { x: 0.5 }), ['wide']);
    const small = patch(p, pic, { scaleX: 0.5, scaleY: 0.5 });
    expect(at(small, W * 0.7, H / 2)).toBe(pic);
    expect(at(small, W * 0.8, H / 2)).toBeNull();
  });

  it('has no use for an adjustment layer, on the timeline or inside', () => {
    let p = add(empty(), 'under', 'v1');
    p = add(p, 'grade', 'v2', {}, 'adjustment');
    expect(at(p, W / 2, H / 2)).toBe('under');
    p = add(p, 'dot', 'v3', { scaleX: 0.1, scaleY: 0.1 });
    const made = group(p, ['grade', 'dot']);
    expect(at(made.p, 20, 20)).toBe('under');
    expect(at(made.p, W / 2, H / 2)).toBe(made.pic);
  });

  it('passes over a locked track, and takes a compound clip whose inside is locked', () => {
    let p = add(empty(), 'under', 'v1');
    p = add(p, 'over', 'v2');
    const made = group(p, ['over']);
    p = made.p;
    const lock = (q: Project, id: ID) => applyEdits(q, [{ op: 'updateTrack', id, patch: { locked: true } }]);
    for (const id of Object.keys(viewOf(p, made.seq).tracks)) p = lock(p, id);
    expect(at(p, W / 2, H / 2)).toBe(made.pic);
    expect(at(lock(p, p.clips[made.pic].trackId), W / 2, H / 2)).toBe('under');
  });

  it('finds nothing in a compound clip that shows nothing', () => {
    let p = add(empty(), 'under', 'v1');
    p = add(p, 'over', 'v2');
    const made = group(p, ['over']);
    const gone = applyEdits(made.p, [{ op: 'removeSequence', id: made.seq }]);
    expect(at(gone, W / 2, H / 2)).toBe('under');
  });

  it('sees both clips of a transition inside, the incoming one first', () => {
    let p = add(empty(), 'a', 'v1', { duration: 50, x: -0.25, scaleX: 0.3, scaleY: 0.3 });
    p = add(p, 'b', 'v1', {
      start: 50,
      duration: 50,
      x: 0.25,
      scaleX: 0.3,
      scaleY: 0.3,
      transIn: makeTransition('crossDissolve', 20),
    });
    const made = group(p, ['a', 'b']);
    expect(at(made.p, W * 0.25, H / 2, 50)).toBe(made.pic);
    expect(at(made.p, W * 0.75, H / 2, 50)).toBe(made.pic);
    expect(at(made.p, W / 2, H / 2, 50)).toBeNull();
  });

  it('knows when a clip leaves none of another free to be taken by', () => {
    let p = add(empty(), 'low', 'v1', { scaleX: 0.3, scaleY: 0.3 });
    p = add(p, 'full', 'v2');
    p = add(p, 'dot', 'v3', { scaleX: 0.1, scaleY: 0.1 });
    const shown = (q: Project, id: ID) => {
      const layer = flat(resolveFrame(q, 10)).find((l) => l.clip.id === id)!;
      return { layer, box: boxOf(q, layer)! };
    };
    expect(hides(p, shown(p, 'full'), shown(p, 'low'))).toBe(true);
    expect(hides(p, shown(p, 'dot'), shown(p, 'low'))).toBe(false);
    // A compound clip hides what the pictures in it hide, not what its frame lies over.
    const one = group(p, ['dot']);
    expect(hides(one.p, shown(one.p, one.pic), shown(one.p, 'low'))).toBe(false);
    const both = group(p, ['dot', 'full']);
    expect(hides(both.p, shown(both.p, both.pic), shown(both.p, 'low'))).toBe(true);
    const moved = patch(both.p, both.pic, { x: 0.5 });
    expect(hides(moved, shown(moved, both.pic), shown(moved, 'low'))).toBe(false);
  });

  it('says what the slow way says, through any transforms and to any depth', () => {
    const next = numbers(7);
    const between = (lo: number, hi: number) => lo + (hi - lo) * next();
    const place = (): Partial<Clip> => ({
      x: between(-0.4, 0.4),
      y: between(-0.4, 0.4),
      scaleX: between(0.15, 0.9) * (next() < 0.2 ? -1 : 1),
      scaleY: between(0.15, 0.9),
      rotation: between(-180, 180),
      anchorX: next() < 0.5 ? 0.5 : next(),
      anchorY: next() < 0.5 ? 0.5 : next(),
      flipH: next() < 0.3,
      flipV: next() < 0.3,
    });
    let taken = 0;
    let inner = 0;
    for (let round = 0; round < 40; round++) {
      let p = empty(8);
      for (let i = 1; i <= 8; i++) p = add(p, `c${i}`, `v${i}`, place());
      // Three of them, then that and two more, then that and another: three deep.
      const first = group(p, ['c2', 'c3', 'c4']);
      p = patch(first.p, first.pic, place());
      const second = group(p, [first.pic, 'c5', 'c6']);
      p = patch(second.p, second.pic, { ...place(), scaleX: between(0.6, 1.3), scaleY: between(0.6, 1.3) });
      const third = group(p, [second.pic, 'c7']);
      p = patch(third.p, third.pic, { ...place(), scaleX: between(0.8, 1.5), scaleY: between(0.8, 1.5) });
      for (let i = 0; i < 60; i++) {
        const [x, y] = [next() * W, next() * H];
        const found = at(p, x, y);
        expect(found, `round ${round}: ${x}, ${y}`).toBe(slowly(p, 10, x, y));
        if (found) taken++;
        if (found === third.pic) inner++;
      }
    }
    // The question was worth asking: often enough there was something, and it was the compound clip.
    expect(taken).toBeGreaterThan(400);
    expect(inner).toBeGreaterThan(200);
  });
});

describe('what a press on the picture costs', () => {
  beforeEach(() => void vi.mocked(measureClip).mockClear());

  it('is measured in the clips on screen, not in those of the project or of what is inside', () => {
    let p = empty();
    const many = (track: ID, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        op: 'addClip' as const,
        clip: makeClip('solid', track, { id: `${track}-${i}`, start: i * 10, duration: 10, scaleX: 0.2 }),
      }));
    p = applyEdits(p, [...many('v1', 2500), ...many('v2', 2500)]);
    const ids = Array.from({ length: 2500 }, (_, i) => `v2-${i}`);
    const made = group(p, ids);
    vi.mocked(measureClip).mockClear();
    // Beside both: the compound clip, the one clip inside it at this frame, and the one below.
    expect(at(made.p, 20, H / 2, 12005)).toBeNull();
    expect(vi.mocked(measureClip).mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('is what it was in a project without compound clips', () => {
    let p = add(empty(), 'a', 'v1');
    p = add(p, 'b', 'v2', { scaleX: 0.1 });
    vi.mocked(measureClip).mockClear();
    expect(at(p, 10, 10)).toBe('a');
    expect(vi.mocked(measureClip).mock.calls.length).toBeLessThanOrEqual(3);
  });
});

describe('why the picture is black', () => {
  const faultOf =
    (offline: ID[]) =>
    (a: Asset): PictureFault | null =>
      offline.includes(a.id) ? 'offline' : null;
  const said = (p: Project, frame: number, offline: ID[]): string | null => {
    const missing = missingPictureAt(p, frame, faultOf(offline));
    return missing && pictureNotice(missing, null) + pictureWithin(missing);
  };

  it('is told of a file inside a compound clip, with the compound clip it is in', () => {
    const { store, seq, pic } = staged();
    expect(said(store.get(), 210, [])).toBeNull();
    expect(said(store.get(), 210, ['inner'])).toBe('Media offline: inner.mp4 in “Scene”');
    // A clip of the open timeline is told of as ever.
    expect(said(store.get(), 110, ['outer', 'inner'])).toBe('Media offline: outer.mp4');
    // It goes by the name of what it shows, whatever the clip itself is called.
    store.commit([{ op: 'updateClip', id: pic, patch: { name: 'Opening' } }]);
    expect(said(store.get(), 210, ['inner'])).toBe('Media offline: inner.mp4 in “Scene”');
    // Inside, the file is on the open timeline itself: clips keep the frames they had.
    store.look(seq);
    expect(said(store.get(), 210, ['inner'])).toBe('Media offline: inner.mp4');
  });

  it('names the compound clip that lies on the open timeline when the file is deeper', () => {
    const { store, pic, snd } = staged();
    const outer = compound(store, [pic, snd], 'Act 1');
    expect(said(store.get(), 210, ['inner'])).toBe('Media offline: inner.mp4 in “Act 1”');
    store.look(outer.seq);
    expect(said(store.get(), 210, ['inner'])).toBe('Media offline: inner.mp4 in “Scene”');
  });

  it('has nothing to say of a compound clip that is not on screen, or whose clip there is fine', () => {
    const { store, pic } = staged();
    expect(said(store.get(), 330, ['inner'])).toBeNull();
    store.commit([{ op: 'updateClip', id: pic, patch: { enabled: false } }]);
    expect(said(store.get(), 210, ['inner'])).toBeNull();
  });
});

describe('a picture that is not whole', () => {
  it('is said to be so while more is nested on its frame than one frame may hold', () => {
    const { store, seq } = staged();
    const none = (): null => null;
    const gaps = (frame: number) => pictureGapsAt(store.get(), frame, none);
    expect(gaps(210)).toEqual({ missing: null, partial: false });

    // Compound clips made by hand: twenty tracks in each, and on every track the next of them.
    const names = ['one', 'two', 'three'];
    const clipOn = (trackId: ID, seqId: ID): Clip =>
      makeClip('video', trackId, { id: `on-${trackId}`, seqId, assetId: null, start: 0, duration: 300 });
    store.commit(
      names.flatMap((id, n) => [
        { op: 'addSequence' as const, sequence: { id, name: id, createdAt: 0 } },
        ...Array.from({ length: 20 }, (_, i) => ({
          op: 'addTrack' as const,
          track: { ...makeTrack('video', i, undefined, id), id: `${id}-${i}` },
        })),
        ...Array.from({ length: 20 }, (_, i) => ({
          op: 'addClip' as const,
          clip: clipOn(`${id}-${i}`, names[n + 1] ?? seq),
        })),
      ]),
    );
    const top = { ...makeTrack('video', 9), id: 'top' };
    store.commit([
      { op: 'addTrack', track: top },
      { op: 'addClip', clip: clipOn('top', 'one') },
    ]);
    expect(gaps(210)).toEqual({ missing: null, partial: true });
    // What the line says to do helps: with that clip disabled the picture is whole again.
    store.commit([{ op: 'updateClip', id: 'on-top', patch: { enabled: false } }]);
    expect(gaps(210)).toEqual({ missing: null, partial: false });
    // A file that is missing is found as well.
    store.commit([{ op: 'updateClip', id: 'on-top', patch: { enabled: true } }]);
    const away = pictureGapsAt(store.get(), 110, (a) => (a.id === 'outer' ? 'offline' : null));
    expect(away).toEqual({ missing: { name: 'outer.mp4', why: 'offline', within: null }, partial: true });
  });
});

describe('where the others are', () => {
  it('is the compound clip they have open, or the main timeline', () => {
    const { store, seq } = staged();
    const p = store.get();
    expect(timelineOf(p, {})).toBe(MAIN);
    expect(timelineOf(p, { seq })).toBe(seq);
    expect(openedBy(p, { seq })).toBe('Scene');
    expect(openedBy(p, {})).toBeNull();
    expect(inside(openedBy(p, { seq }))).toBe(' in “Scene”');
    expect(inside(openedBy(p, {}))).toBe('');
    // The same seen from inside it.
    store.look(seq);
    expect(openedBy(store.get(), { seq })).toBe('Scene');
  });

  it('is the main timeline for a compound clip that is gone', () => {
    const p = plain();
    expect(timelineOf(p, { seq: 'gone' })).toBe(MAIN);
    expect(openedBy(p, { seq: 'gone' })).toBeNull();
  });
});
