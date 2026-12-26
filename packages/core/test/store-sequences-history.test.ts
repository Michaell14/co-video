import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  MAIN,
  ProjectStore,
  SETTINGS_SCHEMA,
  changeFrameRate,
  everyClip,
  framesToSeconds,
  makeClip,
  makeTrack,
  overlappingClips,
  parseProjectFile,
  serializeProject,
  setRamp,
  shapeRamp,
  sourceSpan,
  sourceTimeAt,
  tracksOf,
  viewOf,
} from '../src';
import type { Clip, Edit, ID, Project } from '../src';
import { connect } from './helpers';
import {
  clipsIn,
  compound,
  fork,
  hidden,
  innerId,
  keysIn,
  mapOf,
  open,
  pictureOf,
  scene,
  soundOf,
  sync,
  wellFormed,
} from './store-sequences-helpers';

const TAKEN = { changed: true, dropped: 0 };
const schemaOf = (s: ProjectStore): unknown => s.doc.getMap('meta').get('schema');

/** The scene with the compound clips `X` (of `v1a` and `a1a`) and `Y` (of `v2a`) made in it. */
function compounds() {
  const made = scene();
  const { s, v1, v2, a1 } = made;
  s.commit(compound(s.get(), ['v1a', 'a1a'], 'X'));
  s.commit(compound(s.get(), ['v2a'], 'Y'));
  return { ...made, xv: innerId('X', v1), xa: innerId('X', a1), yv: innerId('Y', v2) };
}

/** Where every clip of every sequence is, and every clip that is hidden: start and length by id. */
function places(s: ProjectStore): Record<ID, [number, number]> {
  const out: Record<ID, [number, number]> = {};
  for (const c of [...everyClip(s.root()), ...s.hiddenClips()]) out[c.id] = [c.start, c.duration];
  return out;
}

/** `places` as a change of frame rate by the factor `k` leaves them. */
function atRate(was: Record<ID, [number, number]>, k: number): Record<ID, [number, number]> {
  const out: Record<ID, [number, number]> = {};
  for (const [id, [start, duration]] of Object.entries(was)) {
    const from = Math.round(start * k);
    out[id] = [from, Math.max(from + 1, Math.round((start + duration) * k)) - from];
  }
  return out;
}

