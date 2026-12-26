import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  MAIN,
  ProjectStore,
  SETTINGS_SCHEMA,
  instanceState,
  makeClip,
  makeTrack,
  overlappingClips,
  viewOf,
} from '../src';
import type { Edit, ID } from '../src';
import {
  agree,
  clipsIn,
  compound,
  fork,
  hidden,
  innerId,
  mapOf,
  pictureOf,
  race,
  scene,
  sceneOf,
  soundOf,
  sync,
  wellFormed,
  written,
} from './store-sequences-helpers';

const TAKEN = { changed: true, dropped: 0 };
const schemaOf = (s: ProjectStore): unknown => s.doc.getMap('meta').get('schema');
const tracksIn = (s: ProjectStore, seq: ID): ID[] =>
  Object.keys(s.root().sequences[seq]?.tracks ?? {}).sort();

/** Every order the things in `all` can come in. */
function orders<T>(all: T[]): T[][] {
  if (all.length < 2) return [all];
  return all.flatMap((first, i) =>
    orders([...all.slice(0, i), ...all.slice(i + 1)]).map((rest) => [first, ...rest]),
  );
}

/** The edits that delete the compound clip `seq` the way the operation does, from the project of `s`. */
function deleting(s: ProjectStore, seq: ID): Edit[] {
  const p = s.root();
  const edits: Edit[] = [];
  for (const q of Object.values(p.sequences)) {
    for (const c of Object.values(q.clips)) if (c.seqId === seq) edits.push({ op: 'removeClip', id: c.id });
  }
  for (const c of Object.values(p.sequences[seq].clips)) edits.push({ op: 'removeClip', id: c.id });
  for (const t of Object.values(p.sequences[seq].tracks)) edits.push({ op: 'removeTrack', id: t.id });
  edits.push({ op: 'removeSequence', id: seq });
  return edits;
}

describe('a compound clip that arrives in pieces', () => {
  it('reads the same in every order its entry, its tracks, its clips and what shows it can come in', () => {
    // A compound clip `Y` is there from the start, and nothing below has to do with it.
    const base = scene();
    const { v1, a1 } = base;
    base.s.commit(compound(base.s.get(), ['v2a'], 'Y'));
    const [xv, xa] = [innerId('X', v1), innerId('X', a1)];
    const whole = fork(base.s, 9);
    const edits = compound(whole.get(), ['v1a', 'a1a'], 'X');
    whole.commit(edits);

    // The same compound clip, written by four people who each know only what there was before.
    const only = (keep: (e: Edit) => boolean, client: number): Uint8Array => {
      const s = fork(base.s, client);
      return written(s, () => s.commit(edits.filter(keep)));
    };
    const tracks = fork(base.s, 2);
    const pieces: Record<string, Uint8Array> = {
      entry: only((e) => e.op === 'addSequence', 1),
      // A store does not write a track for a compound clip it has no entry of: straight to the map.
      tracks: written(tracks, () =>
        tracks.doc.transact(() => {
          for (const id of [xv, xa]) {
            const fields = mapOf(whole, 'seqTracks').get(id)!.toJSON();
            mapOf(tracks, 'seqTracks').set(id, new Y.Map(Object.entries(fields)));
          }
        }),
      ),
      moves: only((e) => e.op === 'updateClip', 3),
      shows: only((e) => e.op === 'addClip', 4),
    };

    let i = 0;
    for (const order of orders(Object.keys(pieces))) {
      const s = fork(base.s, 100 + i++);
      const main = s.root().tracks;
      const other = s.root().sequences.Y;
      const has = new Set<string>();
      for (const piece of order) {
        Y.applyUpdate(s.doc, pieces[piece], 'remote');
        has.add(piece);
        const said = `${order.join(', ')} after ${piece}`;
        wellFormed(s);
        // What is shown is what the document holds, however it came to hold it.
        const late = new ProjectStore(s.doc);
        expect(s.root(), said).toEqual(late.root());
        expect(hidden(s), said).toEqual(hidden(late));

        const shown = has.has('entry') && has.has('tracks');
        expect(Object.keys(s.root().sequences).sort(), said).toEqual(
          (has.has('entry') ? ['X', 'Y', MAIN] : ['Y', MAIN]).sort(),
        );
        expect(tracksIn(s, 'X'), said).toEqual(shown ? [xv, xa].sort() : []);
        expect(clipsIn(s, 'X'), said).toEqual(shown && has.has('moves') ? ['a1a', 'v1a'] : []);
        // Clips that have their tracks inside before those are shown wait, hidden, and lose nothing.
        expect(hidden(s), said).toEqual(has.has('moves') && !shown ? ['a1a', 'v1a'] : []);
        expect(clipsIn(s, MAIN), said).toEqual(
          [
            'a1b',
            'v1b',
            pictureOf('Y'),
            ...(has.has('moves') ? [] : ['a1a', 'v1a']),
            ...(has.has('shows') ? [pictureOf('X'), soundOf('X')] : []),
          ].sort(),
        );
        if (has.has('shows')) {
          const state = !has.has('entry') ? 'missing' : shown && has.has('moves') ? 'ok' : 'empty';
          expect(instanceState(s.root(), s.root().clips[pictureOf('X')]), said).toBe(state);
        }
        expect(schemaOf(s), said).toBe(SETTINGS_SCHEMA);
        // The tracks of the main timeline and the other compound clip are the objects they were.
        expect(s.root().tracks, said).toBe(main);
        expect(s.root().sequences.Y, said).toBe(other);
      }
      expect(s.root(), order.join(', ')).toEqual(whole.root());
    }
    expect(i).toBe(24);
  });

  it('reads the same in every order its entry, its tracks and its clips can go in', () => {
    const base = scene();
    const { v1, a1 } = base;
    base.s.commit(compound(base.s.get(), ['v1a', 'a1a'], 'X'));
    const [xv, xa] = [innerId('X', v1), innerId('X', a1)];
    const raw = (client: number, work: (s: ProjectStore) => void): Uint8Array => {
      const s = fork(base.s, client);
      return written(s, () => s.doc.transact(() => work(s)));
    };
    const pieces: Record<string, Uint8Array> = {
      entry: raw(1, (s) => mapOf(s, 'sequences').delete('X')),
      tracks: raw(2, (s) => [xv, xa].forEach((id) => mapOf(s, 'seqTracks').delete(id))),
      clips: raw(3, (s) => ['v1a', 'a1a'].forEach((id) => mapOf(s, 'clips').delete(id))),
    };
    const gone = fork(base.s, 9);
    gone.commit(
      deleting(gone, 'X').filter(
        (e) => !(e.op === 'removeClip' && (e.id === pictureOf('X') || e.id === soundOf('X'))),
      ),
    );

    let i = 0;
    for (const order of orders(Object.keys(pieces))) {
      const s = fork(base.s, 100 + i++);
      s.look('X');
      const has = new Set<string>();
      for (const piece of order) {
        Y.applyUpdate(s.doc, pieces[piece], 'remote');
        has.add(piece);
        const said = `${order.join(', ')} after ${piece}`;
        wellFormed(s);
        const late = new ProjectStore(s.doc);
        expect(s.root(), said).toEqual(late.root());
        expect(hidden(s), said).toEqual(hidden(late));
        // It is looked at for as long as its entry is there, with or without tracks.
        expect(s.looking(), said).toBe(has.has('entry') ? MAIN : 'X');
        expect(Object.keys(s.root().sequences).sort(), said).toEqual(
          (has.has('entry') ? [MAIN] : ['X', MAIN]).sort(),
        );
        const shown = !has.has('entry') && !has.has('tracks');
        expect(tracksIn(s, 'X'), said).toEqual(shown ? [xv, xa].sort() : []);
        expect(clipsIn(s, 'X'), said).toEqual(shown && !has.has('clips') ? ['a1a', 'v1a'] : []);
        expect(hidden(s), said).toEqual(!shown && !has.has('clips') ? ['a1a', 'v1a'] : []);
        expect(clipsIn(s, MAIN), said).toEqual(['a1b', 'v1b', 'v2a', pictureOf('X'), soundOf('X')].sort());
      }
      expect(s.root(), order.join(', ')).toEqual(gone.root());
      expect(instanceState(s.root(), s.root().clips[pictureOf('X')])).toBe('missing');
    }
    expect(i).toBe(6);
  });
});

