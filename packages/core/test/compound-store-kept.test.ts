/**
 * A change of frame rate that is taken back, or made again, after someone else has placed a
 * compound clip in between: the compound clip still shows its contents on every one of its frames.
 */
import { describe, expect, it } from 'vitest';
import {
  type ProjectStore,
  addCompoundToTimeline,
  changeFrameRate,
  everyClip,
  makeClip,
  makeCompound,
  placeClips,
  secondsToFrame,
  sequenceSpan,
  setSpeed,
  slipClips,
  tracksOf,
  trimClips,
  viewOf,
} from '../src';
import type { Clip, ID } from '../src';
import { NOW, done, held } from './compound-store-helpers';
import { agree, fork, open, sync } from './store-sequences-helpers';

const TAKEN = { changed: true, dropped: 0 };
type Rate = [number, number];

/**
 * Two people on a project at `rate` with one compound clip, whose only clip lies on the frames from
 * `from` on for `length` frames. `nested` puts that compound clip into another one, seven frames
 * later than its clip is, and `seq` is the outer one.
 */
function two(rate: Rate, from: number, length: number, nested = false) {
  const a = open(10);
  a.initIfEmpty({ fpsNum: rate[0], fpsDen: rate[1] });
  const track = tracksOf(a.get()).video[0].id;
  a.commit([{ op: 'addClip', clip: makeClip('video', track, { id: 'in', start: from, duration: length }) }]);
  let made = done(makeCompound(a.get(), ['in'], { now: NOW }));
  a.commit(made.edits);
  if (nested) {
    const [inner] = made.created;
    a.commit(placeClips(a.get(), [{ id: inner, start: from + 7, trackId: track }]));
    made = done(makeCompound(a.get(), [inner], { now: NOW + 1 }));
    a.commit(made.edits);
  }
  a.undoManager.clear();
  return { a, b: fork(a, 20), seq: made.seq, first: made.created[0], track };
}

/** `s` places the compound clip `seq` at `frame`. Returns the clip. */
function place(s: ProjectStore, seq: ID, frame: number): ID {
  const r = done(addCompoundToTimeline(s.get(), seq, { frame }));
  s.commit(r.edits);
  return r.created[0];
}

/**
 * How far a compound clip is from the ends of its contents: how many frames after their first it
 * begins, and how many before their last it ends. Less than none is outside them.
 */
function edges(s: ProjectStore, id: ID): { head: number; tail: number } {
  const p = s.root();
  const c = everyClip(p).find((x) => x.id === id) as Clip;
  const shown = sequenceSpan(p, c.seqId as ID)!;
  const begins = secondsToFrame(c.sourceIn, p.settings);
  return { head: begins - shown.start, tail: shown.end - begins - c.duration };
}

/** Nothing before the contents, and after them no more than the one frame that shows the last one. */
function keeps(s: ProjectStore, id: ID, what: string): void {
  const { head, tail } = edges(s, id);
  expect(head, `${what}: the head`).toBeGreaterThanOrEqual(0);
  expect(tail, `${what}: the tail`).toBeGreaterThanOrEqual(-1);
}

const placeOf = (s: ProjectStore, id: ID) => {
  const { start, duration, sourceIn } = s.root().clips[id];
  return { start, duration, begins: secondsToFrame(sourceIn, s.root().settings) };
};