describe('undo and redo of a compound clip', () => {
  it('takes back the making of one in a single step, and makes it again', () => {
    const { s, v1, a1 } = scene();
    const before = s.get();
    const steps = s.undoManager.undoStack.length;
    s.commit(compound(before, ['v1a', 'a1a'], 'X'));
    expect(s.undoManager.undoStack.length).toBe(steps + 1);
    const after = s.get();
    expect(clipsIn(s, 'X')).toEqual(['a1a', 'v1a']);
    expect(clipsIn(s, MAIN)).toEqual(['a1b', 'v1b', 'v2a', pictureOf('X'), soundOf('X')].sort());
    // Making it wrote where each clip is on no clip: only which track it is on.
    expect(after.sequences.X.clips.v1a).toEqual({ ...before.clips.v1a, trackId: innerId('X', v1) });
    expect(after.sequences.X.clips.a1a).toEqual({ ...before.clips.a1a, trackId: innerId('X', a1) });

    expect(s.undo()).toEqual(TAKEN);
    expect(s.get()).toEqual(before);
    expect(mapOf(s, 'sequences').size).toBe(0);
    expect(mapOf(s, 'seqTracks').size).toBe(0);
    expect(mapOf(s, 'clips').has(pictureOf('X'))).toBe(false);
    expect(hidden(s)).toEqual([]);
    expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
    expect(s.redo()).toEqual(TAKEN);
    expect(s.get()).toEqual(after);
    expect(hidden(s)).toEqual([]);
    expect(new ProjectStore(s.doc).get()).toEqual(after);
    // And any number of times.
    for (let i = 0; i < 3; i++) {
      expect(s.undo()).toEqual(TAKEN);
      expect(s.get()).toEqual(before);
      expect(s.redo()).toEqual(TAKEN);
      expect(s.get()).toEqual(after);
    }
    wellFormed(s);
  });

  it('takes back a change inside one compound clip while another is looked at', () => {
    const { s } = scene();
    s.commit(compound(s.get(), ['v2a'], 'Y'));
    s.commit(compound(s.get(), ['v1a', 'a1a'], 'X'));
    s.commit([{ op: 'updateClip', id: 'v1a', patch: { start: 7 } }]);
    s.look('Y');
    const looked = s.get();
    let told = 0;
    s.subscribe(() => told++);
    expect(s.undo()).toEqual(TAKEN);
    expect(told).toBe(1);
    expect(s.looking()).toBe('Y');
    expect(s.get().seq).toBe('Y');
    // What is looked at is the objects it was: nothing of it changed.
    expect(s.get().clips).toBe(looked.clips);
    expect(s.get().tracks).toBe(looked.tracks);
    expect(s.get().sequences.Y).toBe(looked.sequences.Y);
    expect(s.get().sequences.X.clips.v1a.start).toBe(0);
    expect(s.redo()).toEqual(TAKEN);
    expect(s.get().sequences.X.clips.v1a.start).toBe(7);
    expect(s.get().sequences.Y).toBe(looked.sequences.Y);
    // The other compound clip is unmade, and remade, under the eyes of whoever looks at this one.
    s.undo();
    expect(s.undo()).toEqual(TAKEN);
    expect(Object.keys(s.get().sequences).sort()).toEqual(['Y', MAIN].sort());
    expect(s.looking()).toBe('Y');
    expect(s.get().sequences.Y).toBe(looked.sequences.Y);
    expect(s.root().clips.v1a.start).toBe(0);
    expect(s.redo()).toEqual(TAKEN);
    expect(clipsIn(s, 'X')).toEqual(['a1a', 'v1a']);
    expect(s.looking()).toBe('Y');
    wellFormed(s);
  });

  it('gives back a compound clip that was deleted, with everything that showed it and everything in it', () => {
    const { s, xv, xa } = compounds();
    const before = s.get();
    // The way the operation deletes one: what shows it, what is in it, its tracks, its entry.
    s.commit([
      { op: 'removeClip', id: pictureOf('X') },
      { op: 'removeClip', id: soundOf('X') },
      { op: 'removeClip', id: 'v1a' },
      { op: 'removeClip', id: 'a1a' },
      { op: 'removeTrack', id: xv },
      { op: 'removeTrack', id: xa },
      { op: 'removeSequence', id: 'X' },
    ]);
    const after = s.get();
    expect(Object.keys(after.sequences).sort()).toEqual(['Y', MAIN].sort());
    expect(keysIn(s, 'sequences')).toEqual({ Y: ['createdAt', 'name'] });
    expect(Object.keys(keysIn(s, 'seqTracks'))).toEqual([innerId('Y', tracksOf(after).video[1])]);
    expect(s.undo()).toEqual(TAKEN);
    expect(s.get()).toEqual(before);
    expect(hidden(s)).toEqual([]);
    expect(s.redo()).toEqual(TAKEN);
    expect(s.get()).toEqual(after);
    expect(hidden(s)).toEqual([]);
  });
});