/** Two sessions: `a`, with the client id `first`, and `b`, with `second`, on the scene. */
function pair(first: number, second: number) {
  const made = scene(first);
  return { ...made, a: made.s, b: fork(made.s, second) };
}

describe('two people at the same moment, one of them making a compound clip', () => {
  for (const [first, second] of [
    [10, 20],
    [20, 10],
  ]) {
    const who = `(the maker's client id is the ${first > second ? 'greater' : 'smaller'})`;

    it(`leaves it whole when the other edits something else ${who}`, () => {
      const { a, b, v1, v2, a1 } = pair(first, second);
      const all = race(
        a,
        b,
        (s) => s.commit(compound(s.get(), ['v1a', 'a1a'], 'X')),
        (s) =>
          s.commit([
            { op: 'updateClip', id: 'v2a', patch: { start: 300 } },
            { op: 'updateTrack', id: v2.id, patch: { name: 'Titles' } },
            { op: 'updateClip', id: 'v1b', patch: { opacity: 0.5 } },
          ]),
      );
      agree(...all);
      for (const s of all) {
        expect(clipsIn(s, 'X')).toEqual(['a1a', 'v1a']);
        expect(tracksIn(s, 'X')).toEqual([innerId('X', v1), innerId('X', a1)].sort());
        expect(clipsIn(s, MAIN)).toEqual(['a1b', 'v1b', 'v2a', pictureOf('X'), soundOf('X')].sort());
        expect(s.root().clips.v2a.start).toBe(300);
        expect(s.root().tracks[v2.id].name).toBe('Titles');
        expect(s.root().clips.v1b.opacity).toBe(0.5);
        expect(instanceState(s.root(), s.root().clips[pictureOf('X')])).toBe('ok');
        expect(hidden(s)).toEqual([]);
        expect(schemaOf(s)).toBe(SETTINGS_SCHEMA);
      }
    });

    it(`takes a clip inside at the frames the other moved it to ${who}`, () => {
      const { a, b, v1, a1 } = pair(first, second);
      const all = race(
        a,
        b,
        (s) => s.commit(compound(s.get(), ['v1a', 'a1a'], 'X')),
        (s) =>
          s.commit([
            { op: 'updateClip', id: 'v1a', patch: { start: 200 } },
            { op: 'updateClip', id: 'a1a', patch: { start: 200, duration: 12 } },
          ]),
      );
      agree(...all);
      for (const s of all) {
        // Making it wrote only which track each clip is on, so the move is not lost.
        expect(s.root().sequences.X.clips.v1a).toMatchObject({
          trackId: innerId('X', v1),
          start: 200,
          duration: 30,
        });
        expect(s.root().sequences.X.clips.a1a).toMatchObject({
          trackId: innerId('X', a1),
          start: 200,
          duration: 12,
        });
        // What shows it covers the frames its maker saw the clips on.
        expect(s.root().clips[pictureOf('X')]).toMatchObject({ start: 0, duration: 30, seqId: 'X' });
        expect(hidden(s)).toEqual([]);
      }
      // The maker takes it back: the clips are on their old tracks, where the other put them.
      expect(a.undo()).toEqual(TAKEN);
      sync(...all);
      agree(...all);
      for (const s of all) {
        expect(Object.keys(s.root().sequences)).toEqual([MAIN]);
        expect(s.root().clips.v1a).toMatchObject({ trackId: v1.id, start: 200, duration: 30 });
        expect(s.root().clips.a1a).toMatchObject({ trackId: a1.id, start: 200, duration: 12 });
        expect(clipsIn(s, MAIN)).toEqual(['a1a', 'a1b', 'v1a', 'v1b', 'v2a']);
        expect(hidden(s)).toEqual([]);
      }
      // And the other takes the move back while the clips are inside again.
      expect(a.redo()).toEqual(TAKEN);
      sync(...all);
      expect(b.undo()).toEqual(TAKEN);
      sync(...all);
      agree(...all);
      for (const s of all) {
        expect(s.root().sequences.X.clips.v1a).toMatchObject({
          trackId: innerId('X', v1),
          start: 0,
          duration: 30,
        });
        expect(s.root().sequences.X.clips.a1a).toMatchObject({
          trackId: innerId('X', a1),
          start: 0,
          duration: 30,
        });
      }
    });

    it(`has a clip the other moved to another track inside or outside, the same for everyone ${who}`, () => {
      const { a, b, v1, v2, a1 } = pair(first, second);
      const all = race(
        a,
        b,
        (s) => s.commit(compound(s.get(), ['v1a', 'a1a'], 'X')),
        (s) => s.commit([{ op: 'updateClip', id: 'v1a', patch: { trackId: v2.id, start: 400 } }]),
      );
      agree(...all);
      // Both wrote which track the clip is on, and one of the two stands: the greater client id's.
      const inside = first > second;
      for (const s of all) {
        expect(clipsIn(s, 'X')).toEqual(inside ? ['a1a', 'v1a'] : ['a1a']);
        expect(clipsIn(s, MAIN)).toEqual(
          ['a1b', 'v1b', 'v2a', pictureOf('X'), soundOf('X'), ...(inside ? [] : ['v1a'])].sort(),
        );
        // Where it starts only the other wrote, and that stands either way.
        const clip = inside ? s.root().sequences.X.clips.v1a : s.root().clips.v1a;
        expect(clip).toMatchObject({ trackId: inside ? innerId('X', v1) : v2.id, start: 400, duration: 30 });
        expect(s.root().sequences.X.clips.a1a.trackId).toBe(innerId('X', a1));
        expect(tracksIn(s, 'X')).toEqual([innerId('X', v1), innerId('X', a1)].sort());
        expect(instanceState(s.root(), s.root().clips[pictureOf('X')])).toBe('ok');
        expect(hidden(s)).toEqual([]);
        expect(overlappingClips(s.root()).size).toBe(0);
      }
      // The maker takes it back. No clip is left without a track, whoever won.
      expect(a.undo().changed).toBe(true);
      sync(...all);
      agree(...all);
      for (const s of all) {
        expect(Object.keys(s.root().sequences)).toEqual([MAIN]);
        expect(clipsIn(s, MAIN)).toEqual(['a1a', 'a1b', 'v1a', 'v1b', 'v2a']);
        expect(s.root().clips.v1a).toMatchObject({ trackId: inside ? v1.id : v2.id, start: 400 });
        expect(s.root().clips.a1a.trackId).toBe(a1.id);
        expect(hidden(s)).toEqual([]);
      }
    });

    it(`ends without the clip the other deleted ${who}`, () => {
      const { a, b, v1 } = pair(first, second);
      const all = race(
        a,
        b,
        (s) => s.commit(compound(s.get(), ['v1a', 'a1a'], 'X')),
        (s) => s.commit([{ op: 'removeClip', id: 'v1a' }]),
      );
      agree(...all);
      for (const s of all) {
        expect(clipsIn(s, 'X')).toEqual(['a1a']);
        expect(tracksIn(s, 'X')).toContain(innerId('X', v1));
        expect(clipsIn(s, MAIN)).toEqual(['a1b', 'v1b', 'v2a', pictureOf('X'), soundOf('X')].sort());
        expect(hidden(s)).toEqual([]);
      }
      // The other takes the deleting back: the clip is where its maker put it, inside.
      expect(b.undo().changed).toBe(true);
      sync(...all);
      agree(...all);
      for (const s of all) {
        expect(hidden(s)).toEqual([]);
        expect([...clipsIn(s, 'X'), ...clipsIn(s, MAIN)].sort()).toEqual(
          ['a1a', 'a1b', 'v1a', 'v1b', 'v2a', pictureOf('X'), soundOf('X')].sort(),
        );
      }
    });

    it(`has what shows it on a track the other removed as a clip without a track ${who}`, () => {
      const { a, b, v2 } = pair(first, second);
      const all = race(
        a,
        b,
        (s) => s.commit(compound(s.get(), ['v2a'], 'Y')),
        (s) =>
          s.commit([
            { op: 'removeClip', id: 'v2a' },
            { op: 'removeTrack', id: v2.id },
          ]),
      );
      agree(...all);
      for (const s of all) {
        expect(Object.keys(s.root().sequences).sort()).toEqual(['Y', MAIN].sort());
        expect(clipsIn(s, 'Y')).toEqual([]);
        expect(tracksIn(s, 'Y')).toEqual([innerId('Y', v2)]);
        expect(hidden(s)).toEqual([pictureOf('Y')]);
        expect(s.hiddenClips()[0]).toMatchObject({ seqId: 'Y', trackId: v2.id, assetId: null });
      }
    });

    it(`and the other making one of some of the same clips: both are made, and each clip is in one ${who}`, () => {
      const { a, b, v1, v2, a1 } = pair(first, second);
      const all = race(
        a,
        b,
        (s) => s.commit(compound(s.get(), ['v1a', 'a1a'], 'X')),
        (s) => s.commit(compound(s.get(), ['v1a', 'v1b'], 'Y')),
      );
      agree(...all);
      // The clip both took is in the compound clip of the greater client id.
      const inX = first > second;
      for (const s of all) {
        expect(Object.keys(s.root().sequences).sort()).toEqual(['X', 'Y', MAIN].sort());
        expect(clipsIn(s, 'X')).toEqual(inX ? ['a1a', 'v1a'] : ['a1a']);
        expect(clipsIn(s, 'Y')).toEqual(inX ? ['v1b'] : ['v1a', 'v1b']);
        expect(tracksIn(s, 'X')).toEqual([innerId('X', v1), innerId('X', a1)].sort());
        expect(tracksIn(s, 'Y')).toEqual([innerId('Y', v1)]);
        expect(clipsIn(s, MAIN)).toEqual(['a1b', 'v2a', pictureOf('X'), soundOf('X'), pictureOf('Y')].sort());
        expect(hidden(s)).toEqual([]);
        // Each put its picture where the clips were, and the two are on the same frames.
        expect(s.root().clips[pictureOf('X')]).toMatchObject({ trackId: v1.id, start: 0, duration: 30 });
        expect(s.root().clips[pictureOf('Y')]).toMatchObject({ trackId: v1.id, start: 0, duration: 60 });
        expect(overlappingClips(s.root())).toEqual(new Set([pictureOf('X'), pictureOf('Y')]));
      }
      // They are moved apart like any two clips: by the one session it falls to, on the main timeline.
      const here = [first, second];
      expect(all.map((s) => s.resolveOverlaps(here))).toEqual([0, 1, 0, 0, 0]);
      sync(...all);
      agree(...all);
      for (const s of all) {
        expect(overlappingClips(s.root()).size).toBe(0);
        expect(s.root().clips[pictureOf('X')]).toMatchObject({ trackId: v1.id, start: 0 });
        expect(s.root().clips[pictureOf('Y')]).toMatchObject({
          trackId: v2.id,
          start: 0,
          duration: 60,
          seqId: 'Y',
        });
        expect(clipsIn(s, 'X')).toEqual(inX ? ['a1a', 'v1a'] : ['a1a']);
        expect(s.resolveOverlaps(here)).toBe(0);
      }
      // Either takes theirs back, and no clip is left without a track.
      expect(a.undo().changed).toBe(true);
      sync(...all);
      agree(...all);
      for (const s of all) {
        expect(Object.keys(s.root().sequences).sort()).toEqual(['Y', MAIN].sort());
        expect(hidden(s)).toEqual([]);
        expect(s.root().clips.a1a.trackId).toBe(a1.id);
      }
      expect(b.undo().changed).toBe(true);
      sync(...all);
      agree(...all);
      for (const s of all) {
        expect(Object.keys(s.root().sequences)).toEqual([MAIN]);
        expect(clipsIn(s, MAIN)).toEqual(['a1a', 'a1b', 'v1a', 'v1b', 'v2a']);
        expect(hidden(s)).toEqual([]);
        expect(s.root().clips.v1b).toMatchObject({ trackId: v1.id, start: 30 });
      }
    });
  }
});

