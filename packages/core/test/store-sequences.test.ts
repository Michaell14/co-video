import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  ASSET_DEFAULTS,
  MAIN,
  MAIN_NAME,
  ProjectStore,
  addTrack,
  SETTINGS_SCHEMA,
  applyEdits,
  changeFrameRate,
  framesToSeconds,
  instanceState,
  makeClip,
  makeTrack,
  overlappingClips,
  rootOf,
  tracksOf,
  viewOf,
} from '../src';
import type { Clip, Edit, ID, Project, SequenceInfo, Track } from '../src';
import {
  TRACK_KEYS,
  clipsIn,
  compound,
  hidden,
  innerId,
  keysIn,
  mapOf,
  pictureOf,
  scene,
  soundOf,
  wellFormed,
} from './store-sequences-helpers';

const info = (id: ID, name = `Compound ${id}`, createdAt = 1000): SequenceInfo => ({ id, name, createdAt });
const schemaOf = (s: ProjectStore): unknown => s.doc.getMap('meta').get('schema');

/** How many updates `work` sends out of the document of `s`: none, when it writes nothing. */
function updates(s: ProjectStore, work: () => void): number {
  let n = 0;
  const count = (): void => void n++;
  s.doc.on('update', count);
  work();
  s.doc.off('update', count);
  return n;
}

/** Write an entry with the given fields into a map of the document, as someone else would have. */
function put(s: ProjectStore, map: string, id: ID, fields: Record<string, unknown>): void {
  s.doc.transact(() => {
    const entry = new Y.Map<unknown>();
    for (const [k, v] of Object.entries(fields)) entry.set(k, v);
    s.doc.getMap(map).set(id, entry);
  }, 'peer');
}

/**
 * The scene with two compound clips made in it. `X` holds `v1a` and `a1a`, on a track inside for
 * each of V1 and A1, and is shown by a picture on V1 and a sound on A1. `Y` holds `v2a` on one
 * track, and is shown by a picture on V2.
 */
function compounds() {
  const made = scene();
  const { s, v1, v2, a1 } = made;
  s.commit(compound(s.get(), ['v1a', 'a1a'], 'X'));
  s.commit(compound(s.get(), ['v2a'], 'Y'));
  return { ...made, xv: innerId('X', v1), xa: innerId('X', a1), yv: innerId('Y', v2) };
}

