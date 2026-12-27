/**
 * The commands for compound clips: making one, taking one apart, going in and out, the library's
 * actions, and what the commands that were there before do with a compound clip.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  COMPOUND_MISSING,
  DEFAULT_GRADE,
  MAIN,
  MAKE_NOTHING_SELECTED,
  NEST_LOOP,
  NOTE_OWN_CONTENTS,
  NOTE_SOLO,
  NOT_A_COMPOUND,
  PASTE_FROM_ELSEWHERE,
  ProjectStore,
  ReviewStore,
  LOOSE_SOUND_AT_NORMAL_SPEED,
  ONLY_SOUND_AT_NORMAL_SPEED,
  SOUND_AT_NORMAL_SPEED,
  addCompoundToTimeline,
  clipEnd,
  deepEqual,
  everySequence,
  instanceState,
  instancesOf,
  isRefused,
  makeClip,
  makeTrack,
  sequenceOf,
  viewOf,
  withLook,
  type Clip,
  type ID,
  type OpResult,
  type Role,
} from '@tandem/core';
import { restoreEdits } from '../src/features/timeline/lostClipEdits';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { mayEdit, refusalNotice } from '../src/state/access';
import {
  MARKERS_ON_MAIN,
  NO_FILE_OF_ITS_OWN,
  NO_PITCH_TO_KEEP,
  ONE_COMPOUND,
  ON_MAIN,
  UNUSED_OPEN,
  cmd,
} from '../src/state/commands';
import { duplicateClips, pasteable, replaceEdits } from '../src/state/edits';
import {
  followSequences,
  goToPeer,
  onlyCompound,
  removedNotice,
  usesOf,
  type SequenceHost,
} from '../src/state/sequences';
import { COMMANDS } from '../src/state/shortcuts';
import { useUI } from '../src/state/ui';
import { setTimelineWidth } from '../src/state/view';
import { confirm } from '../src/ui/confirm';
import { toast } from '../src/ui/core';
import { compound, plain, staged, storeOf, type Deck } from './compound-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));
vi.mock('../src/ui/confirm', () => ({ confirm: vi.fn() }));

const ui = () => useUI.getState();
const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => String(text));
const asked = () => vi.mocked(confirm).mock.calls.map(([question]) => question);

/** A playhead that can also be playing, which following someone stops. */
interface Transport extends Omit<Deck, 'getState'> {
  playing: boolean;
  getState(): { range: Deck['range']; playing: boolean };
  pause(): void;
  step(delta: number): void;
}

function transport(frame = 0): Transport {
  const t: Transport = {
    frame,
    range: null,
    playing: false,
    getFrame: () => t.frame,
    getState: () => ({ range: t.range, playing: t.playing }),
    seek: (f) => void (t.frame = f),
    setRange: (r) => void (t.range = r),
    pause: () => void (t.playing = false),
    step: (delta) => void (t.frame += delta),
  };
  return t;
}

/** As much of a session as the commands ask for: a store, a playhead, who is asking and who else is there. */
function open(
  store: ProjectStore,
  o: {
    frame?: number;
    role?: Role;
    peers?: { clientId: number; seq?: ID; playhead: number }[];
    id?: string;
  } = {},
) {
  const meta = { role: o.role ?? 'owner', newer: false, shared: false };
  const player = transport(o.frame ?? 0);
  const session = {
    id: o.id ?? 'stage',
    store,
    review: new ReviewStore(),
    player,
    getMeta: () => meta,
    get canEdit() {
      return mayEdit(meta);
    },
    peers: { get: () => o.peers ?? [] },
  } as unknown as Session;
  setCurrentSession(session);
  return { session, player };
}

/** How many steps of the history it takes to get back to the project as it was before `fn`. */
function steps(store: ProjectStore, fn: () => void): number {
  const before = everySequence(store.root());
  fn();
  let n = 0;
  while (!deepEqual(everySequence(store.root()), before) && n < 10) {
    if (!store.undo().changed) break;
    n++;
  }
  expect(everySequence(store.root())).toEqual(before);
  return n;
}

const clipsOf = (store: ProjectStore, seq: ID = store.looking()): Clip[] =>
  Object.values(viewOf(store.get(), seq).clips);

/** Put one more clip of the compound clip `seq` on the main timeline at `frame`, as someone else would. */
function another(store: ProjectStore, seq: ID, frame: number): ID[] {
  const r = addCompoundToTimeline(store.root(), seq, { frame });
  if (isRefused(r)) throw new Error(r.refused);
  store.commit(r.edits, { undoable: false });
  return (r as OpResult).created;
}

const reset = () =>
  ui().set({
    seqPath: [],
    selection: [],
    selectedTransition: null,
    preview: null,
    following: null,
    clipboard: [],
    clipboardFps: 0,
    clipboardFrom: null,
    rippleMode: false,
    linkedSelection: true,
    ppf: 4,
    scrollX: 0,
  });

beforeEach(() => {
  setTimelineWidth(800);
  reset();
  vi.mocked(confirm).mockResolvedValue(true);
});

afterEach(() => {
  vi.mocked(toast).mockClear();
  vi.mocked(confirm).mockReset();
  setCurrentSession(null);
  reset();
});