describe('a compound clip that someone places between a change of frame rate and its undo', () => {
  it('begins on its contents: they are back on their first frame, and not where rounding puts it', () => {
    // The contents begin on frame 1 at 60 frames a second, which is frame 0 at 24. The clip that is
    // placed there begins on frame 0, and at 60 the contents begin on frame 1 again.
    const { a, b, seq } = two([60, 1], 1, 31);
    a.commit(changeFrameRate(a.get(), 24, 1));
    sync(a, b);
    const id = place(b, seq, 200);
    sync(a, b);
    expect(placeOf(a, id)).toEqual({ start: 200, duration: 13, begins: 0 });
    const placed = held(a);
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    expect(a.root().sequences[seq].clips.in).toMatchObject({ start: 1, duration: 31 });
    // Frame 200 at 24 is frame 500 at 60, and 13 frames are 33: one past the end shows the last one.
    expect(placeOf(b, id)).toEqual({ start: 500, duration: 32, begins: 1 });
    expect(edges(b, id)).toEqual({ head: 0, tail: -1 });
    // Made again, it is exactly what the other one had placed.
    expect(a.redo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    expect(held(b)).toEqual(placed);
  });

  it('ends on its contents, and is that much shorter where it cannot begin earlier', () => {
    const { a, b, seq } = two([60, 1], 3, 31);
    a.commit(changeFrameRate(a.get(), 24, 1));
    sync(a, b);
    const id = place(b, seq, 200);
    const later = place(b, seq, 300);
    b.commit(trimClips(b.get(), [later], 'start', 2));
    sync(a, b);
    expect(placeOf(a, id)).toEqual({ start: 200, duration: 13, begins: 1 });
    expect(placeOf(a, later)).toEqual({ start: 302, duration: 11, begins: 3 });
    const placed = held(a);
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    // 13 frames at 24 are 33 at 60, and the contents have 31. The first begins on the first of
    // them and is a frame shorter. The other has room before it, and 28 frames from 6 on would end
    // on the last one.
    expect(placeOf(b, id)).toEqual({ start: 500, duration: 32, begins: 3 });
    expect(placeOf(b, later)).toEqual({ start: 755, duration: 28, begins: 7 });
    for (const x of [id, later]) expect(edges(b, x).tail).toBe(-1);
    expect(a.redo()).toEqual(TAKEN);
    sync(a, b);
    expect(held(b)).toEqual(placed);
  });

  it('keeps to its contents at both ends at every pair of rates, inside another one too, and either way round', () => {
    const RATES: Rate[] = [
      [24, 1],
      [25, 1],
      [30000, 1001],
      [30, 1],
      [60, 1],
    ];
    for (const from of RATES) {
      for (const to of RATES) {
        if (from === to) continue;
        for (const [first, length, frame] of [
          [1, 31, 200],
          [2, 53, 201],
          [3, 31, 203],
          [4, 40, 202],
          [6, 31, 200],
        ]) {
          for (const nested of [false, true]) {
            const { a, b, seq, first: old, track } = two(from, first, length, nested);
            const what = `${from} to ${to}, ${length} frames from ${first}${nested ? ', nested' : ''}`;
            const start = held(a);
            a.commit(changeFrameRate(a.get(), ...to));
            sync(a, b);
            // One placed as it is, one trimmed at both ends and slipped to the end of the contents,
            // and the one that was there slipped after a trim.
            const plain = place(b, seq, frame);
            const cut = place(b, seq, frame + 200);
            b.commit(trimClips(b.get(), [cut], 'start', 3));
            b.commit(trimClips(b.get(), [cut], 'end', -3));
            b.commit(slipClips(b.get(), [cut], 3));
            sync(a, b);
            const worked = held(a);
            for (const id of [plain, cut]) keeps(a, id, `${what}, placed`);
            expect(a.undo(), what).toEqual(TAKEN);
            sync(a, b);
            agree(a, b);
            for (const id of [plain, cut]) keeps(b, id, `${what}, taken back`);
            // What nobody touched is as it was.
            expect(b.root().clips[old]).toEqual(start.project.clips[old]);
            expect(b.root().sequences[seq]).toEqual(start.project.sequences[seq]);
            // And the other way round: placed while the change is taken back, which is made again.
            const between = place(b, seq, frame + 400);
            b.commit(placeClips(b.get(), [{ id: between, start: frame + 401, trackId: track }]));
            sync(a, b);
            expect(a.redo(), what).toEqual(TAKEN);
            sync(a, b);
            agree(a, b);
            for (const id of [plain, cut, between]) keeps(b, id, `${what}, made again`);
            for (const id of [plain, cut, old])
              expect(b.root().clips[id], what).toEqual(worked.project.clips[id]);
          }
        }
      }
    }
  });

  it('stays on its contents when it was only slipped in between', () => {
    // It was there before the change, two frames short of its contents at the tail, and is slipped
    // up to their end while the change stands. Its length comes back with the undo, and its place in
    // the sequence is the other one's.
    const { a, b, first } = two([60, 1], 3, 31);
    a.commit(trimClips(a.get(), [first], 'end', -3), { undoable: false });
    sync(a, b);
    a.commit(changeFrameRate(a.get(), 24, 1));
    sync(a, b);
    b.commit(slipClips(b.get(), [first], 9));
    sync(a, b);
    expect(edges(a, first).tail).toBe(0);
    const slipped = held(a);
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    expect(b.root().clips[first].duration).toBe(28);
    keeps(b, first, 'slipped');
    expect(a.redo()).toEqual(TAKEN);
    sync(a, b);
    expect(held(b)).toEqual(slipped);
  });

  it('is held to them one inside another: the inner one first, for the outer one ends where that does', () => {
    // 29 frames from frame 1 on at 60 are 13 at 25, which are 31 or 32 at 60.
    const { a, b, seq, track } = two([60, 1], 1, 29);
    a.commit(changeFrameRate(a.get(), 25, 1));
    sync(a, b);
    const inner = place(b, seq, 201);
    const made = done(makeCompound(b.get(), [inner], { now: NOW + 1 }));
    b.commit(made.edits);
    const [outer] = made.created;
    expect(b.root().clips[outer]).toMatchObject({ start: 201, duration: 13, trackId: track });
    sync(a, b);
    const placed = held(a);
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    // The inner one is cut to 30 frames, one past the 29 it shows, and the outer one to one past that.
    const inside = Object.values(b.root().sequences[made.seq].clips);
    expect(inside.map((c) => [c.id, c.duration])).toEqual([[inner, 30]]);
    expect(edges(b, inner)).toEqual({ head: 0, tail: -1 });
    expect(b.root().clips[outer].duration).toBe(31);
    expect(edges(b, outer)).toEqual({ head: 0, tail: -1 });
    expect(a.redo()).toEqual(TAKEN);
    sync(a, b);
    expect(held(b)).toEqual(placed);
  });

  it('counts the one frame past its end as part of them, and is left alone where it showed more', () => {
    // Somebody cuts the clip inside shorter, by one frame or by two. One leaves the compound clip as
    // a change of rate leaves them, and it is held to one frame although its own length comes to
    // two more. After two it shows nothing over its last frame, and is not made to fit.
    for (const [short, inside, length] of [
      [1, 58, 59],
      [2, 55, 60],
    ]) {
      const { a, b, seq } = two([60, 1], 0, 60);
      a.commit(changeFrameRate(a.get(), 24, 1));
      sync(a, b);
      const id = place(b, seq, 201);
      b.commit(trimClips(viewOf(b.get(), seq), ['in'], 'end', -short));
      sync(a, b);
      expect(edges(a, id)).toEqual({ head: 0, tail: -short });
      const placed = held(a);
      expect(a.undo()).toEqual(TAKEN);
      sync(a, b);
      agree(a, b);
      expect(b.root().sequences[seq].clips.in).toMatchObject({ start: 0, duration: inside });
      expect(placeOf(b, id)).toEqual({ start: 503, duration: length, begins: 0 });
      expect(a.redo()).toEqual(TAKEN);
      sync(a, b);
      expect(held(b)).toEqual(placed);
    }
  });

  it('has its numbers from before where nobody has touched it, whatever became of its contents', () => {
    const { a, b, seq, first } = two([60, 1], 0, 60);
    const before = a.root().clips[first];
    a.commit(changeFrameRate(a.get(), 24, 1));
    sync(a, b);
    b.commit(trimClips(viewOf(b.get(), seq), ['in'], 'end', -1));
    sync(a, b);
    expect(edges(a, first)).toEqual({ head: 0, tail: -1 });
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    expect(b.root().sequences[seq].clips.in.duration).toBe(58);
    expect(b.root().clips[first]).toEqual(before);
  });

  it('is left alone where it began before them', () => {
    const { a, b, seq } = two([60, 1], 0, 60);
    a.commit(changeFrameRate(a.get(), 24, 1));
    sync(a, b);
    const id = place(b, seq, 200);
    // The clip inside is trimmed at its head: the compound clip shows nothing over its first frames.
    b.commit(trimClips(viewOf(b.get(), seq), ['in'], 'start', 4));
    sync(a, b);
    expect(edges(a, id)).toEqual({ head: -4, tail: 0 });
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    expect(b.root().sequences[seq].clips.in).toMatchObject({ start: 10, duration: 50 });
    expect(placeOf(b, id)).toEqual({ start: 500, duration: 60, begins: 0 });
  });

  it('is left alone where it does not play them as they are, as a change of rate leaves it', () => {
    // The contents begin on frame 1 at 60 and on frame 0 at 24, as above.
    const { a, b, seq } = two([60, 1], 1, 41);
    a.commit(changeFrameRate(a.get(), 24, 1));
    sync(a, b);
    const ids = [200, 300, 400].map((frame) => place(b, seq, frame));
    const [fast, back, still] = ids;
    b.commit(setSpeed(b.get(), [fast], 2));
    b.commit([{ op: 'updateClip', id: back, patch: { reverse: true } }]);
    b.commit([{ op: 'updateClip', id: still, patch: { freeze: true } }]);
    sync(a, b);
    const alone = fork(b, 50);
    alone.commit(changeFrameRate(alone.get(), 60, 1));
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    for (const id of ids) {
      expect(placeOf(b, id).begins).toBe(0);
      expect(placeOf(b, id)).toEqual(placeOf(alone, id));
    }
  });

  it('leaves whoever placed it their own steps to take back', () => {
    const { a, b, seq } = two([60, 1], 1, 41);
    a.commit(changeFrameRate(a.get(), 24, 1));
    sync(a, b);
    // Placed, trimmed at its head by three frames, and slipped back to the first frame.
    const id = place(b, seq, 200);
    b.commit(trimClips(b.get(), [id], 'start', 3));
    b.commit(trimClips(b.get(), [id], 'end', -4));
    b.commit(slipClips(b.get(), [id], -3));
    sync(a, b);
    expect(placeOf(a, id)).toEqual({ start: 203, duration: 10, begins: 0 });
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    // Frame 0 of the sequence at 24 is frame 0 at 60, and the contents begin on frame 1.
    expect(placeOf(b, id).begins).toBe(1);
    // The slip is taken back: it begins where a cut on frame 3 at 24 is at 60.
    expect(b.undo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    expect(placeOf(a, id).begins).toBe(8);
    expect(b.undo()).toEqual(TAKEN);
    expect(b.undo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    // The compound clip as it was placed, whole and on its contents.
    keeps(a, id, 'as it was placed');
    expect(placeOf(a, id)).toMatchObject({ start: 500, begins: 1 });
    expect(b.undo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    expect(a.root().clips[id]).toBeUndefined();
  });
});