describe('a compound clip in the document', () => {
  it('has its entry in a map of its own, and the document then says that it holds one', () => {
    const { s } = scene();
    expect(schemaOf(s)).toBe(1);
    expect(Object.keys(s.get().sequences)).toEqual([MAIN]);
    s.commit([{ op: 'addSequence', sequence: info('X', 'Titles', 1234) }]);
    expect(mapOf(s, 'sequences').toJSON()).toEqual({ X: { name: 'Titles', createdAt: 1234 } });
    expect(mapOf(s, 'seqTracks').size).toBe(0);
    expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
    expect(s.get().sequences.X).toEqual({
      id: 'X',
      name: 'Titles',
      createdAt: 1234,
      tracks: {},
      clips: {},
      markers: {},
    });
    expect(Object.isFrozen(s.get().sequences.X.markers)).toBe(true);
    expect(s.get().sequences[MAIN]).toMatchObject({ id: MAIN, name: MAIN_NAME });
    wellFormed(s);
    // Taking it back leaves the document saying so: that is no part of the step.
    expect(s.undo()).toEqual({ changed: true, dropped: 0 });
    expect(mapOf(s, 'sequences').size).toBe(0);
    expect(Object.keys(s.get().sequences)).toEqual([MAIN]);
    expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
    expect(s.redo()).toEqual({ changed: true, dropped: 0 });
    expect(s.get().sequences.X).toMatchObject({ id: 'X', name: 'Titles', createdAt: 1234 });
    expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
  });

  it('says so once: the next compound clip leaves what the document says of itself alone', () => {
    const { s } = scene();
    let written = 0;
    s.doc.getMap('meta').observe(() => written++);
    s.commit([{ op: 'addSequence', sequence: info('X') }]);
    s.commit([{ op: 'addSequence', sequence: info('Y') }]);
    s.commit([{ op: 'addSequence', sequence: info('X', 'Again', 5) }]);
    expect(written).toBe(1);
    expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
    // Added a second time it has the new name, and is the entry it was.
    expect(mapOf(s, 'sequences').toJSON()).toEqual({
      X: { name: 'Again', createdAt: 5 },
      Y: { name: 'Compound Y', createdAt: 1000 },
    });
  });

  it('does not take the main timeline for one: nobody adds it, renames it or removes it', () => {
    const { s } = scene();
    const before = s.get();
    const written = updates(s, () => {
      s.commit([{ op: 'addSequence', sequence: info(MAIN, 'Mine') }]);
      s.commit([{ op: 'updateSequence', id: MAIN, patch: { name: 'Mine' } }]);
      s.commit([{ op: 'removeSequence', id: MAIN }]);
    });
    expect(written).toBe(0);
    expect(s.get()).toBe(before);
    expect(schemaOf(s)).toBe(1);
    expect(s.canUndo).toBe(false);
  });

  it('keeps a track inside it in the map of such tracks, which says whose it is', () => {
    const { s } = scene();
    const mainTracks = s.get().tracks;
    const inner = makeTrack('video', 0, 'Inside', 'X');
    s.commit([
      { op: 'addSequence', sequence: info('X') },
      { op: 'addTrack', track: inner },
    ]);
    expect(mapOf(s, 'tracks').has(inner.id)).toBe(false);
    expect(Array.from(mapOf(s, 'seqTracks').get(inner.id)!.keys())).toEqual([...TRACK_KEYS, 'seq']);
    expect(mapOf(s, 'seqTracks').get(inner.id)!.get('seq')).toBe('X');
    expect(s.get().sequences.X.tracks).toEqual({ [inner.id]: inner });
    // The main timeline has the tracks it had, the same objects, written as they always were.
    expect(s.get().tracks).toBe(mainTracks);
    for (const keys of Object.values(keysIn(s, 'tracks'))) expect(keys).toEqual([...TRACK_KEYS].sort());
    // A track for the main timeline, added while there is a compound clip, is written like them.
    const outer = makeTrack('audio', 7, 'Music');
    s.commit([{ op: 'addTrack', track: outer }]);
    expect(Array.from(mapOf(s, 'tracks').get(outer.id)!.keys())).toEqual(TRACK_KEYS);
    expect(mapOf(s, 'seqTracks').has(outer.id)).toBe(false);
    expect(s.get().tracks[outer.id]).toEqual(outer);
    wellFormed(s);
  });

  it('does not write a track for a compound clip that is not there, as an edit list applied to a snapshot drops it', () => {
    const { s } = scene();
    const before = s.get();
    const stray = makeTrack('video', 0, 'Stray', 'nowhere');
    expect(updates(s, () => s.commit([{ op: 'addTrack', track: stray }]))).toBe(0);
    expect(s.get()).toBe(before);
    expect(applyEdits(before, [{ op: 'addTrack', track: stray }]).sequences).toEqual(before.sequences);
    // Nor when the compound clip is added after it in the same list.
    const early = makeTrack('video', 0, 'Early', 'X');
    const clip = makeClip('video', early.id, { id: 'onEarly', start: 0, duration: 10 });
    const edits: Edit[] = [
      { op: 'addTrack', track: early },
      { op: 'addSequence', sequence: info('X') },
    ];
    const want = applyEdits(before, edits);
    s.commit(edits);
    expect(s.get()).toEqual(want);
    expect(s.get().sequences.X.tracks).toEqual({});
    expect(mapOf(s, 'seqTracks').size).toBe(0);
    // So nothing was left waiting for a compound clip of that name to come along.
    s.commit([
      { op: 'addClip', clip },
      { op: 'addSequence', sequence: info('nowhere') },
    ]);
    expect(s.get().sequences.nowhere).toMatchObject({ tracks: {}, clips: {} });
    expect(hidden(s)).toEqual(['onEarly']);
    // Added once its compound clip is there, the track is shown, and so is the clip that named it.
    s.commit([{ op: 'addTrack', track: early }]);
    expect(s.get().sequences.X.tracks).toEqual({ [early.id]: early });
    expect(s.get().sequences.X.clips).toEqual({ onEarly: clip });
    expect(hidden(s)).toEqual([]);
    wellFormed(s);
  });

  it('changes and removes a track in whichever map has it, and never writes which sequence it is in', () => {
    const { s, v1, xv } = compounds();
    s.commit([{ op: 'updateTrack', id: xv, patch: { name: 'Inside', volume: -6, seq: MAIN } }]);
    expect(mapOf(s, 'seqTracks').get(xv)!.toJSON()).toMatchObject({ name: 'Inside', volume: -6, seq: 'X' });
    expect(mapOf(s, 'tracks').has(xv)).toBe(false);
    expect(s.get().sequences.X.tracks[xv]).toMatchObject({ name: 'Inside', volume: -6, seq: 'X' });
    s.commit([{ op: 'updateTrack', id: v1.id, patch: { name: 'Picture', seq: 'X' } }]);
    expect(mapOf(s, 'tracks').get(v1.id)!.has('seq')).toBe(false);
    expect(mapOf(s, 'seqTracks').has(v1.id)).toBe(false);
    expect(s.get().tracks[v1.id]).toEqual({ ...v1, name: 'Picture' });
    // A patch that says nothing but the sequence writes nothing.
    expect(updates(s, () => s.commit([{ op: 'updateTrack', id: xv, patch: { seq: 'Y' } }]))).toBe(0);
    expect(
      updates(s, () => s.commit([{ op: 'updateTrack', id: 'no such track', patch: { name: 'N' } }])),
    ).toBe(0);
    // Removed with the clip that was on it taken off first, as the operation does it.
    s.commit([
      { op: 'removeClip', id: 'v1a' },
      { op: 'removeTrack', id: xv },
    ]);
    expect(mapOf(s, 'seqTracks').has(xv)).toBe(false);
    expect(Object.keys(s.get().sequences.X.tracks)).toEqual([innerId('X', tracksOf(s.root()).audio[0])]);
    s.commit([{ op: 'removeTrack', id: v1.id }]);
    expect(mapOf(s, 'tracks').has(v1.id)).toBe(false);
    wellFormed(s);
  });

  it('keeps an id for one track: the main timeline keeps its own, any other sequence gives it up', () => {
    const { s, v1, xv, yv } = compounds();
    const check = (edits: Edit[]): void => {
      const want = applyEdits(s.get(), edits);
      s.commit(edits);
      expect(s.get()).toEqual(want);
      wellFormed(s);
    };
    // An id of the main timeline, named for the inside of a compound clip: nothing happens.
    const twin: Track = { ...makeTrack('video', 3, 'Twin', 'X'), id: v1.id };
    expect(updates(s, () => check([{ op: 'addTrack', track: twin }]))).toBe(0);
    // A track from inside one compound clip, added inside another, goes there with its clips.
    check([{ op: 'addTrack', track: { ...s.get().sequences.X.tracks[xv], seq: 'Y' } }]);
    expect(clipsIn(s, 'Y')).toEqual(['v1a', 'v2a']);
    expect(clipsIn(s, 'X')).toEqual(['a1a']);
    expect(mapOf(s, 'seqTracks').get(xv)!.get('seq')).toBe('Y');
    // Added to the main timeline, it leaves the map of tracks inside compound clips.
    check([{ op: 'addTrack', track: { ...s.get().sequences.Y.tracks[yv], seq: MAIN } }]);
    expect(mapOf(s, 'seqTracks').has(yv)).toBe(false);
    expect(keysIn(s, 'tracks')[yv]).toEqual([...TRACK_KEYS].sort());
    expect(s.get().clips.v2a.trackId).toBe(yv);
    expect(clipsIn(s, 'Y')).toEqual(['v1a']);
    // Named for a compound clip that is not there, a track is shown nowhere any more.
    check([
      { op: 'removeClip', id: 'v1a' },
      { op: 'addTrack', track: { ...s.get().sequences.Y.tracks[xv], seq: 'gone' } },
    ]);
    expect(mapOf(s, 'seqTracks').has(xv)).toBe(false);
    expect(s.get().sequences.Y.tracks).toEqual({});
  });

  it('writes which sequence a clip shows when it shows one, and nothing when it shows none', () => {
    const { s, v1 } = compounds();
    const clips = keysIn(s, 'clips');
    expect(clips[pictureOf('X')]).toContain('seqId');
    expect(clips[soundOf('X')]).toContain('seqId');
    expect(mapOf(s, 'clips').get(pictureOf('X'))!.get('seqId')).toBe('X');
    for (const id of ['v1a', 'a1a', 'v1b', 'a1b', 'v2a']) expect(clips[id]).not.toContain('seqId');
    expect(s.get().clips[pictureOf('X')]).toMatchObject({ seqId: 'X', assetId: null, trackId: v1.id });
    expect(s.get().clips.v1b.seqId).toBeNull();
    // Patched with all it has, an ordinary clip still has no such key.
    s.commit([{ op: 'updateClip', id: 'v1b', patch: { ...s.get().clips.v1b, start: 31, seqId: null } }]);
    expect(keysIn(s, 'clips').v1b).not.toContain('seqId');
    s.replaceAll(s.get());
    expect(keysIn(s, 'clips').v1b).not.toContain('seqId');
    expect(mapOf(s, 'clips').get(pictureOf('X'))!.get('seqId')).toBe('X');
  });

  it('renames a compound clip, and leaves what is inside it the objects they are', () => {
    const { s } = compounds();
    const before = s.get().sequences;
    s.commit([{ op: 'updateSequence', id: 'X', patch: { name: 'Titles' } }]);
    expect(mapOf(s, 'sequences').get('X')!.toJSON()).toEqual({ name: 'Titles', createdAt: 1000 });
    const after = s.get().sequences;
    expect(after.X).toEqual({ ...before.X, name: 'Titles' });
    expect(after.X.tracks).toBe(before.X.tracks);
    expect(after.X.clips).toBe(before.X.clips);
    expect(after.Y).toBe(before.Y);
    expect(after[MAIN]).toBe(before[MAIN]);
    // The same name again, no name, or a compound clip that is not there: nothing is written.
    const written = updates(s, () => {
      s.commit([{ op: 'updateSequence', id: 'X', patch: { name: 'Titles' } }]);
      s.commit([{ op: 'updateSequence', id: 'X', patch: {} }]);
      s.commit([{ op: 'updateSequence', id: 'gone', patch: { name: 'Titles' } }]);
    });
    expect(written).toBe(0);
    expect(s.get().sequences).toBe(after);
  });

  it('removes a compound clip with its tracks and the clips on them, and leaves the clips that show it', () => {
    const { s } = compounds();
    const before = s.get();
    const edits: Edit[] = [{ op: 'removeSequence', id: 'X' }];
    const want = applyEdits(before, edits);
    s.commit(edits);
    expect(s.get()).toEqual(want);
    expect(Object.keys(s.get().sequences).sort()).toEqual(['Y', MAIN].sort());
    expect(Object.keys(mapOf(s, 'sequences').toJSON())).toEqual(['Y']);
    expect(Object.values(mapOf(s, 'seqTracks').toJSON()).map((t) => (t as Track).seq)).toEqual(['Y']);
    for (const id of ['v1a', 'a1a']) expect(mapOf(s, 'clips').has(id)).toBe(false);
    // Nothing of it is left behind as a clip that has lost its track.
    expect(hidden(s)).toEqual([]);
    // Its picture and its sound are still on the main timeline, and show nothing.
    const picture = s.get().clips[pictureOf('X')];
    expect(picture.seqId).toBe('X');
    expect(instanceState(s.get(), picture)).toBe('missing');
    expect(s.get().sequences.Y).toBe(before.sequences.Y);
    wellFormed(s);
    expect(updates(s, () => s.commit([{ op: 'removeSequence', id: 'X' }]))).toBe(0);
    // One step: taking it back gives all of it again.
    s.undo();
    expect(s.get()).toEqual(before);
    expect(instanceState(s.get(), s.get().clips[pictureOf('X')])).toBe('ok');
    s.redo();
    expect(s.get()).toEqual(want);
  });

  it('is removed without the clips of a track that the main timeline has under the same id', () => {
    const { s, v1 } = compounds();
    // Someone else's hand has put a track inside X under the id of V1.
    put(s, 'seqTracks', v1.id, { kind: 'video', seq: 'X' });
    s.commit([{ op: 'removeSequence', id: 'X' }]);
    expect(mapOf(s, 'seqTracks').has(v1.id)).toBe(false);
    expect(Object.keys(s.get().clips).sort()).toEqual(
      ['a1b', 'v1b', pictureOf('X'), soundOf('X'), pictureOf('Y')].sort(),
    );
    expect(s.get().tracks[v1.id]).toEqual(v1);
  });
});