describe('clips on the same frames inside a compound clip', () => {
  it('are moved apart inside it, onto a track that is added there', () => {
    const { s, v1, v2, xv } = compounds();
    const main = s.get().sequences[MAIN];
    s.commit([{ op: 'addClip', clip: makeClip('video', xv, { id: 'zz', start: 10, duration: 30 }) }]);
    expect(overlappingClips(viewOf(s.get(), 'X'))).toEqual(new Set(['v1a', 'zz']));
    expect(s.get().sequences[MAIN]).toBe(main);
    expect(s.resolveOverlaps()).toBe(1);
    const inside = s.get().sequences.X;
    expect(overlappingClips(viewOf(s.get(), 'X')).size).toBe(0);
    // The clip is still inside, on a new track of the compound clip, above the one it was on.
    const moved = inside.clips.zz;
    expect(moved).toMatchObject({ start: 10, duration: 30 });
    expect(moved.trackId).not.toBe(xv);
    expect(inside.tracks[moved.trackId]).toMatchObject({ kind: 'video', seq: 'X' });
    expect(inside.tracks[moved.trackId].order).toBeGreaterThan(inside.tracks[xv].order);
    expect(mapOf(s, 'seqTracks').get(moved.trackId)!.get('seq')).toBe('X');
    expect(mapOf(s, 'tracks').has(moved.trackId)).toBe(false);
    // The main timeline has free tracks, and got neither the clip nor a track.
    expect(s.get().sequences[MAIN]).toBe(main);
    expect(Object.keys(s.root().tracks).sort()).toEqual(
      [v1.id, v2.id, ...tracksOf(s.root()).audio.map((t) => t.id)].sort(),
    );
    expect(s.resolveOverlaps()).toBe(0);
    wellFormed(s);
  });

  it('are moved apart onto a free track of the compound clip when it has one, and each sequence by itself', () => {
    const { s, v2, xv } = compounds();
    const free = { ...makeTrack('video', 9, 'Free', 'X'), id: 'X.free' };
    s.commit([
      { op: 'addTrack', track: free },
      { op: 'addClip', clip: makeClip('video', xv, { id: 'zz', start: 10, duration: 30 }) },
      // And two clips on the same frames of the main timeline, at the same time.
      {
        op: 'addClip',
        clip: makeClip('video', s.root().clips.v1b.trackId, { id: 'zm', start: 35, duration: 10 }),
      },
    ]);
    const tracks = Object.keys(mapOf(s, 'seqTracks').toJSON()).length + mapOf(s, 'tracks').size;
    s.look('Y');
    expect(s.resolveOverlaps()).toBe(2);
    expect(s.root().sequences.X.clips.zz.trackId).toBe(free.id);
    expect(s.root().clips.zm.trackId).toBe(v2.id);
    expect(Object.keys(mapOf(s, 'seqTracks').toJSON()).length + mapOf(s, 'tracks').size).toBe(tracks);
    expect(overlappingClips(s.root()).size).toBe(0);
    expect(overlappingClips(viewOf(s.root(), 'X')).size).toBe(0);
    wellFormed(s);
  });

  it('are moved apart inside it when an undo brings one back onto frames someone else has taken since', () => {
    const { s: a, xv } = compounds();
    const b = fork(a, 20);
    a.commit([{ op: 'updateClip', id: 'v1a', patch: { start: 200 } }]);
    sync(a, b);
    b.commit([{ op: 'addClip', clip: makeClip('video', xv, { id: 'cb', start: 0, duration: 30 }) }]);
    sync(a, b);
    const mainTracks = Object.keys(a.root().tracks).sort();
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    for (const s of [a, b]) {
      const inside = s.root().sequences.X;
      expect(inside.clips.v1a.start).toBe(0);
      expect(inside.clips.cb).toMatchObject({ start: 0, trackId: xv });
      // It came back inside, and gave way to a new track there, not to one of the main timeline.
      expect(inside.clips.v1a.trackId).not.toBe(xv);
      expect(inside.tracks[inside.clips.v1a.trackId]).toMatchObject({ kind: 'video', seq: 'X' });
      expect(Object.keys(s.root().tracks).sort()).toEqual(mainTracks);
      expect(overlappingClips(viewOf(s.root(), 'X')).size).toBe(0);
      wellFormed(s);
    }
    // The track is part of the step, and goes with the redo.
    expect(a.redo()).toEqual(TAKEN);
    sync(a, b);
    for (const s of [a, b]) {
      const inside = s.root().sequences.X;
      expect(inside.clips.v1a).toMatchObject({ start: 200, trackId: xv });
      expect(Object.values(inside.tracks).filter((t) => t.kind === 'video')).toHaveLength(1);
      expect(Object.keys(s.root().tracks).sort()).toEqual(mainTracks);
    }
    expect(b.root()).toEqual(a.root());
  });
});

