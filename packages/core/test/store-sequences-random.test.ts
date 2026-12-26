/**
 * Sessions made up at random, each from a number: a failure names the session and the step, and
 * the same number plays the same session again. They go where no written-out case does: edits to
 * every sequence in any mix, heard by other people in any order, taken back and made again, with
 * clips left without a track and tracks left without a compound clip on the way.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  FILE_SCHEMA,
  MAIN,
  ProjectStore,
  SETTINGS_SCHEMA,
  applyEdits,
  changeFrameRate,
  clipAtRate,
  everyClip,
  everySequence,
  fpsOf,
  makeClip,
  makeTrack,
  overlappingPairs,
  parseProjectFile,
  roundedTogether,
  serializeProject,
  viewOf,
} from '../src';
import type { Clip, Edit, ID, Project, Track } from '../src';
import { hidden, open, wellFormed } from './store-sequences-helpers';

/** Numbers from 0 up to 1, the same ones every time for the same seed. */
function numbers(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Dice {
  chance: (p: number) => boolean;
  below: (n: number) => number;
  pick: <T>(list: readonly T[]) => T;
  /** An id nothing has had yet in this session. */
  id: (prefix: string) => ID;
}

function dice(seed: number): Dice {
  const next = numbers(seed);
  let made = 0;
  const below = (n: number): number => Math.floor(next() * n);
  return {
    chance: (p) => next() < p,
    below,
    pick: (list) => list[below(list.length)],
    id: (prefix) => `${prefix}${made++}`,
  };
}

/**
 * The ids of compound clips that a session names. The first two are there from the start; the
 * third is not there until someone makes it.
 */
const SEQUENCES = ['X', 'Y', 'Z'];

/**
 * A store with two tracks on its main timeline and two compound clips with tracks inside, under
 * ids that are the same in every run.
 */
function started(client: number): ProjectStore {
  const s = open(client);
  s.commit(
    [
      { op: 'settings', patch: { name: 'Random' } },
      { op: 'addTrack', track: { ...makeTrack('video', 0), id: 'V1' } },
      { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 'A1' } },
      { op: 'addSequence', sequence: { id: 'X', name: 'Compound', createdAt: 1 } },
      { op: 'addSequence', sequence: { id: 'Y', name: 'Another', createdAt: 2 } },
      { op: 'addTrack', track: { ...makeTrack('video', 0, '', 'X'), id: 'XV' } },
      { op: 'addTrack', track: { ...makeTrack('audio', 0, '', 'X'), id: 'XA' } },
      { op: 'addTrack', track: { ...makeTrack('video', 0, '', 'Y'), id: 'YV' } },
    ],
    { undoable: false },
  );
  return s;
}

/** A store on a copy of the document of `s`, opened only now. */
function openedLate(s: ProjectStore): ProjectStore {
  return open(999, Y.encodeStateAsUpdate(s.doc));
}

const tracksOfAll = (p: Project): Track[] =>
  Object.values(everySequence(p)).flatMap((s) => Object.values(s.tracks));

/**
 * A list of edits on the project `p`, each made knowing what the ones before it did. A `tidy` list
 * leaves no clip without a track and names no sequence the project does not have at that point;
 * any other also does what no operation would.
 *
 * `again` says whether a compound clip or a marker may be made under an id that one had before.
 * No operation does that, and where every undo has to give back exactly what there was it is left
 * out: once an entry was removed, another made under its id and that taken back, the undo history
 * has no way to bring the first one back. (So it is with a track of the main timeline, and always
 * was.)
 */