describe('what a store reads of compound clips, whatever was written', () => {
  it('reads the entry of a compound clip', () => {
    const { s } = scene();
    put(s, 'sequences', 'good', { name: 'Titles', createdAt: 5 });
    put(s, 'sequences', 'spaces', { name: '  Opening titles \n' });
    put(s, 'sequences', 'long', { name: 'x'.repeat(500), createdAt: -3.5 });
    put(s, 'sequences', 'cutAtSpace', { name: `  ${'a '.repeat(150)}` });
    put(s, 'sequences', 'cutInPair', { name: `${'x'.repeat(199)}😀` });
    put(s, 'sequences', 'blank', { name: ' \t ', createdAt: Number.NaN });
    put(s, 'sequences', 'bare', {});
    put(s, 'sequences', 'wrong', { name: 7, createdAt: 'yesterday' });
    put(s, 'sequences', 'endless', { name: ['Titles'], createdAt: Number.POSITIVE_INFINITY });
    put(s, 'sequences', 'more', { name: 'More', createdAt: 1, id: 'other', tracks: { t: {} }, markers: 5 });
    put(s, 'sequences', MAIN, { name: 'Not the main timeline', createdAt: 9 });
    put(s, 'sequences', '__proto__', { name: 'Proto' });
    s.doc.transact(() => {
      s.doc.getMap('sequences').set('plain', { name: 'Not a map', createdAt: 1 });
      s.doc.getMap('sequences').set('number', 5);
    }, 'peer');

    const read = (store: ProjectStore): void => {
      const all = store.get().sequences;
      const entry = (id: ID): unknown => ({ name: all[id].name, createdAt: all[id].createdAt });
      expect(Object.keys(all).sort()).toEqual(
        [
          MAIN,
          'good',
          'spaces',
          'long',
          'cutAtSpace',
          'cutInPair',
          'blank',
          'bare',
          'wrong',
          'endless',
          'more',
        ].sort(),
      );
      expect(entry('good')).toEqual({ name: 'Titles', createdAt: 5 });
      expect(entry('spaces')).toEqual({ name: 'Opening titles', createdAt: 0 });
      expect(entry('long')).toEqual({ name: 'x'.repeat(200), createdAt: -3.5 });
      expect(all.cutAtSpace.name).toBe(`${'a '.repeat(99)}a`);
      expect(all.cutInPair.name).toBe('x'.repeat(199));
      for (const id of ['blank', 'bare', 'wrong', 'endless'])
        expect(entry(id)).toEqual({ name: 'Compound clip', createdAt: 0 });
      expect(all.more).toEqual({
        id: 'more',
        name: 'More',
        createdAt: 1,
        tracks: {},
        clips: {},
        markers: {},
      });
      // The main timeline is what it is, whatever an entry under its id says.
      expect(all[MAIN]).toMatchObject({ id: MAIN, name: MAIN_NAME, createdAt: 0 });
      expect(Object.getPrototypeOf(all)).toBe(Object.prototype);
      wellFormed(store);
    };
    read(s);
    // Read from the start, it is the same, and reading has written nothing.
    let late!: ProjectStore;
    expect(updates(s, () => (late = new ProjectStore(s.doc)))).toBe(0);
    read(late);
    expect(late.get()).toEqual(s.get());
    expect(mapOf(s, 'sequences').get('spaces')!.get('name')).toBe('  Opening titles \n');
  });

  it('reads a track inside a compound clip, and shows it only in a compound clip that is there', () => {
    const { s, v1 } = scene();
    const main = tracksOf(s.get());
    s.commit([{ op: 'addSequence', sequence: info('X') }]);
    put(s, 'seqTracks', 'good', { kind: 'video', name: 'Inside', order: 2, seq: 'X' });
    put(s, 'seqTracks', 'noSeq', { kind: 'video', name: 'No sequence' });
    put(s, 'seqTracks', 'seqMain', { kind: 'video', seq: MAIN });
    put(s, 'seqTracks', 'seqNumber', { kind: 'audio', seq: 5 });
    put(s, 'seqTracks', 'seqProto', { kind: 'audio', seq: '__proto__' });
    put(s, 'seqTracks', 'waiting', { kind: 'audio', seq: 'Y' });
    put(s, 'seqTracks', 'noKind', { kind: 'subtitle', seq: 'X' });
    put(s, 'seqTracks', 'hostile', {
      kind: 'audio',
      seq: 'X',
      name: 7,
      order: 'top',
      volume: 1e39,
      pan: -9,
      eq: 'loud',
      muted: 'yes',
      height: Number.NaN,
    });
    put(s, 'seqTracks', '__proto__', { kind: 'video', seq: 'X' });
    // An id that both maps have is the main timeline's track, and the clips on it are its clips.
    put(s, 'seqTracks', v1.id, { kind: 'audio', name: 'Twin', seq: 'X' });
    s.doc.transact(() => s.doc.getMap('seqTracks').set('plain', { kind: 'video', seq: 'X' }), 'peer');
    s.commit([{ op: 'updateClip', id: 'v2a', patch: { trackId: 'good' } }]);

    const read = (store: ProjectStore, y: boolean): void => {
      const p = store.root();
      expect(Object.keys(p.sequences.X.tracks).sort()).toEqual(['good', 'hostile']);
      expect(p.sequences.X.tracks.good).toEqual({ ...makeTrack('video', 2, 'Inside', 'X'), id: 'good' });
      expect(p.sequences.X.tracks.hostile).toEqual({
        ...makeTrack('audio', 0, '', 'X'),
        id: 'hostile',
        volume: 24,
        pan: -1,
      });
      // None of them is on the main timeline, which has the tracks it had.
      expect(tracksOf(p)).toEqual(main);
      expect(p.tracks[v1.id]).toEqual(v1);
      expect(clipsIn(store, MAIN)).toEqual(['a1a', 'a1b', 'v1a', 'v1b']);
      expect(clipsIn(store, 'X')).toEqual(['v2a']);
      if (y)
        expect(p.sequences.Y.tracks).toEqual({
          waiting: { ...makeTrack('audio', 0, '', 'Y'), id: 'waiting' },
        });
      else expect(Object.keys(p.sequences).sort()).toEqual(['X', MAIN].sort());
      wellFormed(store);
    };
    read(s, false);
    read(new ProjectStore(s.doc), false);
    // The track that named a compound clip which was not there is shown when there is one.
    s.commit([{ op: 'addSequence', sequence: info('Y') }]);
    read(s, true);
    read(new ProjectStore(s.doc), true);
    // Once the main timeline gives the id up, the track inside that has it is shown.
    s.commit([
      { op: 'removeClip', id: 'v1a' },
      { op: 'removeClip', id: 'v1b' },
    ]);
    s.doc.transact(() => s.doc.getMap('tracks').delete(v1.id), 'peer');
    expect(s.root().sequences.X.tracks[v1.id]).toMatchObject({ kind: 'audio', name: 'Twin', seq: 'X' });
    expect(Object.hasOwn(s.root().tracks, v1.id)).toBe(false);
    expect(new ProjectStore(s.doc).root()).toEqual(s.root());
    wellFormed(s);
  });

  it('reads a track of the main timeline as one, whatever its map says of a sequence', () => {
    const { s, v1 } = scene();
    s.commit([{ op: 'addSequence', sequence: info('X') }]);
    s.doc.transact(() => mapOf(s, 'tracks').get(v1.id)!.set('seq', 'X'), 'peer');
    expect(s.get().tracks[v1.id]).toEqual(v1);
    expect(s.get().sequences.X.tracks).toEqual({});
    expect(new ProjectStore(s.doc).get()).toEqual(s.get());
  });

  it('reads which sequence a clip shows: one a picture or a sound can show, and then nothing else', () => {
    const { s, v1 } = scene();
    s.commit([{ op: 'addSequence', sequence: info('X') }]);
    const shows = (id: ID, type: string, seqId: unknown, more: Record<string, unknown> = {}): void =>
      put(s, 'clips', id, {
        trackId: v1.id,
        type,
        start: 1000,
        duration: 10,
        assetId: 'file',
        seqId,
        ...more,
      });
    shows('picture', 'video', 'X', { freeze: true });
    shows('sound', 'audio', 'X', { freeze: true });
    shows('ghost', 'video', 'not there');
    shows('longest', 'audio', 'x'.repeat(64));
    shows('tooLong', 'video', 'x'.repeat(65));
    shows('empty', 'video', '');
    shows('main', 'video', MAIN);
    shows('number', 'video', 7);
    shows('object', 'audio', { id: 'X' });
    shows('none', 'video', null);
    for (const type of ['image', 'text', 'shape', 'solid', 'adjustment']) shows(type, type, 'X');

    const read = (store: ProjectStore): void => {
      const c = store.get().clips;
      const got = (id: ID): unknown => ({ seqId: c[id].seqId, assetId: c[id].assetId, freeze: c[id].freeze });
      // What it shows is the sequence: it has no file, and its sound does not stand still.
      expect(got('picture')).toEqual({ seqId: 'X', assetId: null, freeze: true });
      expect(got('sound')).toEqual({ seqId: 'X', assetId: null, freeze: false });
      // Whether there is such a compound clip is not for the reader to say.
      expect(got('ghost')).toEqual({ seqId: 'not there', assetId: null, freeze: false });
      expect(got('longest')).toEqual({ seqId: 'x'.repeat(64), assetId: null, freeze: false });
      for (const id of ['tooLong', 'empty', 'main', 'number', 'object', 'none'])
        expect(got(id)).toEqual({ seqId: null, assetId: 'file', freeze: false });
      for (const type of ['image', 'text', 'shape', 'solid', 'adjustment'])
        expect(got(type)).toEqual({ seqId: null, assetId: 'file', freeze: false });
    };
    read(s);
    let late!: ProjectStore;
    expect(updates(s, () => (late = new ProjectStore(s.doc)))).toBe(0);
    read(late);
    expect(late.get()).toEqual(s.get());
    // The document holds what was written: reading repairs the snapshot, never the document.
    expect(mapOf(s, 'clips').get('sound')!.toJSON()).toMatchObject({
      assetId: 'file',
      freeze: true,
      seqId: 'X',
    });
    expect(mapOf(s, 'clips').get('main')!.get('seqId')).toBe(MAIN);
  });

  it('shows a clip on a track inside a compound clip there, and hides it only while the track is shown nowhere', () => {
    const { s, xv } = compounds();
    const main = s.get().sequences[MAIN];
    expect(hidden(s)).toEqual([]);
    expect(clipsIn(s, 'X')).toEqual(['a1a', 'v1a']);
    expect(s.get().sequences.X.clips.v1a.trackId).toBe(xv);
    // The entry goes by someone's hand, and nothing else with it.
    const entry = mapOf(s, 'sequences').get('X')!.toJSON();
    s.doc.transact(() => s.doc.getMap('sequences').delete('X'), 'peer');
    expect(Object.hasOwn(s.get().sequences, 'X')).toBe(false);
    expect(hidden(s)).toEqual(['a1a', 'v1a']);
    expect(s.hiddenClips().find((c) => c.id === 'v1a')).toMatchObject({
      trackId: xv,
      start: 0,
      duration: 30,
    });
    expect(mapOf(s, 'seqTracks').has(xv)).toBe(true);
    // The main timeline did not change for it.
    expect(s.get().sequences[MAIN]).toBe(main);
    expect(new ProjectStore(s.doc).get()).toEqual(s.get());
    wellFormed(s);
    put(s, 'sequences', 'X', entry);
    expect(hidden(s)).toEqual([]);
    expect(clipsIn(s, 'X')).toEqual(['a1a', 'v1a']);
    // A clip moved to a track that is nowhere is hidden, and is shown again on a track inside.
    s.commit([{ op: 'updateClip', id: 'v1b', patch: { trackId: 'no such track' } }]);
    expect(hidden(s)).toEqual(['v1b']);
    s.commit([{ op: 'updateClip', id: 'v1b', patch: { trackId: xv } }]);
    expect(hidden(s)).toEqual([]);
    expect(clipsIn(s, 'X')).toEqual(['a1a', 'v1a', 'v1b']);
    wellFormed(s);
  });
});