describe('two people at the same moment, one of them deleting a compound clip', () => {
  for (const [first, second] of [
    [10, 20],
    [20, 10],
  ]) {
    const who = `(the deleter's client id is the ${first > second ? 'greater' : 'smaller'})`;

    it(`leaves what the other put inside without a track, and what the other made show it showing nothing ${who}`, () => {
      const made = scene(first);
      const { s: a, v1, v2, a1 } = made;
      a.commit(compound(a.get(), ['v1a', 'a1a'], 'X'));
      const b = fork(a, second);
      const [xv, xa] = [innerId('X', v1), innerId('X', a1)];
      const before = a.root();
      const all = race(
        a,
        b,
        (s) => s.commit(deleting(s, 'X')),
        (s) =>
          s.commit([
            {
              op: 'addClip',
              clip: makeClip('video', v2.id, { id: 'again', seqId: 'X', start: 500, duration: 30 }),
            },
            { op: 'addClip', clip: makeClip('video', xv, { id: 'cb', start: 60, duration: 30 }) },
            { op: 'addTrack', track: { ...makeTrack('video', 5, 'More', 'X'), id: 'X.more' } },
            { op: 'addClip', clip: makeClip('video', 'X.more', { id: 'cm', start: 0, duration: 10 }) },
            { op: 'updateSequence', id: 'X', patch: { name: 'Renamed' } },
          ]),
      );
      const gone = (): void => {
        agree(...all);
        for (const s of all) {
          expect(Object.keys(s.root().sequences)).toEqual([MAIN]);
          expect(clipsIn(s, MAIN)).toEqual(['a1b', 'again', 'v1b', 'v2a']);
          expect(instanceState(s.root(), s.root().clips.again)).toBe('missing');
          expect(s.root().clips.again).toMatchObject({ seqId: 'X', trackId: v2.id, start: 500 });
          // What the other put inside is not deleted with it: it waits, without a track.
          expect(hidden(s)).toEqual(['cb', 'cm']);
          // The track the other added inside is in the document, and shown nowhere.
          expect(Object.keys(mapOf(s, 'seqTracks').toJSON())).toEqual(['X.more']);
          expect(mapOf(s, 'sequences').size).toBe(0);
        }
      };
      gone();

      // The one who deleted it takes that back: all of it is there, with what the other added.
      expect(a.undo()).toEqual(TAKEN);
      sync(...all);
      agree(...all);
      for (const s of all) {
        expect(clipsIn(s, 'X')).toEqual(['a1a', 'cb', 'cm', 'v1a']);
        expect(tracksIn(s, 'X')).toEqual(['X.more', xv, xa].sort());
        expect(clipsIn(s, MAIN)).toEqual(['a1b', 'again', 'v1b', 'v2a', pictureOf('X'), soundOf('X')].sort());
        expect(hidden(s)).toEqual([]);
        for (const id of ['again', pictureOf('X'), soundOf('X')]) {
          expect(instanceState(s.root(), s.root().clips[id])).toBe('ok');
        }
        expect(s.root().sequences.X.clips.v1a).toEqual(before.sequences.X.clips.v1a);
        expect(s.root().clips[pictureOf('X')]).toEqual(before.clips[pictureOf('X')]);
        expect(s.root().sequences.X.createdAt).toBe(1000);
      }
      expect(a.redo()).toEqual(TAKEN);
      sync(...all);
      gone();

      // The other takes back what they added, and nothing of the compound clip is left anywhere.
      expect(b.undo().changed).toBe(true);
      sync(...all);
      agree(...all);
      for (const s of all) {
        expect(clipsIn(s, MAIN)).toEqual(['a1b', 'v1b', 'v2a']);
        expect(hidden(s)).toEqual([]);
        expect(mapOf(s, 'seqTracks').size).toBe(0);
      }
    });
  }

  it('by its entry alone takes the tracks and the clips it knows of, and no more', () => {
    const { s: a, v1, a1 } = scene(10);
    a.commit(compound(a.get(), ['v1a', 'a1a'], 'X'));
    const b = fork(a, 20);
    const xv = innerId('X', v1);
    const all = race(
      a,
      b,
      (s) => s.commit([{ op: 'removeSequence', id: 'X' }]),
      (s) =>
        s.commit([{ op: 'addClip', clip: makeClip('video', xv, { id: 'cb', start: 60, duration: 30 }) }]),
    );
    agree(...all);
    for (const s of all) {
      expect(Object.keys(s.root().sequences)).toEqual([MAIN]);
      expect(mapOf(s, 'seqTracks').size).toBe(0);
      expect(mapOf(s, 'clips').has('v1a')).toBe(false);
      expect(mapOf(s, 'clips').has('a1a')).toBe(false);
      expect(hidden(s)).toEqual(['cb']);
      // What showed it stays, and shows nothing.
      expect(instanceState(s.root(), s.root().clips[pictureOf('X')])).toBe('missing');
    }
    expect(a.undo()).toEqual(TAKEN);
    sync(...all);
    agree(...all);
    for (const s of all) {
      expect(clipsIn(s, 'X')).toEqual(['a1a', 'cb', 'v1a']);
      expect(tracksIn(s, 'X')).toEqual([xv, innerId('X', a1)].sort());
      expect(hidden(s)).toEqual([]);
    }
  });
});