function someEdits(d: Dice, p: Project, tidy: boolean, again = true): Edit[] {
  const edits: Edit[] = [];
  let q = p;
  for (let n = 1 + d.below(4); n > 0; n--) {
    const tracks = tracksOfAll(q);
    const clips = everyClip(q);
    /** The sequences there are, the main timeline among them, and the ids of some that may not be there. */
    const sequences = Array.from(new Set([...Object.keys(everySequence(q)), ...SEQUENCES]));
    const compounds = sequences.filter((id) => id !== MAIN);
    const more: Edit[] = [];
    const kind = d.below(20);
    if (kind === 0) {
      more.push({
        op: 'addSequence',
        sequence: {
          id: again ? d.pick(SEQUENCES) : d.id('s'),
          name: `Compound ${d.below(5)}`,
          createdAt: d.below(9),
        },
      });
    } else if (kind === 1) {
      more.push({ op: 'updateSequence', id: d.pick(sequences), patch: { name: `Renamed ${d.below(5)}` } });
    } else if (kind === 2 && d.chance(0.3)) {
      more.push({ op: 'removeSequence', id: d.pick(sequences) });
    } else if (kind <= 4) {
      const seq = d.pick(tidy ? Object.keys(everySequence(q)) : sequences);
      // Now and then a track under an id that a track of some sequence has already.
      const id = !tidy && tracks.length && d.chance(0.15) ? d.pick(tracks).id : d.id('t');
      more.push({
        op: 'addTrack',
        track: { ...makeTrack(d.pick(['video', 'audio']), d.below(4), '', seq), id },
      });
    } else if (kind === 5 && tracks.length) {
      const patch = d.pick<Partial<Track>>([
        { name: `Track ${d.below(9)}` },
        { muted: true },
        { order: d.below(5) },
        { seq: d.pick(compounds) },
      ]);
      more.push({ op: 'updateTrack', id: d.pick(tracks).id, patch });
    } else if (kind === 6 && tracks.length && d.chance(0.5)) {
      const track = d.pick(tracks);
      if (tidy) for (const c of clips) if (c.trackId === track.id) more.push({ op: 'removeClip', id: c.id });
      more.push({ op: 'removeTrack', id: track.id });
    } else if (kind <= 11 && (tracks.length || !tidy)) {
      const track = tracks.length && (tidy || d.chance(0.9)) ? d.pick(tracks) : null;
      const shows = d.chance(0.25);
      more.push({
        op: 'addClip',
        clip: makeClip(
          d.pick(shows ? ['video', 'audio'] : ['video', 'audio', 'image', 'text']),
          track?.id ?? 'nowhere',
          {
            id: d.id('c'),
            start: d.below(120),
            duration: 1 + d.below(50),
            seqId: shows ? d.pick(compounds) : null,
            linkId: d.chance(0.2) ? `L${d.below(3)}` : null,
            fadeIn: d.below(4),
          },
        ),
      });
    } else if (kind <= 15 && clips.length) {
      const c = d.pick(clips);
      const anywhere = tracks.length ? d.pick(tracks).id : c.trackId;
      const patches: Partial<Clip>[] = [
        { start: d.below(120) },
        { duration: 1 + d.below(50) },
        { trackId: anywhere },
        { trackId: anywhere, start: d.below(120) },
        { name: `Clip ${d.below(9)}` },
      ];
      if (c.type === 'video' || c.type === 'audio')
        patches.push({ seqId: d.chance(0.5) ? null : d.pick(compounds) });
      if (!tidy) patches.push({ trackId: 'nowhere' });
      more.push({ op: 'updateClip', id: c.id, patch: d.pick(patches) });
    } else if (kind === 16 && clips.length) {
      more.push({ op: 'removeClip', id: d.pick(clips).id });
    } else if (kind === 17) {
      // A marker that is there is moved; a new one has an id of the three, or one of its own.
      const there = Object.keys(everySequence(q)[MAIN].markers);
      const id = there.length && d.chance(0.5) ? d.pick(there) : again ? `m${d.below(3)}` : d.id('m');
      more.push({
        op: 'setMarker',
        marker: { id, frame: d.below(200), name: '', color: '#ef4444', note: '' },
      });
    } else if (kind === 18) {
      more.push({ op: 'removeMarker', id: d.pick([...Object.keys(everySequence(q)[MAIN].markers), 'm0']) });
    } else if (kind === 19) {
      more.push({ op: 'settings', patch: { name: `Project ${d.below(4)}` } });
    }
    edits.push(...more);
    q = applyEdits(q, more);
  }
  return edits;
}