describe('the project a store shows, with compound clips', () => {
  it('is a view of the sequence that is looked at: the main timeline, until another is', () => {
    const { s, xv, xa } = compounds();
    let told = 0;
    s.subscribe(() => told++);
    expect(s.looking()).toBe(MAIN);
    expect(s.root()).toBe(s.get());
    const main = s.get();

    s.look('X');
    expect(told).toBe(1);
    expect(s.looking()).toBe('X');
    const inside = s.get();
    expect(inside).not.toBe(main);
    expect(inside.seq).toBe('X');
    expect(Object.keys(inside.tracks).sort()).toEqual([xv, xa].sort());
    expect(Object.keys(inside.clips).sort()).toEqual(['a1a', 'v1a']);
    expect(inside.markers).toEqual({});
    expect(Object.isFrozen(inside.markers)).toBe(true);
    expect(inside.sequences).toBe(main.sequences);
    expect(inside.settings).toBe(main.settings);
    expect(inside.assets).toBe(main.assets);
    expect(inside.folders).toBe(main.folders);
    wellFormed(s);
    // The same object until something changes, and looking again where one is looking tells nobody.
    expect(s.get()).toBe(inside);
    s.look('X');
    expect(told).toBe(1);
    expect(s.get()).toBe(inside);
    // The main timeline is one step away, and the way back from there leads here.
    expect(s.root().seq).toBe(MAIN);
    expect(s.root()).toBe(rootOf(inside));
    expect(s.root()).toBe(s.root());
    expect(s.root().tracks).toBe(main.tracks);
    expect(s.root().clips).toBe(main.clips);
    expect(s.root().markers).toBe(main.markers);
    expect(viewOf(s.root(), 'X')).toBe(inside);
    expect(viewOf(main, 'X')).toEqual(inside);

    s.look('Y');
    expect(told).toBe(2);
    expect(s.get().seq).toBe('Y');
    expect(Object.keys(s.get().clips)).toEqual(['v2a']);
    // A sequence that is not there is the main timeline.
    s.look('not there');
    expect(told).toBe(3);
    expect(s.looking()).toBe(MAIN);
    expect(s.get()).toEqual(main);
    expect(s.get().clips).toBe(main.clips);
    s.look('__proto__');
    s.look('constructor');
    s.look(MAIN);
    expect(told).toBe(3);
  });

  it('takes edits for any sequence, whichever is looked at, and tells of each commit once', () => {
    const { s, xv } = compounds();
    let told = 0;
    s.subscribe(() => told++);
    s.look('X');
    told = 0;
    // An edit made from the view: a new track is one of the sequence that is looked at.
    const { edits } = addTrack(s.get(), 'video');
    s.commit(edits);
    expect(told).toBe(1);
    const added = Object.values(s.get().tracks).find((t) => t.id !== xv && t.kind === 'video')!;
    expect(added.seq).toBe('X');
    expect(mapOf(s, 'seqTracks').get(added.id)!.get('seq')).toBe('X');
    expect(mapOf(s, 'tracks').has(added.id)).toBe(false);
    expect(Object.keys(s.root().tracks)).toHaveLength(4);
    // An edit of a clip on the main timeline, and a marker, made while looking inside.
    s.commit([
      { op: 'updateClip', id: 'v1b', patch: { start: 33 } },
      { op: 'setMarker', marker: { id: 'inside', frame: 5, name: '', color: '#ef4444', note: '' } },
    ]);
    expect(told).toBe(2);
    expect(s.get().seq).toBe('X');
    expect(s.root().clips.v1b.start).toBe(33);
    expect(Object.keys(s.root().markers).sort()).toEqual(['beat', 'inside']);
    expect(s.get().markers).toEqual({});
    // Everything a compound clip is made of arrives as one change.
    s.commit(compound(s.get(), ['v1a'], 'Z'));
    expect(told).toBe(3);
    expect(clipsIn(s, 'Z')).toEqual(['v1a']);
    expect(s.get().clips[pictureOf('Z')]).toMatchObject({ seqId: 'Z', trackId: xv });
    wellFormed(s);
  });

  it('gives a sequence new objects only when something in that sequence changed', () => {
    const { s, v1, xv } = compounds();
    let before = s.get().sequences;
    const same = (...ids: ID[]): void => {
      for (const id of ids) expect(s.get().sequences[id], id).toBe(before[id]);
    };
    const step = (edits: Edit[]): void => {
      before = s.get().sequences;
      s.commit(edits);
    };
    // On the main timeline: the compound clips are not put together again.
    step([{ op: 'updateClip', id: 'v1b', patch: { start: 31 } }]);
    same('X', 'Y');
    expect(s.get().sequences[MAIN].clips).not.toBe(before[MAIN].clips);
    expect(s.get().sequences[MAIN].tracks).toBe(before[MAIN].tracks);
    step([{ op: 'updateTrack', id: v1.id, patch: { muted: true } }]);
    same('X', 'Y');
    expect(s.get().sequences[MAIN].clips).toBe(before[MAIN].clips);
    step([{ op: 'setMarker', marker: { id: 'm', frame: 3, name: '', color: '#ef4444', note: '' } }]);
    same('X', 'Y');
    expect(s.get().sequences[MAIN].clips).toBe(before[MAIN].clips);
    expect(s.get().sequences[MAIN].tracks).toBe(before[MAIN].tracks);
    // Inside one compound clip: the main timeline and the other compound clip stay as they are.
    step([{ op: 'updateClip', id: 'v1a', patch: { opacity: 0.5 } }]);
    same(MAIN, 'Y');
    expect(s.get().sequences.X.clips).not.toBe(before.X.clips);
    expect(s.get().sequences.X.tracks).toBe(before.X.tracks);
    expect(s.get().sequences.X.clips.a1a).toBe(before.X.clips.a1a);
    step([{ op: 'updateTrack', id: xv, patch: { hidden: true } }]);
    same(MAIN, 'Y');
    expect(s.get().sequences.X.clips).toBe(before.X.clips);
    expect(s.get().sequences.X.tracks).not.toBe(before.X.tracks);
    // What belongs to no sequence leaves all of them, and the record that holds them.
    step([
      { op: 'settings', patch: { name: 'Renamed' } },
      { op: 'addAsset', asset: { ...ASSET_DEFAULTS, id: 'file', name: 'a.mp4', kind: 'video' } },
      { op: 'addFolder', folder: { id: 'f', name: 'Day 1', parentId: null } },
    ]);
    expect(s.get().sequences).toBe(before);
    // A clip that goes from one sequence to another changes those two.
    step([{ op: 'updateClip', id: 'v1b', patch: { trackId: xv } }]);
    same('Y');
    expect(clipsIn(s, 'X')).toEqual(['a1a', 'v1a', 'v1b']);
    expect(Object.hasOwn(s.get().clips, 'v1b')).toBe(false);
    // A new compound clip, and one that goes, leave the others alone.
    step([{ op: 'addSequence', sequence: info('Z') }]);
    same(MAIN, 'X', 'Y');
    step([{ op: 'removeSequence', id: 'Z' }]);
    same(MAIN, 'X', 'Y');
    // What is kept by the identity of a view's records lasts as long as they do.
    const inside = viewOf(s.get(), 'X');
    step([{ op: 'updateClip', id: 'a1b', patch: { start: 35 } }]);
    expect(viewOf(s.get(), 'X').clips).toBe(inside.clips);
    expect(viewOf(s.get(), 'X').tracks).toBe(inside.tracks);
  });

  it('looks at the main timeline again when the compound clip that is looked at goes', () => {
    const { s } = compounds();
    let told = 0;
    s.subscribe(() => told++);
    s.look('X');
    told = 0;
    // Another compound clip goes: nothing changes for the one that is looked at.
    s.commit([{ op: 'removeSequence', id: 'Y' }]);
    expect(told).toBe(1);
    expect(s.looking()).toBe('X');
    expect(s.get().seq).toBe('X');
    s.commit([{ op: 'removeSequence', id: 'X' }]);
    expect(told).toBe(2);
    expect(s.looking()).toBe(MAIN);
    expect(s.get().seq).toBe(MAIN);
    expect(s.get()).toBe(s.root());
    wellFormed(s);
    // It comes back with the undo, and is not looked at for that.
    s.undo();
    expect(Object.hasOwn(s.get().sequences, 'X')).toBe(true);
    expect(s.looking()).toBe(MAIN);
  });

  it('looks at the main timeline again when making the compound clip is taken back', () => {
    const { s } = scene();
    s.commit(compound(s.get(), ['v1a', 'a1a'], 'X'));
    let told = 0;
    s.subscribe(() => told++);
    s.look('X');
    told = 0;
    expect(s.undo()).toEqual({ changed: true, dropped: 0 });
    expect(told).toBe(1);
    expect(s.looking()).toBe(MAIN);
    expect(s.get().seq).toBe(MAIN);
    expect(Object.keys(s.get().clips).sort()).toEqual(['a1a', 'a1b', 'v1a', 'v1b', 'v2a']);
    s.redo();
    expect(s.looking()).toBe(MAIN);
    expect(clipsIn(s, 'X')).toEqual(['a1a', 'v1a']);
    // The whole project replaced by one without that compound clip: the same.
    s.look('X');
    const without = applyEdits(s.root(), [{ op: 'removeSequence', id: 'X' }]);
    s.replaceAll(without);
    expect(s.looking()).toBe(MAIN);
    // Replaced by one that has it, the compound clip is still what is looked at.
    s.undo();
    s.look('X');
    s.replaceAll(s.root());
    expect(s.looking()).toBe('X');
    expect(s.get().seq).toBe('X');
    wellFormed(s);
  });

  it('lists as hidden the clips whose track is shown in no sequence, and no others', () => {
    const { s, v1, xv } = compounds();
    expect(hidden(s)).toEqual([]);
    s.doc.transact(() => {
      mapOf(s, 'seqTracks').delete(xv);
      mapOf(s, 'tracks').delete(v1.id);
    }, 'peer');
    expect(hidden(s)).toEqual(['v1a', 'v1b', pictureOf('X')].sort());
    // The same from wherever one looks.
    s.look('Y');
    expect(hidden(s)).toEqual(['v1a', 'v1b', pictureOf('X')].sort());
    expect(
      new ProjectStore(s.doc)
        .hiddenClips()
        .map((c) => c.id)
        .sort(),
    ).toEqual(hidden(s));
    wellFormed(s);
  });
});