describe('a picture and its sound, linked, inside a compound clip', () => {
  /** How far apart picture and sound are in their media on the frames they share, at most. */
  const apartBy = (p: Project, picture: Clip, sound: Clip): number => {
    const [v, a] = [p.clips[picture.id], p.clips[sound.id]];
    const from = Math.max(v.start, a.start);
    const to = Math.min(v.start + v.duration, a.start + a.duration);
    expect(to - from).toBeGreaterThan(0);
    let worst = 0;
    for (let f = from; f < to; f++) {
      worst = Math.max(worst, Math.abs(sourceTimeAt(v, f - v.start, p) - sourceTimeAt(a, f - a.start, p)));
    }
    return worst;
  };

  it('go back together when a move of both is undone after someone else set a ramp', () => {
    const a = new ProjectStore();
    a.initIfEmpty();
    const b = new ProjectStore();
    connect(a.doc, b.doc);
    const xv = makeTrack('video', 0, 'V1', 'X');
    const xa = makeTrack('audio', 0, 'A1', 'X');
    // A split edit: the sound begins fifteen frames before its picture.
    const picture = makeClip('video', xv.id, { start: 45, duration: 105, sourceIn: 1.5, linkId: 'take' });
    const sound = makeClip('audio', xa.id, { start: 30, duration: 120, sourceIn: 1, linkId: 'take' });
    a.commit([
      { op: 'addSequence', sequence: { id: 'X', name: 'Compound 1', createdAt: 0 } },
      { op: 'addTrack', track: xv },
      { op: 'addTrack', track: xa },
      { op: 'addClip', clip: picture },
      { op: 'addClip', clip: sound },
    ]);
    // Both look at the main timeline: the clips are found inside without anyone looking there.
    const inside = (s: ProjectStore): Project => viewOf(s.get(), 'X');
    const ids = [picture.id, sound.id];
    expect(apartBy(inside(a), picture, sound)).toBeLessThan(1e-9);
    b.commit(
      ids.map((id): Edit => ({ op: 'updateClip', id, patch: { start: inside(b).clips[id].start + 45 } })),
    );
    for (const shape of ['hero', 'bullet'] as const) {
      const p = inside(a);
      const { in: from, out: to } = sourceSpan(p.clips[picture.id], p);
      a.commit(setRamp(p, [picture.id], { ramps: { [picture.id]: shapeRamp(shape, from, to, false) } }));
    }
    const made = inside(a).clips;
    expect(apartBy(inside(a), picture, sound)).toBeLessThan(1e-9);
    // The ramp has placed the sound anew: where it starts is no longer what the move wrote.
    const placed = made[sound.id].start - made[picture.id].start;
    expect(made[picture.id].start).toBe(picture.start + 45);

    expect(b.undo()).toEqual(TAKEN);
    for (const s of [a, b]) {
      expect(inside(s).clips[picture.id]).toEqual({ ...made[picture.id], start: picture.start });
      expect(inside(s).clips[sound.id]).toEqual({ ...made[sound.id], start: picture.start + placed });
      expect(apartBy(inside(s), picture, sound)).toBeLessThan(1e-9);
    }
    expect(b.redo()).toEqual(TAKEN);
    for (const s of [a, b]) expect(inside(s).clips).toEqual(made);
    expect(new ProjectStore(a.doc).get()).toEqual(b.get());
  });
});

describe('replacing the whole project', () => {
  it('writes every compound clip with its tracks and clips, in one step', () => {
    const from = compounds();
    const to = open(77);
    to.initIfEmpty({ name: 'Other' });
    const was = to.get();
    expect(schemaOf(to)).toBe(1);
    to.replaceAll(from.s.get());
    expect(to.root()).toEqual(from.s.root());
    expect(hidden(to)).toEqual([]);
    expect(schemaOf(to)).toBe(SETTINGS_SCHEMA);
    expect(mapOf(to, 'sequences').toJSON()).toEqual(mapOf(from.s, 'sequences').toJSON());
    expect(mapOf(to, 'seqTracks').toJSON()).toEqual(mapOf(from.s, 'seqTracks').toJSON());
    expect(mapOf(to, 'tracks').toJSON()).toEqual(mapOf(from.s, 'tracks').toJSON());
    expect(mapOf(to, 'clips').toJSON()).toEqual(mapOf(from.s, 'clips').toJSON());
    expect(new ProjectStore(to.doc).get()).toEqual(to.get());
    wellFormed(to);

    expect(to.undo()).toEqual(TAKEN);
    expect(to.get()).toEqual(was);
    expect(mapOf(to, 'sequences').size).toBe(0);
    expect(mapOf(to, 'seqTracks').size).toBe(0);
    expect(to.redo()).toEqual(TAKEN);
    expect(to.root()).toEqual(from.s.root());
    expect(hidden(to)).toEqual([]);
  });

  it('writes all of it whichever sequence the project it is given shows, and a copy changed by hand as it is', () => {
    const from = compounds();
    const want = from.s.root();
    const to = open(77);
    to.replaceAll(viewOf(want, 'X'));
    expect(to.root()).toEqual(want);
    expect(to.looking()).toBe(MAIN);
    const inside = viewOf(want, 'X');
    const moved = { ...inside.clips.v1a, start: 9 };
    to.replaceAll({ ...inside, clips: { ...inside.clips, v1a: moved } });
    expect(to.root().sequences.X.clips).toEqual({ ...inside.clips, v1a: moved });
    expect(to.root().sequences.Y).toEqual(want.sequences.Y);
    expect(to.root().clips).toEqual(want.clips);
    const outside = { ...want.clips.v1b, start: 33 };
    to.replaceAll({ ...want, clips: { ...want.clips, v1b: outside } });
    expect(to.root().clips).toEqual({ ...want.clips, v1b: outside });
    expect(to.root().sequences.X).toEqual(want.sequences.X);
    wellFormed(to);
  });

  it('leaves nothing of the compound clips that were there', () => {
    const { s } = compounds();
    const plain = scene().s.get();
    s.look('X');
    s.replaceAll(plain);
    expect(s.get()).toEqual(plain);
    expect(mapOf(s, 'sequences').size).toBe(0);
    expect(mapOf(s, 'seqTracks').size).toBe(0);
    expect(Object.keys(mapOf(s, 'clips').toJSON()).sort()).toEqual(Object.keys(plain.clips).sort());
    expect(hidden(s)).toEqual([]);
    // What the document says of itself is never taken down again.
    expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
    expect(s.undo()).toEqual(TAKEN);
    expect(clipsIn(s, 'X')).toEqual(['a1a', 'v1a']);
    expect(clipsIn(s, 'Y')).toEqual(['v2a']);
  });

  it('says that a document holds compound clips only when it is given some', () => {
    const blank = new ProjectStore();
    blank.replaceAll(scene().s.get());
    expect(schemaOf(blank)).toBeUndefined();
    blank.replaceAll(compounds().s.get());
    expect(schemaOf(blank)).toBe(SETTINGS_SCHEMA);
    // A version or a file from before there were any restores as it always did.
    const old = scene().s;
    const file = serializeProject(old.get());
    const store = open(5);
    store.initIfEmpty();
    store.replaceAll(parseProjectFile(file)!);
    expect(schemaOf(store)).toBe(1);
    expect(serializeProject(store.get())).toBe(file);
    expect(
      Array.from(store.doc.share.keys())
        .filter((k) => store.doc.getMap(k).size > 0)
        .sort(),
    ).toEqual(['clips', 'markers', 'meta', 'settings', 'tracks'].sort());
  });
});