describe('taking back a compound clip that others have worked in since', () => {
  it('leaves what they put inside without a track until it is made again', () => {
    const { s: a, v1, v2, a1 } = scene(10);
    const b = fork(a, 20);
    const xv = innerId('X', v1);
    a.commit(compound(a.get(), ['v1a', 'a1a'], 'X'));
    sync(a, b);
    b.commit([
      { op: 'addClip', clip: makeClip('video', xv, { id: 'cb', start: 60, duration: 30 }) },
      {
        op: 'addClip',
        clip: makeClip('video', v2.id, { id: 'again', seqId: 'X', start: 500, duration: 30 }),
      },
      { op: 'updateClip', id: 'v1a', patch: { start: 5, duration: 20 } },
      { op: 'updateSequence', id: 'X', patch: { name: 'Theirs now' } },
    ]);
    sync(a, b);
    agree(a, b);
    const made = a.root();
    expect(clipsIn(a, 'X')).toEqual(['a1a', 'cb', 'v1a']);

    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    for (const s of [a, b, fork(a, 30)]) {
      expect(Object.keys(s.root().sequences)).toEqual([MAIN]);
      expect(mapOf(s, 'sequences').size).toBe(0);
      expect(mapOf(s, 'seqTracks').size).toBe(0);
      // The clip someone else added inside has no track now. It is not deleted.
      expect(hidden(s)).toEqual(['cb']);
      expect(s.hiddenClips()[0]).toMatchObject({ trackId: xv, start: 60, duration: 30 });
      // The clips that went inside are back on their tracks, where the other has left them.
      expect(s.root().clips.v1a).toMatchObject({ trackId: v1.id, start: 5, duration: 20 });
      expect(s.root().clips.a1a).toMatchObject({ trackId: a1.id, start: 0, duration: 30 });
      // What the maker made show it is gone, and what the other made show it shows nothing.
      expect(clipsIn(s, MAIN)).toEqual(['a1a', 'a1b', 'again', 'v1a', 'v1b', 'v2a']);
      expect(instanceState(s.root(), s.root().clips.again)).toBe('missing');
    }

    expect(a.redo()).toEqual(TAKEN);
    sync(a, b);
    agree(a, b);
    for (const s of [a, b, fork(a, 31)]) {
      expect(s.root()).toEqual(made);
      expect(hidden(s)).toEqual([]);
      expect(s.root().sequences.X.name).toBe('Theirs now');
      expect(instanceState(s.root(), s.root().clips.again)).toBe('ok');
    }
  });

  it('lets each of them take back and make again in any order, and ends where it was', () => {
    const { s: a, v1, v2 } = scene(10);
    const blank = a.root();
    const b = fork(a, 20);
    const xv = innerId('X', v1);
    a.commit(compound(a.get(), ['v1a', 'a1a'], 'X'));
    sync(a, b);
    b.commit([
      { op: 'addClip', clip: makeClip('video', xv, { id: 'cb', start: 60, duration: 30 }) },
      {
        op: 'addClip',
        clip: makeClip('video', v2.id, { id: 'again', seqId: 'X', start: 500, duration: 30 }),
      },
      { op: 'updateClip', id: 'v1a', patch: { start: 5, duration: 20 } },
    ]);
    sync(a, b);
    const made = a.root();
    const step = (s: ProjectStore, what: 'undo' | 'redo'): void => {
      expect(s[what]().changed).toBe(true);
      sync(a, b);
      agree(a, b);
    };
    step(a, 'undo');
    step(b, 'undo');
    // Neither's work is left: the project is what it was before either.
    expect(a.root()).toEqual(blank);
    expect(hidden(a)).toEqual([]);
    step(a, 'redo');
    expect(clipsIn(a, 'X')).toEqual(['a1a', 'v1a']);
    expect(a.root().sequences.X.clips.v1a).toMatchObject({ start: 0, duration: 30 });
    step(b, 'redo');
    expect(a.root()).toEqual(made);
    expect(hidden(a)).toEqual([]);
    step(b, 'undo');
    step(a, 'undo');
    expect(a.root()).toEqual(blank);
    step(b, 'redo');
    expect(hidden(a)).toEqual(['cb']);
    step(a, 'redo');
    expect(a.root()).toEqual(made);
    expect(hidden(a)).toEqual([]);
  });
});

