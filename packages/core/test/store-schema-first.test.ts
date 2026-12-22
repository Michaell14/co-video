/**
 * The document says which layout it is written in, and a server keeps code that does not know
 * compound clips away from one that says 2. A receiver that has not heard of everything yet places
 * what it can of what it is sent: whatever it has of a compound clip, it has to know that it does.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  MAIN,
  ProjectStore,
  addCompoundToTimeline,
  duplicateSequence,
  makeClip,
  makeCompound,
  makeIndependent,
  makeTrack,
  parseProjectFile,
  pasteClips,
  placeClips,
  renameSequence,
  serializeProject,
  takeApart,
  tracksOf,
  viewOf,
} from '../src';
import type { ID, Project } from '../src';
import { type Rnd, int, pick, randomProject, resetIds, seeded } from './compound-random';
import { ACTS, NOW, act, done, sameIds } from './compound-store-helpers';
import { agree, fork, open, scene, sync, written } from './store-sequences-helpers';

const SEEDS = Number(process.env.FUZZ_SEEDS ?? 0);

let restore = (): void => {};
beforeEach(() => (restore = sameIds(7)));
afterEach(() => restore());

const schemaOf = (doc: Y.Doc): unknown => doc.getMap('meta').get('schema');

/**
 * What a document holds of compound clips: their entries, the tracks inside them, the clips that
 * show one, and the clips on a track of `inside`, the ids of every track that was ever inside one.
 */
function ofCompound(doc: Y.Doc, inside: ReadonlySet<ID>): string[] {
  const out: string[] = [];
  doc.getMap('sequences').forEach((_, id) => out.push(`the entry ${id}`));
  doc.getMap('seqTracks').forEach((_, id) => out.push(`the track ${id}`));
  doc.getMap('clips').forEach((clip, id) => {
    if (!(clip instanceof Y.Map)) return;
    if (clip.get('seqId') != null) out.push(`the clip ${id}, which shows ${clip.get('seqId')}`);
    if (inside.has(clip.get('trackId') as ID)) out.push(`the clip ${id} on ${clip.get('trackId')}`);
  });
  return out;
}

/** The changes made to a project, in the order they were made, and by whom. */
interface History {
  changes: Uint8Array[];
  inside: Set<ID>;
}

/**
 * Has `history` take down every change made to `s` from here on. A change is noted once, by the
 * store it is made in: what `s` is told of others is not taken down again.
 */
function record(s: ProjectStore, history: History): void {
  s.doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === 'remote') return;
    history.changes.push(update);
    s.doc.getMap('seqTracks').forEach((_, id) => history.inside.add(id));
  });
}

/**
 * Hands the changes of `history` to receivers that never hear of one of them, or of two, and holds
 * each to it after every change it is told of: while it has nothing of a compound clip it may say
 * what it likes, and from the first thing it has of one it says 2. Returns how many receivers came
 * to have something of a compound clip while a change was missing.
 */
function holdReceivers({ changes, inside }: History): number {
  let withSome = 0;
  for (let i = 0; i < changes.length; i++) {
    for (let j = i; j < changes.length; j++) {
      const doc = new Y.Doc();
      let some = false;
      changes.forEach((change, at) => {
        if (at === i || at === j) return;
        Y.applyUpdate(doc, change);
        const has = ofCompound(doc, inside);
        some ||= has.length > 0;
        if (has.length && schemaOf(doc) !== 2) {
          const missing = i === j ? `change ${i}` : `changes ${i} and ${j}`;
          expect.fail(
            `without ${missing}, after change ${at}: says ${schemaOf(doc)} and has ${has.join(', ')}`,
          );
        }
      });
      if (some) withSome++;
    }
  }
  return withSome;
}

/** The scene, laid out by one person, with every change to it taken down. */
function laidOut(): { author: ProjectStore; history: History } {
  const { s: laid } = scene(10);
  const history: History = { changes: [Y.encodeStateAsUpdate(laid.doc)], inside: new Set() };
  return { author: laid, history };
}

/** Another person, or the same one after a reload, who has the project as it is and goes on with it. */
function next(from: ProjectStore, client: number, history: History): ProjectStore {
  const s = fork(from, client);
  record(s, history);
  return s;
}

/** `s` makes a compound clip of the first two clips of the scene, and is told the id of its sequence. */
function group(s: ProjectStore, ids: ID[] = ['v1a', 'v1b']): ID {
  const made = done(makeCompound(s.get(), ids, { now: NOW }));
  s.commit(made.edits);
  return made.seq;
}

const instanceOf = (p: Project, seq: ID): ID =>
  Object.values(p.clips).find((c) => c.seqId === seq && c.type === 'video')!.id;