/**
 * A project as its sequences have it: each with its tracks and the clips that are on them. A clip
 * whose track is in no sequence is left out, as a store leaves it out of its snapshot.
 */
function onTracks(p: Project): unknown {
  const sequences: Record<ID, unknown> = {};
  for (const [id, s] of Object.entries(everySequence(p))) {
    const clips = Object.fromEntries(
      Object.entries(s.clips).filter(([, c]) => Object.hasOwn(s.tracks, c.trackId)),
    );
    sequences[id] = {
      id: s.id,
      name: s.name,
      createdAt: s.createdAt,
      tracks: s.tracks,
      clips,
      markers: s.markers,
    };
  }
  return { settings: p.settings, assets: p.assets, folders: p.folders, sequences };
}

/** The sequence each shown clip is in, by the id of the clip. */
function sequenceOfEach(s: ProjectStore): Map<ID, ID> {
  const out = new Map<ID, ID>();
  for (const [seq, q] of Object.entries(s.root().sequences))
    for (const id of Object.keys(q.clips)) out.set(id, seq);
  return out;
}

/**
 * What holds of a store at any moment: its snapshot is well-formed and is what a store reads that
 * opens the document only now, and the project file made of it reads back as the same project,
 * from whichever sequence it is written.
 */
function sound(s: ProjectStore, when: string): void {
  wellFormed(s);
  const late = openedLate(s);
  expect(s.root(), when).toEqual(late.root());
  expect(hidden(s), when).toEqual(hidden(late));
  late.destroy();

  const text = serializeProject(s.get());
  expect(serializeProject(s.root()), when).toBe(text);
  const read = parseProjectFile(text)!;
  expect(onTracks(read), when).toEqual(onTracks(s.root()));
  expect(serializeProject(read), when).toBe(text);
  const file = JSON.parse(text);
  const compound = Object.keys(s.root().sequences).length > 1;
  const showsOne = Object.values(s.root().clips).some((c) => c.seqId !== null);
  expect(file.schema, when).toBe(compound || showsOne ? 2 : 1);
  expect(Object.hasOwn(file.project, 'sequences'), when).toBe(compound);
  // In the file no track says which sequence it is in: that is where it is written. And a clip
  // that shows no sequence does not say so.
  for (const q of [file.project, ...Object.values<typeof file.project>(file.project.sequences ?? {})]) {
    for (const t of Object.values<object>(q.tracks)) expect(Object.hasOwn(t, 'seq'), when).toBe(false);
    for (const c of Object.values<{ seqId?: unknown }>(q.clips)) expect(c.seqId, when).not.toBe(null);
  }

  // In the document the tracks of the main timeline are written as they always were, without
  // the sequence they are in; and a document that has a compound clip says so in its layout.
  s.doc.getMap('tracks').forEach((track) => expect((track as Y.Map<unknown>).has('seq'), when).toBe(false));
  if (compound) expect(s.doc.getMap('meta').get('schema'), when).toBe(SETTINGS_SCHEMA);
}

/** The tracks inside compound clips that the document has and no sequence shows. */
function waiting(s: ProjectStore): ID[] {
  const shown = new Set(tracksOfAll(s.root()).map((t) => t.id));
  return Array.from(s.doc.getMap('seqTracks').keys()).filter((id) => !shown.has(id));
}

/** Hand `to` everything `from` has that it has not heard of. */
function hear(to: ProjectStore, from: ProjectStore): void {
  Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc)), 'remote');
}

function everyoneHearsAll(people: ProjectStore[]): void {
  for (let round = 0; round < 2; round++)
    for (const a of people) for (const b of people) if (a !== b) hear(b, a);
}

