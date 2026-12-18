import { describe, expect, it } from 'vitest';
import {
  MAIN,
  type ProjectStore,
  addCompoundToTimeline,
  applyEdits,
  changeFrameRate,
  clipAtFps,
  everyClip,
  fpsOf,
  framesToSeconds,
  innerFrameAt,
  makeClip,
  makeCompound,
  pasteClips,
  placeClips,
  rootOf,
  secondsToFrame,
  sequenceSpan,
  slipClips,
  trimClips,
  viewOf,
} from '../src';
import type { Clip, Edit, Fps, ID, Project } from '../src';
import { type Held, NOW, done, held } from './compound-store-helpers';
import { agree, fork, hidden, sync, scene, wellFormed } from './store-sequences-helpers';

const TAKEN = { changed: true, dropped: 0 };
const NTSC: [number, number] = [30000, 1001];

interface Stage {
  s: ProjectStore;
  /** X: on the main timeline from the first frame on, and once more later, moved and trimmed. */
  x: ID;
  /** The picture and the sound of the one that is moved and trimmed. */
  moved: ID[];
  /** Y, inside X. */
  y: ID;
}

/**
 * A project to change the frame rate of, at 30 frames a second, or brought to `rate` before
 * anything is made in it.
 *
 * X is made of the two clips on V1 and their sound, and Y inside X of the second of them. X is on
 * the main timeline a second time: placed later, trimmed by seven frames at its head and five at
 * its tail, and then moved to an odd frame. Two clips are on a track that is not there, so they are
 * shown nowhere: `lost`, a plain one, and `lostX`, which shows X from its third frame on.
 */
function stage(rate?: [number, number], client = 10): Stage {
  const { s } = scene(client);
  if (rate) s.commit(changeFrameRate(s.get(), ...rate));
  const x = done(makeCompound(s.get(), ['v1a', 'v1b'], { now: NOW }));
  s.commit(x.edits);
  s.look(x.seq);
  const y = done(makeCompound(s.get(), ['v1b'], { now: NOW + 1 }));
  s.commit(y.edits);
  s.look(MAIN);
  const again = done(addCompoundToTimeline(s.get(), x.seq, { frame: 311 }));
  s.commit(again.edits);
  s.commit(trimClips(s.get(), again.created, 'start', 7));
  s.commit(trimClips(s.get(), again.created, 'end', -5));
  s.commit(
    placeClips(
      s.get(),
      again.created.map((id) => ({ id, start: 333, trackId: s.get().clips[id].trackId })),
    ),
  );
  s.commit([
    { op: 'addClip', clip: makeClip('video', 'no such track', { id: 'lost', start: 77, duration: 31 }) },
    {
      op: 'addClip',
      clip: makeClip('video', 'no such track', {
        id: 'lostX',
        seqId: x.seq,
        start: 45,
        duration: 15,
        sourceIn: framesToSeconds(2, s.get().settings),
      }),
    },
  ]);
  s.undoManager.clear();
  expect(hidden(s)).toEqual(['lost', 'lostX']);
  return { s, x: x.seq, moved: again.created, y: y.seq };
}

const rateOf = (p: Project): Fps => ({ fpsNum: p.settings.fpsNum, fpsDen: p.settings.fpsDen });

/** Every clip a store holds, shown or not, by id. */
function allClips(h: Held): Map<ID, Clip> {
  const out = new Map<ID, Clip>();
  for (const c of [...everyClip(h.project), ...h.hidden]) out.set(c.id, c);
  return out;
}

/**
 * Every compound clip that plays what it shows as it is has something to show on its first frame
 * and on its last: it begins and ends on what is inside it.
 */
function onContents(p: Project): void {
  for (const seq of Object.keys(p.sequences)) {
    const view = viewOf(p, seq);
    for (const c of Object.values(view.clips)) {
      if (c.seqId == null) continue;
      const span = sequenceSpan(p, c.seqId);
      if (!span) continue;
      for (const local of [0, c.duration - 1]) {
        const inner = innerFrameAt(c, local, view);
        expect(inner, `${c.id} in ${seq}, frame ${local}`).toBeGreaterThanOrEqual(span.start);
        expect(inner, `${c.id} in ${seq}, frame ${local}`).toBeLessThan(span.end);
      }
    }
  }
}

