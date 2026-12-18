import { describe, expect, it } from 'vitest';
import {
  MAIN,
  type ProjectStore,
  addCompoundToTimeline,
  changeFrameRate,
  clipEnd,
  deleteClips,
  deleteSequence,
  deleteUnusedSequences,
  duplicateSequence,
  freezeFrame,
  makeClip,
  makeCompound,
  makeIndependent,
  pasteClips,
  renameSequence,
  setSpeed,
  slipClips,
  speedRefusal,
  splitClips,
  takeApart,
  trimClips,
  viewOf,
} from '../src';
import type { Clip, Edit, ID, Project } from '../src';
import { NOW, commitAndCompare, done, held } from './compound-store-helpers';
import { hidden, scene, wellFormed } from './store-sequences-helpers';

const TAKEN = { changed: true, dropped: 0 };

/** What the operations below are tried on. */
interface Stage {
  s: ProjectStore;
  /** X is on the main timeline, over frames 0 to 60: picture `xPic`, sound `xSnd`. */
  x: ID;
  xPic: ID;
  xSnd: ID;
  /** Y is inside X, over frames 30 to 60: picture `yPic`, sound `ySnd`. */
  y: ID;
  yPic: ID;
  ySnd: ID;
  /** Z is on the main timeline, over frames 100 to 130, a picture alone: `zPic`. */
  z: ID;
  zPic: ID;
}

/**
 * A project with compound clips made by the operation itself, one of them inside another.
 *
 * The main timeline has X (0 to 60, picture and sound), Z (100 to 130, picture only), and a clip
 * `v1c` with its sound `a1c` at 200 to 230. X holds `v1a` with `a1a` at 0 to 30, and Y at 30 to 60.
 * Y holds `v1b` with `a1b`. Z holds `v2a`. Nothing of it is there to take back.
 */
function stage(): Stage {
  const { s, v1, a1 } = scene(10);
  s.commit([
    { op: 'addClip', clip: makeClip('video', v1.id, { id: 'v1c', start: 200, duration: 30, linkId: 'Lc' }) },
    { op: 'addClip', clip: makeClip('audio', a1.id, { id: 'a1c', start: 200, duration: 30, linkId: 'Lc' }) },
  ]);
  const made = (ids: ID[], at: number) => {
    const r = done(makeCompound(s.get(), ids, { now: NOW + at }));
    s.commit(r.edits);
    const clips = s.get().clips;
    return {
      seq: r.seq,
      pic: r.created.find((id) => clips[id].type === 'video') as ID,
      snd: r.created.find((id) => clips[id].type === 'audio') as ID,
    };
  };
  const x = made(['v1a', 'v1b'], 0);
  s.look(x.seq);
  const y = made(['v1b'], 1);
  s.look(MAIN);
  const z = made(['v2a'], 2);
  s.undoManager.clear();
  expect(hidden(s)).toEqual([]);
  return { s, x: x.seq, xPic: x.pic, xSnd: x.snd, y: y.seq, yPic: y.pic, ySnd: y.snd, z: z.seq, zPic: z.pic };
}

/** Where to look from: the main timeline, inside X, or inside Y. */
type From = 'main' | 'X' | 'Y';
const seqOf = (f: Stage, from: From): ID => (from === 'main' ? MAIN : from === 'X' ? f.x : f.y);

/**
 * Do one thing through a store, looking at the timeline `from`, and hold the store to it: it has
 * the project a snapshot gives for the same edits, from the timeline looked at and from every
 * other; no clip is shown nowhere; the whole of it is one step to take back; and taking it back
 * and making it again give exactly what there was, whichever timeline is looked at meanwhile.
 * Returns the stage, with the thing done.
 */
function through(from: From, edits: (v: Project, f: Stage) => Edit[], before?: (f: Stage) => void): Stage {
  const f = stage();
  const { s } = f;
  before?.(f);
  s.undoManager.clear();
  s.look(seqOf(f, from));
  const was = held(s);
  const list = edits(s.get(), f);
  expect(list.length).toBeGreaterThan(0);
  expect(commitAndCompare(s, list, `looking at ${from}`)).toBe(true);
  expect(hidden(s)).toEqual([]);
  const now = held(s);
  expect(now).not.toEqual(was);
  // Taken back and made again from every timeline there is before it and after it.
  const everywhere = Object.keys(was.project.sequences).filter((id) =>
    Object.hasOwn(now.project.sequences, id),
  );
  expect(everywhere.length).toBeGreaterThan(1);
  for (const seq of everywhere) {
    s.look(seq);
    expect(s.undo(), `undo, looking at ${seq}`).toEqual(TAKEN);
    expect(held(s), `undo, looking at ${seq}`).toEqual(was);
    wellFormed(s);
    expect(s.canUndo).toBe(false);
    s.look(seq);
    expect(s.redo(), `redo, looking at ${seq}`).toEqual(TAKEN);
    expect(held(s), `redo, looking at ${seq}`).toEqual(now);
    wellFormed(s);
    expect(s.canRedo).toBe(false);
  }
  s.look(seqOf(f, from));
  return f;
}