describe('several people editing a project with compound clips, in sessions made up at random', () => {
  function session(seed: number, steps: number): void {
    const d = dice(seed);
    const first = started(1);
    const people = [
      first,
      open(2, Y.encodeStateAsUpdate(first.doc)),
      open(3, Y.encodeStateAsUpdate(first.doc)),
    ];
    const here = people.map((s) => s.doc.clientID);
    /** A project file that one of them wrote at some point, for any of them to open later. */
    let saved: string | null = null;

    for (let step = 0; step < steps; step++) {
      const s = d.pick(people);
      const kind = d.below(14);
      const when = `session ${seed}, step ${step}, kind ${kind}`;
      const root = s.root();
      const shown = s.get();
      let told = 0;
      const off = s.subscribe(() => told++);
      /** One change of the document, of which subscribers hear once at most. */
      let once = true;

      if (kind <= 5) {
        const tidy = d.chance(0.6);
        const edits = someEdits(d, s.get(), tidy);
        // What the list gives when it is applied to the snapshot: from each sequence in turn, and
        // from a copy of each with records changed by hand. A snapshot knows nothing of a track
        // that is in the document and waits for its compound clip, so there must be none of those.
        const noneWaited = waiting(s).length === 0;
        const unseen = hidden(s);
        const expected = Object.keys(root.sequences).flatMap((seq) => {
          const view = viewOf(root, seq);
          const byHand = { ...view, tracks: { ...view.tracks }, clips: { ...view.clips } };
          return [onTracks(applyEdits(view, edits)), onTracks(applyEdits(byHand, edits))];
        });
        s.commit(edits, { merge: d.chance(0.15), undoable: d.chance(0.9) });
        if (noneWaited) {
          for (const p of expected)
            expect(onTracks(s.root()), `${when}: ${JSON.stringify(edits)}`).toEqual(p);
          // No list leaves a track waiting for a compound clip, and one that is in order leaves
          // no clip without its track.
          expect(waiting(s), `${when}: ${JSON.stringify(edits)}`).toEqual([]);
          if (tidy) expect(hidden(s), `${when}: ${JSON.stringify(edits)}`).toEqual(unseen);
        }
      } else if (kind === 6 || kind === 7) {
        // An undo or a redo is several changes of the document, and tells of each.
        once = false;
        if (kind === 6) s.undo();
        else s.redo();
      } else if (kind === 8) {
        const seq = d.pick([...SEQUENCES, MAIN, 'none']);
        const was = s.looking();
        s.look(seq);
        expect(s.looking(), when).toBe(Object.hasOwn(root.sequences, seq) ? seq : MAIN);
        // Told when there is another sequence to show, and not when it is the same one still.
        expect(told, when).toBe(s.looking() === was ? 0 : 1);
      } else if (kind === 9) {
        const before = sequenceOfEach(s);
        s.resolveOverlaps(here);
        // No clip is in another sequence for having been moved off the frames of another.
        for (const [id, seq] of sequenceOfEach(s)) expect(before.get(id), when).toBe(seq);
      } else if (kind === 10 && d.chance(0.3)) {
        s.commit(changeFrameRate(d.chance(0.5) ? s.get() : s.root(), d.pick([24, 25, 30, 60]), 1));
      } else if (kind === 11 && (saved === null || d.chance(0.6))) {
        saved = serializeProject(s.get());
      } else if (kind === 11) {
        // The file is the whole project from then on, whatever there was before it.
        const read = parseProjectFile(saved!)!;
        s.replaceAll(read);
        expect(onTracks(s.root()), when).toEqual(onTracks(read));
        expect(hidden(s), when).toEqual([]);
        expect(waiting(s), when).toEqual([]);
      } else {
        const from = d.pick(people);
        if (from !== s) hear(s, from);
      }

      off();
      if (once) expect(told, when).toBeLessThanOrEqual(1);
      // Nothing changes under whoever reads the project without their being told.
      if (told === 0) expect(s.get(), when).toBe(shown);
      sound(s, when);
    }

    // When everyone has heard everything, everyone has the same project.
    const agreed = (when: string): void => {
      everyoneHearsAll(people);
      for (const s of people) {
        sound(s, when);
        expect(s.root(), when).toEqual(people[0].root());
        expect(hidden(s), when).toEqual(hidden(people[0]));
      }
    };
    agreed(`session ${seed}, at the end`);
    // Each of them moves apart the clips that fall to them, until nobody has one left to move:
    // the same project for everyone again, and every clip in the sequence it was in.
    const before = sequenceOfEach(people[0]);
    for (let round = 0, moved = 1; moved > 0; round++) {
      expect(round, `session ${seed}: clips are moved apart without end`).toBeLessThan(10);
      moved = 0;
      for (const s of people) moved += s.resolveOverlaps(here);
      agreed(`session ${seed}, after moving clips apart`);
    }
    for (const [id, seq] of sequenceOfEach(people[0])) expect(before.get(id), `session ${seed}`).toBe(seq);
    // No two clips share frames then, on any track of any sequence, but such two as a change of
    // frame rate rounds onto one frame, which are left as they are found.
    const root = people[0].root();
    for (const seq of Object.keys(root.sequences)) {
      const left = overlappingPairs(viewOf(root, seq)).filter(([a, b]) => !roundedTogether(a, b));
      expect(left, `session ${seed}, in ${seq}`).toEqual([]);
    }
    for (const s of people) s.destroy();
  }

  it('always leaves each of them a well-formed project, and all of them the same one', () => {
    for (let seed = 1; seed <= 30; seed++) session(seed, 50);
  });
});