/**
 * Change the frame rate of a store with the operation, made from the timeline `from`, and hold the
 * result to this: every clip of every sequence is named by the operation, once; the store has what
 * a snapshot gives for it, so nothing the operation placed was re-timed again; a clip shown nowhere,
 * which the operation cannot name, is re-timed by the store, once; every clip begins on the frame
 * its old one comes to; and it is all one step. Returns what the store holds afterwards.
 */
function change(s: ProjectStore, from: ID, to: [number, number]): Held {
  s.look(from);
  const before = held(s);
  const was = rateOf(before.project);
  const now: Fps = { fpsNum: to[0], fpsDen: to[1] };
  const k = fpsOf(now) / fpsOf(was);
  const steps = s.undoManager.undoStack.length;
  const edits = changeFrameRate(s.get(), ...to);

  const named = edits.flatMap((e) => (e.op === 'updateClip' ? [e.id] : []));
  expect([...named].sort()).toEqual(
    everyClip(before.project)
      .map((c) => c.id)
      .sort(),
  );
  expect(new Set(named).size).toBe(named.length);

  s.commit(edits);
  const after = held(s);
  expect(s.undoManager.undoStack).toHaveLength(steps + 1);
  wellFormed(s);
  // The same from wherever the operation was made: what the main timeline would have asked for.
  expect(after.project).toEqual(applyEdits(before.project, changeFrameRate(before.project, ...to)));
  expect(after.project).toEqual(rootOf(applyEdits(viewOf(before.project, from), edits)));
  expect(after.hidden).toEqual(before.hidden.map((c) => ({ ...c, ...clipAtFps(c, was, now) })));
  const old = allClips(before);
  expect(allClips(after).size).toBe(old.size);
  for (const [id, c] of allClips(after)) {
    const o = old.get(id) as Clip;
    expect(c.start, id).toBe(Math.round(o.start * k));
    if (c.seqId == null)
      expect(c.start + c.duration, id).toBe(Math.max(c.start + 1, Math.round((o.start + o.duration) * k)));
  }
  expect(after.project.markers.beat.frame).toBe(Math.round(before.project.markers.beat.frame * k));
  onContents(after.project);
  return after;
}

/** Take the last step back and make it again, looking at `from`: exactly `was`, and exactly `now`. */
function backAndForth(s: ProjectStore, from: ID, was: Held, now: Held): void {
  s.look(from);
  expect(s.undo()).toEqual(TAKEN);
  expect(held(s)).toEqual(was);
  wellFormed(s);
  expect(s.redo()).toEqual(TAKEN);
  expect(held(s)).toEqual(now);
  wellFormed(s);
}