describe('the sequence a session looks at, when someone else takes it away', () => {
  it('is the main timeline from then on', () => {
    const { s: a } = scene(10);
    a.commit(compound(a.get(), ['v1a', 'a1a'], 'X'));
    a.commit(compound(a.get(), ['v2a'], 'Y'));
    const b = fork(a, 20);
    b.look('X');
    let told = 0;
    b.subscribe(() => told++);
    const seen: ID[] = [];
    b.subscribe(() => seen.push(b.get().seq));

    a.commit(deleting(a, 'X'));
    sync(a, b);
    expect(b.looking()).toBe(MAIN);
    expect(b.get().seq).toBe(MAIN);
    expect(b.get().clips).toBe(b.get().sequences[MAIN].clips);
    // Told once, of the change and of where it looks now together.
    expect(told).toBe(1);
    expect(seen).toEqual([MAIN]);
    wellFormed(b);

    // It comes back, and is not looked at again by itself.
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    expect(Object.keys(b.get().sequences).sort()).toEqual(['X', 'Y', MAIN].sort());
    expect(b.looking()).toBe(MAIN);
    b.look('X');
    expect(b.get().seq).toBe('X');
    expect(clipsIn(b, 'X')).toEqual(['a1a', 'v1a']);
  });

  it('is the main timeline when the one who made it takes that back, and stays so when it is made again', () => {
    const { s: a } = scene(10);
    a.commit(compound(a.get(), ['v2a'], 'Y'));
    const b = fork(a, 20);
    a.commit(compound(a.get(), ['v1a', 'a1a'], 'X'));
    sync(a, b);
    b.look('X');
    let told = 0;
    b.subscribe(() => told++);
    expect(a.undo()).toEqual(TAKEN);
    sync(a, b);
    expect([b.looking(), b.get().seq, told]).toEqual([MAIN, MAIN, 1]);
    expect(a.redo()).toEqual(TAKEN);
    sync(a, b);
    expect([b.looking(), b.get().seq, told]).toEqual([MAIN, MAIN, 2]);
    expect(clipsIn(b, 'X')).toEqual(['a1a', 'v1a']);
    wellFormed(b);
  });

  it('stays the one looked at while only another goes, or only its tracks do', () => {
    const { s: a, v1, a1 } = scene(10);
    a.commit(compound(a.get(), ['v1a', 'a1a'], 'X'));
    a.commit(compound(a.get(), ['v2a'], 'Y'));
    const b = fork(a, 20);
    b.look('X');
    const looked = b.get();
    a.commit(deleting(a, 'Y'));
    sync(a, b);
    expect(b.looking()).toBe('X');
    expect(b.get().seq).toBe('X');
    expect(b.get().clips).toBe(looked.clips);
    expect(b.get().tracks).toBe(looked.tracks);
    expect(b.get().sequences.X).toBe(looked.sequences.X);
    // Its tracks go without its entry: it is still looked at, and has nothing in it.
    a.commit([
      { op: 'removeTrack', id: innerId('X', v1) },
      { op: 'removeTrack', id: innerId('X', a1) },
    ]);
    sync(a, b);
    expect(b.looking()).toBe('X');
    expect(Object.keys(b.get().tracks)).toEqual([]);
    expect(Object.keys(b.get().clips)).toEqual([]);
    expect(hidden(b)).toEqual(['a1a', 'v1a']);
    wellFormed(b);
    // Its entry turns into something that is none.
    a.doc.transact(() => (a.doc.getMap('sequences') as Y.Map<unknown>).set('X', 'gone'), 'peer');
    sync(a, b);
    expect(b.looking()).toBe(MAIN);
    expect(Object.keys(b.get().sequences)).toEqual([MAIN]);
    wellFormed(b);
  });
});