describe('one person editing a project with compound clips, in sessions made up at random', () => {
  function session(seed: number, steps: number): void {
    const d = dice(seed);
    const s = started(1);
    const all = (): unknown => ({ project: onTracks(s.root()), hidden: s.hiddenClips() });
    /** The project as it was before each step that can be taken back, and after each that was. */
    const past: unknown[] = [];
    const future: unknown[] = [];
    let now = all();

    for (let step = 0; step < steps; step++) {
      const kind = d.below(12);
      const when = `session ${seed}, step ${step}, kind ${kind}`;
      if (kind <= 5 || (kind === 6 && d.chance(0.4))) {
        const rate = kind === 6;
        const edits = rate
          ? changeFrameRate(d.chance(0.5) ? s.get() : s.root(), d.pick([24, 25, 30, 60]), 1)
          : someEdits(d, s.get(), d.chance(0.5), false);
        const clips = [...everyClip(s.root()), ...s.hiddenClips()];
        const markers = Object.values(s.root().markers);
        const fps = fpsOf(s.get().settings);
        const recorded = s.undoManager.undoStack.length;
        s.commit(edits);
        if (rate) {
          // Whichever sequence the edits were made from and whichever is looked at, every clip
          // of every sequence is where it was in real time, and so is every marker.
          const k = fpsOf(s.get().settings) / fps;
          const after = new Map([...everyClip(s.root()), ...s.hiddenClips()].map((c) => [c.id, c]));
          for (const c of clips) {
            const { start, duration } = clipAtRate(c, k);
            expect(after.get(c.id), `${when}: ${c.id}, looking at ${s.looking()}`).toMatchObject({
              start,
              duration,
            });
          }
          for (const m of markers) expect(s.root().markers[m.id].frame, when).toBe(Math.round(m.frame * k));
        }
        // A commit that wrote nothing is no step.
        if (s.undoManager.undoStack.length > recorded) {
          past.push(now);
          future.length = 0;
          now = all();
        }
      } else if (kind === 7 || kind === 8) {
        const { changed, dropped } = s.undo();
        // A step that wrote something and took it away again comes to nothing, and is passed over.
        for (let i = 0; i < dropped; i++) expect(past.pop(), when).toEqual(now);
        expect(changed, when).toBe(past.length > 0);
        if (changed) {
          future.push(now);
          now = past.pop();
        }
        // Exactly what there was, in every sequence, and the clips without a track as well.
        expect(all(), when).toEqual(now);
      } else if (kind === 9) {
        const { changed, dropped } = s.redo();
        for (let i = 0; i < dropped; i++) expect(future.pop(), when).toEqual(now);
        expect(changed, when).toBe(future.length > 0);
        if (changed) {
          past.push(now);
          now = future.pop();
        }
        expect(all(), when).toEqual(now);
      } else {
        s.look(d.pick([...Object.keys(s.root().sequences), 'Z']));
      }
      wellFormed(s);
    }
    s.destroy();
  }

  it('gives back with every undo exactly what there was, and re-times every sequence with the frame rate', () => {
    for (let seed = 1; seed <= 80; seed++) session(seed, 60);
  });
});

