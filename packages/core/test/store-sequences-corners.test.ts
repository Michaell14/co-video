import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  MAIN,
  ProjectStore,
  changeFrameRate,
  makeClip,
  makeTrack,
  parseProjectFile,
  serializeProject,
  tracksOf,
  viewOf,
} from '../src';
import type { Edit, ID, Track } from '../src';
import { hidden, mapOf, scene, wellFormed } from './store-sequences-helpers';

const TAKEN = { changed: true, dropped: 0 };

/** A track inside the compound clip `seq`, under an id that says so. */
const inner = (seq: ID, id: ID, kind: Track['kind'] = 'video'): Track => ({
  ...makeTrack(kind, 0, id, seq),
  id,
});

describe('a change of frame rate, whichever sequence its edits were made from and whichever is looked at', () => {
  /**
   * A project with the compound clip `X`, which has one clip, and the compound clip `E`, which has
   * none. The main timeline has a clip, a marker, both or neither.
   */
  function project(mainClip: boolean, marker: boolean): ProjectStore {
    const s = new ProjectStore();
    s.initIfEmpty();
    const [v1] = tracksOf(s.get()).video;
    const edits: Edit[] = [
      { op: 'addSequence', sequence: { id: 'X', name: 'X', createdAt: 0 } },
      { op: 'addSequence', sequence: { id: 'E', name: 'E', createdAt: 0 } },
      { op: 'addTrack', track: inner('X', 'xv') },
      { op: 'addClip', clip: makeClip('video', 'xv', { id: 'inside', start: 10, duration: 20 }) },
      { op: 'addClip', clip: makeClip('video', 'gone', { id: 'lost', start: 40, duration: 5 }) },
    ];
    if (mainClip)
      edits.push({
        op: 'addClip',
        clip: makeClip('video', v1.id, { id: 'outside', start: 30, duration: 20 }),
      });
    if (marker)
      edits.push({
        op: 'setMarker',
        marker: { id: 'beat', frame: 12, name: '', color: '#ef4444', note: '' },
      });
    s.commit(edits, { undoable: false });
    return s;
  }

  /** Where everything that counts frames is. */
  const places = (s: ProjectStore): Record<string, number | undefined> => ({
    inside: s.root().sequences.X.clips.inside.start,
    outside: s.root().clips.outside?.start,
    beat: s.root().markers.beat?.frame,
    lost: s.hiddenClips()[0].start,
  });

  for (const looking of [MAIN, 'X', 'E']) {
    for (const from of [MAIN, 'X', 'E']) {
      for (const mainClip of [false, true]) {
        for (const marker of [false, true]) {
          const on = [mainClip && 'a clip', marker && 'a marker'].filter(Boolean).join(' and ') || 'nothing';
          it(`re-times everything: made from ${from}, looking at ${looking}, with ${on} on the main timeline`, () => {
            const s = project(mainClip, marker);
            s.look(looking);
            const was = places(s);
            expect(was).toEqual({
              inside: 10,
              outside: mainClip ? 30 : undefined,
              beat: marker ? 12 : undefined,
              lost: 40,
            });
            s.commit(changeFrameRate(viewOf(s.root(), from), 60, 1));
            expect(places(s)).toEqual({
              inside: 20,
              outside: mainClip ? 60 : undefined,
              beat: marker ? 24 : undefined,
              lost: 80,
            });
            expect(s.looking()).toBe(looking);
            expect(s.undo()).toEqual(TAKEN);
            expect(places(s)).toEqual(was);
            expect(s.redo()).toEqual(TAKEN);
            expect(places(s).inside).toBe(20);
            wellFormed(s);
          });
        }
      }
    }
  }

  it('re-times everything when the edits set the rate and nothing else, in a project with compound clips', () => {
    for (const looking of [MAIN, 'X', 'E']) {
      const s = project(true, true);
      s.look(looking);
      s.commit([{ op: 'settings', patch: { fpsNum: 60, fpsDen: 1 } }]);
      // Nothing is left at the old rate beside what was re-timed: a compound clip and what
      // shows it stay in step.
      expect(places(s)).toEqual({ inside: 20, outside: 60, beat: 24, lost: 80 });
      expect(s.undo()).toEqual(TAKEN);
      expect(places(s)).toEqual({ inside: 10, outside: 30, beat: 12, lost: 40 });
    }
  });

  it('leaves a project without compound clips as it always was when the edits set the rate and nothing else', () => {
    const { s } = scene();
    s.commit([{ op: 'addClip', clip: makeClip('video', 'gone', { id: 'lost', start: 40, duration: 5 }) }], {
      undoable: false,
    });
    const before = s.get();
    s.commit([{ op: 'settings', patch: { fpsNum: 60, fpsDen: 1 } }]);
    // What is on the timeline is whoever set the rate's to re-time; only what they cannot see is
    // re-timed for them.
    expect(s.get().clips).toEqual(before.clips);
    expect(s.get().markers).toEqual(before.markers);
    expect(s.hiddenClips()).toMatchObject([{ id: 'lost', start: 80, duration: 10 }]);
  });
});