describe('a change of frame rate in a project with compound clips made by the operations', () => {
  for (const from of ['main', 'X', 'Y'] as const) {
    const where = from === 'main' ? 'the main timeline' : `inside ${from}`;

    it(`from 30 to 24 and back to 30, made from ${where}: every clip once, and each step exact to take back`, () => {
      const f = stage();
      const { s } = f;
      const at = (name: typeof from): ID => (name === 'main' ? MAIN : name === 'X' ? f.x : f.y);
      const start = held(s);
      onContents(start.project);

      const slow = change(s, at(from), [24, 1]);
      // The compound clip that was moved and trimmed is where it was in real time, and begins
      // where a cut on its first frame inside would be now.
      for (const id of f.moved) {
        expect(slow.project.clips[id]).toMatchObject({ start: 266, duration: 39 });
        expect(secondsToFrame(slow.project.clips[id].sourceIn, slow.project.settings)).toBe(6);
      }
      expect(slow.project.sequences[f.x].clips.v1a).toMatchObject({ start: 0, duration: 24 });
      expect(slow.hidden.map((c) => [c.id, c.start, c.duration])).toEqual([
        ['lost', 62, 24],
        ['lostX', 36, 12],
      ]);
      backAndForth(s, at(from), start, slow);

      const again = change(s, at(from), [30, 1]);
      // The compound clips are on the frames they started on (a clip on other frames can come
      // back a frame off: 77 to 62 to 78). Where a compound clip begins inside has been rounded
      // twice, like a cut inside on that frame: 7 to 6 to 8, and for the unseen one 2 to 2 to 3.
      // The seconds it is kept in are set to that frame, by the operation for the one and by the
      // store for the other.
      for (const id of f.moved) {
        expect(again.project.clips[id]).toMatchObject({ start: 333, duration: 48 });
        expect(again.project.clips[id].sourceIn).toBe(framesToSeconds(8, again.project.settings));
      }
      expect(again.hidden.map((c) => [c.id, c.start, c.duration])).toEqual([
        ['lost', 78, 30],
        ['lostX', 45, 15],
      ]);
      const unseen = again.hidden.find((c) => c.id === 'lostX') as Clip;
      expect(unseen.sourceIn).toBe(framesToSeconds(3, again.project.settings));
      backAndForth(s, at(from), slow, again);

      // All the way back, looking somewhere else each time, and forward again.
      s.look(f.y);
      expect(s.undo()).toEqual(TAKEN);
      expect(held(s)).toEqual(slow);
      s.look(MAIN);
      expect(s.undo()).toEqual(TAKEN);
      expect(held(s)).toEqual(start);
      expect(s.canUndo).toBe(false);
      s.look(f.x);
      expect(s.redo()).toEqual(TAKEN);
      expect(s.redo()).toEqual(TAKEN);
      expect(held(s)).toEqual(again);
    });

    it(`from 25 to 29.97, made from ${where}: every clip once, and exact to take back`, () => {
      const f = stage([25, 1]);
      const { s } = f;
      const at = from === 'main' ? MAIN : from === 'X' ? f.x : f.y;
      const start = held(s);
      expect(start.project.settings).toMatchObject({ fpsNum: 25, fpsDen: 1 });
      onContents(start.project);
      const ntsc = change(s, at, NTSC);
      // The one that was moved and trimmed: frames 333 to 371 at 25 frames a second.
      for (const id of f.moved) expect(ntsc.project.clips[id]).toMatchObject({ start: 399, duration: 46 });
      backAndForth(s, at, start, ntsc);
      const back = change(s, at, [25, 1]);
      for (const id of f.moved) expect(back.project.clips[id]).toMatchObject({ start: 333, duration: 38 });
      backAndForth(s, at, ntsc, back);
    });
  }

  it('re-times in the store what a list of edits leaves out, once, and never what the list has placed', () => {
    for (const kept of ['none', 'main', 'X', 'Y'] as const) {
      const f = stage();
      const { s } = f;
      const before = held(s);
      const full = changeFrameRate(s.get(), 24, 1);
      const whole = applyEdits(before.project, full);
      // The list is cut down to the setting and the clips of one sequence, or to the setting alone.
      const seq = kept === 'main' ? MAIN : kept === 'X' ? f.x : kept === 'Y' ? f.y : null;
      const own = new Set(seq ? Object.keys(before.project.sequences[seq].clips) : []);
      const edits = full.filter(
        (e): e is Edit =>
          e.op === 'settings' ||
          (e.op === 'updateClip' && own.has(e.id)) ||
          (e.op === 'setMarker' && seq === MAIN),
      );
      expect(edits.length).toBeLessThan(full.length);
      s.look(f.x);
      s.commit(edits);
      // Each clip the list left out is where it comes to by itself, which here is where the whole
      // list puts it; and each one the list placed is where the list put it, not re-timed again.
      expect(held(s).project).toEqual(whole);
      expect(held(s).hidden.map((c) => [c.id, c.start, c.duration])).toEqual([
        ['lost', 62, 24],
        ['lostX', 36, 12],
      ]);
      expect(s.undoManager.undoStack).toHaveLength(1);
      expect(s.undo()).toEqual(TAKEN);
      expect(held(s)).toEqual(before);
      expect(s.redo()).toEqual(TAKEN);
      expect(held(s).project).toEqual(whole);
    }
  });
});

