/**
 * The document says which layout it is written in, and a server keeps code that does not know it
 * away from the document. A receiver that has not heard of everything yet places what it can of what
 * it is sent: whatever it has of a compound clip, or of a setting under a key of its own, it has to
 * know that it does.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  DEFAULT_DUCK,
  DEFAULT_EQ,
  DEFAULT_GRADE,
  DEFAULT_MASK,
  DEFAULT_TEXT,
  MAIN,
  ProjectStore,
  SCHEMA_VERSION,
  SETTINGS_SCHEMA,
  addCompoundToTimeline,
  changeFrameRate,
  duplicateSequence,
  hideArea,
  makeClip,
  makeCompound,
  makeEffect,
  makeIndependent,
  makeTrack,
  makeTransition,
  parseProjectFile,
  pasteClips,
  placeClips,
  renameSequence,
  serializeProject,
  splitClips,
  takeApart,
  tracksOf,
  viewOf,
  withLook,
  withoutMask,
} from '../src';
import type { Edit, Grade, ID, Keyframe, Project, TextProps, Track, TrackDuck } from '../src';
import { type Rnd, int, pick, randomProject, resetIds, seeded } from './compound-random';
import { ACTS, NOW, act, done, sameIds } from './compound-store-helpers';
import { agree, fork, open, scene, sync, written } from './store-sequences-helpers';

const SEEDS = Number(process.env.FUZZ_SEEDS ?? 0);

let restore = (): void => {};
beforeEach(() => (restore = sameIds(7)));
afterEach(() => restore());

const schemaOf = (doc: Y.Doc): unknown => doc.getMap('meta').get('schema');

/**
 * What a document holds that takes layout 3 to read. Of compound clips: their entries, the
 * tracks inside them, the clips that show one, and the clips on a track of `inside`, the ids of every
 * track that was ever inside one. And the settings that have keys of their own.
 */
function ofLayout(doc: Y.Doc, inside: ReadonlySet<ID>): string[] {
  const out: string[] = [];
  doc.getMap('sequences').forEach((_, id) => out.push(`the entry ${id}`));
  doc.getMap('seqTracks').forEach((_, id) => out.push(`the track ${id}`));
  doc.getMap('clips').forEach((clip, id) => {
    if (!(clip instanceof Y.Map)) return;
    if (clip.get('seqId') != null) out.push(`the clip ${id}, which shows ${clip.get('seqId')}`);
    if (inside.has(clip.get('trackId') as ID)) out.push(`the clip ${id} on ${clip.get('trackId')}`);
  });
  for (const name of ['clips', 'tracks', 'seqTracks']) {
    doc.getMap(name).forEach((entry, id) => {
      for (const key of entry instanceof Y.Map ? entry.keys() : [])
        if (key.includes('.')) out.push(`${key} of ${id}`);
    });
  }
  return out;
}

/** What a document holds that code from before layout 4 shows or plays as something else. */
function ofLooks(doc: Y.Doc): string[] {
  const out: string[] = [];
  const isLook = (e: unknown): boolean => (e as { type?: unknown } | null)?.type === 'look';
  doc.getMap('clips').forEach((clip, id) => {
    if (!(clip instanceof Y.Map)) return;
    const { effects, text } = clip.toJSON();
    if (clip.get('fit') === 'blur') out.push(`the clip ${id} on a blurred copy`);
    if (isLook(clip.get('fx.look')) || (Array.isArray(effects) && effects.some(isLook)))
      out.push(`the look of ${id}`);
    if (clip.get('text.grow') === 'up' || text?.grow === 'up') out.push(`the title ${id}, growing upwards`);
    if (clip.get('text.fitted') || text?.fitted) out.push(`what the title ${id} was in another frame`);
    if (clip.get('type') === 'audio' && clip.get('transIn')) out.push(`the crossfade of ${id}`);
  });
  for (const name of ['tracks', 'seqTracks']) {
    doc.getMap(name).forEach((track, id) => {
      if (!(track instanceof Y.Map)) return;
      if (track.get('duck.enabled') || (track.get('duck') as TrackDuck | null | undefined)?.enabled)
        out.push(`the ducking of ${id}`);
      if (track.get('volumeKeys')) out.push(`the points of ${id}`);
    });
  }
  const settings = doc.getMap('settings');
  if (settings.get('masterVolume')) out.push('the fader of the project');
  if (settings.get('limiter') === false) out.push('the limiter of the project');
  return out;
}

/** What a document holds that code from before layout 5 shows without covering what it covers. */
function ofMoving(doc: Y.Doc): string[] {
  const out: string[] = [];
  const isHidden = (e: unknown): boolean => (e as { type?: unknown } | null)?.type === 'hideArea';
  doc.getMap('clips').forEach((clip, id) => {
    if (!(clip instanceof Y.Map)) return;
    const { effects, keyframes, text } = clip.toJSON();
    if (text?.words || (text?.spoken?.style ?? 'together') !== 'together') out.push(`the words of ${id}`);
    if (clip.get('text.words') || (clip.get('text.spoken.style') ?? 'together') !== 'together')
      out.push(`what is set of the words of ${id}`);
    if (Object.keys(keyframes ?? {}).some((path) => path.startsWith('mask:'))) out.push(`the mask of ${id}`);
    if (Array.isArray(effects) && effects.some(isHidden)) out.push(`what is hidden in ${id}`);
    for (const [key, value] of clip.entries())
      if (value && (key.startsWith('kf.mask:') || (key.startsWith('fx.') && isHidden(value))))
        out.push(`${key} of ${id}`);
  });
  return out;
}