describe('two people at the same moment, inside a compound clip', () => {
  for (const [first, second] of [
    [10, 20],
    [20, 10],
  ]) {
    const who = `(client ids ${first} and ${second})`;

    it(`who put clips on the same frames have them moved apart inside it, by one of them ${who}`, () => {
      const { s: a, v1 } = scene(first);
      a.commit(compound(a.get(), ['v1a', 'a1a'], 'X'));
      const b = fork(a, second);
      const xv = innerId('X', v1);
      const mainTracks = Object.keys(a.root().tracks).sort();
      const all = race(
        a,
        b,
        (s) =>
          s.commit([{ op: 'addClip', clip: makeClip('video', xv, { id: 'ca', start: 100, duration: 30 }) }]),
        (s) =>
          s.commit([{ op: 'addClip', clip: makeClip('video', xv, { id: 'cb', start: 110, duration: 30 }) }]),
      );
      agree(...all);
      for (const s of all) {
        expect(overlappingClips(viewOf(s.root(), 'X'))).toEqual(new Set(['ca', 'cb']));
        expect(overlappingClips(s.root()).size).toBe(0);
      }
      // The clip with the greater id gives way, and the session that put it there moves it.
      const here = [first, second];
      expect(all.map((s) => s.resolveOverlaps(here))).toEqual([0, 1, 0, 0, 0]);
      sync(...all);
      agree(...all);
      for (const s of all) {
        const inside = s.root().sequences.X;
        expect(overlappingClips(viewOf(s.root(), 'X')).size).toBe(0);
        expect(inside.clips.ca).toMatchObject({ trackId: xv, start: 100 });
        const to = inside.clips.cb.trackId;
        expect(to).not.toBe(xv);
        expect(inside.clips.cb).toMatchObject({ start: 110, duration: 30 });
        // The track it went to was added inside the compound clip, and the main timeline has no more.
        expect(inside.tracks[to]).toMatchObject({ kind: 'video', seq: 'X' });
        expect(mapOf(s, 'seqTracks').get(to)!.get('seq')).toBe('X');
        expect(mapOf(s, 'tracks').has(to)).toBe(false);
        expect(Object.keys(s.root().tracks).sort()).toEqual(mainTracks);
        expect(s.resolveOverlaps(here)).toBe(0);
      }
    });

    it(`when the one it falls to has left, by the one who is there, wherever that one looks ${who}`, () => {
      const { s: a, v1 } = scene(first);
      a.commit(compound(a.get(), ['v1a', 'a1a'], 'X'));
      a.commit(compound(a.get(), ['v2a'], 'Y'));
      const xv = innerId('X', v1);
      a.commit([{ op: 'addClip', clip: makeClip('video', xv, { id: 'cz', start: 200, duration: 30 }) }]);
      const b = fork(a, second);
      const all = race(
        a,
        b,
        (s) =>
          s.commit([{ op: 'addClip', clip: makeClip('video', xv, { id: 'ca', start: 100, duration: 30 }) }]),
        (s) => s.commit([{ op: 'updateClip', id: 'cz', patch: { start: 110 } }]),
      );
      a.look('Y');
      // Both have placed the clip that gives way: one its track, the other where it starts. It
      // falls to the greater client id of the two, and to the one who is there when the other is not.
      if (first < second) expect(a.resolveOverlaps([first, second])).toBe(0);
      expect(a.resolveOverlaps([first])).toBe(1);
      sync(...all);
      agree(...all);
      for (const s of all) {
        expect(overlappingClips(viewOf(s.root(), 'X')).size).toBe(0);
        expect(s.root().sequences.X.clips.ca).toMatchObject({ trackId: xv, start: 100 });
        const to = s.root().sequences.X.clips.cz.trackId;
        expect(to).not.toBe(xv);
        expect(s.root().sequences.X.tracks[to]).toMatchObject({ kind: 'video', seq: 'X' });
        expect(s.resolveOverlaps([first, second])).toBe(0);
      }
      expect(a.looking()).toBe('Y');
    });

    it(`who each add a track of one id end with one track, in one sequence ${who}`, () => {
      const { s: a } = scene(first);
      a.commit([
        { op: 'addSequence', sequence: { id: 'X', name: 'X', createdAt: 0 } },
        { op: 'addSequence', sequence: { id: 'Y', name: 'Y', createdAt: 0 } },
      ]);
      const b = fork(a, second);
      const all = race(
        a,
        b,
        (s) =>
          s.commit([
            { op: 'addTrack', track: { ...makeTrack('video', 0, 'By a', 'X'), id: 'T' } },
            { op: 'addClip', clip: makeClip('video', 'T', { id: 'ca', start: 0, duration: 30 }) },
          ]),
        (s) =>
          s.commit([
            { op: 'addTrack', track: { ...makeTrack('video', 0, 'By b', 'Y'), id: 'T' } },
            { op: 'addClip', clip: makeClip('video', 'T', { id: 'cb', start: 50, duration: 30 }) },
          ]),
      );
      agree(...all);
      // The track is whole one of the two, the greater client id's, and both clips are on it.
      const [has, hasNot, name] = first > second ? ['X', 'Y', 'By a'] : ['Y', 'X', 'By b'];
      for (const s of all) {
        expect(tracksIn(s, has)).toEqual(['T']);
        expect(tracksIn(s, hasNot)).toEqual([]);
        expect(s.root().sequences[has].tracks.T).toMatchObject({ name, seq: has });
        expect(clipsIn(s, has)).toEqual(['ca', 'cb']);
        expect(clipsIn(s, hasNot)).toEqual([]);
        expect(hidden(s)).toEqual([]);
      }
    });

    it(`one of whom adds a track of the same id to the main timeline: that one is the track ${who}`, () => {
      const { s: a } = scene(first);
      a.commit([{ op: 'addSequence', sequence: { id: 'X', name: 'X', createdAt: 0 } }]);
      const b = fork(a, second);
      const all = race(
        a,
        b,
        (s) =>
          s.commit([
            { op: 'addTrack', track: { ...makeTrack('video', 7, 'Main'), id: 'T' } },
            { op: 'addClip', clip: makeClip('video', 'T', { id: 'ca', start: 0, duration: 30 }) },
          ]),
        (s) =>
          s.commit([
            { op: 'addTrack', track: { ...makeTrack('video', 0, 'Inside', 'X'), id: 'T' } },
            { op: 'addClip', clip: makeClip('video', 'T', { id: 'cb', start: 50, duration: 30 }) },
          ]),
      );
      agree(...all);
      for (const s of all) {
        expect(s.root().tracks.T).toMatchObject({ name: 'Main', seq: MAIN, order: 7 });
        expect(tracksIn(s, 'X')).toEqual([]);
        expect(clipsIn(s, 'X')).toEqual([]);
        expect(s.root().clips.ca.trackId).toBe('T');
        expect(s.root().clips.cb.trackId).toBe('T');
        expect(hidden(s)).toEqual([]);
        // Both are in the document, and nothing is written to tidy that up.
        expect(mapOf(s, 'tracks').has('T')).toBe(true);
        expect(mapOf(s, 'seqTracks').has('T')).toBe(true);
      }
      // When the main timeline's goes, the one inside is the track, with the clips that name it.
      a.doc.transact(() => mapOf(a, 'tracks').delete('T'), 'peer');
      sync(...all);
      agree(...all);
      for (const s of all) {
        expect(tracksIn(s, 'X')).toEqual(['T']);
        expect(clipsIn(s, 'X')).toEqual(['ca', 'cb']);
        expect(Object.hasOwn(s.root().tracks, 'T')).toBe(false);
      }
    });

    it(`who both rename it: one name stands, the same for everyone ${who}`, () => {
      const { s: a } = scene(first);
      a.commit(compound(a.get(), ['v1a', 'a1a'], 'X'));
      const b = fork(a, second);
      const all = race(
        a,
        b,
        (s) => s.commit([{ op: 'updateSequence', id: 'X', patch: { name: 'By a' } }]),
        (s) => s.commit([{ op: 'updateSequence', id: 'X', patch: { name: 'By b' } }]),
      );
      agree(...all);
      for (const s of all) {
        expect(s.root().sequences.X.name).toBe(first > second ? 'By a' : 'By b');
        expect(clipsIn(s, 'X')).toEqual(['a1a', 'v1a']);
      }
    });
  }
});