/** What goes with `compounds()` in the comparisons below: a file, a folder, a second track inside X. */
function everything() {
  const made = compounds();
  const { s } = made;
  const extra = { ...makeTrack('video', 5, 'Extra', 'X'), id: 'X.extra' };
  s.commit(
    [
      {
        op: 'addAsset',
        asset: { ...ASSET_DEFAULTS, id: 'file', name: 'a.mp4', kind: 'video', duration: 60 },
      },
      { op: 'addFolder', folder: { id: 'bin', name: 'Day 1', parentId: null } },
      { op: 'addTrack', track: extra },
      { op: 'addClip', clip: makeClip('text', extra.id, { id: 'title', start: 5, duration: 20 }) },
    ],
    { undoable: false },
  );
  return { ...made, extra };
}
type Everything = ReturnType<typeof everything>;

/**
 * Edit lists, one or more for every kind of edit there is. Each is made for the project `p` (the
 * view someone has, or a copy of it changed by hand) the way an operation would make it.
 */
const LISTS: Record<string, (p: Project, at: Everything) => Edit[]> = {
  settings: () => [{ op: 'settings', patch: { name: 'Renamed', background: '#101010' } }],
  'an asset added, changed and removed': () => [
    { op: 'addAsset', asset: { ...ASSET_DEFAULTS, id: 'other', name: 'b.wav', kind: 'audio' } },
    { op: 'updateAsset', id: 'file', patch: { name: 'take.mp4', folderId: 'bin' } },
    { op: 'updateAsset', id: 'not there', patch: { name: 'x' } },
    { op: 'removeAsset', id: 'other' },
  ],
  'a folder added, changed and removed': () => [
    { op: 'addFolder', folder: { id: 'more', name: 'Day 2', parentId: 'bin' } },
    { op: 'updateFolder', id: 'bin', patch: { name: 'Rushes' } },
    { op: 'removeFolder', id: 'more' },
  ],
  'a track added to the main timeline': () => [{ op: 'addTrack', track: makeTrack('audio', 9, 'Music') }],
  'a track added inside a compound clip': () => [
    { op: 'addTrack', track: makeTrack('audio', 9, 'Music', 'Y') },
  ],
  'a track added to the sequence that is shown': (p) => addTrack(p, 'video').edits,
  'a track for a compound clip that is not there': () => [
    { op: 'addTrack', track: makeTrack('video', 0, 'Stray', 'not there') },
  ],
  'a track before the compound clip it is for': () => [
    { op: 'addTrack', track: makeTrack('video', 0, 'Early', 'W') },
    { op: 'addSequence', sequence: info('W') },
  ],
  'a compound clip, a track inside it and a clip on that': () => {
    const track = makeTrack('video', 0, 'V1', 'W');
    return [
      { op: 'addSequence', sequence: info('W') },
      { op: 'addTrack', track },
      { op: 'addClip', clip: makeClip('solid', track.id, { id: 'new', start: 3, duration: 9 }) },
    ];
  },
  'a clip before the track it is on': () => {
    const track = makeTrack('video', 4, 'Late', 'X');
    return [
      { op: 'addClip', clip: makeClip('solid', track.id, { id: 'new', start: 3, duration: 9 }) },
      { op: 'addTrack', track },
    ];
  },
  'a track changed on the main timeline': (_, at) => [
    { op: 'updateTrack', id: at.v1.id, patch: { name: 'Picture', locked: true, seq: 'X' } },
  ],
  'a track changed inside a compound clip': (_, at) => [
    { op: 'updateTrack', id: at.xv, patch: { name: 'Inside', hidden: true, seq: MAIN } },
    { op: 'updateTrack', id: 'not there', patch: { name: 'x' } },
  ],
  'a track removed, its clips first': (_, at) => [
    { op: 'removeClip', id: 'title' },
    { op: 'removeTrack', id: at.extra.id },
    { op: 'removeTrack', id: at.a2.id },
    { op: 'removeTrack', id: 'not there' },
  ],
  'a track of the main timeline named for the inside of a compound clip': (_, at) => [
    { op: 'addTrack', track: { ...at.v1, seq: 'X' } },
  ],
  'a track from inside a compound clip added to the main timeline': (_, at) => [
    { op: 'addTrack', track: { ...at.extra, seq: MAIN } },
  ],
  'a track from inside one compound clip added to another': (_, at) => [
    { op: 'addTrack', track: { ...at.extra, seq: 'Y' } },
  ],
  'a clip added on the main timeline': (_, at) => [
    {
      op: 'addClip',
      clip: makeClip('video', at.v2.id, { id: 'new', assetId: 'file', start: 300, duration: 12 }),
    },
  ],
  'a clip added inside a compound clip': (_, at) => [
    {
      op: 'addClip',
      clip: makeClip('audio', at.xa, { id: 'new', assetId: 'file', start: 300, duration: 12 }),
    },
  ],
  'a compound clip placed inside another': (_, at) => [
    {
      op: 'addClip',
      clip: makeClip('video', at.extra.id, {
        id: 'new',
        seqId: 'Y',
        start: 100,
        duration: 30,
        sourceIn: 100 / 30,
      }),
    },
  ],
  'a clip changed where it is': () => [
    { op: 'updateClip', id: 'v1b', patch: { start: 40, opacity: 0.25, name: 'B' } },
    { op: 'updateClip', id: 'v1a', patch: { duration: 12, volume: -3 } },
    { op: 'updateClip', id: 'not there', patch: { start: 1 } },
  ],
  'a clip moved into a compound clip, out of one, and from one to another': (_, at) => [
    { op: 'updateClip', id: 'v1b', patch: { trackId: at.xv } },
    { op: 'updateClip', id: 'a1a', patch: { trackId: at.a2.id } },
    { op: 'updateClip', id: 'title', patch: { trackId: at.yv, start: 0 } },
  ],
  'a clip removed from the main timeline and from inside': () => [
    { op: 'removeClip', id: 'v1b' },
    { op: 'removeClip', id: 'a1a' },
    { op: 'removeClip', id: 'not there' },
  ],
  'a marker set and removed': () => [
    { op: 'setMarker', marker: { id: 'cue', frame: 40, name: 'Cue', color: '#10b981', note: 'here' } },
    { op: 'removeMarker', id: 'beat' },
    { op: 'removeMarker', id: 'not there' },
  ],
  'a compound clip added a second time': () => [{ op: 'addSequence', sequence: info('X', 'Again', 77) }],
  'a compound clip renamed': () => [
    { op: 'updateSequence', id: 'Y', patch: { name: 'Bumper' } },
    { op: 'updateSequence', id: 'not there', patch: { name: 'x' } },
  ],
  'a compound clip removed': () => [{ op: 'removeSequence', id: 'X' }],
  'a compound clip removed and added again under the same id': (_, at) => [
    { op: 'removeSequence', id: 'X' },
    { op: 'addSequence', sequence: info('X', 'Anew', 3) },
    { op: 'addTrack', track: { ...at.extra, name: 'Anew' } },
  ],
  'a compound clip made of clips of the sequence that is shown': (p) =>
    compound(p, p.seq === MAIN ? ['v1b', 'a1b'] : p.seq === 'X' ? ['v1a', 'title'] : ['v2a'], 'Z'),
  'a compound clip taken apart by hand': (_, at) => [
    { op: 'updateClip', id: 'v1a', patch: { trackId: at.v1.id } },
    { op: 'updateClip', id: 'a1a', patch: { trackId: at.a1.id } },
    { op: 'removeClip', id: pictureOf('X') },
    { op: 'removeClip', id: soundOf('X') },
  ],
  'a compound clip deleted with all that shows it and all that is in it': (_, at) => [
    { op: 'removeClip', id: pictureOf('X') },
    { op: 'removeClip', id: soundOf('X') },
    { op: 'removeClip', id: 'v1a' },
    { op: 'removeClip', id: 'a1a' },
    { op: 'removeClip', id: 'title' },
    { op: 'removeTrack', id: at.xv },
    { op: 'removeTrack', id: at.xa },
    { op: 'removeTrack', id: at.extra.id },
    { op: 'removeSequence', id: 'X' },
  ],
};