describe('clips that share frames inside a compound clip', () => {
  /** `X` with `early` (0 to 30) and `late` (10 to 40) on its one track, put there together. */
  function sharing(): ProjectStore {
    const { s } = scene();
    s.commit(
      [
        { op: 'addSequence', sequence: { id: 'X', name: 'X', createdAt: 0 } },
        { op: 'addTrack', track: inner('X', 'xv') },
        { op: 'addClip', clip: makeClip('video', 'xv', { id: 'early', start: 0, duration: 30 }) },
        { op: 'addClip', clip: makeClip('video', 'xv', { id: 'late', start: 10, duration: 30 }) },
      ],
      { undoable: false },
    );
    return s;
  }

  it('come back onto them when a step that parted them is taken back: an undo gives back what there was', () => {
    for (const looking of [MAIN, 'X']) {
      const s = sharing();
      s.look(looking);
      const before = s.root();
      s.commit([{ op: 'updateClip', id: 'late', patch: { start: 100 } }]);
      const after = s.root();
      expect(s.undo()).toEqual(TAKEN);
      // Not moved to another track, and no track made for it: the two were together before.
      expect(s.root()).toEqual(before);
      expect(Object.keys(s.root().sequences.X.tracks)).toEqual(['xv']);
      expect(mapOf(s, 'seqTracks').size).toBe(1);
      expect(s.redo()).toEqual(TAKEN);
      expect(s.root()).toEqual(after);
      expect(s.undo()).toEqual(TAKEN);
      expect(s.root()).toEqual(before);
    }
  });

  it('come back onto them when the step moved one of them out of the compound clip', () => {
    const s = sharing();
    const [v1] = tracksOf(s.root()).video;
    const before = s.root();
    s.commit([{ op: 'updateClip', id: 'late', patch: { trackId: v1.id, start: 200 } }]);
    expect(Object.keys(s.root().clips)).toContain('late');
    expect(s.undo()).toEqual(TAKEN);
    expect(s.root()).toEqual(before);
    expect(hidden(s)).toEqual([]);
  });
});

describe('a compound clip that is added when it is there already', () => {
  it('keeps its entry, and nothing is written when nothing differs', () => {
    const { s } = scene();
    const info = { id: 'X', name: 'First', createdAt: 5 };
    s.commit([
      { op: 'addSequence', sequence: info },
      { op: 'addTrack', track: inner('X', 'xv') },
    ]);
    const entry = mapOf(s, 'sequences').get('X');
    const before = s.root();
    const state = Y.encodeStateVector(s.doc);

    s.commit([{ op: 'addSequence', sequence: info }]);
    expect(Array.from(Y.encodeStateVector(s.doc))).toEqual(Array.from(state));
    expect(mapOf(s, 'sequences').get('X')).toBe(entry);
    expect(s.root()).toBe(before);

    // Another name is written into the entry that is there, and is one step to take back.
    s.commit([{ op: 'addSequence', sequence: { ...info, name: 'Second' } }]);
    expect(mapOf(s, 'sequences').get('X')).toBe(entry);
    expect(s.root().sequences.X).toMatchObject({ name: 'Second', createdAt: 5 });
    expect(s.root().sequences.X.tracks).toBe(before.sequences.X.tracks);
    expect(s.undo()).toEqual(TAKEN);
    expect(s.root().sequences.X.name).toBe('First');
    expect(mapOf(s, 'sequences').get('X')).toBe(entry);
  });

  it('keeps the name someone else gave it at the same moment', () => {
    const { s: a } = scene();
    const info = { id: 'X', name: 'First', createdAt: 5 };
    a.commit([{ op: 'addSequence', sequence: info }]);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(a.doc), 'remote');
    const b = new ProjectStore(doc);
    b.commit([{ op: 'updateSequence', id: 'X', patch: { name: 'Renamed' } }]);
    a.commit([{ op: 'addSequence', sequence: info }]);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc), 'remote');
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), 'remote');
    expect(a.root().sequences.X.name).toBe('Renamed');
    expect(b.root().sequences.X.name).toBe('Renamed');
  });
});