/** What `doc` holds that takes a higher layout to read than `says`, the one it says it is of. */
function unsaid(doc: Y.Doc, inside: ReadonlySet<ID>, says: unknown): string[] {
  const reads = (layout: number): boolean => typeof says === 'number' && says >= layout;
  return [
    ...(reads(SETTINGS_SCHEMA) ? [] : ofLayout(doc, inside)),
    ...(reads(4) ? [] : ofLooks(doc)),
    ...(reads(5) ? [] : ofMoving(doc)),
  ];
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
 * each to it after every change it is told of: while it has nothing that takes more than the first
 * layout it may say what it likes, and from the first thing it has that does, it says so. A number that
 * a change takes away before it can put the next one there counts on, as it does at the server
 * (`Room.keepSchema`). Returns how many receivers came to have something like that while a change was
 * missing.
 */
function holdReceivers({ changes, inside }: History): number {
  let withSome = 0;
  for (let i = 0; i < changes.length; i++) {
    for (let j = i; j < changes.length; j++) {
      const doc = new Y.Doc();
      let some = false;
      let says: unknown;
      changes.forEach((change, at) => {
        if (at === i || at === j) return;
        Y.applyUpdate(doc, change);
        some ||= ofLayout(doc, inside).length > 0 || ofLooks(doc).length > 0;
        says = schemaOf(doc) ?? says;
        const has = unsaid(doc, inside, says);
        if (has.length) {
          const missing = i === j ? `change ${i}` : `changes ${i} and ${j}`;
          expect.fail(`without ${missing}, after change ${at}: says ${says} and has ${has.join(', ')}`);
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
  'changing one setting of a clip': (s) => grade(s, { exposure: 0.5 }),
  'changing one setting of a clip, taking that back and making it again': (s) => {
    grade(s, { exposure: 0.5 });
    s.undo();
    s.redo();
  },
  'changing one setting of a track': (s) =>
    s.commit([
      {
        op: 'updateTrack',
        id: tracksOf(s.get()).audio[0].id,
        patch: { eq: { ...DEFAULT_EQ, low: 3 } },
      },
    ]),
};

/** `s` changes some settings of the grade of the last clip of the scene. */
function grade(s: ProjectStore, patch: Partial<Grade>): void {
  const was = s.get().clips.v2a.grade ?? DEFAULT_GRADE;
  s.commit([{ op: 'updateClip', id: 'v2a', patch: { grade: { ...was, ...patch } } }]);
}

/** `s` animates the last clip of the scene. */
function animate(s: ProjectStore, v: number): void {
  const opacity: Keyframe[] = [
    { t: 0, v, e: 'linear' },
    { t: 10, v: 1, e: 'linear' },
  ];
  s.commit([{ op: 'updateClip', id: 'v2a', patch: { keyframes: { opacity } } }]);
}

describe('a receiver that has not heard of everything', () => {
  for (const [way, work] of Object.entries(WAYS)) {
    it(`has nothing of a layout before it knows that it does: ${way}`, () => {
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
          expect(schemaOf(s.doc)).toBe(SETTINGS_SCHEMA);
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
          const has = ofLayout(receiver.doc, history.inside);
          if (!has.length) continue;
          withSome++;
          expect(schemaOf(receiver.doc), `session ${seed}, change ${at}: ${has.join(', ')}`).toBe(
            SETTINGS_SCHEMA,
          );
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
      expect(ofLayout(doc, history.inside)).toEqual([]);
      expect(schemaOf(doc)).toBeUndefined();
      // The start arrives, and with it all that waited for it.
      Y.applyUpdate(doc, history.changes[0]);
      expect(schemaOf(doc)).toBe(SETTINGS_SCHEMA);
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
    expect(schemaOf(writer.doc)).toBe(SETTINGS_SCHEMA);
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
    expect(schemaOf(part)).toBe(SETTINGS_SCHEMA);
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
    expect(ofLayout(doc, history.inside)).toEqual([]);
    expect(schemaOf(doc)).toBe(1);
    Y.applyUpdate(doc, history.changes[1]);
    expect(schemaOf(doc)).toBe(SETTINGS_SCHEMA);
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

/**
 * The ways a setting comes to be written under a key of its own while there is no compound clip and
 * nothing else that would have said the number: `other` has the project too, and shares what it does.
 */
const FIRST: Record<string, (s: ProjectStore, other: ProjectStore) => void> = {
  'the first setting anybody changes': (s) => grade(s, { exposure: 0.5 }),
  'the settings that come back with a clip': (s, other) => {
    grade(other, { exposure: 0.5 });
    sync(s, other);
    s.commit([{ op: 'removeClip', id: 'v2a' }]);
    s.undo();
  },
  'a reset that is taken back': (s, other) => {
    grade(other, { exposure: 0.5 });
    sync(s, other);
    s.commit([{ op: 'updateClip', id: 'v2a', patch: { grade: null } }]);
    s.undo();
  },
  'a change of frame rate': (s, other) => {
    animate(other, 0.5);
    sync(s, other);
    s.commit(changeFrameRate(s.get(), 60, 1));
  },
  'a change of frame rate, taken back and made again': (s, other) => {
    animate(other, 0.5);
    sync(s, other);
    s.commit(changeFrameRate(s.get(), 60, 1));
    s.undo();
    s.redo();
  },
  'keyframes that are taken back at another frame rate': (s, other) => {
    animate(s, 0.5);
    animate(s, 0.7);
    sync(s, other);
    other.commit(changeFrameRate(other.get(), 60, 1));
    sync(s, other);
    s.undo();
  },
};

describe('a receiver of a project that has no compound clip', () => {
  for (const [way, work] of Object.entries(FIRST)) {
    it(`has no setting under a key of its own before it knows that it does: ${way}`, () => {
      for (const [one, two] of [
        [20, 30],
        [30, 20],
      ]) {
        const { author, history } = laidOut();
        const s = next(author, one, history);
        work(s, next(author, two, history));
        expect(schemaOf(s.doc)).toBe(SETTINGS_SCHEMA);
        const keys = ofLayout(s.doc, history.inside);
        expect(keys.length).toBeGreaterThan(0);
        expect(keys.every((key) => key.endsWith('of v2a'))).toBe(true);
        // Without the start of the project, or one of the changes after it.
        holdReceivers(history);
      }
    });
  }
});

/** A clip on a blurred copy of itself, which takes layout 4 to read. */
const blurred: Edit = { op: 'updateClip', id: 'v2a', patch: { fit: 'blur' } };
const POINTS = [
  { t: 0, v: 0, e: 'linear' as const },
  { t: 2, v: -12, e: 'linear' as const },
];
/** The track of the music, whichever timeline the store shows. */
const music = (s: ProjectStore): Track => tracksOf(s.root()).audio[1];
const ducking = (s: ProjectStore): Edit => ({
  op: 'updateTrack',
  id: music(s).id,
  patch: { duck: { ...DEFAULT_DUCK, ...music(s).duck, enabled: true } },
});
const fitOf = (s: ProjectStore, id = 'v2a'): string => s.get().clips[id].fit;

/** Put a look on v2a, or take the one it has off with null. */
const look = (s: ProjectStore, id: string | null): void =>
  s.commit([{ op: 'updateClip', id: 'v2a', patch: withLook(s.get().clips.v2a, id) }]);

/** Add a title above the clip v2a. */
const title = (s: ProjectStore, text: Partial<TextProps>): void =>
  s.commit([
    {
      op: 'addClip',
      clip: makeClip('text', s.get().clips.v2a.trackId, {
        id: 'title',
        start: 500,
        duration: 40,
        text: { ...DEFAULT_TEXT, ...text },
      }),
    },
  ]);
const retitle = (s: ProjectStore, text: Partial<TextProps>): void =>
  s.commit([{ op: 'updateClip', id: 'title', patch: { text: { ...s.get().clips.title.text!, ...text } } }]);

/**
 * The ways something comes to be written that takes the layout after that of own keys. `other` has
 * the project too, and what `s` does to it is heard by the others without the rest of `history`.
 */
const LATER: Record<string, (s: ProjectStore, other: ProjectStore, seq: ID) => void> = {
  'changing a clip': (s) => s.commit([blurred]),
  'changing a clip, taking that back and making it again': (s) => {
    s.commit([blurred]);
    s.undo();
    s.redo();
  },
  'changing a setting and then a clip': (s) => {
    grade(s, { exposure: 0.5 });
    s.commit([blurred]);
  },
  'adding a clip': (s) =>
    s.commit([
      {
        op: 'addClip',
        clip: makeClip('video', s.get().clips.v2a.trackId, {
          id: 'new',
          start: 200,
          duration: 9,
          fit: 'blur',
        }),
      },
    ]),
  'pasting a clip': (s) => s.commit(pasteClips(s.get(), [{ ...s.get().clips.v2a, fit: 'blur' }], 300).edits),
  'pasting a clip inside a compound clip': (s, _, seq) => {
    s.look(seq);
    s.commit(pasteClips(s.get(), [{ ...s.get().clips.v1a, fit: 'blur' }], 300).edits);
  },
  'splitting a clip somebody else has changed': (s, other) => {
    other.commit([blurred]);
    sync(s, other);
    s.commit(splitClips(s.get(), ['v2a'], 110).edits);
  },
  'removing a clip somebody else has changed, and taking that back': (s, other) => {
    other.commit([blurred]);
    sync(s, other);
    s.commit([{ op: 'removeClip', id: 'v2a' }]);
    s.undo();
  },
  'changing a clip somebody else has changed, and taking that back': (s, other) => {
    other.commit([blurred]);
    sync(s, other);
    s.commit([{ op: 'updateClip', id: 'v2a', patch: { fit: 'cover' } }]);
    s.undo();
  },
  'writing a project over this one': (s) => {
    const p = s.root();
    s.replaceAll({ ...p, clips: { ...p.clips, v2a: { ...p.clips.v2a, fit: 'blur' } } });
  },
  'writing a project over one that has it, and taking that back': (s, other) => {
    const plain = s.root();
    other.commit([blurred]);
    sync(s, other);
    s.replaceAll(plain);
    s.undo();
  },
  'opening a project file': (s) => {
    const p = s.root();
    const file = serializeProject({
      ...p,
      clips: { ...p.clips, v2a: { ...p.clips.v2a, fit: 'blur' } },
    });
    s.replaceAll(parseProjectFile(file)!);
  },
  'putting a look on a clip': (s) => look(s, 'goldenHour'),
  'putting a look on a clip that has an effect with keys of its own': (s, other) => {
    other.commit([{ op: 'updateClip', id: 'v2a', patch: { effects: [makeEffect('gaussianBlur')!] } }]);
    sync(s, other);
    look(s, 'goldenHour');
  },
  'putting another look on a clip, and taking that back': (s, other) => {
    look(other, 'goldenHour');
    sync(s, other);
    look(s, 'winter');
    s.undo();
  },
  'taking a look off, and taking that back': (s, other) => {
    look(other, 'goldenHour');
    sync(s, other);
    look(s, null);
    s.undo();
  },
  'pasting a clip that brings its look': (s) => {
    const clip = s.get().clips.v2a;
    s.commit(pasteClips(s.get(), [{ ...clip, ...withLook(clip, 'silver') }], 300).edits);
  },
  'adding a title that grows upwards': (s) => title(s, { grow: 'up' }),
  'letting a title grow upwards': (s) => {
    title(s, {});
    retitle(s, { grow: 'up' });
  },
  'fitting a title into another frame': (s, other) => {
    title(other, {});
    sync(s, other);
    retitle(s, { size: 0.05, fitted: [1920, 1080, 0.09, 0, 0, 0.05, 0, 0] });
  },
  'putting a crossfade on a sound': (s) => {
    const { id } = Object.values(s.get().clips).find((c) => c.type === 'audio')!;
    s.commit([{ op: 'updateClip', id, patch: { transIn: makeTransition('dissolve', 6) } }]);
  },
  'having the music go down while somebody speaks': (s) => s.commit([ducking(s)]),
  'having it go down, taking that back and doing it again': (s) => {
    s.commit([ducking(s)]);
    s.undo();
    s.redo();
  },
  'moving how far it goes down, and then having it go down': (s) => {
    s.commit([{ op: 'updateTrack', id: music(s).id, patch: { duck: { ...DEFAULT_DUCK, amount: -20 } } }]);
    expect(schemaOf(s.doc)).toBe(SETTINGS_SCHEMA);
    s.commit([ducking(s)]);
  },
  'adding a track with points': (s) =>
    s.commit([{ op: 'addTrack', track: { ...makeTrack('audio', 9), id: 'new', volumeKeys: POINTS } }]),
  'drawing the volume of a track inside a compound clip': (s, _, seq) => {
    s.look(seq);
    s.commit([{ op: 'updateTrack', id: tracksOf(s.get()).audio[0].id, patch: { volumeKeys: POINTS } }]);
  },
  'moving the fader of the project': (s) => s.commit([{ op: 'settings', patch: { masterVolume: 3 } }]),
  'moving the fader of the project back while somebody else moves it, and taking that back': (s, other) => {
    other.commit([{ op: 'settings', patch: { masterVolume: 3 } }]);
    sync(s, other);
    s.commit([{ op: 'settings', patch: { masterVolume: 0 } }]);
    s.undo();
  },
  'opening a file with nothing but the fader of the project': (s) => {
    const p = s.root();
    const file = serializeProject({ ...p, settings: { ...p.settings, masterVolume: -2 } });
    s.replaceAll(parseProjectFile(file)!);
  },
  'opening a version with nothing but the limiter switched off': (s) => {
    const p = s.root();
    s.replaceAll({ ...p, settings: { ...p.settings, limiter: false } });
  },
};

describe('a receiver of something that takes the layout after that of own keys', () => {
  for (const [way, work] of Object.entries(LATER)) {
    it(`has nothing of it before it knows that it does: ${way}`, () => {
      // With somebody in the project who has said 3 already, on whose number the higher one is put.
      for (const [one, two] of [
        [20, 40],
        [40, 20],
      ]) {
        const { author, history } = laidOut();
        const maker = next(author, 30, history);
        const seq = group(maker);
        expect(schemaOf(maker.doc)).toBe(SETTINGS_SCHEMA);
        const s = next(maker, one, history);
        work(s, next(maker, two, history), seq);
        expect(ofLooks(s.doc).length).toBeGreaterThan(0);
        expect(schemaOf(s.doc)).toBe(4);
        expect(holdReceivers(history)).toBeGreaterThan(0);
        // As a version is kept: the document as it is, read back by whoever restores it.
        const later = fork(s, 50);
        const version = fork(author, 60);
        version.replaceAll(later.root());
        expect(schemaOf(version.doc)).toBe(4);
      }
    });
  }

  it('has nothing of it either when the session had said a lower number and somebody else the higher', () => {
    // It has a value of its own under the 3, and has to put another under the 4: whoever is missing
    // the change with the 4 would place the clip otherwise.
    for (const [one, two] of [
      [20, 40],
      [40, 20],
    ]) {
      const { author, history } = laidOut();
      const s = next(author, one, history);
      const other = next(author, two, history);
      grade(s, { exposure: 0.5 });
      sync(s, other);
      other.commit([{ op: 'updateClip', id: 'v1a', patch: { fit: 'blur' } }]);
      sync(s, other);
      s.commit([blurred]);
      expect([fitOf(s), schemaOf(s.doc)]).toEqual(['blur', 4]);
      expect(holdReceivers(history)).toBeGreaterThan(0);
    }
  });
});

const LINE = [
  { t: 0, v: 0.2, e: 'linear' as const },
  { t: 9, v: 0.8, e: 'linear' as const },
];
/** A mask on v2a, which every build reads. */
const masked: Edit = { op: 'updateClip', id: 'v2a', patch: { mask: { ...DEFAULT_MASK } } };
/** Has the mask of v2a move, beside whatever keyframes there are. */
const moving = (s: ProjectStore): void =>
  s.commit([
    {
      op: 'updateClip',
      id: 'v2a',
      patch: { keyframes: { ...s.get().clips.v2a.keyframes, 'mask:x': LINE } },
    },
  ]);
const hiding = (s: ProjectStore): void => s.commit(hideArea(s.get(), 'v2a', 110).edits);

/** The ways something comes to be written that takes layout 5. */
const MOVING: Record<string, (s: ProjectStore, other: ProjectStore, seq: ID) => void> = {
  'having a mask move': (s) => {
    s.commit([masked]);
    moving(s);
  },
  'having a mask move on a clip with a keyframe of somebody else': (s, other) => {
    other.commit([masked, { op: 'updateClip', id: 'v2a', patch: { keyframes: { opacity: LINE } } }]);
    sync(s, other);
    moving(s);
  },
  'having one move, taking that back and doing it again': (s) => {
    s.commit([masked]);
    moving(s);
    s.undo();
    s.redo();
  },
  'taking a mask off that moves, and taking that back': (s, other) => {
    other.commit([masked]);
    moving(other);
    sync(s, other);
    s.commit([{ op: 'updateClip', id: 'v2a', patch: withoutMask(s.get().clips.v2a) }]);
    s.undo();
  },
  'pasting a clip with a mask that moves into a compound clip': (s, _, seq) => {
    s.look(seq);
    const clip = { ...s.get().clips.v1a, mask: DEFAULT_MASK, keyframes: { 'mask:y': LINE } };
    s.commit(pasteClips(s.get(), [clip], 300).edits);
  },
  'hiding an area': (s) => hiding(s),
  'hiding an area on a clip that has a look': (s, other) => {
    look(other, 'goldenHour');
    sync(s, other);
    hiding(s);
  },
  'hiding an area on a clip that has an effect with keys of its own': (s, other) => {
    other.commit([{ op: 'updateClip', id: 'v2a', patch: { effects: [makeEffect('gaussianBlur')!] } }]);
    sync(s, other);
    hiding(s);
  },
  'splitting a clip in which somebody else has hidden an area': (s, other) => {
    hiding(other);
    sync(s, other);
    s.commit(splitClips(s.get(), ['v2a'], 110).edits);
  },
  'having the words of a title light up': (s) => {
    title(s, {});
    retitle(s, { spoken: { style: 'light', color: '#ffd60a' } });
  },
  'having them light up on a title that is new': (s) =>
    title(s, { grow: 'up', spoken: { style: 'one', color: '#ffffff' } }),
  'saying when each word of a title of somebody else is spoken': (s, other) => {
    title(other, {});
    sync(s, other);
    retitle(s, { words: [[0, 'Your']] });
  },
  'opening a project file with a hidden area': (s) => {
    const p = s.root();
    const v2a = { ...p.clips.v2a, effects: [makeEffect('hideArea')!] };
    s.replaceAll(parseProjectFile(serializeProject({ ...p, clips: { ...p.clips, v2a } }))!);
  },
};

describe('a receiver of a mask that moves, an area that is hidden or words that light up', () => {
  for (const [way, work] of Object.entries(MOVING)) {
    it(`has nothing of it before it knows that it does: ${way}`, () => {
      // With somebody in the project who has said 4 already, on whose number the higher one is put.
      for (const [one, two] of [
        [20, 40],
        [40, 20],
      ]) {
        const { author, history } = laidOut();
        const maker = next(author, 30, history);
        const seq = group(maker);
        maker.commit([{ op: 'updateClip', id: 'v1a', patch: { fit: 'blur' } }]);
        expect(schemaOf(maker.doc)).toBe(4);
        const s = next(maker, one, history);
        work(s, next(maker, two, history), seq);
        expect(ofMoving(s.doc).length).toBeGreaterThan(0);
        expect(schemaOf(s.doc)).toBe(5);
        expect(holdReceivers(history)).toBeGreaterThan(0);
        const version = fork(author, 60);
        version.replaceAll(fork(s, 50).root());
        expect(schemaOf(version.doc)).toBe(5);
      }
    });
  }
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
    expect(schemaOf(other.doc)).toBe(SETTINGS_SCHEMA);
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
      expect(schemaOf(server.doc)).toBe(SETTINGS_SCHEMA);
      Y.applyUpdate(server.doc, ordinary);
      expect(server.doc.store.pendingStructs).toBeNull();
      expect(server.root().sequences[seq].name).toBe(name);
      expect(schemaOf(server.doc)).toBe(SETTINGS_SCHEMA);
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
        expect([schemaOf(a.doc), schemaOf(b.doc)]).toEqual([SETTINGS_SCHEMA, SETTINGS_SCHEMA]);
        sync(a, b, listener);
        agree(a, b, listener);
      }
      expect(Object.keys(listener.root().sequences)).toHaveLength(3);
      expect(said.length).toBeGreaterThan(0);
      expect(said.every((schema) => schema === SETTINGS_SCHEMA)).toBe(true);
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

  it('is not lowered by laying out a project in a document that says it is of the newest layout and holds nothing yet', () => {
    // The start of a project of the newer layout has arrived, and what it holds has not.
    const s = new ProjectStore();
    s.doc.getMap('meta').set('schema', SCHEMA_VERSION);
    s.initIfEmpty();
    expect(schemaOf(s.doc)).toBe(SCHEMA_VERSION);
    expect(tracksOf(s.get()).video.length).toBeGreaterThan(0);
    // One that says nothing is given the oldest.
    const fresh = new ProjectStore();
    fresh.initIfEmpty();
    expect(schemaOf(fresh.doc)).toBe(1);
  });

  it('stays 1 through everything done to a project that needs no more', () => {
    const { author, history } = laidOut();
    const s = next(author, 20, history);
    s.commit([{ op: 'updateClip', id: 'v1a', patch: { seqId: null, opacity: 0.5 } }]);
    s.commit(pasteClips(s.get(), [s.get().clips.v1a], 300).edits);
    s.commit([{ op: 'addTrack', track: makeTrack('video', 9) }]);
    // What is new is written whole, and what is taken away is one word for all of it.
    s.commit([
      {
        op: 'addClip',
        clip: makeClip('text', tracksOf(s.get()).video[1].id, {
          id: 'title',
          start: 600,
          duration: 60,
          text: { ...DEFAULT_TEXT, content: 'Whole' },
          grade: { ...DEFAULT_GRADE, exposure: 0.5 },
          mask: DEFAULT_MASK,
          effects: [{ id: 'E', type: 'gaussianBlur', enabled: true, params: { radius: 5 } }],
          keyframes: { opacity: [{ t: 0, v: 1, e: 'linear' }] },
        }),
      },
    ]);
    s.commit(splitClips(s.get(), ['title'], 630).edits);
    s.undo();
    s.commit(pasteClips(s.get(), [s.get().clips.title], 900).edits);
    s.commit([{ op: 'updateClip', id: 'title', patch: { grade: null, mask: null } }]);
    s.undo();
    s.commit([{ op: 'updateClip', id: 'title', patch: { mask: null } }]);
    s.commit([{ op: 'updateClip', id: 'title', patch: { mask: { ...DEFAULT_MASK, type: 'rect' } } }]);
    // A grade that has every setting neutral is told from none in a way that is always understood.
    s.commit([{ op: 'updateClip', id: 'title', patch: { grade: null } }]);
    s.commit([{ op: 'updateClip', id: 'title', patch: { grade: DEFAULT_GRADE } }]);
    expect(s.get().clips.title.grade).toEqual(DEFAULT_GRADE);
    s.commit(changeFrameRate(s.get(), 60, 1));
    s.replaceAll(parseProjectFile(serializeProject(s.get()))!);
    s.undo();
    s.redo();
    expect(schemaOf(s.doc)).toBe(1);
    expect(Array.from(s.doc.share.get('sequences')?._map ?? [])).toEqual([]);
    expect(ofLayout(s.doc, new Set())).toEqual([]);
  });

  /**
   * A server that knows only layouts up to `knows`, and puts a higher number back each time, as
   * `Room.keepSchema` does. Whoever connects to it hears of everything at once.
   */
  class OldServer {
    private readonly peers: Y.Doc[] = [];
    readonly doc: Y.Doc;
    /** How often it has put the number back. */
    putBack = 0;

    constructor(
      from: Y.Doc,
      client: number,
      private readonly knows: number,
    ) {
      this.doc = new Y.Doc();
      this.doc.clientID = client;
      Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(from));
    }

    connect({ doc }: ProjectStore): () => void {
      this.peers.push(doc);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(this.doc), this);
      this.take(Y.encodeStateAsUpdate(doc));
      const send = (update: Uint8Array, origin: unknown): void => {
        if (origin !== this) this.take(update);
      };
      doc.on('update', send);
      return () => {
        doc.off('update', send);
        this.peers.splice(this.peers.indexOf(doc), 1);
      };
    }

    private take(update: Uint8Array): void {
      const before = Y.encodeStateVector(this.doc);
      Y.applyUpdate(this.doc, update);
      if ((schemaOf(this.doc) as number) > this.knows) {
        this.putBack++;
        this.doc.getMap('meta').set('schema', this.knows);
      }
      const all = Y.encodeStateAsUpdate(this.doc, before);
      for (const peer of this.peers.slice()) Y.applyUpdate(peer, all, this);
    }
  }

  it('is said once to a server that does not know it, and what is written then is written whole', () => {
    const server = new OldServer(laidOut().author.doc, 99, 2);
    const people = [30, 20].map((client) => open(client));
    for (const s of people) server.connect(s);
    const [a, b] = people;
    for (let i = 1; i <= 20; i++) {
      grade(a, { exposure: i / 20 });
      grade(b, { contrast: i / 40 });
    }
    // Each of the two has had its say.
    expect(server.putBack).toBe(2);
    expect(schemaOf(server.doc)).toBe(2);
    agree(a, b);
    expect(a.get().clips.v2a.grade).toMatchObject({ exposure: 1, contrast: 0.5 });
    // Whoever reads nothing but whole values, as somebody this server lets in may, misses nothing.
    const flat = (server.doc.getMap('clips').get('v2a') as Y.Map<unknown>).toJSON();
    expect(Object.keys(flat).filter((key) => key.includes('.'))).toEqual([]);
    expect(flat.grade).toEqual(a.get().clips.v2a.grade);
  });

  it('leaves what the other has written whole alone when what stood under own keys is taken back', () => {
    const server = new OldServer(laidOut().author.doc, 99, 2);
    const [a, b] = [30, 20].map((client) => open(client));
    server.connect(a);
    server.connect(b);
    // The first goes under a key of its own, and the second takes that key away again.
    grade(a, { exposure: 0.3 });
    grade(a, { exposure: 0.5 });
    grade(b, { exposure: 0.9 });
    expect(ofLayout(server.doc, new Set())).toEqual(['grade.exposure of v2a']);
    grade(b, { exposure: 0.8 });
    expect(ofLayout(server.doc, new Set())).toEqual([]);
    a.undo();
    a.undo();
    agree(a, b);
    expect(b.get().clips.v2a.grade?.exposure).toBe(0.8);
  });

  it('is said again to the next server, which may know it', () => {
    const server = new OldServer(laidOut().author.doc, 99, 2);
    const s = open(20);
    const leave = server.connect(s);
    for (let i = 1; i <= 5; i++) grade(s, { exposure: i / 5 });
    expect(schemaOf(s.doc)).toBe(2);
    leave();
    // The same project, on a server that has been brought up to date.
    const later = new OldServer(server.doc, 100, SCHEMA_VERSION);
    later.connect(s);
    grade(s, { contrast: 0.1 });
    expect(schemaOf(later.doc)).toBe(2);
    s.connectedAnew();
    grade(s, { contrast: 0.2 });
    expect(schemaOf(later.doc)).toBe(SETTINGS_SCHEMA);
    expect(ofLayout(later.doc, new Set())).toEqual(['grade.contrast of v2a']);
    expect(s.get().clips.v2a.grade).toMatchObject({ exposure: 1, contrast: 0.2 });
  });

  it('is the one an edit needs: 3 where that is enough, and it does not come down from 4', () => {
    const { author, history } = laidOut();
    const s = next(author, 20, history);
    const other = next(author, 30, history);
    group(s, ['v1a']);
    grade(s, { exposure: 0.5 });
    sync(s, other);
    grade(other, { contrast: 0.5 });
    other.commit([{ op: 'updateClip', id: 'v2a', patch: { fit: 'cover' } }]);
    s.undo();
    sync(s, other);
    expect([s, other].map(({ doc }) => schemaOf(doc))).toEqual([3, 3]);
    other.commit([blurred]);
    sync(s, other);
    expect([s, other].map(({ doc }) => schemaOf(doc))).toEqual([4, 4]);
    // Everything that needs less leaves it standing, and so does taking the thing itself away.
    grade(s, { exposure: 0.7 });
    grade(other, { exposure: 0.8 });
    s.commit(
      renameSequence(
        s.get(),
        Object.keys(s.get().sequences).find((id) => id !== MAIN)!,
        'Opening',
      ),
    );
    other.undo();
    other.undo();
    expect(fitOf(other)).toBe('cover');
    other.replaceAll(author.root());
    sync(s, other);
    agree(s, other);
    expect(schemaOf(s.doc)).toBe(4);
  });

  it('goes by the settings of the project as well, written one by one, whole, or put back', () => {
    // Nothing in the settings takes more than the first layout yet. A setting with a key of its own
    // stands in for one that does.
    const odd = { 'some.day': 1 } as object;
    const said = (work: (s: ProjectStore) => void): unknown => {
      const s = scene(20).s;
      expect(schemaOf(s.doc)).toBe(1);
      work(s);
      return schemaOf(s.doc);
    };
    expect(said((s) => s.commit([{ op: 'settings', patch: { name: 'Plain', width: 1280 } }]))).toBe(1);
    expect(said((s) => s.commit([{ op: 'settings', patch: odd }]))).toBe(3);
    expect(said((s) => s.replaceAll({ ...s.root(), settings: { ...s.root().settings, ...odd } }))).toBe(3);
    const fresh = open(30);
    fresh.initIfEmpty(odd);
    expect(schemaOf(fresh.doc)).toBe(3);
    // Somebody else has put it there without a word, and this one puts it back.
    const undone = said((s) => {
      s.doc.getMap('settings').set('some.day', 1);
      s.replaceAll(s.root());
      expect(s.doc.getMap('settings').has('some.day')).toBe(false);
      expect(schemaOf(s.doc)).toBe(1);
      s.undo();
      expect(s.doc.getMap('settings').has('some.day')).toBe(true);
    });
    expect(undone).toBe(3);
  });

  it('is said once to a server that knows 3 and not 4, and settings go on having keys of their own', () => {
    const server = new OldServer(laidOut().author.doc, 99, SETTINGS_SCHEMA);
    const people = [30, 20].map((client) => open(client));
    for (const s of people) server.connect(s);
    const [a, b] = people;
    for (let i = 1; i <= 20; i++) {
      a.commit([{ op: 'updateClip', id: 'v2a', patch: { fit: i % 2 ? 'blur' : 'cover' } }]);
      b.commit([{ op: 'updateClip', id: 'v1a', patch: { fit: i % 2 ? 'blur' : 'cover' } }]);
      grade(a, { exposure: i / 20 });
      grade(b, { contrast: i / 40 });
    }
    a.commit([blurred]);
    expect(server.putBack).toBe(2);
    expect(schemaOf(server.doc)).toBe(3);
    agree(a, b);
    // What there is no other way to write is written as it is.
    expect(fitOf(b)).toBe('blur');
    expect(b.get().clips.v2a.grade).toMatchObject({ exposure: 1, contrast: 0.5 });
    expect(ofLayout(server.doc, new Set()).sort()).toEqual([
      'grade.contrast of v2a',
      'grade.exposure of v2a',
    ]);
  });

  it('is said again where somebody had said 3 at the same moment, without having heard of it', () => {
    for (const [one, two] of [
      [20, 30],
      [30, 20],
    ]) {
      const { author } = laidOut();
      const a = fork(author, one);
      const b = fork(author, two);
      a.commit([blurred]);
      grade(b, { exposure: 0.5 });
      sync(a, b);
      // Whichever of the two stands. Where that is the lower, the server puts the higher back; the
      // next edit that needs it does so as well.
      expect(schemaOf(a.doc)).toBe(one > two ? 4 : 3);
      a.commit([{ op: 'updateClip', id: 'v1a', patch: { fit: 'blur' } }]);
      expect(schemaOf(a.doc)).toBe(4);
      sync(a, b);
      grade(b, { exposure: 0.6 });
      sync(a, b);
      agree(a, b);
      expect(schemaOf(b.doc)).toBe(4);
    }
  });

  it('is raised where the server has put back the very number this session had said', () => {
    // As it does when a change that cannot be placed yet has taken the number away. It is no server
    // that knows less: a value on top of the own one that says the same is no word against it.
    const { author } = laidOut();
    const s = fork(author, 20);
    const server = fork(author, 30);
    grade(s, { exposure: 0.5 });
    sync(s, server);
    server.doc.getMap('meta').set('schema', SETTINGS_SCHEMA);
    sync(s, server);
    s.commit([blurred]);
    sync(s, server);
    expect(schemaOf(server.doc)).toBe(4);
    agree(s, server);
  });

  it('is said again where somebody had written a lower one without having heard of it', () => {
    // Somebody with the build from before makes a compound clip at the very moment: they say 2.
    for (const [now, then] of [
      [20, 30],
      [30, 20],
    ]) {
      const { author } = laidOut();
      const s = fork(author, now);
      const before = fork(author, then);
      grade(s, { exposure: 0.5 });
      before.doc.getMap('meta').set('schema', 2);
      sync(s, before);
      grade(s, { exposure: 0.6 });
      expect(schemaOf(s.doc)).toBe(SETTINGS_SCHEMA);
      sync(s, before);
      expect(schemaOf(before.doc)).toBe(SETTINGS_SCHEMA);
    }
  });
});