/**
 * Every way something of a compound clip comes to be written to the document. `s` has the scene and,
 * unless the way is one that starts without, a compound clip somebody else made (`seq`).
 */
const WAYS: Record<string, (s: ProjectStore, seq: ID) => void> = {
  'making one': (s) => void group(s, ['v2a']),
  'making one inside another': (s, seq) => {
    s.look(seq);
    group(s, ['v1a']);
  },
  'placing one from the library': (s, seq) =>
    s.commit(done(addCompoundToTimeline(s.get(), seq, { frame: 200 })).edits),
  'duplicating one in the library': (s, seq) => s.commit(done(duplicateSequence(s.get(), seq, NOW)).edits),
  'making one independent': (s, seq) =>
    s.commit(done(makeIndependent(s.get(), instanceOf(s.get(), seq), NOW)).edits),
  'pasting a clip that shows one': (s, seq) =>
    s.commit(pasteClips(s.get(), [s.get().clips[instanceOf(s.get(), seq)]], 300).edits),
  'pasting an ordinary clip inside one': (s, seq) => {
    s.look(seq);
    s.commit(pasteClips(s.get(), [viewOf(s.get(), MAIN).clips.v2a], 300).edits);
  },
  'moving an ordinary clip inside one by hand': (s, seq) =>
    s.commit([
      { op: 'updateClip', id: 'v2a', patch: { trackId: tracksOf(viewOf(s.get(), seq)).video[0].id } },
    ]),
  'adding a track inside one': (s, seq) =>
    s.commit([{ op: 'addTrack', track: { ...makeTrack('video', 9, undefined, seq), id: 'more' } }]),
  'changing a track inside one': (s, seq) =>
    s.commit([
      { op: 'updateTrack', id: tracksOf(viewOf(s.get(), seq)).video[0].id, patch: { name: 'Titles' } },
    ]),
  'renaming one': (s, seq) => s.commit(renameSequence(s.get(), seq, 'Opening')),
  'adding a clip that shows a sequence there is none of': (s) => {
    const track = tracksOf(s.get()).video[1].id;
    s.commit([
      {
        op: 'addClip',
        clip: makeClip('video', track, { id: 'shows', start: 200, duration: 9, seqId: 'gone' }),
      },
    ]);
  },
  'having a clip there is show a sequence': (s) =>
    s.commit([{ op: 'updateClip', id: 'v2a', patch: { seqId: 'gone' } }]),
  'taking one apart, taking that back and making it again': (s, seq) => {
    s.commit(done(takeApart(s.get(), instanceOf(s.get(), seq))).edits);
    s.undo();
    s.redo();
    s.undo();
  },
  'removing one with what is in it, and taking that back': (s, seq) => {
    s.commit([{ op: 'removeSequence', id: seq }]);
    s.undo();
  },
  'removing a clip inside one, and taking that back': (s, seq) => {
    // Of this clip nothing but its track says that it is inside a compound clip, and that is a value
    // the maker wrote into the entry of somebody else.
    s.look(seq);
    s.commit([{ op: 'removeClip', id: 'v1a' }]);
    s.undo();
  },
  'writing a project that has one over this one': (s, seq) => {
    s.replaceAll(parseProjectFile(serializeProject(viewOf(s.get(), seq)))!);
    s.undo();
    s.redo();
  },
};

