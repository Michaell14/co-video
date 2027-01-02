import { describe, expect, it } from 'vitest';
import {
  MOVE_PATHS,
  SOFT,
  applyEdits,
  arrange,
  arrangementOf,
  canMove,
  clipEnd,
  clipsOnTrack,
  cutEasing,
  applyEasing,
  emptyProject,
  enlargedAt,
  enlargedIn,
  evalKeyframes,
  isZoomed,
  makeClip,
  makeTrack,
  movesAlready,
  movesOf,
  pictureBox,
  piecesAfter,
  placeWithin,
  poseAt,
  slowMoveAmong,
  slowMoveOf,
  slowMoves,
  splitClips,
  standStill,
  tracksOf,
  zoomBack,
  zoomTo,
} from '../src';
import type { Clip, Easing, Keyframe, Pose, Project } from '../src';
import { addClip, fixture } from './helpers';

const place = { x: 0.7, y: 0.4, size: 0.5 };

/** One film of 300 frames on V1, 1920 × 1080 in a film of that size. */
function one(init: Partial<Clip> = {}): { p: Project; id: string } {
  const f = fixture();
  const { p, clip } = addClip(f.p, f.v1.id, 0, 300, init);
  return { p, id: clip.id };
}

const zoomed = (p: Project, id: string, frame: number, at = place, opts = {}): Project =>
  applyEdits(p, zoomTo(p, id, frame, at, opts).edits);
const pose = (p: Project, id: string, frame: number): Pose => poseAt(p.clips[id], frame - p.clips[id].start);
const close = (a: Pose, b: Pose, what = ''): void => {
  for (const k of MOVE_PATHS) expect(a[k], `${what} ${k}`).toBeCloseTo(b[k], 8);
};
const REST: Pose = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