describe('a list of edits committed to a store', () => {
  /** The store has what the list comes to on the snapshot, seen from the main timeline and from every view. */
  const sameAs = (s: ProjectStore, want: Project, what: string): void => {
    expect(s.get(), what).toEqual(want);
    expect(s.root(), what).toEqual(rootOf(want));
    for (const seq of Object.keys(want.sequences))
      expect(viewOf(s.root(), seq), what).toEqual(viewOf(want, seq));
    expect(new ProjectStore(s.doc).root(), what).toEqual(rootOf(want));
    wellFormed(s);
  };

  for (const [name, list] of Object.entries(LISTS)) {
    it(`gives the project that the list gives when applied to the snapshot: ${name}`, () => {
      for (const seq of [MAIN, 'X', 'Y']) {
        const at = everything();
        at.s.look(seq);
        const edits = list(at.s.get(), at);
        const want = applyEdits(at.s.get(), edits);
        at.s.commit(edits);
        sameAs(at.s, want, `seen from ${seq}`);
        expect(hidden(at.s), `seen from ${seq}`).toEqual([]);
        // And the same project whichever sequence the list was applied to the snapshot of.
        for (const other of [MAIN, 'X', 'Y']) {
          const from = everything();
          from.s.look(other);
          const there = applyEdits(from.s.get(), list(viewOf(from.s.get(), seq), from));
          // Ids made at random (a new track) are not the same twice: what was made where is.
          const shape = (p: Project): unknown =>
            Object.fromEntries(
              Object.entries(p.sequences).map(([id, q]) => [
                id,
                [Object.keys(q.tracks).length, Object.keys(q.clips).sort()],
              ]),
            );
          expect(shape(rootOf(there)), `applied from ${other}`).toEqual(shape(rootOf(want)));
        }
      }
    });
  }

  for (const [name, list] of Object.entries(LISTS)) {
    it(`gives what the list gives on a copy of the snapshot changed by hand: ${name}`, () => {
      // A preview is the snapshot with one record replaced, and whatever is applied to it has to
      // come to what the document comes to once the preview is committed and then the list.
      for (const [seq, id] of [
        [MAIN, 'v1b'],
        ['X', 'v1a'],
      ] as const) {
        const at = everything();
        at.s.look(seq);
        const p = at.s.get();
        const preview: Project = {
          ...p,
          clips: { ...p.clips, [id]: { ...p.clips[id], start: 77, opacity: 0.5 } },
        };
        const edits = list(preview, at);
        const want = applyEdits(preview, edits);
        at.s.commit([{ op: 'updateClip', id, patch: { start: 77, opacity: 0.5 } }]);
        at.s.commit(edits);
        sameAs(at.s, want, `seen from ${seq}`);
      }
      // The same with a track changed by hand, on the main timeline and inside.
      for (const seq of [MAIN, 'X']) {
        const at = everything();
        at.s.look(seq);
        const p = at.s.get();
        const id = seq === MAIN ? at.v2.id : at.xa;
        const preview: Project = { ...p, tracks: { ...p.tracks, [id]: { ...p.tracks[id], height: 99 } } };
        const edits = list(preview, at);
        const want = applyEdits(preview, edits);
        at.s.commit([{ op: 'updateTrack', id, patch: { height: 99 } }]);
        at.s.commit(edits);
        sameAs(at.s, want, `seen from ${seq}`);
      }
    });
  }

  it('is one step of history for every kind of edit that has to do with a compound clip', () => {
    for (const name of Object.keys(LISTS)) {
      const at = everything();
      const before = at.s.get();
      const edits = LISTS[name](before, at);
      const steps = at.s.undoManager.undoStack.length;
      at.s.commit(edits);
      const after = at.s.get();
      if (after === before) continue;
      expect(at.s.undoManager.undoStack.length, name).toBe(steps + 1);
      expect(at.s.undo(), name).toEqual({ changed: true, dropped: 0 });
      expect(at.s.get(), name).toEqual(before);
      expect(hidden(at.s), name).toEqual([]);
      expect(at.s.undoManager.undoStack.length, name).toBe(steps);
      expect(at.s.redo(), name).toEqual({ changed: true, dropped: 0 });
      expect(at.s.get(), name).toEqual(after);
      expect(hidden(at.s), name).toEqual([]);
      expect(new ProjectStore(at.s.doc).get(), name).toEqual(after);
      wellFormed(at.s);
    }
  });
});