describe('a receiver that has not heard of everything', () => {
  for (const [way, work] of Object.entries(WAYS)) {
    it(`has nothing of a compound clip before it knows that it does: ${way}`, () => {
      const { author, history } = laidOut();
      const maker = next(author, 30, history);
      const seq = group(maker);
      // Written under a client id below that of the maker and under one above it, as the first thing
      // that person does and after something else: whoever misses that has to set this aside, and
      // what it takes away goes all the same.
      for (const client of [20, 40]) {
        for (const before of [false, true]) {
          const own = { changes: history.changes.slice(), inside: new Set(history.inside) };
          const s = next(maker, client, own);
          if (before) s.commit([{ op: 'updateClip', id: 'v2a', patch: { opacity: 0.5 } }]);
          work(s, seq);
          expect(own.changes.length).toBeGreaterThan(before ? 3 : 2);
          expect(schemaOf(s.doc)).toBe(2);
          holdReceivers(own);
        }
      }
    });
  }

  it('knows it of a clip that comes back to a track inside one, also where that track is gone by then', () => {
    const { author, history } = laidOut();
    const maker = next(author, 30, history);
    const seq = group(maker);
    const s = next(maker, 20, history);
    s.commit([{ op: 'removeClip', id: 'v1a' }]);
    maker.commit([{ op: 'removeSequence', id: seq }]);
    sync(s, maker);
    expect(s.doc.getMap('seqTracks').size).toBe(0);
    s.undo();
    expect(s.hiddenClips().map((c) => c.id)).toEqual(['v1a']);
    expect(holdReceivers(history)).toBeGreaterThan(0);
  });

  it('knows it whatever is lost on the way, in sessions of three people made up at random', () => {
    const lookSomewhere = (s: ProjectStore, rnd: Rnd): void =>
      s.look(pick(rnd, Object.keys(s.root().sequences)));
    let withSome = 0;
    for (let seed = 1; seed <= (SEEDS || 40); seed++) {
      resetIds();
      restore();
      restore = sameIds(seed);
      const rnd = seeded(seed * 40503);
      const first = open(1 + int(rnd, 3) * 10);
      first.replaceAll(randomProject(rnd));
      first.undoManager.clear();
      const history: History = { changes: [Y.encodeStateAsUpdate(first.doc)], inside: new Set() };
      const people = [first, next(first, 12, history), next(first, 25, history)];
      record(first, history);
      for (let round = 0; round < 10; round++) {
        for (const [i, s] of people.entries()) {
          const kind = rnd();
          if (kind < 0.55) {
            if (rnd() < 0.5) lookSomewhere(s, rnd);
            s.commit(act(s, pick(rnd, ACTS), rnd) ?? []);
          } else if (kind < 0.62) {
            const [seq] = Object.keys(s.root().sequences).filter((id) => id !== MAIN);
            const [id] = Object.keys(s.root().sequences[seq]?.clips ?? {});
            if (id) s.commit([{ op: 'removeClip', id }]);
          } else if (kind < 0.85) s.undo();
          else if (kind < 0.95) s.redo();
          else people[i] = next(s, 40 + round * 3 + i, history);
        }
        if (rnd() < 0.8) sync(...people);
      }
      sync(...people);
      agree(...people);
      // Some of the changes never reach the receiver, and some reach it before others they build on.
      for (let n = 0; n < 12; n++) {
        const lost = pick(rnd, [0, 0.05, 0.2, 0.5]);
        const late = rnd() < 0.5 ? 6 : 1;
        const sent = history.changes
          .map((change, i) => ({ change, at: i + int(rnd, late) }))
          .filter(() => rnd() >= lost)
          .sort((a, b) => a.at - b.at);
        const receiver = open(900);
        for (const { change, at } of sent) {
          Y.applyUpdate(receiver.doc, change, 'remote');
          const has = ofCompound(receiver.doc, history.inside);
          if (!has.length) continue;
          withSome++;
          expect(schemaOf(receiver.doc), `session ${seed}, change ${at}: ${has.join(', ')}`).toBe(2);
        }
        // What was lost arrives after all, and the receiver has what everybody has.
        for (const change of history.changes) Y.applyUpdate(receiver.doc, change, 'remote');
        agree(people[0], receiver);
      }
    }
    expect(withSome).toBeGreaterThan(500);
  });

  it('has nothing of the first compound clip of a project while the start of the project is missing', () => {
    // Whoever makes it, the one who began the project or somebody else.
    for (const another of [false, true]) {
      const { author, history } = laidOut();
      const s = another ? next(author, 20, history) : author;
      if (!another) record(s, history);
      const seq = group(s);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, history.changes[1]);
      expect(ofCompound(doc, history.inside)).toEqual([]);
      expect(schemaOf(doc)).toBeUndefined();
      // The start arrives, and with it all that waited for it.
      Y.applyUpdate(doc, history.changes[0]);
      expect(schemaOf(doc)).toBe(2);
      expect(doc.getMap('sequences').has(seq)).toBe(true);
      expect(Y.encodeStateVector(doc)).toEqual(Y.encodeStateVector(s.doc));
    }
  });

  it('knows of a project written over this one before it has any of it, when all it holds is a clip whose compound clip is gone', () => {
    // The project that is written shows a sequence it does not have, and has a clip of the same id
    // as one somebody has added to this project.
    const other = scene(50).s;
    const track = tracksOf(other.get()).video[1].id;
    const late = makeClip('video', track, { id: 'late', start: 200, duration: 9 });
    other.commit([
      { op: 'settings', patch: { name: 'Theirs' } },
      { op: 'addClip', clip: late },
      {
        op: 'addClip',
        clip: makeClip('video', track, { id: 'shows', start: 300, duration: 9, seqId: 'gone' }),
      },
    ]);
    const { author, history } = laidOut();
    const s = next(author, 20, history);
    s.commit([{ op: 'addClip', clip: { ...late, trackId: tracksOf(s.get()).video[1].id } }]);
    const writer = next(s, 30, history);
    writer.replaceAll(other.get());
    expect(writer.get()).toEqual(other.get());
    expect(Object.keys(writer.get().sequences)).toEqual([MAIN]);
    expect(writer.get().clips.shows.seqId).toBe('gone');
    expect(schemaOf(writer.doc)).toBe(2);
    holdReceivers(history);
    // Without the start of the project there is nothing of it, and without the clip that was added
    // only the part of it that was written before its own clip of that id.
    const [start, , whole] = history.changes;
    const nothing = new Y.Doc();
    Y.applyUpdate(nothing, whole);
    for (const map of ['meta', 'settings', 'tracks', 'clips']) expect(nothing.getMap(map).size, map).toBe(0);
    const part = new Y.Doc();
    Y.applyUpdate(part, start);
    Y.applyUpdate(part, whole);
    expect(part.getMap('settings').get('name')).toBe('Theirs');
    expect(part.getMap('clips').has('shows')).toBe(false);
    expect(schemaOf(part)).toBe(2);
  });

  it('has nothing of the second compound clip while it has not heard of the first', () => {
    // Made offline before and after a reload: two changes under two client ids, and the later one is
    // sent first. It stands on nothing of the first, and has to say itself what it is.
    const { author, history } = laidOut();
    const s = next(author, 20, history);
    group(s, ['v1a']);
    const again = next(s, 30, history);
    const seq = group(again, ['v1b']);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, history.changes[0]);
    Y.applyUpdate(doc, history.changes[2]);
    expect(ofCompound(doc, history.inside)).toEqual([]);
    expect(schemaOf(doc)).toBe(1);
    Y.applyUpdate(doc, history.changes[1]);
    expect(schemaOf(doc)).toBe(2);
    expect(doc.getMap('sequences').has(seq)).toBe(true);
  });

  it('knows it of what somebody writes whose client id is not the one they said it under', () => {
    // Yjs gives a document another client id when someone else turns out to be writing under its own.
    // What is written under the new one is placed whatever is missing of the old.
    const { author, history } = laidOut();
    const s = next(author, 20, history);
    const seq = group(s);
    s.doc.clientID = 21;
    s.commit(done(addCompoundToTimeline(s.get(), seq, { frame: 200 })).edits);
    expect(history.changes).toHaveLength(3);
    expect(holdReceivers(history)).toBeGreaterThan(0);
  });
});