describe('a zoom to a place', () => {
  it('goes there within 0.6 s from the playhead and stays, and leaves the clip itself as it was', () => {
    const { p, id } = one();
    const r = zoomTo(p, id, 60, place);
    expect(r).toMatchObject({ changed: [id], replaced: [], left: [], edges: [] });
    const q = applyEdits(p, r.edits);
    close(pose(q, id, 0), REST);
    close(pose(q, id, 60), REST);
    const there = { x: -0.4, y: 0.2, scaleX: 2, scaleY: 2 };
    close(pose(q, id, 78), there);
    close(pose(q, id, 299), there);
    expect(pose(q, id, 77).scaleX).toBeLessThan(2);
    const { keyframes, ...rest } = q.clips[id];
    const { keyframes: before, ...was } = p.clips[id];
    expect(rest).toEqual(was);
    expect(before).toEqual({});
    expect(Object.keys(keyframes).sort()).toEqual([...MOVE_PATHS].sort());
    for (const path of MOVE_PATHS) expect(keyframes[path].map((k) => k.t)).toEqual([60, 78]);
  });

  it('counts the time at the rate of the film, and is shorter where the clip ends', () => {
    const { p, id } = one();
    const slow = applyEdits(p, [{ op: 'settings', patch: { fpsNum: 60 } }]);
    expect(movesOf(zoomed(slow, id, 10).clips[id])).toEqual([{ from: 10, to: 46 }]);
    expect(movesOf(zoomed(p, id, 10, place, { seconds: 2 }).clips[id])).toEqual([{ from: 10, to: 70 }]);
    expect(movesOf(zoomed(p, id, 290).clips[id])).toEqual([{ from: 290, to: 299 }]);
    // On the last frames there is no time left for a move: it would be a jump.
    for (const frame of [296, 299, 300, 900])
      expect(zoomTo(p, id, frame, place)).toMatchObject({ edits: [], left: [{ id, why: 'too short' }] });
  });

  it('keeps to the picture, and says beforehand where it will be', () => {
    const { p, id } = one();
    const corner = { x: 0.95, y: 0.02, size: 0.4 };
    const held = placeWithin(p, id, 10, corner);
    expect([held.x, held.y, held.size].map((v) => +v.toFixed(9))).toEqual([0.8, 0.2, 0.4]);
    close(pose(zoomed(p, id, 10, corner), id, 200), pose(zoomed(p, id, 10, held), id, 200));
    expect(zoomTo(p, id, 10, corner).edges).toEqual([]);
    // Never larger than the film, and never so small that nothing can be made out.
    expect(placeWithin(p, id, 10, { x: 0.5, y: 0.5, size: 4 }).size).toBe(1);
    expect(placeWithin(p, id, 10, { x: 0.5, y: 0.5, size: 0 }).size).toBeCloseTo(0.05, 12);
  });

  it('says that an edge is seen where the picture is smaller than the film', () => {
    const { p, id } = one();
    const upright = applyEdits(p, [
      { op: 'updateAsset', id: 'asset1', patch: { width: 1080, height: 1920 } },
    ]);
    expect(zoomTo(upright, id, 10, { x: 0.5, y: 0.3, size: 0.9 }).edges).toEqual([id]);
    // Far enough in it fills the film, but for the way there.
    const q = zoomed(upright, id, 10, { x: 0.5, y: 0.3, size: 0.25 });
    expect(movesAlready(q.clips[id])).toBe(true);
  });

  it('says how much the file is enlarged', () => {
    const { p, id } = one();
    expect(enlargedAt(p, p.clips[id], 0)).toBe(1);
    expect(zoomTo(p, id, 10, place).enlarged).toBeCloseTo(2, 9);
    expect(enlargedIn(p, id, 10, { ...place, size: 0.4 })).toBeGreaterThan(SOFT);
    const large = applyEdits(p, [{ op: 'updateAsset', id: 'asset1', patch: { width: 3840, height: 2160 } }]);
    expect(zoomTo(large, id, 10, place).enlarged).toBeCloseTo(1, 9);
  });

  it('comes back out to how the clip lay', () => {
    const { p, id } = one({ x: 0.1, scaleX: 1.5, scaleY: 1.5 });
    expect(isZoomed(p, id, 100)).toBe(false);
    const q = zoomed(p, id, 60);
    expect([50, 70, 200].map((f) => isZoomed(q, id, f))).toEqual([false, true, true]);
    expect(zoomBack(q, id, 30).left).toEqual([{ id, why: 'nothing to do' }]);
    const back = applyEdits(q, zoomBack(q, id, 200).edits);
    close(pose(back, id, 100), pose(q, id, 100));
    close(pose(back, id, 218), { x: 0.1, y: 0, scaleX: 1.5, scaleY: 1.5 });
    expect(movesOf(back.clips[id])).toEqual([
      { from: 60, to: 78 },
      { from: 200, to: 218 },
    ]);
  });

  it('goes from one place straight to the next, without a jump and without stopping short', () => {
    const { p, id } = one();
    const q = zoomed(p, id, 60);
    const next = zoomed(q, id, 78, { x: 0.2, y: 0.8, size: 0.8 });
    expect(movesOf(next.clips[id])).toEqual([
      { from: 60, to: 78 },
      { from: 78, to: 96 },
    ]);
    for (const path of MOVE_PATHS)
      expect(next.clips[id].keyframes[path].map((k) => k.t)).toEqual([60, 78, 96]);
    for (let f = 0; f <= 78; f++) close(pose(next, id, f), pose(q, id, f), `${f}`);
  });

  it('put between two moves holds until the later one, which then sets out from there', () => {
    const { p, id } = one();
    let q = zoomed(p, id, 200, { x: 0.3, y: 0.3, size: 0.7 });
    const later = pose(q, id, 218);
    q = zoomed(q, id, 60);
    const there = pose(q, id, 78);
    close(pose(q, id, 200), there);
    close(pose(q, id, 218), later);
    expect(movesOf(q.clips[id])).toEqual([
      { from: 60, to: 78 },
      { from: 200, to: 218 },
    ]);
    // One that would still be on its way when the later one begins takes its place.
    const over = zoomTo(q, id, 190, { x: 0.5, y: 0.5, size: 0.9 });
    expect(over.replaced).toEqual([id]);
    expect(movesOf(applyEdits(q, over.edits).clips[id])).toEqual([
      { from: 60, to: 78 },
      { from: 190, to: 208 },
    ]);
  });

  it('that touches a later move goes over into it at once', () => {
    const { p, id } = one();
    let q = zoomed(p, id, 78, { x: 0.3, y: 0.3, size: 0.7 });
    const later = pose(q, id, 96);
    q = zoomed(q, id, 60);
    close(pose(q, id, 96), later);
    for (const path of MOVE_PATHS) expect(q.clips[id].keyframes[path].map((k) => k.t)).toEqual([60, 78, 96]);
  });

  /** The furthest that a path changes its speed from one frame to the next, against its fastest frame. */
  const kink = (kfs: Keyframe[], at: number, step = 0.01): number => {
    const v = (t: number): number => evalKeyframes(kfs, t);
    const before = (v(at) - v(at - step)) / step;
    const after = (v(at + step) - v(at)) / step;
    let top = 0;
    for (let t = kfs[0].t; t < kfs[kfs.length - 1].t; t++) top = Math.max(top, Math.abs(v(t + 1) - v(t)));
    return Math.abs(after - before) / top;
  };

  it('taking over from a move that is under way changes neither its past nor its speed', () => {
    const { p, id } = one();
    const q = zoomed(p, id, 60);
    const next = zoomed(q, id, 69, { x: 0.5, y: 0.5, size: 0.5 });
    for (let f = 0; f <= 69; f++) close(pose(next, id, f), pose(q, id, f), `${f}`);
    for (const path of ['scaleX', 'scaleY'] as const)
      expect(kink(next.clips[id].keyframes[path], 69), path).toBeLessThan(0.05);
    // Without the speed carried over, the picture would stand still for a moment there.
    const { scaleX } = next.clips[id].keyframes;
    const stopped = scaleX.map((k) => (k.t === 69 ? { ...k, e: 'easeInOut' as const } : k));
    expect(kink(stopped, 69)).toBeGreaterThan(0.3);
    const slow = applyEdits(p, slowMoves(p, [id], 'in').edits);
    const quick = zoomed(slow, id, 100);
    for (let f = 0; f <= 100; f++) close(pose(quick, id, f), pose(slow, id, f), `${f}`);
    for (const path of MOVE_PATHS)
      expect(kink(quick.clips[id].keyframes[path], 100), path).toBeLessThan(0.02);
  });

  it('goes over keyframes somebody has set by hand on one value only, and keeps those before and after', () => {
    const x: Keyframe[] = [
      { t: 0, v: 0, e: 'linear' },
      { t: 40, v: 0.1, e: 'easeIn' },
      { t: 120, v: 0.3, e: 'easeOut' },
      { t: 200, v: 0.2, e: 'linear' },
    ];
    const opacity: Keyframe[] = [{ t: 5, v: 0.5, e: 'linear' }];
    const { p, id } = one({ keyframes: { x, opacity } });
    const r = zoomTo(p, id, 60, place);
    expect(r.replaced).toEqual([id]);
    const q = applyEdits(p, r.edits);
    for (let f = 0; f <= 60; f++) close(pose(q, id, f), pose(p, id, f), `${f}`);
    expect(q.clips[id].keyframes.opacity).toEqual(opacity);
    // From 120 on the pan goes on from where the zoom led.
    expect(pose(q, id, 120).x).toBeCloseTo(pose(q, id, 78).x, 12);
    expect(pose(q, id, 200).x).toBeCloseTo(0.2, 12);
    expect(pose(q, id, 299).scaleX).toBe(2);
  });

  it('lets a value that is on its way at the next move go on along its own curve', () => {
    const x: Keyframe[] = [
      { t: 100, v: 0, e: 'linear' },
      { t: 160, v: 0.2, e: 'linear' },
    ];
    const y: Keyframe[] = [
      { t: 0, v: 0, e: 'easeIn' },
      { t: 200, v: 0.4, e: 'linear' },
    ];
    const { p, id } = one({ keyframes: { x, y } });
    const q = zoomed(p, id, 20);
    const share = (r: Project, f: number): number => {
      const at = (t: number): number => pose(r, id, t).y;
      return (at(f) - at(100)) / (at(200) - at(100));
    };
    for (const f of [110, 130, 160, 190]) expect(share(q, f), `${f}`).toBeCloseTo(share(p, f), 5);
  });

  it('leaves what is locked and what has no picture, and says so', () => {
    const { p, id } = one();
    const locked = applyEdits(p, [{ op: 'updateTrack', id: p.clips[id].trackId, patch: { locked: true } }]);
    expect(zoomTo(locked, id, 0, place)).toMatchObject({ edits: [], left: [{ id, why: 'locked' }] });
    const title = makeClip('text', p.clips[id].trackId, { start: 400, duration: 50 });
    const with_ = applyEdits(p, [{ op: 'addClip', clip: title }]);
    expect(canMove(title)).toBe(false);
    expect(zoomTo(with_, title.id, 410, place).left).toEqual([{ id: title.id, why: 'no picture' }]);
    expect(zoomTo(p, 'gone', 0, place)).toMatchObject({ edits: [], left: [] });
  });
});