describe('a session that joins late', () => {
  it('reads what the others have, whatever they did to get there', () => {
    const { s: a, v1 } = scene(10);
    const b = fork(a, 20);
    a.commit(compound(a.get(), ['v1a', 'a1a'], 'X'));
    sync(a, b);
    b.look('X');
    b.commit([
      { op: 'addClip', clip: makeClip('video', innerId('X', v1), { id: 'cb', start: 60, duration: 30 }) },
    ]);
    b.commit(compound(b.get(), ['cb'], 'Z'));
    sync(a, b);
    a.commit([{ op: 'updateSequence', id: 'Z', patch: { name: 'Inner' } }]);
    a.undo();
    a.redo();
    sync(a, b);
    const late = fork(b, 30);
    agree(a, b, late);
    expect(late.looking()).toBe(MAIN);
    expect(late.root().sequences.Z.name).toBe('Inner');
    // A compound clip made inside another: its picture is a clip of that one, its tracks its own.
    expect(clipsIn(late, 'X')).toEqual(['a1a', pictureOf('Z'), 'v1a'].sort());
    expect(late.root().sequences.X.clips[pictureOf('Z')]).toMatchObject({
      seqId: 'Z',
      trackId: innerId('X', v1),
    });
    expect(clipsIn(late, 'Z')).toEqual(['cb']);
    expect(tracksIn(late, 'Z')).toEqual([`Z.${innerId('X', v1)}`]);
    expect(late.root().sequences.Z.tracks[`Z.${innerId('X', v1)}`].seq).toBe('Z');
    expect(sceneOf(late).v1.id).toBe(v1.id);
    // And one that was there all along and looked inside still does.
    expect(b.looking()).toBe('X');
    expect(b.get().clips).toBe(b.get().sequences.X.clips);
  });
});