/** What a document or a file can hold where something else is meant to be. */
const ODD: unknown[] = [
  null,
  0,
  -1,
  3.5,
  Infinity,
  true,
  '',
  '   ',
  '  padded  ',
  'main',
  'X',
  'constructor',
  '__proto__',
  'x'.repeat(300),
  [],
  ['X'],
  {},
  { seq: 'X' },
  { name: 'n' },
];
/** Ids that are words of the language, too long, empty, or taken. */
const IDS = [
  'main',
  'X',
  'Y',
  '__proto__',
  'constructor',
  'toString',
  '',
  'a'.repeat(64),
  'a'.repeat(65),
  't1',
  't2',
  'c1',
  'c2',
];

/** Every rule of reading holds of the project, whatever it was read from. */
function conforming(p: Project, when: string): void {
  const all = everySequence(p);
  expect(Object.hasOwn(all, MAIN), when).toBe(true);
  const tracks = new Set<ID>();
  const clips = new Set<ID>();
  for (const [id, s] of Object.entries(all)) {
    expect(id, when).not.toBe('__proto__');
    expect(s.id, when).toBe(id);
    expect(Number.isFinite(s.createdAt), when).toBe(true);
    if (id !== MAIN) {
      expect(s.name.length, when).toBeGreaterThan(0);
      expect(s.name.length, when).toBeLessThanOrEqual(200);
      expect(s.name, when).toBe(s.name.trim());
      expect(s.markers, when).toEqual({});
    }
    for (const [key, t] of Object.entries(s.tracks)) {
      expect(t, when).toMatchObject({ id: key, seq: id });
      expect(['video', 'audio'], when).toContain(t.kind);
      // An id is one track and one clip, in one sequence.
      expect(tracks.has(key), when).toBe(false);
      tracks.add(key);
    }
    for (const [key, c] of Object.entries(s.clips)) {
      expect(c.id, when).toBe(key);
      expect(Object.hasOwn(s.tracks, c.trackId), when).toBe(true);
      expect(clips.has(key), when).toBe(false);
      clips.add(key);
      if (c.seqId === null) continue;
      expect(c.seqId.length, when).toBeGreaterThanOrEqual(1);
      expect(c.seqId.length, when).toBeLessThanOrEqual(64);
      expect(c.seqId, when).not.toBe(MAIN);
      expect(['video', 'audio'], when).toContain(c.type);
      expect(c.assetId, when).toBe(null);
      if (c.type === 'audio') expect(c.freeze, when).toBe(false);
    }
  }
}