describe('something that is no track, under the id of a track inside a compound clip', () => {
  /** What a document can be made to hold where the main timeline keeps its tracks. */
  const junk = (): [string, unknown][] => [
    ['a string', 'junk'],
    ['a number', 7],
    ['a plain object', { kind: 'video' }],
    ['a map without a kind', new Y.Map([['name', 'no kind']])],
  ];

  function withInner(): ProjectStore {
    const { s } = scene();
    s.commit(
      [
        { op: 'addSequence', sequence: { id: 'X', name: 'X', createdAt: 0 } },
        { op: 'addTrack', track: inner('X', 'xv') },
        { op: 'addClip', clip: makeClip('video', 'xv', { id: 'inside', start: 0, duration: 10 }) },
      ],
      { undoable: false },
    );
    return s;
  }

  for (const [what, value] of junk()) {
    it(`leaves the track the one that is shown and the one that edits reach: ${what}`, () => {
      const s = withInner();
      s.doc.transact(() => s.doc.getMap('tracks').set('xv', value), 'someone');
      expect(s.root().sequences.X.tracks.xv).toMatchObject({ seq: 'X', name: 'xv' });
      expect(Object.keys(s.root().sequences.X.clips)).toEqual(['inside']);
      expect(Object.hasOwn(s.root().tracks, 'xv')).toBe(false);

      // A change to the track is written to the track, and is taken back like any other.
      s.commit([{ op: 'updateTrack', id: 'xv', patch: { name: 'renamed', muted: true } }]);
      expect(s.root().sequences.X.tracks.xv).toMatchObject({ name: 'renamed', muted: true });
      expect(mapOf(s, 'seqTracks').get('xv')!.get('name')).toBe('renamed');
      expect(s.undo()).toEqual(TAKEN);
      expect(s.root().sequences.X.tracks.xv).toMatchObject({ name: 'xv', muted: false });

      // The track added again is the track written again, as on a snapshot.
      s.commit([{ op: 'addTrack', track: { ...inner('X', 'xv'), name: 'again' } }]);
      expect(s.root().sequences.X.tracks.xv.name).toBe('again');
      expect(Object.keys(s.root().sequences.X.clips)).toEqual(['inside']);

      // Deleting the compound clip takes the clip on the track with it.
      s.commit([{ op: 'removeSequence', id: 'X' }]);
      expect(mapOf(s, 'clips').has('inside')).toBe(false);
      expect(mapOf(s, 'seqTracks').size).toBe(0);
      expect(hidden(s)).toEqual([]);
      wellFormed(s);
    });
  }

  it('is not patched, whichever map it is in: an edit that names it writes nothing and does not fail', () => {
    for (const [, value] of junk().slice(0, 3)) {
      const s = withInner();
      s.doc.transact(() => {
        for (const map of ['tracks', 'seqTracks', 'clips', 'assets', 'sequences'])
          s.doc.getMap(map).set('odd', value);
      }, 'someone');
      const state = Y.encodeStateVector(s.doc);
      s.commit([
        { op: 'updateTrack', id: 'odd', patch: { name: 'x' } },
        { op: 'updateClip', id: 'odd', patch: { start: 3 } },
        { op: 'updateAsset', id: 'odd', patch: { name: 'x' } },
        { op: 'updateSequence', id: 'odd', patch: { name: 'x' } },
      ]);
      expect(Array.from(Y.encodeStateVector(s.doc))).toEqual(Array.from(state));
      wellFormed(s);
    }
  });
});

describe('a sequence under an id that no clip can name', () => {
  for (const [length, read] of [
    [0, false],
    [64, true],
    [65, false],
  ] as const) {
    it(`is ${read ? 'one like any other' : 'not listed, and what is in it waits like clips without a track'}: ${length} characters`, () => {
      const id = 'x'.repeat(length);
      const { s, v1 } = scene();
      // Written by someone who does not keep to the rules.
      const them = new ProjectStore(new Y.Doc());
      Y.applyUpdate(them.doc, Y.encodeStateAsUpdate(s.doc));
      them.commit([
        { op: 'addSequence', sequence: { id, name: 'Odd', createdAt: 0 } },
        { op: 'addTrack', track: inner(id, 'xv') },
        { op: 'addClip', clip: makeClip('video', 'xv', { id: 'inside', start: 0, duration: 10 }) },
        {
          op: 'addClip',
          clip: makeClip('video', v1.id, { id: 'shows', start: 900, duration: 10, seqId: id }),
        },
      ]);
      Y.applyUpdate(s.doc, Y.encodeStateAsUpdate(them.doc), 'them');
      const loaded = new ProjectStore(s.doc);
      for (const store of [s, loaded]) {
        const p = store.root();
        expect(Object.keys(p.sequences)).toEqual(read ? [MAIN, id] : [MAIN]);
        // The clip and what is listed agree: it shows a sequence there is, or none at all.
        expect(p.clips.shows.seqId).toBe(read ? id : null);
        expect(hidden(store)).toEqual(read ? [] : ['inside']);
        wellFormed(store);
      }
      expect(parseProjectFile(serializeProject(s.root()))).toEqual(s.root());
      loaded.destroy();
    });
  }
});