describe('a change of frame rate in a project with compound clips', () => {
  /** X's picture moved to V2, later and shorter, beginning seven frames into what it shows. */
  function trimmed() {
    const made = compounds();
    const { s, v2 } = made;
    s.commit([
      {
        op: 'updateClip',
        id: pictureOf('X'),
        patch: { trackId: v2.id, start: 45, duration: 20, sourceIn: framesToSeconds(7, s.get().settings) },
      },
      { op: 'updateClip', id: 'a1a', patch: { start: 3, duration: 11 } },
    ]);
    return made;
  }

  for (const [from, what] of [
    [MAIN, 'the main timeline'],
    ['X', 'the inside of a compound clip'],
    ['root', 'the main timeline while a compound clip is looked at'],
  ] as const) {
    it(`re-times every clip of every sequence, made from ${what}, and comes back exactly`, () => {
      const { s, xv } = trimmed();
      // A clip that has lost its track is re-timed with the rest, as it always was.
      s.commit([
        { op: 'addClip', clip: makeClip('video', 'no such track', { id: 'lost', start: 50, duration: 25 }) },
      ]);
      if (from !== MAIN) s.look('X');
      const before = s.root();
      const was = places(s);
      expect(Object.keys(was).sort()).toEqual(
        ['a1a', 'a1b', 'lost', 'v1a', 'v1b', 'v2a', pictureOf('X'), soundOf('X'), pictureOf('Y')].sort(),
      );
      s.commit(changeFrameRate(from === 'root' ? s.root() : s.get(), 24, 1));
      expect(s.root().settings.fpsNum).toBe(24);
      expect(places(s)).toEqual(atRate(was, 0.8));
      // The picture of the compound clip: moved and trimmed, it is where it was in real time,
      // and what it shows begins at the same second.
      expect(s.root().clips[pictureOf('X')]).toMatchObject({
        start: 36,
        duration: 16,
        sourceIn: before.clips[pictureOf('X')].sourceIn,
        seqId: 'X',
      });
      expect(s.root().sequences.X.clips.v1a).toMatchObject({ start: 0, duration: 24, trackId: xv });
      expect(s.root().sequences.X.clips.a1a).toMatchObject({ start: 2, duration: 9 });
      expect(s.root().markers.beat.frame).toBe(10);
      expect(s.hiddenClips()).toMatchObject([{ id: 'lost', start: 40, duration: 20 }]);
      const after = s.root();

      expect(s.undo()).toEqual(TAKEN);
      expect(s.root()).toEqual(before);
      expect(places(s)).toEqual(was);
      expect(s.redo()).toEqual(TAKEN);
      expect(s.root()).toEqual(after);
      expect(s.undo()).toEqual(TAKEN);
      expect(s.root()).toEqual(before);
      expect(new ProjectStore(s.doc).root()).toEqual(before);
      wellFormed(s);
    });
  }

  it('re-times the sequences that the edits were not made from, when those place no clip at all', () => {
    // Made from the main timeline, which has a marker and no clip, while a compound clip is looked at.
    const { s } = trimmed();
    s.commit(Object.keys(s.root().clips).map((id): Edit => ({ op: 'removeClip', id })));
    s.look('X');
    const before = s.root();
    const was = places(s);
    expect(Object.keys(was).sort()).toEqual(['a1a', 'v1a', 'v2a']);
    s.commit(changeFrameRate(s.root(), 24, 1));
    expect(places(s)).toEqual(atRate(was, 0.8));
    expect(s.root().markers.beat.frame).toBe(10);
    expect(s.undo()).toEqual(TAKEN);
    expect(s.root()).toEqual(before);

    // Made from a compound clip that has nothing in it.
    s.commit([{ op: 'addSequence', sequence: { id: 'E', name: 'Empty', createdAt: 0 } }], {
      undoable: false,
    });
    s.look('E');
    // A rate change names every clip of every sequence itself. What the store re-times on its own
    // is what a list leaves out: here the list is cut down to the setting alone.
    const edits = changeFrameRate(s.get(), 60, 1).filter((e) => e.op === 'settings');
    expect(edits).toHaveLength(1);
    s.commit(edits);
    expect(places(s)).toEqual(atRate(was, 2));
    expect(s.root().markers.beat.frame).toBe(24);
    expect(s.undo()).toEqual(TAKEN);
    expect(places(s)).toEqual(was);
    expect(s.root().markers.beat.frame).toBe(12);
  });

  it('re-times what others did inside a compound clip since, when it is taken back', () => {
    const { s: a, xv } = trimmed();
    const b = fork(a, 20);
    a.commit(changeFrameRate(a.get(), 60, 1));
    sync(a, b);
    expect(b.root().sequences.X.clips.v1a).toMatchObject({ start: 0, duration: 60 });
    // Someone else, at the new rate: a clip added inside, a clip inside moved, the picture moved.
    b.commit([
      { op: 'addClip', clip: makeClip('video', xv, { id: 'cb', start: 100, duration: 60 }) },
      { op: 'updateClip', id: 'v1a', patch: { start: 20 } },
      { op: 'updateClip', id: pictureOf('X'), patch: { start: 300 } },
    ]);
    sync(a, b);
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    for (const s of [a, b]) {
      expect(s.root().settings.fpsNum).toBe(30);
      const inside = s.root().sequences.X.clips;
      expect(inside.cb).toMatchObject({ start: 50, duration: 30 });
      expect(inside.v1a).toMatchObject({ start: 10, duration: 30 });
      expect(inside.a1a).toMatchObject({ start: 3, duration: 11 });
      expect(s.root().clips[pictureOf('X')]).toMatchObject({ start: 150, duration: 20 });
      expect(s.root().clips.v1b).toMatchObject({ start: 30, duration: 30 });
    }
    // And gives it back at the rate that returns.
    expect(a.redo()).toEqual(TAKEN);
    sync(a, b);
    for (const s of [a, b]) {
      const inside = s.root().sequences.X.clips;
      expect(inside.cb).toMatchObject({ start: 100, duration: 60 });
      expect(inside.v1a).toMatchObject({ start: 20, duration: 60 });
      expect(s.root().clips[pictureOf('X')]).toMatchObject({ start: 300, duration: 40 });
    }
    expect(b.root()).toEqual(a.root());
  });

  it('re-times the clips of a compound clip that is gone, which come back where they were in real time', () => {
    const { s } = trimmed();
    const entry = mapOf(s, 'sequences').get('X')!.toJSON();
    s.doc.transact(() => s.doc.getMap('sequences').delete('X'), 'peer');
    expect(hidden(s)).toEqual(['a1a', 'v1a']);
    s.commit(changeFrameRate(s.get(), 60, 1));
    s.doc.transact(() => mapOf(s, 'sequences').set('X', new Y.Map(Object.entries(entry))), 'peer');
    expect(hidden(s)).toEqual([]);
    expect(s.root().sequences.X.clips.v1a).toMatchObject({ start: 0, duration: 60 });
    expect(s.root().sequences.X.clips.a1a).toMatchObject({ start: 6, duration: 22 });
  });
});