describe('a document that someone wrote to by hand, at random', () => {
  /** Values that are right for a field about as often as not. */
  const FIELDS: Record<string, unknown[]> = {
    name: ['Name'],
    createdAt: [5],
    kind: ['video', 'audio', 'neither'],
    type: ['video', 'audio', 'image', 'text', 'neither'],
    trackId: ['V1', 'A1', 't1', 't2', 'main', 'X', 'nowhere'],
    seq: ['X', 'Y', 'main', 'Z', '__proto__', 'constructor'],
    seqId: ['X', 'Y', 'main', '', 'a'.repeat(64), 'a'.repeat(65), null, 'constructor'],
    assetId: ['asset', null],
    freeze: [true, false],
    start: [3],
    duration: [9],
  };

  /** The maps that are written to, each with the ids and the fields that mean most in it. */
  const MAPS: [name: string, ids: string[], fields: string[]][] = [
    ['sequences', IDS, ['name', 'createdAt']],
    ['seqTracks', ['t1', 't2', 'V1', 'XV', ...IDS], ['kind', 'seq', 'name']],
    ['tracks', ['t1', 't2', 'V1', 'XV', ...IDS], ['kind', 'seq', 'name']],
    ['clips', ['c1', 'c2', 'c1', 'c2', ...IDS], ['type', 'trackId', 'seqId', 'assetId', 'freeze', 'start']],
  ];

  function session(seed: number, steps: number): void {
    const d = dice(seed);
    const s = started(1);
    // Something of every kind that is as it should be, under the ids that are written to.
    s.commit([
      { op: 'addSequence', sequence: { id: 'X', name: 'Compound', createdAt: 1 } },
      { op: 'addTrack', track: { ...makeTrack('video', 0, '', 'X'), id: 't1' } },
      { op: 'addTrack', track: { ...makeTrack('audio', 0), id: 't2' } },
      { op: 'addClip', clip: makeClip('video', 't1', { id: 'c1', assetId: 'asset' }) },
      { op: 'addClip', clip: makeClip('audio', 'A1', { id: 'c2', seqId: 'X', freeze: true }) },
    ]);
    const main = s.doc.getMap('tracks');
    const inner = s.doc.getMap('seqTracks');
    for (let step = 0; step < steps; step++) {
      const when = `session ${seed}, step ${step}`;
      const [name, ids, fields] = d.pick(MAPS);
      const map = s.doc.getMap(name);
      const id = d.pick(ids);
      const kind = d.below(8);
      s.doc.transact(() => {
        if (kind === 0) map.delete(id);
        else if (kind === 1) map.set(id, d.pick(ODD));
        else {
          let entry = map.get(id);
          if (!(entry instanceof Y.Map) || kind === 2) map.set(id, (entry = new Y.Map()));
          for (let n = 1 + d.below(3); n > 0; n--) {
            const key = d.chance(0.8) ? d.pick(fields) : d.pick(Object.keys(FIELDS));
            (entry as Y.Map<unknown>).set(key, d.chance(0.7) ? d.pick(FIELDS[key]) : d.pick(ODD));
          }
        }
      }, 'someone');
      if (d.chance(0.2)) s.look(d.pick(IDS));
      const written = Y.encodeStateVector(s.doc);

      // What is shown follows every rule of reading, is what a store shows that opens the
      // document only now, and makes a file that reads back as it is.
      wellFormed(s);
      conforming(s.root(), when);
      const late = openedLate(s);
      expect(s.root(), when).toEqual(late.root());
      expect(hidden(s), when).toEqual(hidden(late));
      late.destroy();
      // Every track that is shown is in the map of its kind, and one inside a compound clip
      // says there which. What the main timeline has for a track is one of its tracks, whatever
      // else is written under that id.
      for (const [seq, q] of Object.entries(s.root().sequences)) {
        for (const id of Object.keys(q.tracks)) {
          const entry = (seq === MAIN ? main : inner).get(id);
          expect(entry instanceof Y.Map, when).toBe(true);
          if (seq !== MAIN) expect((entry as Y.Map<unknown>).get('seq'), when).toBe(seq);
        }
      }
      main.forEach((entry, id) => {
        const kind = entry instanceof Y.Map ? entry.get('kind') : undefined;
        const track = (kind === 'video' || kind === 'audio') && id !== '__proto__';
        expect(Object.hasOwn(s.root().tracks, id), `${when}: ${id}`).toBe(track);
      });
      const text = serializeProject(s.get());
      const read = parseProjectFile(text)!;
      conforming(read, when);
      expect(onTracks(read), when).toEqual(onTracks(s.root()));
      expect(serializeProject(read), when).toBe(text);
      // And none of that wrote anything.
      expect(Array.from(Y.encodeStateVector(s.doc)), when).toEqual(Array.from(written));
    }
    // Edits that name what is there, whatever it is, do not fail, nor do undo and redo.
    s.commit([
      { op: 'updateSequence', id: d.pick(IDS), patch: { name: 'Renamed' } },
      { op: 'addSequence', sequence: { id: d.pick(IDS), name: 'Again', createdAt: 1 } },
      { op: 'addTrack', track: { ...makeTrack('video', 0, '', d.pick(IDS)), id: d.pick(IDS) } },
      { op: 'updateTrack', id: d.pick(IDS), patch: { name: 'Renamed' } },
      { op: 'updateClip', id: d.pick(IDS), patch: { start: 1 } },
      { op: 'removeTrack', id: d.pick(IDS) },
      { op: 'removeSequence', id: d.pick(IDS) },
    ]);
    s.undo();
    s.redo();
    s.resolveOverlaps();
    wellFormed(s);
    conforming(s.root(), `session ${seed}, at the end`);
    s.destroy();
  }

  it('is read by the rules whatever it holds, the same by a store that follows it and one that opens it', () => {
    for (let seed = 1; seed <= 40; seed++) session(seed, 30);
  });
});