describe('a change of frame rate that is taken back after someone else has worked inside a compound clip', () => {
  /**
   * One changes the rate from 30 to 24. Then another, at 24, places X a third time on the main
   * timeline, pastes a clip inside X, trims a clip inside X, and moves the compound clip that had
   * been moved before: four steps. A third only listens.
   */
  function workedInside() {
    const f = stage();
    const a = f.s;
    const b = fork(a, 20);
    const listener = fork(a, 30);
    const all = [a, b, listener];
    const start = held(a);
    a.commit(changeFrameRate(a.get(), 24, 1));
    sync(...all);
    agree(...all);

    const third = done(addCompoundToTimeline(b.get(), f.x, { frame: 500 }));
    b.commit(third.edits);
    b.look(f.x);
    b.commit(pasteClips(b.get(), [b.get().clips.v1a], 100).edits);
    b.commit(trimClips(b.get(), ['v1a', 'a1a'], 'end', -3));
    b.look(MAIN);
    b.commit(
      placeClips(
        b.get(),
        f.moved.map((id) => ({ id, start: 401, trackId: b.get().clips[id].trackId })),
      ),
    );
    sync(...all);
    agree(...all);
    const worked = held(a);
    const pasted = Object.values(worked.project.sequences[f.x].clips).find((c) => c.start === 100) as Clip;
    expect(pasted).toMatchObject({ start: 100, duration: 24 });
    expect(worked.project.sequences[f.x].clips.v1a).toMatchObject({ start: 0, duration: 21 });
    for (const id of third.created)
      expect(worked.project.clips[id]).toMatchObject({ start: 500, duration: 48 });
    for (const id of f.moved) expect(worked.project.clips[id]).toMatchObject({ start: 401, duration: 39 });
    return { f, a, b, listener, all, start, worked, third: third.created, pasted };
  }

  it('re-times what they did once, leaves the rest as it was, and lets them take it back at the other rate', () => {
    const { f, a, b, listener, all, start, third, pasted } = workedInside();

    // The change of rate is taken back.
    expect(a.undo()).toEqual(TAKEN);
    sync(...all);
    agree(...all);
    const undone = held(a);
    expect(undone.project.settings).toMatchObject({ fpsNum: 30, fpsDen: 1 });
    const inside = undone.project.sequences[f.x].clips;
    // What the other placed or set since is brought to 30 frames a second, once.
    expect(inside[pasted.id]).toMatchObject({ start: 125, duration: 30 });
    expect(inside.v1a).toMatchObject({ start: 0, duration: 26 });
    expect(inside.a1a).toMatchObject({ start: 0, duration: 26 });
    for (const id of third) {
      expect(undone.project.clips[id]).toMatchObject({ start: 625, duration: 60, sourceIn: 0 });
    }
    // Of the one they moved, the start is theirs and the length is what it was before the change.
    for (const id of f.moved) {
      expect(undone.project.clips[id]).toMatchObject({
        start: 501,
        duration: 48,
        sourceIn: start.project.clips[id].sourceIn,
      });
    }
    // Everything they did not touch is exactly as it was, the clips that are shown nowhere too.
    const touched = new Set([pasted.id, 'v1a', 'a1a', ...third, ...f.moved]);
    for (const [id, c] of allClips(start)) if (!touched.has(id)) expect(allClips(undone).get(id)).toEqual(c);
    expect(allClips(undone).size).toBe(allClips(start).size + 1 + third.length);
    expect(undone.project.markers).toEqual(start.project.markers);
    onContents(undone.project);

    // The other takes back their four steps at a rate they were not made at: each comes to the
    // frame it has at 30, and the project is the one there was before any of this.
    for (let i = 0; i < 4; i++) {
      expect(b.undo()).toEqual(TAKEN);
      sync(...all);
      agree(...all);
    }
    expect(held(a)).toEqual(start);
    expect(held(listener)).toEqual(start);
    // And makes them again, at 30.
    for (let i = 0; i < 4; i++) expect(b.redo()).toEqual(TAKEN);
    sync(...all);
    agree(...all);
    expect(held(a)).toEqual(undone);
  });

  it('gives back exactly what the other had set when the change is made again', () => {
    const { f, a, all, worked } = workedInside();
    expect(a.undo()).toEqual(TAKEN);
    sync(...all);
    agree(...all);
    const undone = held(a);
    expect(undone.project.settings).toMatchObject({ fpsNum: 30, fpsDen: 1 });
    expect(a.redo()).toEqual(TAKEN);
    sync(...all);
    agree(...all);
    expect(held(a)).toEqual(worked);
    for (const id of f.moved) expect(a.root().clips[id]).toMatchObject({ start: 401, duration: 39 });
    expect(a.undo()).toEqual(TAKEN);
    sync(...all);
    agree(...all);
    expect(held(a)).toEqual(undone);
    expect(a.redo()).toEqual(TAKEN);
    sync(...all);
    agree(...all);
    expect(held(a)).toEqual(worked);
  });

  it('brings a compound clip that an undo puts back to the frame its contents were rounded to', () => {
    // At 24 frames a second, with a compound clip that begins on the frame its seconds read as
    // there: it was trimmed by two frames at 30, and two thirtieths of a second are frame 2 at 24.
    const build = (): Stage & { later: ID[] } => {
      const f = stage();
      const later = done(addCompoundToTimeline(f.s.get(), f.x, { frame: 600 }));
      f.s.commit(later.edits);
      f.s.commit(trimClips(f.s.get(), later.created, 'start', 2));
      f.s.commit(trimClips(f.s.get(), later.created, 'end', -10));
      f.s.commit(changeFrameRate(f.s.get(), 24, 1));
      f.s.undoManager.clear();
      return { ...f, later: later.created };
    };
    const f = build();
    const a = f.s;
    const b = fork(a, 20);
    const twoThirtieths = framesToSeconds(2, { fpsNum: 30, fpsDen: 1 });
    for (const id of f.later) {
      expect(a.root().clips[id].sourceIn).toBe(twoThirtieths);
      expect(secondsToFrame(a.root().clips[id].sourceIn, a.root().settings)).toBe(2);
    }
    // It is slipped by three frames, and someone else changes the rate back to 30.
    const slip = slipClips(a.get(), f.later, 3);
    expect(slip.length).toBeGreaterThan(0);
    a.commit(slip);
    for (const id of f.later) expect(secondsToFrame(a.root().clips[id].sourceIn, a.root().settings)).toBe(5);
    sync(a, b);
    b.commit(changeFrameRate(b.get(), 30, 1));
    sync(a, b);
    agree(a, b);
    for (const id of f.later) expect(secondsToFrame(a.root().clips[id].sourceIn, a.root().settings)).toBe(6);
    const slipped = held(a);

    // The slip is taken back. What it puts back was written at 24, where it was frame 2 of X: a
    // cut on that frame is on frame 3 at 30, and so is where the compound clip begins. Left as it
    // was written, two thirtieths of a second, it would begin one frame before that cut.
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    for (const id of f.later) {
      expect(a.root().clips[id].sourceIn).toBe(framesToSeconds(3, a.root().settings));
    }
    // It is where the change of rate alone would have left it, had it never been slipped.
    const plain = build();
    plain.s.commit(changeFrameRate(plain.s.get(), 30, 1));
    const picture = (at: Stage): Clip =>
      Object.values(at.s.root().clips).find(
        (c) => c.seqId === at.x && c.type === 'video' && c.start > 500,
      ) as Clip;
    expect(picture(f)).toMatchObject({
      start: picture(plain).start,
      duration: picture(plain).duration,
      sourceIn: picture(plain).sourceIn,
    });
    onContents(a.root());
    // And the slip is made again as it stood.
    expect(a.redo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    expect(held(a)).toEqual(slipped);
  });
});