describe('a zoom over the pieces of a cut recording', () => {
  /** A film whose pauses are out: pieces of 60 frames, each of another part of the file. */
  function pieces(n: number): { p: Project; ids: string[] } {
    let { p } = fixture();
    const track = Object.values(p.tracks).find((t) => t.kind === 'video' && t.order === 0)!;
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const made = addClip(p, track.id, i * 60, 60, { sourceIn: i * 3 });
      p = made.p;
      ids.push(made.clip.id);
    }
    return { p, ids };
  }

  it('stays in the piece it is made in unless it is asked to go on', () => {
    const { p, ids } = pieces(3);
    expect(piecesAfter(p, ids[0])).toEqual([ids[1], ids[2]]);
    expect(zoomTo(p, ids[0], 20, place).changed).toEqual([ids[0]]);
  });

  it('goes on as if it had been made before the cuts, also over a cut that it is on its way across', () => {
    for (const frame of [20, 50]) {
      const { p, ids } = pieces(4);
      const r = zoomTo(p, ids[0], frame, place, { pieces: true });
      expect(r.changed).toEqual(ids);
      const q = applyEdits(p, r.edits);
      const whole = one();
      const w = zoomed(whole.p, whole.id, frame);
      for (let f = 0; f < 240; f++) close(pose(q, ids[Math.floor(f / 60)], f), pose(w, whole.id, f), `${f}`);
      // And back out in the third piece, for that one and the fourth.
      const b = zoomBack(q, ids[2], 130, { pieces: true });
      expect(b.changed).toEqual([ids[2], ids[3]]);
      const back = applyEdits(q, b.edits);
      const wb = applyEdits(w, zoomBack(w, whole.id, 130).edits);
      for (let f = 0; f < 240; f++)
        close(pose(back, ids[Math.floor(f / 60)], f), pose(wb, whole.id, f), `${f} back`);
    }
  });

  it('is the same as a zoom in the whole clip that is cut afterwards', () => {
    const { p, id } = one();
    const cut = splitClips(p, [id], 100);
    const q = applyEdits(p, cut.edits);
    const list = clipsOnTrack(q, q.clips[id].trackId);
    const after = zoomed(q, list[0].id, 95, place, { pieces: true });
    const before = zoomed(p, id, 95);
    for (let f = 0; f < 300; f++)
      close(pose(after, list[f < 100 ? 0 : 1].id, f), pose(before, id, f), `${f}`);
  });

  it('goes over into a move that is under way where a piece begins', () => {
    const { p, ids } = pieces(2);
    // The second piece begins in the middle of a way out and back in again, which ends where it began.
    const list = (v: number): Keyframe[] => [
      { t: -20, v, e: 'linear' },
      { t: 40, v: v + 0.3, e: 'linear' },
    ];
    const own = { scaleX: list(0.9), scaleY: list(0.9) };
    const q = applyEdits(p, [{ op: 'updateClip', id: ids[1], patch: { keyframes: own } }]);
    expect(pose(q, ids[1], 60).scaleX).toBeCloseTo(1, 12);
    const r = applyEdits(q, zoomTo(q, ids[0], 10, place, { pieces: true }).edits);
    expect(pose(r, ids[1], 60).scaleX).toBeCloseTo(2, 9);
    expect(pose(r, ids[1], 100).scaleX).toBeCloseTo(1.2, 9);
  });

  it('ends where a piece has a move of its own, and where the next clip is another film or lies elsewhere', () => {
    const { p, ids } = pieces(4);
    const q = zoomed(p, ids[1], 90, { x: 0.2, y: 0.2, size: 0.9 }, { pieces: true });
    const r = zoomTo(q, ids[0], 20, place, { pieces: true });
    expect(r.changed).toEqual([ids[0], ids[1]]);
    const s = applyEdits(q, r.edits);
    close(pose(s, ids[1], 60), pose(s, ids[0], 59));
    close(pose(s, ids[1], 119), pose(q, ids[1], 119));
    close(pose(s, ids[2], 130), pose(q, ids[2], 130));
    const moved = applyEdits(p, [{ op: 'updateClip', id: ids[2], patch: { x: 0.2 } }]);
    expect(piecesAfter(moved, ids[0])).toEqual([ids[1]]);
    const gap = applyEdits(p, [{ op: 'updateClip', id: ids[1], patch: { start: 61, duration: 59 } }]);
    expect(piecesAfter(gap, ids[0])).toEqual([]);
  });
});