describe('a project file that someone wrote by hand, at random', () => {
  function file(d: Dice): string {
    const or = (value: unknown): unknown => (d.chance(0.15) ? d.pick(ODD) : value);
    const track = (): unknown =>
      or({
        kind: d.pick(['video', 'audio', 'neither']),
        name: or('t'),
        order: or(0),
        seq: or(d.pick(['X', 'Y', 'main'])),
      });
    const clip = (): unknown =>
      or({
        type: d.pick(['video', 'audio', 'image', 'neither']),
        trackId: d.pick(['t1', 't2', 't3', 'main', 'X']),
        start: or(3),
        duration: or(5),
        seqId: or(d.pick(['X', 'Y', 'main', null])),
        assetId: or('asset'),
        freeze: or(true),
      });
    /** A few entries under ids of `ids`, as text: `__proto__` is then a key like any other. */
    const record = (make: () => unknown, ids: readonly ID[]): string => {
      if (d.chance(0.1)) return JSON.stringify(d.pick(ODD)) ?? 'null';
      const entries: string[] = [];
      for (let n = d.below(4); n > 0; n--) entries.push(`${JSON.stringify(d.pick(ids))}:${text(make())}`);
      return `{${entries.join(',')}}`;
    };
    /** JSON of a value in which a string that begins with `raw:` is text to put in as it is. */
    const text = (value: unknown): string =>
      (JSON.stringify(value) ?? 'null').replace(/"raw:((?:[^"\\]|\\.)*)"/g, (_, raw: string) =>
        JSON.parse(`"${raw}"`),
      );
    const raw = (json: string): string => `raw:${json}`;
    const tracks = ['t1', 't2', 't3', '__proto__', 'constructor', 'main'];
    const clips = ['c1', 'c2', 'c3', '__proto__', 'constructor'];
    const sequence = (): unknown =>
      or({
        name: or('Compound'),
        createdAt: or(5),
        tracks: raw(record(track, tracks)),
        clips: raw(record(clip, clips)),
        markers: or({ m: { frame: 3 } }),
      });
    return text({
      format: 'tandem-project',
      schema: d.pick([1, 2, 2, 2, '2', null, 0, -1]),
      project: {
        settings: or({}),
        assets: or({}),
        tracks: raw(record(track, tracks)),
        clips: raw(record(clip, clips)),
        folders: or({}),
        markers: or({}),
        sequences: raw(record(sequence, IDS)),
      },
    });
  }

  it('is read as a well-formed project whatever it holds, or not at all when it says it is of a newer layout', () => {
    for (let seed = 1; seed <= 600; seed++) {
      const text = file(dice(seed));
      const when = `file ${seed}: ${text}`;
      const read = parseProjectFile(text);
      expect(read, when).not.toBe(null);
      conforming(read!, when);
      expect(read!.seq, when).toBe(MAIN);
      expect(read!.tracks, when).toBe(read!.sequences[MAIN].tracks);
      expect(read!.clips, when).toBe(read!.sequences[MAIN].clips);
      // Written and read once more it is the same project, and a store that is given it shows it.
      expect(parseProjectFile(serializeProject(read!)), when).toEqual(read);
      const s = new ProjectStore();
      s.replaceAll(read!);
      wellFormed(s);
      expect(s.root().sequences, when).toEqual(read!.sequences);
      expect(s.hiddenClips(), when).toEqual([]);
      s.destroy();
      for (const newer of [`${FILE_SCHEMA + 1}`, `${FILE_SCHEMA}.5`, '99', '1e999'])
        expect(parseProjectFile(text.replace(/"schema":[^,]*,/, `"schema":${newer},`)), when).toBe(null);
    }
  });
});