describe('the catalogue', () => {
  const by = (id: string) => COMMANDS.find((c) => c.id === id);

  it('lists the compound clip commands with the timeline, each with its key', () => {
    const listed = [
      ['make-compound', 'Make compound clip', ['alt+g']],
      ['take-apart', 'Take apart compound clip', ['alt+shift+g']],
      ['open-compound', 'Open compound clip', undefined],
      ['back-to-parent', 'Back to the timeline outside', ['u']],
      ['make-independent', 'Make independent copy', undefined],
      ['delete-unused-compounds', 'Delete unused compound clips', undefined],
    ] as const;
    for (const [id, title, keys] of listed) {
      expect(by(id), id).toMatchObject({ title, group: 'Timeline' });
      expect(by(id)?.keys, id).toEqual(keys);
    }
  });

  it('gives no key to two commands', () => {
    const keys = COMMANDS.flatMap((c) => c.keys ?? []);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('making a compound clip', () => {
  it('puts the selection into one, selects it, and is one step to undo', () => {
    const store = storeOf(plain());
    open(store);
    ui().select(['b', 'c', 't', 's']);
    expect(
      steps(store, () => {
        cmd.makeCompound();
        const seqs = Object.keys(everySequence(store.root())).filter((id) => id !== MAIN);
        expect(seqs).toHaveLength(1);
        expect(
          clipsOf(store, seqs[0])
            .map((c) => c.id)
            .sort(),
        ).toEqual(['b', 'c', 's', 't']);
        // What is selected is the compound clip: its picture and its sound.
        const selected = ui().selection.map((id) => store.get().clips[id]);
        expect(selected.map((c) => c.type).sort()).toEqual(['audio', 'video']);
        expect(selected.every((c) => c.seqId === seqs[0])).toBe(true);
        expect(said()).toEqual([]);
      }),
    ).toBe(1);
  });

  it('says what the operation has to tell as one notice', () => {
    const store = storeOf(plain());
    store.commit([{ op: 'updateClip', id: 't', patch: { blend: 'screen' } }]);
    open(store);
    // `cap` is left on the track between the two that go in.
    store.commit([{ op: 'updateClip', id: 'cap', patch: { trackId: 'v2', start: 100 } }]);
    store.commit([{ op: 'addTrack', track: { ...store.get().tracks.v2, id: 'v3', order: 2, name: '' } }]);
    store.commit([{ op: 'updateClip', id: 't', patch: { trackId: 'v3' } }]);
    store.commit([{ op: 'updateClip', id: 'cap', patch: { start: 200 } }]);
    ui().select(['b', 't']);
    cmd.makeCompound();
    expect(said()).toHaveLength(1);
    expect(said()[0]).toContain(NOTE_OWN_CONTENTS);
    // A title is called by what it says.
    expect(said()[0]).toContain('“Outside” was between the selected clips; check the stacking order.');
  });

  it('is refused in the words of the operation, and changes nothing', () => {
    const store = storeOf(plain());
    open(store);
    const before = store.root();
    cmd.makeCompound();
    expect(said()).toEqual([MAKE_NOTHING_SELECTED]);
    store.commit([{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    const locked = store.root();
    vi.mocked(toast).mockClear();
    // Asked for by a selection that names a clip on the locked track all the same.
    ui().set({ selection: ['b'] });
    cmd.makeCompound();
    expect(said()).toHaveLength(1);
    expect(said()[0]).toMatch(/^Unlock .+ first: a clip that has to go into the compound clip is on it\.$/);
    expect(store.root()).toBe(locked);
    expect(store.root()).not.toBe(before);
  });

  it('is not for someone who may only watch', () => {
    const store = storeOf(plain());
    const { session } = open(store, { role: 'viewer' });
    const before = store.root();
    ui().set({ selection: ['b'] });
    cmd.makeCompound();
    expect(store.root()).toBe(before);
    expect(said()).toEqual([refusalNotice(session.getMeta())]);
  });
});

describe('taking a compound clip apart', () => {
  it('puts the clips back without asking when the compound clip has nothing of its own', async () => {
    const { store, pic, snd } = staged();
    open(store);
    ui().select([pic, snd]);
    const before = store.root();
    await cmd.takeApart();
    expect(asked()).toEqual([]);
    expect(store.get().clips[pic]).toBeUndefined();
    expect(store.get().clips[snd]).toBeUndefined();
    const out = ui().selection.map((id) => store.get().clips[id]);
    expect(out.map((c) => [c.type, c.start, c.duration]).sort()).toEqual(
      [
        ['video', 200, 60],
        ['video', 260, 60],
        ['text', 200, 60],
        ['audio', 200, 120],
      ].sort(),
    );
    expect(out.every((c) => c.seqId == null)).toBe(true);
    // One step takes it back.
    expect(store.undo().changed).toBe(true);
    expect(everySequence(store.root())).toEqual(everySequence(before));
  });

  it('asks first when the compound clip has something of its own, in the words for what it has', async () => {
    const { store, pic } = staged();
    store.commit([{ op: 'updateClip', id: pic, patch: { opacity: 0.5, fadeIn: 10, blend: 'add' } }]);
    open(store);
    ui().select([pic]);
    const before = store.root();
    vi.mocked(confirm).mockResolvedValue(false);
    await cmd.takeApart();
    expect(asked()).toHaveLength(1);
    expect(asked()[0].message).toBe(
      'This compound clip has its own opacity, blend mode and fades. The clips inside come out without them.',
    );
    expect(asked()[0].title).toBe('Take apart “Scene”?');
    // The answer was no.
    expect(store.root()).toBe(before);
    expect(ui().selection).toEqual([pic]);
    expect(said()).toEqual([]);

    vi.mocked(confirm).mockResolvedValue(true);
    await cmd.takeApart();
    expect(store.get().clips[pic]).toBeUndefined();
    expect(ui().selection).toHaveLength(4);
    expect(store.undo().changed).toBe(true);
    expect(everySequence(store.root())).toEqual(everySequence(before));
  });

  it('asks in the singular about one thing, and in the plural about several or what is several itself', async () => {
    const { store, pic } = staged();
    open(store);
    const words: [Partial<Clip>, string][] = [
      [{ opacity: 0.5 }, 'opacity. The clips inside come out without it.'],
      [{ opacity: 1, fadeIn: 10 }, 'fades. The clips inside come out without them.'],
      // A look is one of the effects in the document only. The inspector lists it by itself.
      [
        { fadeIn: 0, ...withLook(store.get().clips[pic], 'winter') },
        'look. The clips inside come out without it.',
      ],
      [
        { opacity: 0.5, effects: [], blend: 'add' },
        'opacity and blend mode. The clips inside come out without them.',
      ],
    ];
    vi.mocked(confirm).mockResolvedValue(false);
    for (const [patch, end] of words) {
      store.commit([{ op: 'updateClip', id: pic, patch }]);
      await cmd.takeApart(pic);
      expect(asked()[asked().length - 1].message).toBe(`This compound clip has its own ${end}`);
    }
  });

  it('does nothing when the clip went while the question stood', async () => {
    const { store, pic, snd } = staged();
    store.commit([{ op: 'updateClip', id: pic, patch: { opacity: 0.5 } }]);
    open(store);
    vi.mocked(confirm).mockImplementation(async () => {
      store.commit([
        { op: 'removeClip', id: pic },
        { op: 'removeClip', id: snd },
      ]);
      return true;
    });
    const count = () => clipsOf(store, MAIN).length;
    const before = count();
    await cmd.takeApart(pic);
    expect(count()).toBe(before - 2);
    expect(said()).toEqual([]);
  });

  it('says why it cannot be done', async () => {
    const { store, pic, snd, seq } = staged();
    open(store);
    const before = store.root();
    ui().select(['a']);
    await cmd.takeApart();
    await cmd.takeApart('a');
    expect(said()).toEqual([NOT_A_COMPOUND, NOT_A_COMPOUND]);
    vi.mocked(toast).mockClear();

    // Two compound clips are not one.
    const second = another(store, seq, 600);
    ui().set({ selection: [pic, snd, ...second] });
    await cmd.takeApart();
    expect(said()).toEqual([ONE_COMPOUND]);
    vi.mocked(toast).mockClear();

    store.commit([{ op: 'updateTrack', id: store.get().clips[snd].trackId, patch: { locked: true } }]);
    const locked = store.root();
    await cmd.takeApart(pic);
    expect(said()).toHaveLength(1);
    expect(said()[0]).toMatch(/^Unlock .+ first\.$/);
    expect(store.root()).toBe(locked);
    expect(asked()).toEqual([]);
    expect(before).not.toBe(locked);
  });

  it('is refused for a picture that is off normal speed', async () => {
    const { store, pic, snd } = staged();
    store.commit([
      { op: 'updateClip', id: pic, patch: { linkId: null } },
      { op: 'updateClip', id: snd, patch: { linkId: null } },
    ]);
    open(store);
    ui().set({ selection: [pic], linkedSelection: true });
    cmd.setSpeed(2);
    expect(store.get().clips[pic].speed).toBe(2);
    await cmd.takeApart();
    expect(said()).toEqual(['Set “Scene” to normal speed before taking it apart.']);
  });

  it('is not for someone who may only watch', async () => {
    const { store, pic } = staged();
    const { session } = open(store, { role: 'viewer' });
    const before = store.root();
    await cmd.takeApart(pic);
    expect(store.root()).toBe(before);
    expect(said()).toEqual([refusalNotice(session.getMeta())]);
  });
});

describe('going into a compound clip and back', () => {
  it('opens the selected compound clip, its picture and sound counting as one', () => {
    const { store, pic, snd, seq } = staged();
    const { player } = open(store, { frame: 230 });
    ui().set({ selection: [snd, pic], following: 7 });
    cmd.openCompound();
    expect(store.looking()).toBe(seq);
    expect(ui().seqPath.map((l) => [l.seq, l.via])).toEqual([[seq, pic]]);
    // The frame inside is the one the clip was showing, and following someone has ended.
    expect(player.frame).toBe(230);
    expect(ui().following).toBeNull();

    cmd.backToParent();
    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    expect(ui().selection).toEqual([pic, snd]);
    expect(said()).toEqual([]);
  });

  it('takes the frame along that was gone to inside, and only then', () => {
    const { store, pic } = staged();
    const { player } = open(store, { frame: 900 });
    cmd.openCompound(pic);
    expect(player.frame).toBe(200);
    // Played to there.
    player.seek(290);
    cmd.backToParent();
    expect(player.frame).toBe(900);
    cmd.openCompound(pic);
    // Pressed on the ruler there.
    cmd.seek(290);
    cmd.backToParent();
    expect(player.frame).toBe(290);
    player.seek(900);
    cmd.openCompound(pic);
    // Gone to a frame at a time.
    cmd.step(1);
    cmd.step(1);
    cmd.backToParent();
    expect(player.frame).toBe(202);
  });

  it('lets someone who may only watch look inside', () => {
    const { store, pic, seq } = staged();
    open(store, { role: 'viewer' });
    cmd.openCompound(pic);
    expect(store.looking()).toBe(seq);
    cmd.backToParent();
    expect(store.looking()).toBe(MAIN);
    expect(said()).toEqual([]);
  });

  it('says so when there is no one compound clip to open', () => {
    const { store, pic, seq } = staged();
    open(store);
    cmd.openCompound();
    ui().set({ selection: ['a'] });
    cmd.openCompound();
    cmd.openCompound('a');
    expect(said()).toEqual([NOT_A_COMPOUND, NOT_A_COMPOUND, NOT_A_COMPOUND]);
    vi.mocked(toast).mockClear();

    const second = another(store, seq, 600);
    ui().set({ selection: [pic, second[0]] });
    cmd.openCompound();
    expect(said()).toEqual([ONE_COMPOUND]);
    expect(store.looking()).toBe(MAIN);
    vi.mocked(toast).mockClear();

    // A clip that shows a compound clip which is gone.
    const lost = makeClip('video', 'v2', { id: 'lost', start: 700, duration: 30, seqId: 'gone' });
    store.commit([{ op: 'addClip', clip: lost }]);
    cmd.openCompound('lost');
    cmd.openSequence('gone');
    expect(said()).toEqual([COMPOUND_MISSING, COMPOUND_MISSING]);
    expect(store.looking()).toBe(MAIN);
  });

  it('opens a compound clip from the library, and goes back as many steps as it is told', () => {
    const { store, seq } = staged();
    open(store);
    cmd.openSequence(seq);
    expect(ui().seqPath.map((l) => [l.seq, l.via])).toEqual([[seq, null]]);
    // One more inside it.
    const inner = compound(store, ['b', 't'], 'Detail');
    ui().select(inner.created);
    cmd.openCompound();
    expect(store.looking()).toBe(inner.seq);
    expect(ui().seqPath.map((l) => l.seq)).toEqual([seq, inner.seq]);

    cmd.backToParent(2);
    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    cmd.backToParent();
    expect(said()).toEqual([ON_MAIN]);

    // The main timeline is a place to go to as well.
    cmd.openSequence(seq);
    cmd.openSequence(MAIN);
    expect(store.looking()).toBe(MAIN);
  });
});

describe('what the library does with a compound clip', () => {
  it('renames it, for every clip that shows it', () => {
    const { store, seq } = staged();
    open(store);
    cmd.renameSequence(seq, '  Opening  ');
    expect(sequenceOf(store.root(), seq)?.name).toBe('Opening');
    const before = store.root();
    cmd.renameSequence(seq, 'Opening');
    cmd.renameSequence(seq, '   ');
    cmd.renameSequence(MAIN, 'Mine');
    expect(store.root()).toBe(before);
    expect(said()).toEqual([]);
  });

  it('copies it, and hands back the copy', () => {
    const { store, seq } = staged();
    open(store);
    const copy = cmd.duplicateSequence(seq);
    expect(copy).not.toBeNull();
    expect(sequenceOf(store.root(), copy!)?.name).toBe('Scene copy');
    expect(usesOf(store.root(), copy!)).toBe(0);
    expect(clipsOf(store, copy!)).toHaveLength(4);
    expect(cmd.duplicateSequence('gone')).toBeNull();
    expect(said()).toEqual([COMPOUND_MISSING]);
  });

  it('gives a clip contents of its own, picture and sound together', () => {
    const { store, seq, pic, snd } = staged();
    const second = another(store, seq, 600);
    open(store);
    ui().select([pic, snd]);
    cmd.makeIndependent();
    const own = store.get().clips[pic].seqId!;
    expect(own).not.toBe(seq);
    expect(store.get().clips[snd].seqId).toBe(own);
    expect(second.map((id) => store.get().clips[id].seqId)).toEqual([seq, seq]);
    // The selection stays, and the copy is named.
    expect(ui().selection).toEqual([pic, snd]);
    expect(said()).toEqual(['This clip now shows its own copy, “Scene copy”.']);
    expect(store.undo().changed).toBe(true);
    expect(store.get().clips[pic].seqId).toBe(seq);
    expect(sequenceOf(store.root(), own)).toBeNull();
  });

  it('gives one that has a picture only its sound, in one step', () => {
    const { store, seq, pic, snd } = staged();
    open(store);
    cmd.addCompoundSound(pic);
    expect(said()).toEqual(['“Scene” already has its sound.']);
    store.commit([{ op: 'removeClip', id: snd }]);
    const before = store.root();
    ui().select([pic]);
    cmd.addCompoundSound();
    const { clips } = store.get();
    const [added] = Object.values(clips).filter((c) => c.type === 'audio' && c.seqId === seq);
    expect(added).toMatchObject({ start: 200, duration: 120, linkId: clips[pic].linkId });
    expect(ui().selection).toEqual([pic, added.id]);
    expect(store.undo().changed).toBe(true);
    expect(everySequence(store.root())).toEqual(everySequence(before));
    expect(said()).toHaveLength(1);
  });

  it('says of the sound it adds that a soloed track keeps it from being heard', () => {
    const { store, pic, snd } = staged();
    open(store);
    store.commit([
      { op: 'removeClip', id: snd },
      { op: 'addTrack', track: { ...makeTrack('audio', 5), id: 'alone', solo: true } },
    ]);
    cmd.addCompoundSound(pic);
    expect(Object.values(store.get().clips).filter((c) => c.type === 'audio' && c.seqId)).toHaveLength(1);
    expect(said()).toEqual([NOTE_SOLO]);
  });

  it('says why its sound cannot be added, and changes nothing', () => {
    const { store, pic, snd } = staged();
    open(store);
    store.commit([
      { op: 'removeClip', id: snd },
      { op: 'updateClip', id: pic, patch: { speed: 2 } },
    ]);
    const before = store.root();
    cmd.addCompoundSound(pic);
    cmd.addCompoundSound('a');
    expect(store.root()).toBe(before);
    expect(said()).toEqual([
      'Set “Scene” to normal speed first. The sound of a compound clip plays at no other.',
      NOT_A_COMPOUND,
    ]);
  });

  it('deletes one that nothing shows without asking', async () => {
    const { store, seq } = staged();
    open(store);
    const copy = cmd.duplicateSequence(seq)!;
    await cmd.deleteSequence(copy);
    expect(asked()).toEqual([]);
    expect(sequenceOf(store.root(), copy)).toBeNull();
    expect(sequenceOf(store.root(), seq)).not.toBeNull();
  });

  it('asks before deleting one that clips show, and undo brings everything back', async () => {
    const { store, seq, pic } = staged();
    another(store, seq, 600);
    open(store);
    const before = store.root();
    vi.mocked(confirm).mockResolvedValue(false);
    await cmd.deleteSequence(seq);
    expect(asked()).toHaveLength(1);
    expect(asked()[0]).toMatchObject({
      title: 'Delete “Scene”?',
      message: '2 clips show this compound clip. They are removed with it. Undo brings everything back.',
      danger: true,
    });
    expect(store.root()).toBe(before);

    vi.mocked(confirm).mockResolvedValue(true);
    await cmd.deleteSequence(seq);
    expect(sequenceOf(store.root(), seq)).toBeNull();
    expect(instancesOf(store.root(), seq)).toEqual([]);
    expect(store.root().clips[pic]).toBeUndefined();
    expect(store.hiddenClips()).toEqual([]);
    // One step, and only the clips its maker placed come back with it.
    expect(store.undo().changed).toBe(true);
    expect(sequenceOf(store.root(), seq)?.name).toBe('Scene');
    expect(store.root().clips[pic]?.seqId).toBe(seq);
    expect(clipsOf(store, seq)).toHaveLength(4);
  });

  it('words the question for one clip, and for a project that is shared', async () => {
    const { store, seq } = staged();
    const { session } = open(store);
    (session.getMeta() as { shared: boolean }).shared = true;
    vi.mocked(confirm).mockResolvedValue(false);
    await cmd.deleteSequence(seq);
    expect(asked()[0].message).toBe(
      '1 clip shows this compound clip. It is removed with it, for everyone working on the project. Undo brings everything back.',
    );
  });

  it('deletes the unused ones, but not one that is open', () => {
    const { store, seq } = staged();
    open(store);
    cmd.deleteUnusedSequences();
    expect(said()).toEqual(['No compound clip is unused.']);
    vi.mocked(toast).mockClear();

    const one = cmd.duplicateSequence(seq)!;
    const two = cmd.duplicateSequence(seq)!;
    cmd.openSequence(two);
    cmd.deleteUnusedSequences();
    expect(said()).toEqual(['Deleted 1 unused compound clip.']);
    expect(sequenceOf(store.root(), one)).toBeNull();
    expect(sequenceOf(store.root(), two)).not.toBeNull();
    expect(store.looking()).toBe(two);
    vi.mocked(toast).mockClear();

    cmd.backToParent();
    const three = cmd.duplicateSequence(seq)!;
    cmd.deleteUnusedSequences();
    expect(said()).toEqual(['Deleted 2 unused compound clips.']);
    expect(sequenceOf(store.root(), three)).toBeNull();
    expect(sequenceOf(store.root(), seq)).not.toBeNull();
  });

  it('keeps an unused one that someone else has open, with what led there', () => {
    const { store, seq } = staged();
    // Three that nothing on the main timeline shows: “Scene copy”, one that shows it and “Scene”
    // as well, and another.
    open(store);
    const inner = cmd.duplicateSequence(seq)!;
    cmd.openSequence(cmd.duplicateSequence(seq)!);
    const outer = store.looking();
    cmd.addCompound(inner, { frame: 600 });
    cmd.addCompound(seq, { frame: 900 });
    cmd.backToParent();
    const alone = cmd.duplicateSequence(seq)!;
    const there = (): boolean[] =>
      [seq, inner, outer, alone].map((id) => sequenceOf(store.root(), id) !== null);
    vi.mocked(toast).mockClear();

    // They are in the inner one, and can only have come there through the outer one.
    open(store, { peers: [{ clientId: 7, seq: inner, playhead: 0 }] });
    cmd.deleteUnusedSequences();
    expect(there()).toEqual([true, true, true, false]);
    expect(said()).toEqual(['Deleted 1 unused compound clip.']);
    vi.mocked(toast).mockClear();
    cmd.deleteUnusedSequences();
    expect(there()).toEqual([true, true, true, false]);
    expect(said()).toEqual([UNUSED_OPEN]);
    vi.mocked(toast).mockClear();

    // They have gone into the one that the main timeline shows: the others are nobody's now. A
    // client that names a compound clip there is none of holds nothing back.
    const elsewhere = { clientId: 8, seq: 'constructor', playhead: 0 };
    open(store, { peers: [{ clientId: 7, seq, playhead: 0 }, elsewhere] });
    cmd.deleteUnusedSequences();
    expect(there()).toEqual([true, false, false, false]);
    expect(said()).toEqual(['Deleted 2 unused compound clips.']);
  });

  /**
   * “Scene” shown by nothing but its picture, which has lost its track: one person moves it to a
   * new track and deletes the sound, while another takes that track away.
   */
  function lostClip() {
    const { store, seq, pic, snd } = staged();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(store.doc), 'remote');
    const other = new ProjectStore(doc);
    const { v1 } = store.get().tracks;
    store.commit([{ op: 'addTrack', track: { ...v1, id: 'v9', order: 5 } }]);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(store.doc), 'remote');
    store.commit([
      { op: 'updateClip', id: pic, patch: { trackId: 'v9', linkId: null } },
      { op: 'removeClip', id: snd },
    ]);
    other.commit([{ op: 'removeTrack', id: 'v9' }]);
    Y.applyUpdate(store.doc, Y.encodeStateAsUpdate(doc), 'remote');
    expect(store.hiddenClips().map((c) => c.id)).toEqual([pic]);
    expect(usesOf(store.root(), seq)).toBe(0);
    return { store, seq, pic };
  }

  it('keeps one that a clip without a track shows: the clip can be restored', () => {
    const { store, seq, pic } = lostClip();
    open(store);
    const aside = cmd.duplicateSequence(seq)!;
    cmd.deleteUnusedSequences();
    expect(said()).toEqual(['Deleted 1 unused compound clip.']);
    expect(sequenceOf(store.root(), aside)).toBeNull();
    vi.mocked(toast).mockClear();
    cmd.deleteUnusedSequences();
    expect(said()).toEqual(['No compound clip is unused.']);
    // Put on a track again, it shows what it did.
    store.commit(restoreEdits(store.get(), store.hiddenClips()));
    const back = store.get().clips[pic];
    expect(instanceState(store.get(), back)).toBe('ok');
    expect(usesOf(store.root(), seq)).toBe(1);
  });

  it('asks before deleting one that only a clip without a track shows, and takes that along', async () => {
    const { store, seq, pic } = lostClip();
    open(store);
    vi.mocked(confirm).mockResolvedValue(false);
    await cmd.deleteSequence(seq);
    expect(asked()[0].message).toBe(
      '1 clip shows this compound clip. It is removed with it. Undo brings everything back.',
    );
    expect(sequenceOf(store.root(), seq)).not.toBeNull();
    vi.mocked(confirm).mockResolvedValue(true);
    await cmd.deleteSequence(seq);
    expect(sequenceOf(store.root(), seq)).toBeNull();
    expect(store.hiddenClips()).toEqual([]);
    expect(store.undo().changed).toBe(true);
    expect(sequenceOf(store.root(), seq)).not.toBeNull();
    expect(store.hiddenClips().map((c) => c.id)).toEqual([pic]);
  });

  it('places one at the playhead, selects it and leaves the playhead after it', () => {
    const { store, seq } = staged();
    const { player } = open(store, { frame: 600 });
    cmd.addCompound(seq);
    const placed = ui().selection.map((id) => store.get().clips[id]);
    expect(placed.map((c) => [c.type, c.seqId, c.start, c.duration]).sort()).toEqual([
      ['audio', seq, 600, 120],
      ['video', seq, 600, 120],
    ]);
    expect(player.frame).toBe(720);
    expect(usesOf(store.root(), seq)).toBe(2);
    expect(store.undo().changed).toBe(true);
    expect(usesOf(store.root(), seq)).toBe(1);
  });

  it('places one after the last picture while the playhead rests at the start of the film', () => {
    const { store, seq, pic } = staged();
    store.commit([{ op: 'updateClip', id: pic, patch: { start: 0 } }]);
    const { player } = open(store);
    const end = Math.max(
      ...clipsOf(store).flatMap((c) => (c.trackId === store.get().clips[pic].trackId ? [clipEnd(c)] : [])),
    );
    cmd.addCompound(seq);
    expect(ui().selection.map((id) => store.get().clips[id].start)).toEqual([end, end]);
    expect(player.frame).toBe(end + 120);
    expect(said()).toEqual(['“Scene” was added after the last picture.']);
  });

  it('refuses to place one inside itself, and one that is empty', () => {
    const { store, seq } = staged();
    open(store);
    cmd.openSequence(seq);
    const before = store.root();
    cmd.addCompound(seq);
    expect(said()).toEqual([NEST_LOOP]);
    expect(store.root()).toBe(before);
    vi.mocked(toast).mockClear();

    cmd.backToParent();
    const copy = cmd.duplicateSequence(seq)!;
    store.commit(clipsOf(store, copy).map((c) => ({ op: 'removeClip' as const, id: c.id })));
    cmd.addCompound(copy);
    expect(said()).toEqual(['“Scene copy” is empty. Open it and add clips first.']);
  });
});

describe('what undo and redo say about a timeline that is not open', () => {
  it('names the compound clip a step changed while the main timeline is open', () => {
    const { store, seq } = staged();
    open(store);
    cmd.openSequence(seq);
    store.commit([{ op: 'updateClip', id: 'b', patch: { opacity: 0.5 } }]);
    // Inside, the change is there to be seen: nothing is said.
    cmd.undo();
    cmd.redo();
    expect(said()).toEqual([]);

    cmd.backToParent();
    cmd.undo();
    expect(viewOf(store.root(), seq).clips.b.opacity).toBe(1);
    cmd.redo();
    expect(viewOf(store.root(), seq).clips.b.opacity).toBe(0.5);
    expect(said()).toEqual(['Undid a change in Scene.', 'Redid a change in Scene.']);
  });

  it('names the main timeline from inside a compound clip', () => {
    const { store, seq } = staged();
    open(store);
    store.commit([{ op: 'updateClip', id: 'a', patch: { opacity: 0.5 } }]);
    cmd.openSequence(seq);
    cmd.undo();
    expect(store.root().clips.a.opacity).toBe(1);
    expect(said()).toEqual(['Undid a change in the main timeline.']);
  });

  it('says nothing about a step that changed what is open', () => {
    const { store } = staged();
    open(store);
    // Taking back the making of “Scene” changes the main timeline, which is open.
    cmd.undo();
    cmd.redo();
    expect(said()).toEqual([]);
  });

  it('tells the maker that other clips are empty once the making is taken back', () => {
    const { store, seq } = staged();
    another(store, seq, 600);
    open(store);
    cmd.undo();
    expect(sequenceOf(store.root(), seq)).toBeNull();
    expect(said()).toEqual(['1 other clip shows this compound clip and is now empty. Redo brings it back.']);
    const end = vi.fn();
    vi.mocked(toast).mock.calls[0][5]!(end);
    vi.mocked(toast).mockClear();
    expect(end).not.toHaveBeenCalled();
    cmd.redo();
    expect(sequenceOf(store.root(), seq)).not.toBeNull();
    expect(said()).toEqual([]);
    // They have come back, and the notice that they are empty goes.
    expect(end).toHaveBeenCalled();

    another(store, seq, 900);
    cmd.undo();
    expect(said()).toEqual(['2 other clips show this compound clip and are now empty. Redo brings it back.']);
  });

  it('leaves it at the one notice when the step takes away the compound clip that is open', () => {
    const { store, seq } = staged();
    const { session } = open(store);
    const stop = followSequences(session);
    cmd.openSequence(seq);
    cmd.undo();
    stop();
    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    expect(said()).toEqual([removedNotice('Scene')]);
  });
});

describe('copying compound clips', () => {
  it('pastes a clip of the same compound clip', () => {
    const { store, seq, pic, snd } = staged();
    open(store, { frame: 600 });
    ui().select([pic, snd]);
    cmd.copy();
    vi.mocked(toast).mockClear();
    cmd.paste();
    const pasted = ui().selection.map((id) => store.get().clips[id]);
    expect(pasted.map((c) => [c.type, c.seqId, c.start]).sort()).toEqual([
      ['audio', seq, 600],
      ['video', seq, 600],
    ]);
    expect(pasted[0].linkId).not.toBeNull();
    expect(pasted[0].linkId).toBe(pasted[1].linkId);
    expect(pasted[0].linkId).not.toBe(store.get().clips[pic].linkId);
    expect(usesOf(store.root(), seq)).toBe(2);
    expect(said()).toEqual([]);
  });

  it('leaves out a compound clip pasted into itself, says so, and pastes the rest', () => {
    const { store, seq, pic, snd } = staged();
    open(store, { frame: 400 });
    ui().select([pic, snd]);
    cmd.copy();
    cmd.openSequence(seq);
    vi.mocked(toast).mockClear();
    const before = store.root();
    cmd.paste();
    cmd.pasteInsert();
    expect(said()).toEqual([NEST_LOOP, NEST_LOOP]);
    // Nothing was pasted, and no room was made for it either.
    expect(store.root()).toBe(before);
    vi.mocked(toast).mockClear();

    cmd.backToParent();
    ui().select([pic, snd, 'cap']);
    cmd.copy();
    cmd.openSequence(seq);
    vi.mocked(toast).mockClear();
    cmd.paste();
    expect(said()).toEqual([NEST_LOOP]);
    const pasted = ui().selection.map((id) => store.get().clips[id]);
    expect(pasted.map((c) => c.type)).toEqual(['text']);
    expect(instancesOf(store.root(), seq)).toHaveLength(2);
  });

  it('says that the compound clip is gone when it was deleted from this project since', async () => {
    const { store, seq, pic, snd } = staged();
    open(store, { frame: 600 });
    ui().select([pic, snd]);
    cmd.copy();
    await cmd.deleteSequence(seq);
    vi.mocked(toast).mockClear();
    const before = store.root();
    cmd.paste();
    cmd.pasteInsert();
    expect(said()).toEqual([COMPOUND_MISSING, COMPOUND_MISSING]);
    expect(store.root()).toBe(before);
    vi.mocked(toast).mockClear();

    // In another project it never was: there the reason is that it was copied somewhere else.
    open(storeOf(plain()), { id: 'another' });
    cmd.paste();
    expect(said()).toEqual([PASTE_FROM_ELSEWHERE]);
  });

  it('pastes what was copied inside onto the main timeline', () => {
    const { store, seq } = staged();
    const { player } = open(store);
    cmd.openSequence(seq);
    ui().select(['b']);
    cmd.copy();
    cmd.backToParent();
    player.seek(700);
    cmd.paste();
    const [pasted] = ui().selection.map((id) => store.get().clips[id]);
    expect(pasted).toMatchObject({ type: 'video', assetId: 'inner', start: 700, duration: 60 });
    expect(store.root().clips[pasted.id]).toBe(pasted);
  });

  it('duplicates a compound clip as another clip of it, and says when there is nothing to show', () => {
    const { store, seq, pic, snd } = staged();
    open(store);
    ui().select([pic, snd]);
    cmd.duplicate();
    expect(usesOf(store.root(), seq)).toBe(2);
    expect(ui().selection.map((id) => store.get().clips[id].start)).toEqual([320, 320]);
    expect(said()).toEqual([]);

    const lost = makeClip('video', 'v2', { id: 'lost', start: 700, duration: 30, seqId: 'gone' });
    store.commit([{ op: 'addClip', clip: lost }]);
    const before = store.root();
    expect(duplicateClips(before, ['lost'])).toEqual({
      edits: [],
      created: [],
      spans: [],
      notes: [COMPOUND_MISSING],
    });
    ui().select(['lost']);
    cmd.duplicate();
    expect(said()).toEqual([COMPOUND_MISSING]);
    expect(store.root()).toBe(before);
  });

  it('keeps a compound clip on the frame it begins at when it was copied at another frame rate', () => {
    const { store, pic } = staged();
    const p = store.root();
    const copied = { ...p.clips[pic], sourceIn: 215 / 30, start: 215, duration: 30 };
    const at60 = { ...p, settings: { ...p.settings, fpsNum: 60 } };
    const [there] = pasteable(at60, [copied], 30).clips;
    expect(there).toMatchObject({ start: 430, duration: 60, sourceIn: 430 / 60 });
    // At the rate it was copied at, it is passed on as it is.
    expect(pasteable(p, [copied], 30).clips).toEqual([copied]);
  });
});

describe('the commands that were there before, on a compound clip', () => {
  it('refuses a speed for a compound clip with sound, also with ripple editing on', () => {
    const { store, pic, snd } = staged();
    open(store);
    const before = store.root();
    ui().select([pic]);
    cmd.setSpeed(2);
    cmd.setReverse(true);
    cmd.setRamp('rampUp');
    ui().set({ rippleMode: true });
    cmd.setSpeed(0.5);
    expect(said()).toEqual(Array(4).fill(SOUND_AT_NORMAL_SPEED));
    expect(store.root()).toBe(before);
    vi.mocked(toast).mockClear();

    // Unlinked, the two are still selected, and what is said is what is left to do.
    ui().set({ rippleMode: false });
    ui().select([pic, snd]);
    cmd.unlink();
    expect(ui().selection).toEqual([pic, snd]);
    const unlinked = store.root();
    cmd.setSpeed(2);
    cmd.setReverse(true);
    cmd.setRamp('rampUp');
    expect(said()).toEqual(Array(3).fill(LOOSE_SOUND_AT_NORMAL_SPEED));
    expect(store.root()).toBe(unlinked);
    vi.mocked(toast).mockClear();
    // The picture alone takes a speed, and its sound stays as it was.
    ui().select([pic]);
    cmd.setSpeed(2);
    expect(store.get().clips[pic]).toMatchObject({ speed: 2, duration: 60 });
    expect(store.get().clips[snd]).toMatchObject({ speed: 1, duration: 120 });
    ui().select([snd]);
    cmd.setSpeed(2);
    expect(said()).toEqual([ONLY_SOUND_AT_NORMAL_SPEED]);
    expect(store.get().clips[snd]).toMatchObject({ speed: 1, duration: 120 });
  });

  it('holds a frame of the picture of a compound clip', () => {
    const { store, seq, pic } = staged();
    open(store, { frame: 230 });
    ui().select([pic]);
    cmd.freezeFrame();
    const held = Object.values(store.get().clips).filter((c) => c.freeze);
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ type: 'video', seqId: seq, start: 230, sourceIn: 230 / 30 });
    expect(said()).toEqual([]);
  });

  it('holds no frame of its sound', () => {
    const { store, pic, snd } = staged();
    store.commit([{ op: 'removeClip', id: pic }]);
    open(store, { frame: 230 });
    const before = store.root();
    ui().set({ selection: [snd] });
    cmd.freezeFrame();
    expect(store.root()).toBe(before);
    expect(said()).toHaveLength(1);
  });

  it('keeps no pitch for the sound of a compound clip', () => {
    const { store, snd } = staged();
    open(store);
    const before = store.root();
    ui().set({ selection: [snd], linkedSelection: false });
    cmd.setKeepPitch(false);
    expect(said()).toEqual([NO_PITCH_TO_KEEP]);
    expect(store.root()).toBe(before);
    vi.mocked(toast).mockClear();
    // Anything else that has no sound to keep is told what to select, as before.
    ui().set({ selection: ['a', snd] });
    cmd.setKeepPitch(false);
    expect(said()).toEqual(['Select a sound clip to keep its pitch.']);
  });

  it('brings the first in the pool of several files that were imported into view', async () => {
    const { session } = open(staged().store);
    // As the pool has them: the newest first, and those of one moment by their name.
    const made = [
      { id: 'old', name: 'a.mp4', createdAt: 1 },
      { id: 'second', name: 'c.mp4', createdAt: 2 },
      { id: 'first', name: 'b.mp4', createdAt: 2 },
    ];
    Object.assign(session, { importFiles: async () => made, canProxy: () => false });
    ui().set({ revealAsset: null });
    await cmd.importFiles([new File([], 'a.mp4')]);
    expect(ui().revealAsset).toEqual({ id: 'first', mark: false });
    // Files of which none could be read leave the pool where it is.
    Object.assign(session, { importFiles: async () => [] });
    ui().set({ revealAsset: null });
    await cmd.importFiles([new File([], 'a.mp4')]);
    expect(ui().revealAsset).toBeNull();
  });

  it('puts no file behind a compound clip', () => {
    const { store, pic, snd } = staged();
    open(store);
    const before = store.root();
    expect(replaceEdits(before, pic, before.assets.spare)).toEqual({
      edits: [],
      shortened: false,
      refused: 'This clip has no media to replace.',
    });
    cmd.replaceClip(pic, 'spare');
    cmd.replaceClip(snd, 'spare');
    expect(said()).toEqual(Array(2).fill('This clip has no media to replace.'));
    expect(store.root()).toBe(before);
  });

  it('finds no file to match or to reveal for a compound clip', () => {
    const { store, pic, snd } = staged();
    open(store, { frame: 230 });
    cmd.matchFrame(pic);
    cmd.revealInPool(pic);
    expect(said()).toEqual(['That clip has no media to match.', 'That clip has no media in the pool.']);
    expect(ui().sourceAsset).toBeNull();
    vi.mocked(toast).mockClear();

    // Asked for by the key or from the palette, with it under the playhead and then selected.
    cmd.matchFrame();
    cmd.revealInPool();
    ui().select([pic, snd]);
    cmd.matchFrame();
    cmd.revealInPool();
    expect(said()).toEqual(Array(4).fill(NO_FILE_OF_ITS_OWN));
    expect(ui().sourceAsset).toBeNull();
    vi.mocked(toast).mockClear();

    // A clip that is selected somewhere else is not the one under the playhead. A title that is
    // selected there is, and a compound clip that is switched off is not to be seen.
    const over = makeClip('text', 'v2', { id: 'over', start: 225, duration: 20 });
    store.commit([{ op: 'addClip', clip: over }]);
    ui().select(['cap']);
    cmd.matchFrame();
    ui().select(['over']);
    cmd.matchFrame();
    ui().select([]);
    store.commit([pic, snd].map((id) => ({ op: 'updateClip', id, patch: { enabled: false } })));
    cmd.matchFrame();
    // Nor is one whose track is hidden.
    store.commit([
      { op: 'updateClip', id: pic, patch: { enabled: true } },
      { op: 'updateTrack', id: store.get().clips[pic].trackId, patch: { hidden: true } },
    ]);
    cmd.matchFrame();
    const toMatch = 'Put the playhead on a clip to match its frame.';
    expect(said()).toEqual([NO_FILE_OF_ITS_OWN, toMatch, toMatch, toMatch]);
    vi.mocked(toast).mockClear();

    // With nothing there at all, it is still said what to do.
    ui().select([]);
    cmd.seek(5000);
    cmd.matchFrame();
    cmd.revealInPool();
    expect(said()).toEqual([
      'Put the playhead on a clip to match its frame.',
      'Select a clip to find its media in the pool.',
    ]);
  });

  it('puts an effect on the picture of a compound clip and not on its sound', () => {
    const { store, pic, snd } = staged();
    open(store);
    ui().select([pic, snd]);
    cmd.applyEffect('invert');
    expect(store.get().clips[pic].effects.map((e) => e.type)).toEqual(['invert']);
    expect(store.get().clips[snd].effects).toEqual([]);
  });

  it('puts a LUT on the picture of a compound clip and not on its sound', () => {
    const { store, pic, snd } = staged();
    open(store);
    ui().select([pic, snd]);
    cmd.applyLut('lut');
    expect(store.get().clips[pic].grade).toMatchObject({ lutId: 'lut', enabled: true });
    expect(store.get().clips[snd].grade).toBeNull();
  });

  it('puts a LUT on the clip it was imported for, whichever timeline is open by then', () => {
    const { store, seq, pic } = staged();
    open(store);
    ui().select([]);
    cmd.openSequence(seq);
    expect(store.looking()).toBe(seq);
    cmd.applyLut('lut', pic);
    expect(store.root().clips[pic].grade).toMatchObject({ lutId: 'lut', enabled: true });
    expect(store.looking()).toBe(seq);
    const before = store.root();
    cmd.applyLut('lut', 'gone');
    expect(store.root()).toBe(before);
    cmd.applyLut('lut', ['gone', 'gone too']);
    expect(store.root()).toBe(before);
    expect(said()).toEqual([]);
  });

  it('leaves a grade bypassed that is, for the clip a LUT was imported for', () => {
    const { store, seq, pic } = staged();
    const off = { ...DEFAULT_GRADE, exposure: 1, enabled: false };
    store.commit([
      { op: 'updateClip', id: 'a', patch: { grade: off } },
      { op: 'updateClip', id: pic, patch: { grade: off } },
    ]);
    open(store);
    ui().select(['a']);
    cmd.applyLut('lut', 'a');
    expect(store.get().clips.a.grade).toEqual({ ...off, lutId: 'lut' });
    // Several are named at once by the Colour panel.
    cmd.applyLut('other', ['a', pic]);
    expect(['a', pic].map((id) => store.get().clips[id].grade?.lutId)).toEqual(['other', 'other']);
    cmd.applyLut('lut', 'a');
    // Also from another timeline than the one the clip is on.
    cmd.openSequence(seq);
    cmd.applyLut('lut', pic);
    expect(store.root().clips[pic].grade).toEqual({ ...off, lutId: 'lut' });
    // Put on whatever is selected, it is to be seen.
    cmd.backToParent();
    ui().select(['a']);
    cmd.applyLut('lut');
    expect(store.get().clips.a.grade).toEqual({ ...off, lutId: 'lut', enabled: true });
  });

  it('measures no loudness for the sound of a compound clip', async () => {
    const { store, snd } = staged();
    open(store);
    const before = store.root();
    ui().set({ selection: [snd], linkedSelection: false });
    await cmd.normalizeLoudness();
    expect(said()).toEqual([NO_FILE_OF_ITS_OWN]);
    expect(store.root()).toBe(before);
    vi.mocked(toast).mockClear();
    ui().set({ selection: [] });
    await cmd.normalizeLoudness();
    expect(said()).toEqual(['Select one or more audio clips to normalise.']);
  });

  it('cuts a compound clip and pastes it back as a clip of the same compound clip', () => {
    const { store, seq, pic, snd } = staged();
    const { player } = open(store, { frame: 0 });
    ui().select([pic, snd]);
    cmd.cut();
    expect(usesOf(store.root(), seq)).toBe(0);
    // What it shows is still in the library while nothing shows it.
    expect(clipsOf(store, seq)).toHaveLength(4);
    player.seek(100);
    cmd.paste();
    expect(usesOf(store.root(), seq)).toBe(1);
    expect(ui().selection.map((id) => store.get().clips[id].seqId)).toEqual([seq, seq]);
  });

  it('marks the length of a compound clip as the range', () => {
    const { store, pic } = staged();
    const { player } = open(store);
    ui().select([pic]);
    cmd.markClip();
    expect(player.range).toEqual({ in: 200, out: 320 });
  });

  it('splits, moves and deletes a compound clip like any clip', () => {
    const { store, seq, pic, snd } = staged();
    open(store, { frame: 250 });
    ui().select([pic, snd]);
    cmd.split();
    expect(instancesOf(store.root(), seq)).toHaveLength(4);
    expect(usesOf(store.root(), seq)).toBe(2);
    cmd.selectAll();
    expect(ui().selection).toHaveLength(Object.keys(store.get().clips).length);
    ui().select([pic, snd]);
    cmd.nudge(-10);
    expect(store.get().clips[pic].start).toBe(190);
    expect(store.get().clips[snd].start).toBe(190);
    cmd.delete();
    expect(store.get().clips[pic]).toBeUndefined();
    expect(usesOf(store.root(), seq)).toBe(1);
    // The compound clip itself is still in the library with everything in it.
    expect(clipsOf(store, seq)).toHaveLength(4);
  });

  it('says so when there is nothing under the green line to split', () => {
    const { store } = staged();
    open(store, { frame: 5000 });
    const before = store.get();
    cmd.split();
    expect(said()).toEqual(['There is nothing to cut at the green line.']);
    expect(store.get()).toBe(before);
  });

  it('steps through no markers inside a compound clip', () => {
    const { store, seq } = staged();
    const { player } = open(store, { frame: 230 });
    store.commit([
      { op: 'setMarker', marker: { id: 'm', frame: 300, name: 'Here', color: '#fff', note: '' } },
    ]);
    cmd.openSequence(seq);
    const at = player.frame;
    cmd.goToMarker(1);
    expect(said()).toEqual([MARKERS_ON_MAIN]);
    expect(player.frame).toBe(at);
    // Choosing the marker itself goes back to the main timeline, and there to it.
    cmd.seekMain(300);
    expect(store.looking()).toBe(MAIN);
    expect(player.frame).toBe(300);
  });
});

describe('which clips are one compound clip', () => {
  it('takes a picture, a sound, or the two linked, and nothing besides', () => {
    const { store, seq, pic, snd } = staged();
    const p = store.root();
    expect(onlyCompound(p, [pic])?.id).toBe(pic);
    expect(onlyCompound(p, [snd])?.id).toBe(snd);
    expect(onlyCompound(p, [snd, pic])?.id).toBe(pic);
    expect(onlyCompound(p, [])).toBeNull();
    expect(onlyCompound(p, ['a'])).toBeNull();
    expect(onlyCompound(p, [pic, 'a'])).toBeNull();
    expect(onlyCompound(p, [pic, 'nope'])).toBeNull();
    const second = another(store, seq, 600);
    expect(onlyCompound(store.root(), [pic, snd, ...second])).toBeNull();
  });

  it('counts a linked picture and sound as one use', () => {
    const { store, seq, pic, snd } = staged();
    expect(usesOf(store.root(), seq)).toBe(1);
    another(store, seq, 600);
    expect(usesOf(store.root(), seq)).toBe(2);
    store.commit([
      { op: 'updateClip', id: pic, patch: { linkId: null } },
      { op: 'updateClip', id: snd, patch: { linkId: null } },
    ]);
    expect(usesOf(store.root(), seq)).toBe(3);
    expect(usesOf(store.root(), 'gone')).toBe(0);
    expect(usesOf(store.root(), MAIN)).toBe(0);
  });
});

describe('following someone', () => {
  const host = (store: ProjectStore, player: Transport): SequenceHost => ({ store, player });

  it('opens the compound clip they have open before going to their playhead', () => {
    const { store, seq } = staged();
    const player = transport(100);
    player.playing = true;
    expect(goToPeer(host(store, player), { seq, playhead: 250 })).toBe(true);
    expect(store.looking()).toBe(seq);
    expect(ui().seqPath.map((l) => [l.seq, l.via])).toEqual([[seq, null]]);
    expect(player.frame).toBe(250);
    expect(player.playing).toBe(false);

    // They go back to the main timeline: so does whoever follows.
    expect(goToPeer(host(store, player), { playhead: 40 })).toBe(true);
    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    expect(player.frame).toBe(40);
  });

  it('stays where it is while their timeline is not here yet', () => {
    const { store } = staged();
    const player = transport(100);
    expect(goToPeer(host(store, player), { seq: 'not-yet', playhead: 250 })).toBe(false);
    expect(store.looking()).toBe(MAIN);
    expect(player.frame).toBe(100);
  });

  it('leaves a playhead alone that is where theirs is', () => {
    const { store } = staged();
    const player = transport(100);
    player.playing = true;
    expect(goToPeer(host(store, player), { playhead: 100.4 })).toBe(true);
    expect(player.playing).toBe(true);
    expect(player.frame).toBe(100);
  });

  it('follows only someone who is there', () => {
    const { store } = staged();
    open(store, { peers: [{ clientId: 7, playhead: 10 }] });
    cmd.follow(8);
    expect(ui().following).toBeNull();
    cmd.follow(7);
    expect(ui().following).toBe(7);
    cmd.follow(null);
    expect(ui().following).toBeNull();
  });
});