describe('slow moves', () => {
  /** Stills one after the other on V1, of 5 s each. */
  function stills(shapes: [number, number][], init: Partial<Clip> = {}): { p: Project; ids: string[] } {
    let { p, v1 } = fixture();
    const ids = shapes.map(([width, height], i) => {
      const clip = makeClip('image', v1.id, { assetId: `s${i}`, start: i * 150, duration: 150, ...init });
      p = applyEdits(p, [
        { op: 'addAsset', asset: { ...p.assets.asset1, id: `s${i}`, kind: 'image', width, height } },
        { op: 'addClip', clip },
      ]);
      return clip.id;
    });
    return { p, ids };
  }

  it('takes several pictures in turns, in the order of the film', () => {
    const { p, ids } = stills([
      [1920, 1080],
      [1920, 1080],
      [1920, 1080],
    ]);
    const way = (q: Project, id: string, path: 'x' | 'scaleX'): number =>
      Math.sign(
        evalKeyframes(q.clips[id].keyframes[path], 149) - evalKeyframes(q.clips[id].keyframes[path], 0),
      );
    const q = applyEdits(p, slowMoves(p, [ids[2], ids[0], ids[1]], 'in').edits);
    expect(ids.map((id) => way(q, id, 'scaleX'))).toEqual([1, -1, 1]);
    const side = applyEdits(p, slowMoves(p, ids, 'left').edits);
    expect(ids.map((id) => way(side, id, 'x'))).toEqual([-1, 1, -1]);
    const same = applyEdits(p, slowMoves(p, ids, 'out', { turns: false }).edits);
    expect(ids.map((id) => way(same, id, 'scaleX'))).toEqual([-1, -1, -1]);
  });

  it('runs over the whole clip at one speed, and stays slow on a short one', () => {
    const { p, ids } = stills([[1920, 1080]]);
    const q = applyEdits(p, slowMoves(p, ids, 'in').edits);
    expect(pose(q, ids[0], 0).scaleX).toBe(1);
    expect(pose(q, ids[0], 149).scaleX).toBeCloseTo(1.12, 9);
    expect(q.clips[ids[0]].keyframes.scaleX.map((k) => [k.t, k.e])).toEqual([
      [0, 'linear'],
      [149, 'linear'],
    ]);
    const short = stills([[1920, 1080]], { duration: 31 });
    const s = applyEdits(short.p, slowMoves(short.p, short.ids, 'in').edits);
    expect(pose(s, short.ids[0], 30).scaleX).toBeCloseTo(1.04, 9);
  });

  it('goes to the point it is told to', () => {
    const { p, ids } = stills([[1920, 1080]]);
    const q = applyEdits(p, slowMoves(p, ids, 'in', { towards: { x: 0.75, y: 0.5 } }).edits);
    // The point at three quarters stays where it is.
    const { x, scaleX } = pose(q, ids[0], 149);
    expect(0.5 + x + (0.75 - 0.5) * scaleX).toBeCloseTo(0.75, 9);
  });

  it('goes further along a picture that is wider than the film', () => {
    const { p, ids } = stills([
      [1920, 1080],
      [7680, 1080],
    ]);
    const q = applyEdits(p, slowMoves(p, ids, 'left', { turns: false }).edits);
    const [a, b] = ids.map(
      (id) => pose(q, id, q.clips[id].start).x - pose(q, id, clipEnd(q.clips[id]) - 1).x,
    );
    expect(a).toBeCloseTo(0.12, 9);
    expect(b).toBeCloseTo((0.05 * 149) / 30, 9);
    // It has no need to be any larger for that.
    expect(pose(q, ids[1], 200).scaleX).toBeCloseTo(4, 9);
  });

  it('makes a picture that stands upright fill the film, and lets one on a blurred copy lie', () => {
    const { p, ids } = stills([[1080, 1920]]);
    const q = applyEdits(p, slowMoves(p, ids, 'in').edits);
    expect(pose(q, ids[0], 0).scaleX).toBeCloseTo((16 / 9) ** 2, 9);
    const blur = stills([[1080, 1920]], { fit: 'blur' });
    const r = slowMoves(blur.p, blur.ids, 'in');
    expect(pose(applyEdits(blur.p, r.edits), blur.ids[0], 0).scaleX).toBe(1);
    expect(r.edges).toEqual(blur.ids);
  });

  it('lets a picture that lies small in a corner move where it is', () => {
    const { p, ids } = stills([[1920, 1080]], { x: 0.3, y: 0.3, scaleX: 0.25, scaleY: 0.25 });
    const q = applyEdits(p, slowMoves(p, ids, 'in').edits);
    close(pose(q, ids[0], 0), { x: 0.3, y: 0.3, scaleX: 0.25, scaleY: 0.25 });
    close(pose(q, ids[0], 149), { x: 0.3, y: 0.3, scaleX: 0.28, scaleY: 0.28 });
  });

  it('says whose own moves went, keeps the other keyframes, and what is locked or a sound stays', () => {
    const { p, ids } = stills([
      [1920, 1080],
      [1920, 1080],
    ]);
    const own: Keyframe[] = [
      { t: 0, v: 1, e: 'linear' },
      { t: 60, v: 2, e: 'linear' },
    ];
    const q = applyEdits(p, [
      { op: 'updateClip', id: ids[1], patch: { keyframes: { scaleX: own, scaleY: own, opacity: own } } },
    ]);
    const r = slowMoves(q, ids, 'in');
    expect(r.replaced).toEqual([ids[1]]);
    expect(applyEdits(q, r.edits).clips[ids[1]].keyframes.opacity).toEqual(own);
    const { a1 } = fixture();
    const sound = makeClip('audio', a1.id, { assetId: 'asset1', start: 0, duration: 100 });
    const more = applyEdits(q, [
      { op: 'addTrack', track: a1 },
      { op: 'addClip', clip: sound },
      { op: 'updateTrack', id: q.clips[ids[0]].trackId, patch: { locked: true } },
    ]);
    expect(slowMoves(more, [...ids, sound.id], 'in')).toMatchObject({
      edits: [],
      left: [
        { id: ids[0], why: 'locked' },
        { id: ids[1], why: 'locked' },
        { id: sound.id, why: 'no picture' },
      ],
    });
    // The way back leads to how the picture lay before any of it.
    const back = applyEdits(applyEdits(q, r.edits), zoomBack(applyEdits(q, r.edits), ids[0], 100).edits);
    close(pose(back, ids[0], 130), REST);
  });
});