/** The clips of a sequence of a store. */
const clipsOf = (s: ProjectStore, seq: ID): Clip[] => Object.values(s.root().sequences[seq].clips);
/** The clips of a sequence that show the sequence `shown`. */
const showing = (s: ProjectStore, seq: ID, shown: ID): Clip[] =>
  clipsOf(s, seq).filter((c) => c.seqId === shown);

describe('each operation on compound clips, through the shared document', () => {
  it('make, on the main timeline and inside a compound clip', () => {
    const outer = through('main', (v) => done(makeCompound(v, ['v1c'], { now: NOW + 9 })).edits);
    expect(Object.keys(outer.s.root().sequences)).toHaveLength(5);
    expect(clipsOf(outer.s, MAIN).filter((c) => c.seqId == null)).toEqual([]);

    const inner = through('X', (v) => done(makeCompound(v, ['v1a'], { now: NOW + 9 })).edits);
    const made = Object.keys(inner.s.root().sequences).find(
      (id) => ![MAIN, inner.x, inner.y, inner.z].includes(id),
    ) as ID;
    // It is made of the clip and its sound, inside X, and X holds nothing but compound clips now.
    expect(
      clipsOf(inner.s, made)
        .map((c) => c.id)
        .sort(),
    ).toEqual(['a1a', 'v1a']);
    expect(showing(inner.s, inner.x, made)).toHaveLength(2);
    expect(clipsOf(inner.s, inner.x).filter((c) => c.seqId == null)).toEqual([]);
  });

  it('take apart, on the main timeline and inside a compound clip', () => {
    const outer = through('main', (v, f) => done(takeApart(v, f.xPic)).edits);
    // What X held is on the main timeline, the compound clip inside it too. X stays in the library.
    expect(showing(outer.s, MAIN, outer.x)).toEqual([]);
    expect(showing(outer.s, MAIN, outer.y)).toHaveLength(2);
    expect(Object.hasOwn(outer.s.root().sequences, outer.x)).toBe(true);

    const inner = through('X', (v, f) => done(takeApart(v, f.ySnd)).edits);
    expect(showing(inner.s, inner.x, inner.y)).toEqual([]);
    expect(clipsOf(inner.s, inner.x)).toHaveLength(4);
  });

  it('place from the library, on the main timeline and inside a compound clip', () => {
    const outer = through('main', (v, f) => done(addCompoundToTimeline(v, f.x, { frame: 300 })).edits);
    expect(showing(outer.s, MAIN, outer.x)).toHaveLength(4);
    const nested = through('main', (v, f) => done(addCompoundToTimeline(v, f.y, { frame: 300 })).edits);
    expect(showing(nested.s, MAIN, nested.y)).toHaveLength(2);
    const inner = through('X', (v, f) => done(addCompoundToTimeline(v, f.z, { frame: 300 })).edits);
    expect(showing(inner.s, inner.x, inner.z)).toHaveLength(1);
    // A compound clip is not placed inside itself, or inside one it holds: nothing is written.
    const f = stage();
    f.s.look(f.y);
    expect(addCompoundToTimeline(f.s.get(), f.x, { frame: 300 })).toMatchObject({ edits: [] });
    expect(addCompoundToTimeline(f.s.get(), f.y, { frame: 300 })).toMatchObject({ edits: [] });
  });

  it('duplicate in the library, from any timeline', () => {
    for (const from of ['main', 'X', 'Y'] as const) {
      const f = through(from, (v, at) => done(duplicateSequence(v, at.x, NOW + 9)).edits);
      const copy = Object.values(f.s.root().sequences).find((q) => q.name === 'Compound 1 copy');
      expect(copy).toBeDefined();
      // The copy has clips of its own that show the same Y, and nothing shows the copy.
      expect(Object.keys(copy?.clips ?? {})).toHaveLength(4);
      expect(Object.values(copy?.clips ?? {}).filter((c) => c.seqId === f.y)).toHaveLength(2);
      for (const seq of Object.keys(f.s.root().sequences))
        expect(showing(f.s, seq, copy?.id as ID)).toEqual([]);
    }
  });

  it('an independent copy, on the main timeline and inside a compound clip', () => {
    const outer = through('main', (v, f) => done(makeIndependent(v, f.xPic, NOW + 9)).edits);
    expect(showing(outer.s, MAIN, outer.x)).toEqual([]);
    expect(Object.keys(outer.s.root().sequences)).toHaveLength(5);
    const inner = through('X', (v, f) => done(makeIndependent(v, f.yPic, NOW + 9)).edits);
    expect(showing(inner.s, inner.x, inner.y)).toEqual([]);
    expect(clipsOf(inner.s, inner.y)).toHaveLength(2);
  });

  it('rename, from any timeline', () => {
    for (const from of ['main', 'X', 'Y'] as const) {
      const f = through(from, (v, at) => renameSequence(v, at.x, 'Opening'));
      expect(f.s.root().sequences[f.x].name).toBe('Opening');
    }
  });

  it('delete from the library, from any timeline but its own', () => {
    for (const from of ['main', 'X'] as const) {
      const f = through(from, (v, at) => deleteSequence(v, at.y));
      expect(Object.hasOwn(f.s.root().sequences, f.y)).toBe(false);
      expect(showing(f.s, f.x, f.y)).toEqual([]);
      expect(
        clipsOf(f.s, f.x)
          .map((c) => c.id)
          .sort(),
      ).toEqual(['a1a', 'v1a']);
    }
    // One that holds another takes only itself: the one inside stays in the library.
    const f = through('main', (v, at) => deleteSequence(v, at.x));
    expect(Object.keys(f.s.root().sequences).sort()).toEqual([MAIN, f.y, f.z].sort());
    expect(
      clipsOf(f.s, f.y)
        .map((c) => c.id)
        .sort(),
    ).toEqual(['a1b', 'v1b']);
  });

  it('delete from the library while looking at it: the main timeline is looked at from then on', () => {
    const f = stage();
    const { s } = f;
    s.look(f.y);
    const was = held(s);
    s.commit(deleteSequence(s.get(), f.y));
    expect(s.looking()).toBe(MAIN);
    expect(Object.hasOwn(s.root().sequences, f.y)).toBe(false);
    expect(hidden(s)).toEqual([]);
    wellFormed(s);
    expect(s.undoManager.undoStack).toHaveLength(1);
    expect(s.undo()).toEqual(TAKEN);
    expect(held(s)).toEqual(was);
    // Taking it back does not open it again.
    expect(s.looking()).toBe(MAIN);
    expect(s.redo()).toEqual(TAKEN);
    expect(Object.hasOwn(s.root().sequences, f.y)).toBe(false);
    expect(s.undo()).toEqual(TAKEN);
    expect(held(s)).toEqual(was);
  });

  it('delete unused, from any timeline', () => {
    for (const from of ['main', 'X', 'Y'] as const) {
      // Z is shown nowhere once its picture is deleted. Y is shown inside X, and stays.
      const f = through(
        from,
        (v) => deleteUnusedSequences(v, []).edits,
        (at) => at.s.commit(deleteClips(at.s.get(), [at.zPic])),
      );
      expect(Object.keys(f.s.root().sequences).sort()).toEqual([MAIN, f.x, f.y].sort());
    }
    // The one that is looked at is kept by the caller, who passes it.
    const f = stage();
    f.s.commit(deleteClips(f.s.get(), [f.zPic]));
    f.s.look(f.z);
    expect(deleteUnusedSequences(f.s.get(), [f.z])).toEqual({ edits: [], count: 0 });
  });
});