describe('the number of the layout', () => {
  /** How often `work` writes to `meta`. */
  function saying(s: ProjectStore, work: () => void): number {
    let times = 0;
    const count = (): void => void times++;
    s.doc.getMap('meta').observe(count);
    work();
    s.doc.getMap('meta').unobserve(count);
    return times;
  }

  it('is written once by each session that writes something of a compound clip, and by no other', () => {
    const { author, history } = laidOut();
    const s = next(author, 20, history);
    let seq = '';
    expect(saying(s, () => (seq = group(s)))).toBe(1);
    const more = (): void => {
      s.commit(renameSequence(s.get(), seq, 'Opening'));
      s.commit(done(addCompoundToTimeline(s.get(), seq, { frame: 200 })).edits);
      s.undo();
      s.redo();
    };
    expect(saying(s, more)).toBe(0);
    // Somebody who only edits the clips that are there says nothing of it, not inside one either.
    const other = next(s, 30, history);
    const plain = (): void => {
      other.commit(
        placeClips(other.get(), [{ id: 'v2a', start: 150, trackId: other.get().clips.v2a.trackId }]),
      );
      other.look(seq);
      other.commit([{ op: 'updateClip', id: 'v1a', patch: { opacity: 0.5 } }]);
    };
    expect(saying(other, plain)).toBe(0);
    expect(schemaOf(other.doc)).toBe(2);
  });

  it('is left standing by everyone who writes after it, and by a change that cannot be placed yet', () => {
    const { author, history } = laidOut();
    const s = next(author, 20, history);
    const seq = group(s);
    const number = (doc: Y.Doc): Y.Item => doc.getMap('meta')._map.get('schema') as Y.Item;
    const { client, clock } = number(s.doc).id;
    expect(client).toBe(20);
    // One of them after the other, under client ids on either side of that of the first.
    const others = [30, 5, 40].map((id) => fork(s, id));
    for (const other of others) {
      const server = fork(s, 99);
      const ordinary = written(other, () =>
        other.commit([{ op: 'updateClip', id: 'v2a', patch: { opacity: other.doc.clientID / 100 } }]),
      );
      const name = `Opening ${other.doc.clientID}`;
      const renamed = written(other, () => other.commit(renameSequence(other.get(), seq, name)));
      // It arrives without what they had done before: it waits, and the compound clip is here still.
      Y.applyUpdate(server.doc, renamed);
      expect(server.doc.store.pendingStructs).not.toBeNull();
      expect(server.doc.getMap('sequences').has(seq)).toBe(true);
      expect(schemaOf(server.doc)).toBe(2);
      Y.applyUpdate(server.doc, ordinary);
      expect(server.doc.store.pendingStructs).toBeNull();
      expect(server.root().sequences[seq].name).toBe(name);
      expect(schemaOf(server.doc)).toBe(2);
    }
    // And all at once: it is the value the first one wrote, in every document.
    sync(s, ...others);
    agree(s, ...others);
    for (const { doc } of [s, ...others]) {
      expect(number(doc).id).toMatchObject({ client, clock });
      expect(number(doc).deleted).toBe(false);
    }
  });

  it('is said by two people who make the first compound clip at the same moment, and stays through their undo and redo', () => {
    for (const [one, two] of [
      [10, 20],
      [20, 10],
    ]) {
      const { s: a } = scene(one);
      const b = fork(a, two);
      const listener = fork(a, 99);
      const said: unknown[] = [];
      listener.doc.getMap('meta').observe(() => said.push(schemaOf(listener.doc)));
      const from = [written(a, () => void group(a, ['v1a'])), written(b, () => void group(b, ['v1b']))];
      for (const change of from) Y.applyUpdate(listener.doc, change, 'remote');
      sync(a, b, listener);
      for (const step of [() => a.undo(), () => b.undo(), () => b.redo(), () => a.redo()]) {
        step();
        expect([schemaOf(a.doc), schemaOf(b.doc)]).toEqual([2, 2]);
        sync(a, b, listener);
        agree(a, b, listener);
      }
      expect(Object.keys(listener.root().sequences)).toHaveLength(3);
      expect(said.length).toBeGreaterThan(0);
      expect(said.every((schema) => schema === 2)).toBe(true);
    }
  });

  it('is not written by an edit that changes nothing', () => {
    const { author, history } = laidOut();
    const s = next(author, 20, history);
    const seq = group(s);
    const other = next(s, 30, history);
    const before = history.changes.length;
    const clip = other.get().clips[instanceOf(other.get(), seq)];
    const inner = Object.keys(other.get().sequences[seq].tracks)[0];
    other.commit([
      { op: 'updateSequence', id: seq, patch: { name: other.get().sequences[seq].name } },
      { op: 'addSequence', sequence: { id: seq, name: other.get().sequences[seq].name, createdAt: NOW } },
      { op: 'updateTrack', id: inner, patch: { name: other.get().sequences[seq].tracks[inner].name } },
      { op: 'updateClip', id: clip.id, patch: { seqId: clip.seqId, trackId: clip.trackId } },
      { op: 'updateSequence', id: 'nobody', patch: { name: 'x' } },
      { op: 'updateClip', id: 'nobody', patch: { seqId: seq } },
      { op: 'addTrack', track: { ...makeTrack('video', 9, undefined, 'nobody'), id: 'more' } },
    ]);
    expect(history.changes).toHaveLength(before);
  });

  it('is not lowered by laying out a project in a document that says 2 and holds nothing yet', () => {
    // The start of a project of the newer layout has arrived, and what it holds has not.
    const s = new ProjectStore();
    s.doc.getMap('meta').set('schema', 2);
    s.initIfEmpty();
    expect(schemaOf(s.doc)).toBe(2);
    expect(tracksOf(s.get()).video.length).toBeGreaterThan(0);
    // One that says nothing is given the oldest.
    const fresh = new ProjectStore();
    fresh.initIfEmpty();
    expect(schemaOf(fresh.doc)).toBe(1);
  });

  it('stays 1 through everything done to a project without a compound clip', () => {
    const { author, history } = laidOut();
    const s = next(author, 20, history);
    s.commit([{ op: 'updateClip', id: 'v1a', patch: { seqId: null, opacity: 0.5 } }]);
    s.commit(pasteClips(s.get(), [s.get().clips.v1a], 300).edits);
    s.commit([{ op: 'addTrack', track: makeTrack('video', 9) }]);
    s.replaceAll(parseProjectFile(serializeProject(s.get()))!);
    s.undo();
    s.redo();
    expect(schemaOf(s.doc)).toBe(1);
    expect(Array.from(s.doc.share.get('sequences')?._map ?? [])).toEqual([]);
  });
});