describe('the slow move a clip has', () => {
  it('is told by what is seen of it, and is none for a zoom and for a clip that stands still', () => {
    const { p, id } = one();
    expect(slowMoveOf(p.clips[id])).toBeNull();
    for (const kind of ['in', 'out', 'left', 'right', 'up', 'down'] as const)
      expect(slowMoveOf(applyEdits(p, slowMoves(p, [id], kind).edits).clips[id])).toBe(kind);
    expect(slowMoveOf(zoomed(p, id, 20).clips[id])).toBeNull();
    // A zoom to a point beside the middle goes sideways as well.
    const aside = slowMoves(p, [id], 'in', { towards: { x: 0.9, y: 0.9 } });
    expect(slowMoveOf(applyEdits(p, aside.edits).clips[id])).toBe('in');
  });

  it('is told for several clips together, in turns or all the same way', () => {
    const f = fixture();
    const a = addClip(f.p, f.v1.id, 0, 100);
    const b = addClip(a.p, f.v1.id, 100, 100);
    const c = addClip(b.p, f.v1.id, 200, 100);
    const ids = [c.clip.id, a.clip.id, b.clip.id];
    const p = c.p;
    const given = (turns: boolean): Project => applyEdits(p, slowMoves(p, ids, 'left', { turns }).edits);
    expect(slowMoveAmong(p, ids)).toBeNull();
    expect(slowMoveAmong(given(true), ids)).toEqual({ kind: 'left', turns: true });
    expect(slowMoveAmong(given(false), ids)).toEqual({ kind: 'left', turns: false });
    // By itself the second one goes to the right, and one that was left out spoils the picture.
    expect(slowMoveAmong(given(true), [b.clip.id])).toEqual({ kind: 'right', turns: true });
    const some = applyEdits(p, slowMoves(p, ids.slice(1), 'left').edits);
    expect(slowMoveAmong(some, ids)).toBeNull();
  });

  it('is taken off with every other move, and the clip lies as it did', () => {
    const { p, id } = one({ x: 0.1 });
    const own: Keyframe[] = [{ t: 0, v: 0.5, e: 'linear' }];
    const q0 = applyEdits(p, [{ op: 'updateClip', id, patch: { keyframes: { opacity: own } } }]);
    for (const q of [zoomed(q0, id, 20), applyEdits(q0, slowMoves(q0, [id], 'in').edits)]) {
      const r = standStill(q, [id]);
      expect(r).toMatchObject({ changed: [id], replaced: [id] });
      expect(applyEdits(q, r.edits).clips[id]).toEqual(q0.clips[id]);
    }
    expect(standStill(q0, [id])).toMatchObject({ edits: [], left: [{ id, why: 'nothing to do' }] });
  });
});