describe('the operations that know of compound clips, through the shared document', () => {
  it('paste, on the main timeline and inside a compound clip', () => {
    const outer = through('main', (v, f) => pasteClips(v, [v.clips[f.xPic], v.clips[f.xSnd]], 400).edits);
    const pasted = showing(outer.s, MAIN, outer.x).filter((c) => c.start === 400);
    expect(pasted).toHaveLength(2);
    expect(pasted[0].linkId).toBe(pasted[1].linkId);
    expect(pasted[0].linkId).not.toBe(outer.s.root().clips[outer.xPic].linkId);

    // What is copied inside Y, a plain clip, and what is copied on the main timeline, Z.
    const inner = through('X', (v, f) => {
      const main = viewOf(v, MAIN);
      return pasteClips(v, [viewOf(v, f.y).clips.v1b, main.clips[f.zPic]], 400).edits;
    });
    expect(clipsOf(inner.s, inner.x).filter((c) => c.start >= 400)).toHaveLength(2);
    expect(showing(inner.s, inner.x, inner.z)).toHaveLength(1);

    // A compound clip is not pasted into itself, or into one it holds: a note, and no edit.
    const f = stage();
    f.s.look(f.y);
    const main = viewOf(f.s.get(), MAIN);
    const refused = pasteClips(f.s.get(), [main.clips[f.xPic]], 400);
    expect(refused.edits).toEqual([]);
    expect(refused.notes).toHaveLength(1);
  });

  it('split, on the main timeline and inside a compound clip', () => {
    const outer = through('main', (v, f) => splitClips(v, [f.xPic, f.xSnd], 20).edits);
    const pieces = showing(outer.s, MAIN, outer.x).sort((a, b) => a.start - b.start);
    expect(pieces.map((c) => [c.start, clipEnd(c)])).toEqual([
      [0, 20],
      [0, 20],
      [20, 60],
      [20, 60],
    ]);
    // The second piece begins in X where the first one ends.
    expect(pieces.map((c) => Math.round(c.sourceIn * 30))).toEqual([0, 0, 20, 20]);
    const inner = through('X', (v, f) => splitClips(v, [f.yPic, f.ySnd], 45).edits);
    expect(showing(inner.s, inner.x, inner.y)).toHaveLength(4);
  });

  it('trim, which stops where what is inside ends', () => {
    const shorter = through('main', (v, f) => trimClips(v, [f.xPic, f.xSnd], 'end', -10));
    expect(shorter.s.root().clips[shorter.xPic]).toMatchObject({ start: 0, duration: 50 });
    const later = through('X', (v, f) => trimClips(v, [f.yPic, f.ySnd], 'start', 10));
    expect(later.s.root().sequences[later.x].clips[later.yPic]).toMatchObject({ start: 40, duration: 20 });
    expect(Math.round(later.s.root().sequences[later.x].clips[later.yPic].sourceIn * 30)).toBe(40);
    // It can be drawn out again as far as what is inside goes, and no further.
    const again = through(
      'main',
      (v, f) => trimClips(v, [f.xPic, f.xSnd], 'end', 100),
      (f) => f.s.commit(trimClips(f.s.get(), [f.xPic, f.xSnd], 'end', -10)),
    );
    expect(again.s.root().clips[again.xPic].duration).toBe(60);
    expect(again.s.root().clips[again.xSnd].duration).toBe(60);
    // One that shows all of it has nowhere to go at either end: nothing is written.
    const f = stage();
    expect(trimClips(f.s.get(), [f.xPic, f.xSnd], 'end', 100)).toEqual([]);
    expect(trimClips(f.s.get(), [f.xPic, f.xSnd], 'start', -100)).toEqual([]);
  });

  it('slip, by whole frames of what is inside', () => {
    const f = through(
      'main',
      (v, at) => slipClips(v, [at.xPic, at.xSnd], 5),
      (at) => at.s.commit(trimClips(at.s.get(), [at.xPic, at.xSnd], 'end', -10)),
    );
    for (const id of [f.xPic, f.xSnd]) {
      expect(f.s.root().clips[id]).toMatchObject({ start: 0, duration: 50 });
      expect(Math.round(f.s.root().clips[id].sourceIn * 30)).toBe(5);
    }
    // With nothing left on either side there is nowhere to slip to.
    const whole = stage();
    expect(slipClips(whole.s.get(), [whole.xPic, whole.xSnd], 5)).toEqual([]);
  });

  it('speed, for a picture alone, and refused where the sound would leave normal speed', () => {
    const f = through('main', (v, at) => setSpeed(v, [at.zPic], 2));
    expect(f.s.root().clips[f.zPic]).toMatchObject({ speed: 2, start: 100, duration: 15 });
    const back = through('main', (v, at) => setSpeed(v, [at.zPic], 1, true));
    expect(back.s.root().clips[back.zPic]).toMatchObject({ reverse: true, duration: 30 });
    const g = stage();
    expect(speedRefusal(g.s.get(), [g.xPic, g.xSnd], { speed: 2 })).toEqual(expect.any(String));
    expect(setSpeed(g.s.get(), [g.xPic, g.xSnd], 2)).toEqual([]);
  });

  it('freeze frame, of a compound clip on the main timeline and of one inside another', () => {
    const outer = through('main', (v, f) => freezeFrame(v, f.xPic, 20, 12).edits);
    const stills = clipsOf(outer.s, MAIN).filter((c) => c.seqId === outer.x && c.type === 'video');
    expect(stills.length).toBeGreaterThan(1);
    const inner = through('X', (v, f) => freezeFrame(v, f.yPic, 40, 12).edits);
    expect(
      clipsOf(inner.s, inner.x).filter((c) => c.seqId === inner.y && c.type === 'video').length,
    ).toBeGreaterThan(1);
  });

  it('a change of frame rate, from any timeline', () => {
    for (const from of ['main', 'X', 'Y'] as const) {
      const f = through(from, (v) => changeFrameRate(v, 24, 1));
      expect(f.s.root().settings).toMatchObject({ fpsNum: 24, fpsDen: 1 });
      expect(f.s.root().clips[f.xPic]).toMatchObject({ start: 0, duration: 48 });
      expect(f.s.root().sequences[f.x].clips[f.yPic]).toMatchObject({ start: 24, duration: 24 });
      expect(f.s.root().sequences[f.y].clips.v1b).toMatchObject({ start: 24, duration: 24 });
      expect(f.s.root().clips.v1c).toMatchObject({ start: 160, duration: 24 });
    }
  });
});