describe('an easing cut in two', () => {
  it('goes through the same values as before', () => {
    const all: Easing[] = [
      'linear',
      'ease',
      'easeIn',
      'easeOut',
      'easeInOut',
      [0.7, -0.4, 0.2, 1.5],
      [0.7, 0, 0.3, 1],
    ];
    for (const e of all)
      for (const at of [0.1, 0.35, 0.5, 0.9]) {
        const [a, b] = cutEasing(e, at);
        const mid = applyEasing(e, at);
        for (let u = 0; u <= 1; u += 0.05) {
          const got =
            u <= at ? applyEasing(a, u / at) * mid : mid + (1 - mid) * applyEasing(b, (u - at) / (1 - at));
          expect(Math.abs(got - applyEasing(e, u)), `${e} ${at} ${u}`).toBeLessThan(1e-4);
        }
      }
    expect(cutEasing('hold', 0.5)).toEqual(['hold', 'hold']);
  });
});

describe('several clips on one screen', () => {
  const picture = (p: Project, id: string): Clip => p.clips[id];
  const lane = (p: Project, id: string): number =>
    tracksOf(p).video.findIndex((t) => t.id === p.clips[id].trackId);

  /** Two films with their sound, one after the other on V1 and A1. */
  function after(): { p: Project; ids: string[]; sounds: string[] } {
    const f = fixture();
    let p = f.p;
    const ids: string[] = [];
    const sounds: string[] = [];
    for (let i = 0; i < 2; i++) {
      const made = addClip(p, f.v1.id, i * 100, 100, { linkId: `l${i}` });
      const sound = makeClip('audio', f.a1.id, {
        assetId: 'asset1',
        start: i * 100,
        duration: 100,
        linkId: `l${i}`,
      });
      p = applyEdits(made.p, [{ op: 'addClip', clip: sound }]);
      ids.push(made.clip.id);
      sounds.push(sound.id);
    }
    return { p, ids, sounds };
  }

  it('lets films that lie one after the other begin together, with their sound, on tracks of their own', () => {
    const { p, ids, sounds } = after();
    const r = arrange(p, ids, 'beside');
    expect(r).toMatchObject({ changed: ids, moved: [ids[1]], uneven: 0, tooMany: false, left: [] });
    const q = applyEdits(p, r.edits);
    expect([...ids, ...sounds].map((id) => picture(q, id).start)).toEqual([0, 0, 0, 0]);
    expect(lane(q, ids[0])).toBe(0);
    expect(lane(q, ids[1])).toBe(1);
    // V2 was there and free. The second sound has no room beside the first.
    expect(r.tracks).toBe(1);
    expect(picture(q, sounds[1]).trackId).not.toBe(picture(q, sounds[0]).trackId);
    expect(q.tracks[picture(q, sounds[1]).trackId].kind).toBe('audio');
    // The same with the sounds selected as well, and nobody is told that a sound has no picture.
    expect(arrange(p, [...ids, ...sounds], 'beside').left).toEqual([]);
  });

  it('puts a new track under the titles, so that they stay on top', () => {
    const { p, ids } = after();
    const [, v2] = tracksOf(p).video;
    const title = makeClip('text', v2.id, { start: 0, duration: 200 });
    const q0 = applyEdits(p, [{ op: 'addClip', clip: title }]);
    const r = arrange(q0, ids, 'above');
    const q = applyEdits(q0, r.edits);
    expect([ids[0], ids[1], title.id].map((id) => lane(q, id))).toEqual([0, 1, 2]);
  });

  it('leaves the time alone of films that are seen together, and says how long one is alone', () => {
    const { p, v1, v2 } = fixture();
    const a = addClip(p, v1.id, 0, 100);
    const b = addClip(a.p, v2.id, 40, 100);
    const r = arrange(b.p, [b.clip.id, a.clip.id], 'four');
    expect(r).toMatchObject({ changed: [a.clip.id, b.clip.id], moved: [], tracks: 0, uneven: 80 });
    expect(arrange(b.p, [b.clip.id, a.clip.id], 'four', { asGiven: true }).changed).toEqual([
      b.clip.id,
      a.clip.id,
    ]);
  });

  it('puts one clip into a corner over whatever picture is there, and under the titles', () => {
    const { p, v1, v2 } = fixture();
    const camera = addClip(p, v1.id, 0, 100);
    const screen = addClip(camera.p, v2.id, 0, 100);
    const top = makeTrack('video', 2);
    const title = makeClip('text', top.id, { start: 10, duration: 50 });
    const q0 = applyEdits(screen.p, [
      { op: 'addTrack', track: top },
      { op: 'addClip', clip: title },
    ]);
    const r = arrange(q0, [camera.clip.id], 'corner');
    const q = applyEdits(q0, r.edits);
    expect([screen.clip.id, camera.clip.id, title.id].map((id) => lane(q, id))).toEqual([1, 2, 3]);
    expect(r).toMatchObject({ changed: [camera.clip.id], moved: [], tracks: 1 });
    // Selected together the lower one is the large one and stays exactly as it is.
    const both = arrange(q0, [camera.clip.id, screen.clip.id], 'corner');
    expect(both.changed).toEqual([screen.clip.id]);
    expect(applyEdits(q0, both.edits).clips[camera.clip.id]).toEqual(q0.clips[camera.clip.id]);
  });

  it('stops what would lead a picture out of its place, and says so', () => {
    const { p, id } = one({ rotation: 7, fit: 'blur' });
    const q0 = zoomed(p, id, 20);
    const own: Keyframe[] = [{ t: 0, v: 0.5, e: 'linear' }];
    const q1 = applyEdits(q0, [
      {
        op: 'updateClip',
        id,
        patch: { keyframes: { ...q0.clips[id].keyframes, opacity: own, rotation: own } },
      },
    ]);
    const r = arrange(q1, [id], 'beside', { first: 1 });
    expect(r).toMatchObject({ replaced: [id], straightened: [id], changed: [id] });
    const c = applyEdits(q1, r.edits).clips[id];
    expect(c.keyframes).toEqual({ opacity: own });
    expect(c).toMatchObject({
      rotation: 0,
      fit: 'contain',
      cropL: 0.25,
      cropR: 0.25,
      cropT: 0,
      cropB: 0,
      x: 0.25,
    });
  });

  it('does nothing with more clips than there are places, nor when all but one are locked', () => {
    const f = fixture();
    let p = f.p;
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const made = addClip(p, f.v1.id, i * 100, 100);
      p = made.p;
      ids.push(made.clip.id);
    }
    expect(arrange(p, ids, 'four')).toMatchObject({ edits: [], tooMany: true });
    expect(arrange(p, ids.slice(1), 'four').changed).toHaveLength(4);
    expect(arrange(p, ids, 'corner').changed).toEqual(ids.slice(1));
    // The second film's sound lies on a locked track: it cannot begin elsewhere without it.
    const { p: q0, ids: two, sounds } = after();
    const q = applyEdits(q0, [
      { op: 'updateTrack', id: q0.clips[sounds[0]].trackId, patch: { locked: true } },
    ]);
    expect(arrange(q, two, 'beside')).toMatchObject({ edits: [], left: [{ id: two[1], why: 'locked' }] });
    expect(arrange(emptyProject(), ['gone'], 'beside')).toMatchObject({ edits: [], left: [] });
  });

  it('keeps a sound that begins before its picture beside it', () => {
    const { p, ids, sounds } = after();
    const early = applyEdits(p, [
      { op: 'updateClip', id: sounds[0], patch: { duration: 80 } },
      { op: 'updateClip', id: sounds[1], patch: { start: 80, duration: 120 } },
    ]);
    const q = applyEdits(early, arrange(early, ids, 'beside').edits);
    expect([picture(q, ids[1]).start, picture(q, sounds[1]).start]).toEqual([20, 0]);
  });

  it('changes who is large and who is small without a track being added each time', () => {
    const { p, ids } = after();
    let q = applyEdits(p, arrange(p, ids, 'corner').edits);
    const tracks = tracksOf(q).video.length;
    for (const order of [[ids[1], ids[0]], ids, [ids[1], ids[0]]]) {
      const whole = applyEdits(q, arrange(q, [order[0]], 'whole').edits);
      q = applyEdits(whole, arrange(whole, order, 'corner', { asGiven: true }).edits);
      expect(order.map((id) => lane(q, id))).toEqual([0, 1]);
      expect(arrangementOf(q, ids)).toMatchObject({ how: 'corner', corner: 'bottom-right' });
      expect(tracksOf(q).video).toHaveLength(tracks);
    }
    // Where another clip lies in the way, the small one goes to a track above instead.
    const [v1] = tracksOf(q).video;
    const blocked = addClip(q, v1.id, 100, 100);
    const long = applyEdits(blocked.p, [{ op: 'updateClip', id: ids[0], patch: { duration: 150 } }]);
    const r = applyEdits(long, arrange(long, ids, 'corner', { asGiven: true }).edits);
    expect(lane(r, ids[1])).toBeGreaterThan(lane(r, ids[0]));
    expect(lane(r, ids[0])).toBe(1);
  });

  it('keeps a picture that moves slowly within its place, and has it stand still there again', () => {
    const { p, ids } = after();
    const { width: W, height: H } = p.settings;
    /** The stretch of the film in which a picture is seen, however far it reaches behind that. */
    const seen = (q: Project, id: string, t: number): number[] => {
      const c = q.clips[id];
      const at = (path: 'x' | 'y' | 'scaleX' | 'scaleY' | 'cropL' | 'cropT' | 'cropR' | 'cropB'): number =>
        c.keyframes[path] ? evalKeyframes(c.keyframes[path], t) : c[path];
      const { w, h } = pictureBox(q, c);
      const [left, top] = [
        W / 2 + at('x') * W - (w * at('scaleX')) / 2,
        H / 2 + at('y') * H - (h * at('scaleY')) / 2,
      ];
      return [
        left + w * at('scaleX') * at('cropL'),
        top + h * at('scaleY') * at('cropT'),
        w * at('scaleX') * (1 - at('cropL') - at('cropR')),
        h * at('scaleY') * (1 - at('cropT') - at('cropB')),
      ];
    };
    for (const how of ['beside', 'above', 'four'] as const) {
      const q = applyEdits(p, arrange(p, ids, how).edits);
      let last = q;
      for (const kind of ['in', 'out', 'left', 'right', 'up', 'down'] as const) {
        const r = slowMoves(q, ids, kind);
        expect(r).toMatchObject({ changed: ids, edges: [], left: [] });
        const moved = applyEdits(q, r.edits);
        expect(slowMoveAmong(moved, ids)).toEqual({ kind, turns: true });
        // Nothing of the move before it stays either.
        last = applyEdits(last, slowMoves(last, ids, kind).edits);
        for (const id of ids) expect(last.clips[id]).toEqual(moved.clips[id]);
        for (const id of ids) {
          const place = seen(q, id, 0);
          for (let t = 0; t < 100; t += 9)
            seen(moved, id, t).forEach((v, i) =>
              expect(Math.abs(v - place[i]), `${how} ${kind} at ${t}`).toBeLessThan(0.05),
            );
          // Nothing is cut that is not there, and what is seen of it does move.
          for (const path of ['cropL', 'cropT', 'cropR', 'cropB'] as const)
            for (const k of moved.clips[id].keyframes[path] ?? []) expect(k.v).toBeGreaterThanOrEqual(0);
          expect(pose(moved, id, 0)).not.toEqual(pose(moved, id, 99));
        }
        // A pixel of the file is no larger than its place and the move ask for.
        expect(r.enlarged).toBeLessThan(enlargedAt(q, q.clips[ids[0]], 0) * 1.3);
        const still = applyEdits(moved, standStill(moved, ids).edits);
        for (const id of ids) expect(still.clips[id]).toEqual(q.clips[id]);
      }
    }
  });

  it('tells how clips are arranged, and in which order', () => {
    const { p, v1, v2 } = fixture();
    const a = addClip(p, v1.id, 0, 100);
    const b = addClip(a.p, v2.id, 0, 100);
    const ids = [b.clip.id, a.clip.id];
    const q0 = b.p;
    expect(arrangementOf(q0, ids)).toEqual({ how: 'whole', first: 0, moving: false });
    for (const how of ['beside', 'above'] as const)
      for (const first of [0, 1]) {
        const q = applyEdits(q0, arrange(q0, ids, how, { first }).edits);
        expect(arrangementOf(q, ids)).toEqual({ how, first, moving: false });
        // A slow move leaves a picture where it lies, and arranging it again would end the move.
        const moved = applyEdits(q, slowMoves(q, ids, 'in').edits);
        expect(arrangementOf(moved, ids)).toEqual({ how, first, moving: true });
      }
    const four = applyEdits(q0, arrange(q0, ids, 'four', { first: 3 }).edits);
    expect(arrangementOf(four, ids)).toMatchObject({ how: 'four', first: 3 });
    for (const corner of ['bottom-right', 'top-left'] as const) {
      const q = applyEdits(q0, arrange(q0, ids, 'corner', { corner }).edits);
      expect(arrangementOf(q, ids)).toMatchObject({ how: 'corner', corner });
      expect(arrangementOf(q, [b.clip.id])).toMatchObject({ how: 'corner', corner });
      expect(arrangementOf(q, [a.clip.id])).toMatchObject({ how: 'whole' });
    }
    // Moved by hand it is none any more, and neither are two that are not seen together.
    const beside = applyEdits(q0, arrange(q0, ids, 'beside').edits);
    const by = applyEdits(beside, [{ op: 'updateClip', id: ids[0], patch: { x: 0.2 } }]);
    expect(arrangementOf(by, ids)).toBeNull();
    const later = applyEdits(beside, [{ op: 'updateClip', id: ids[0], patch: { start: 100 } }]);
    expect(arrangementOf(later, ids)).toBeNull();
  });

  it('goes from side by side into a corner with the other picture over the whole film again', () => {
    const { p, v1, v2 } = fixture();
    const a = addClip(p, v1.id, 0, 100);
    const b = addClip(a.p, v2.id, 0, 100);
    const ids = [a.clip.id, b.clip.id];
    for (const how of ['beside', 'above', 'four'] as const) {
      const q = applyEdits(b.p, arrange(b.p, ids, how).edits);
      const r = arrange(q, ids, 'corner');
      const after = applyEdits(q, r.edits);
      expect(arrangementOf(after, ids)).toMatchObject({ how: 'corner' });
      expect(arrangementOf(after, [ids[0]])).toMatchObject({ how: 'whole' });
      expect(r.changed).toEqual([ids[1]]);
    }
    // One that somebody has made smaller by hand stays so: it is in no place of an arrangement.
    const by = applyEdits(b.p, [{ op: 'updateClip', id: ids[0], patch: { scaleX: 0.8, scaleY: 0.8 } }]);
    const r = applyEdits(by, arrange(by, ids, 'corner').edits);
    expect(r.clips[ids[0]]).toEqual(by.clips[ids[0]]);
  });

  it('counts a picture on a blurred copy of itself as whole, and nothing that has no picture', () => {
    const { p, id } = one({ fit: 'blur' });
    expect(arrangementOf(p, [id])).toMatchObject({ how: 'whole' });
    expect(arrangementOf(emptyProject(), ['gone'])).toBeNull();
  });
});
