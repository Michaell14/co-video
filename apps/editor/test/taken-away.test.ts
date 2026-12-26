/** What a person is told when somebody else takes away what they have selected, hold or look at. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  MAIN,
  ProjectStore,
  deleteSequence,
  takeApart,
  isRefused,
  removeTrack,
  type ID,
  type PresenceNews,
  type PresenceState,
} from '@tandem/core';
import type { RemotePeer } from '../src/session/presence';
import { enterSequence, followSequences } from '../src/state/sequences';
import { lettingGo, NAME_WAIT_MS, TOGETHER_MOST_MS, TOGETHER_MS, watchTaken } from '../src/state/takenAway';
import { useUI } from '../src/state/ui';
import { setTimelineWidth } from '../src/state/view';
import { toast } from '../src/ui/core';
import * as strayKeys from '../src/ui/strayKeys';
import { compound, deck, hostOf, staged } from './compound-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();
const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => String(text));
/** Nothing more goes with what has gone: it is time to say so. */
const settle = (): void => void vi.advanceTimersByTime(TOGETHER_MS);
const fresh = {
  seqPath: [],
  selection: [],
  sourceAsset: null,
  poolSelection: [],
  selectedTransition: null,
  preview: null,
  ppf: 4,
  scrollX: 0,
};
const person = (name: string, clientId: number, more: Partial<PresenceState> = {}): RemotePeer => ({
  clientId,
  user: { id: name.toLowerCase(), name, color: '#4dabf7' },
  role: 'editor',
  playhead: 0,
  playing: false,
  selection: [],
  cursor: null,
  dragging: null,
  page: 'edit',
  ...more,
});

/**
 * Ada, and Bo, whose screen this is. What Ada does reaches Bo at once, and so does what she tells
 * with her presence, ahead of it, unless `slow` holds that back. With `way` as 'device' she is Bo
 * himself in another tab, and nobody is there to tell anything.
 */
function together({ slow = false, silent = false, self = 'bo', way = 'remote' } = {}) {
  const { store: ada, seq, pic } = staged();
  ada.commit([{ op: 'updateClip', id: 'a', patch: { name: 'dusk.mp4' } }]);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(ada.doc), 'remote');
  const bo = new ProjectStore(doc);
  const listeners = new Set<() => void>();
  let news: PresenceNews[] = [];
  let late: PresenceNews[] = [];
  let alone = false;
  const arrive = (): void => {
    news = [...news, ...late];
    late = [];
    for (const fn of Array.from(listeners)) fn();
  };
  const tell = (item: PresenceNews): void => {
    late.push(item);
    if (!slow) arrive();
  };
  const took = vi.fn((ids: ID[]) => {
    if (!silent) tell({ id: `n${took.mock.calls.length}`, kind: 'took', ids });
  });
  const none = { subscribe: () => () => {} };
  const host = {
    ...hostOf(bo, deck(230)),
    doc,
    store: bo,
    canEdit: true,
    self: { id: self },
    isFromTab: (origin: unknown) => origin === 'device',
    took: vi.fn(),
    peers: {
      get: () => (way === 'device' ? [] : [person('Ada', 1, news.length ? { news } : {})]),
      subscribe: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)),
    },
  };
  const stops = [
    followSequences(host),
    watchTaken(host),
    watchTaken({
      ...hostOf(ada, deck(0)),
      doc: ada.doc,
      store: ada,
      self: { id: 'ada' },
      isFromTab: () => false,
      took,
      // What Bo has in hand, as Ada's screen has it from his presence.
      peers: { get: () => (alone ? [] : [person('Bo', 2, { selection: ui().selection })]), ...none },
    }),
  ];
  ada.doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') Y.applyUpdate(doc, update, way);
  });
  return {
    ada,
    bo,
    host,
    seq,
    pic,
    took,
    tell,
    arrive,
    /** What Ada told has been told for long enough. */
    forget: () => void (news = []),
    leave: () => void (alone = true),
    stop: () => stops.forEach((fn) => fn()),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  setTimelineWidth(800);
  ui().set(fresh);
  vi.stubGlobal('document', { activeElement: null });
  vi.stubGlobal('requestAnimationFrame', () => 0);
});
afterEach(() => {
  ui().set(fresh);
  vi.mocked(toast).mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('what somebody else takes away', () => {
  it('is said by name, when they had it in hand here, and only then', () => {
    const { ada, took, stop } = together();
    ui().set({ selection: ['a'] });
    // Nobody has the title in hand: neither side says a word.
    ada.commit([{ op: 'removeClip', id: 't' }]);
    expect(took).not.toHaveBeenCalled();
    ada.commit([{ op: 'removeClip', id: 'a' }]);
    expect(took).toHaveBeenCalledExactlyOnceWith(['a']);
    settle();
    expect(said()).toEqual(['Ada removed “dusk.mp4”.']);
    vi.advanceTimersByTime(5000);
    expect(said()).toHaveLength(1);
    // Undone, it is there again and still selected; taken away again, it is said again.
    ada.undo();
    expect(ui().selection).toEqual(['a']);
    ada.redo();
    settle();
    expect(said()).toHaveLength(2);
    stop();
    ada.undo();
    ada.redo();
    settle();
    expect(said()).toHaveLength(2);
  });

  it('is one notice for all that goes at once, and counts what has different names', () => {
    const { ada } = together();
    ui().set({ selection: ['a', 'cap'] });
    ada.commit([
      { op: 'removeClip', id: 'a' },
      { op: 'removeClip', id: 'cap' },
      { op: 'removeClip', id: 't' },
    ]);
    settle();
    expect(said()).toEqual(['Ada removed 2 clips you had selected.']);
  });

  it('is one notice for ten changes in a second, and does not wait for ever for more', () => {
    const { ada } = together();
    const ids = Array.from({ length: 30 }, (_, i) => `s${i}`);
    ada.commit(
      ids.map((id, i) => ({
        op: 'addClip',
        clip: { ...ada.get().clips.a, id, name: id, start: 2000 + 100 * i },
      })),
    );
    ui().set({ selection: ids });
    for (const id of ids.slice(0, 10)) {
      ada.commit([{ op: 'removeClip', id }]);
      vi.advanceTimersByTime(90);
    }
    settle();
    expect(said()).toEqual(['Ada removed 10 clips you had selected.']);
    vi.mocked(toast).mockClear();
    for (const id of ids.slice(10)) {
      ada.commit([{ op: 'removeClip', id }]);
      vi.advanceTimersByTime(200);
    }
    settle();
    expect(TOGETHER_MOST_MS).toBe(1000);
    expect(said()).toHaveLength(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is not said of what is back before a word was lost about it', () => {
    const { ada } = together();
    ui().set({ selection: ['a'] });
    ada.commit([{ op: 'removeClip', id: 'a' }]);
    ada.undo();
    vi.advanceTimersByTime(5000);
    expect(said()).toEqual([]);
  });

  it('says what became of most of it, and counts files as files', () => {
    const { ada } = together();
    ada.commit([{ op: 'addClip', clip: { ...ada.get().clips.a, id: 'a2', name: 'dawn.mp4', start: 3000 } }]);
    ui().set({ selection: ['a', 'cap', 'a2'] });
    ada.commit([{ op: 'removeClip', id: 'a' }]);
    compound(ada, ['cap', 'a2'], 'Words');
    settle();
    expect(said()).toEqual(['Ada put 2 clips you had selected inside “Words”.']);
    vi.mocked(toast).mockClear();

    ada.commit([{ op: 'addAsset', asset: { ...ada.get().assets.spare, id: 'more', name: 'more.mp4' } }]);
    ui().set({ selection: [], poolSelection: ['spare', 'more'] });
    for (const id of ['spare', 'more']) ada.commit([{ op: 'removeAsset', id }]);
    settle();
    expect(said()).toEqual(['Ada removed 2 files from the project.']);
  });

  it('says what became of a clip that is not lost, and leads to it', () => {
    const { ada, bo, host } = together();
    ui().set({ selection: ['cap'] });
    const made = compound(ada, ['cap'], 'Words').seq;
    settle();
    expect(said()).toEqual(['Ada put “Outside” inside “Words”.']);
    const action = vi.mocked(toast).mock.calls[0][2]!;
    expect(action.label).toBe('Show');
    action.run();
    expect(bo.looking()).toBe(made);
    expect(ui().selection).toEqual(['cap']);

    // And back onto the main timeline while they are inside.
    vi.mocked(toast).mockClear();
    ada.commit([{ op: 'updateClip', id: 'cap', patch: { trackId: 'v1' } }]);
    settle();
    const [text, , back] = vi.mocked(toast).mock.calls.find(([t]) => t.startsWith('Ada'))!;
    expect(text).toBe('Ada took “Outside” out of “Words”.');
    back!.run();
    expect(bo.looking()).toBe(MAIN);
    expect(host.player.getFrame()).toBe(bo.get().clips.cap.start);
  });

  it('is a compound clip taken apart when that is so, and its clips are there', () => {
    const { ada, bo, pic, seq } = together();
    const halves = Object.values(bo.get().clips).filter((c) => c.seqId === seq);
    expect(halves).toHaveLength(2);
    ui().set({ selection: halves.map((c) => c.id) });
    const apart = takeApart(ada.get(), pic);
    if (isRefused(apart)) throw new Error(apart.refused);
    ada.commit(apart.edits);
    settle();
    expect(said()).toEqual(['Ada took “Scene” apart.']);
    vi.mocked(toast).mock.calls[0][2]!.run();
    expect([...ui().selection].sort()).toEqual([...apart.created].sort());

    // Deleted as a whole it is removed.
    ada.undo();
    settle();
    vi.mocked(toast).mockClear();
    ui().set({ selection: halves.map((c) => c.id) });
    ada.commit(halves.map((c) => ({ op: 'removeClip' as const, id: c.id })));
    settle();
    expect(said()).toEqual(['Ada removed “Scene”.']);
  });

  it('is the track when that is what was removed, and the file that is being looked at', () => {
    const { ada } = together();
    ui().set({ selection: ['cap'], sourceAsset: 'spare' });
    ada.commit([{ op: 'removeTrack', id: 'v1' }]);
    settle();
    ada.commit([{ op: 'removeAsset', id: 'spare' }]);
    settle();
    expect(said()).toEqual([
      'Ada removed the track of “Outside”.',
      'Ada removed “spare.mp4” from the project.',
    ]);
  });

  it('is not a file that a clip here still shows: that comes back, and is told of then', () => {
    const { ada, bo } = together();
    ui().set({ poolSelection: ['spare'] });
    // Ada cannot know yet that Bo has just placed it.
    bo.commit([{ op: 'addClip', clip: { ...bo.get().clips.a, id: 'new', assetId: 'spare', start: 5000 } }]);
    ada.commit([{ op: 'removeAsset', id: 'spare' }]);
    vi.advanceTimersByTime(5000);
    expect(said()).toEqual([]);
  });

  it('is left to what says that the whole compound clip was removed', () => {
    const { ada, host, seq, pic } = together();
    enterSequence(host, seq, pic);
    ui().set({ selection: ['t'] });
    ada.commit(deleteSequence(ada.get(), seq));
    vi.advanceTimersByTime(5000);
    expect(said()).toEqual(['Ada removed “Scene”. You are back on the main timeline.']);
  });

  it('is left to what says that the whole project was replaced', () => {
    const { ada } = together();
    const empty = { ...ada.root(), clips: {}, assets: {} };
    const hold = { ids: () => ['a'], letGo: vi.fn() };
    const stop = lettingGo(hold);
    ui().set({ selection: ['a', 'cap'], sourceAsset: 'spare' });
    ada.commit([{ op: 'removeClip', id: 'cap' }]);
    ada.replaceAll(empty);
    vi.advanceTimersByTime(5000);
    expect(said()).toEqual([]);
    expect(hold.letGo).toHaveBeenCalledOnce();
    stop();
    ada.undo();
    ada.commit([{ op: 'removeClip', id: 'a' }]);
    settle();
    expect(said()).toEqual(['Ada removed “dusk.mp4”.']);
  });

  it('is left to the field a title was being typed into', () => {
    const { ada } = together();
    vi.spyOn(strayKeys, 'lossIsTold').mockReturnValue(true);
    ui().set({ selection: ['cap'] });
    ada.commit([{ op: 'removeClip', id: 'cap' }]);
    vi.advanceTimersByTime(5000);
    expect(said()).toEqual([]);
  });

  it('waits a moment for a name that comes after it, and does without one that never comes', () => {
    const slow = together({ slow: true });
    ui().set({ selection: ['a'] });
    slow.ada.commit([{ op: 'removeClip', id: 'a' }]);
    expect(said()).toEqual([]);
    vi.advanceTimersByTime(NAME_WAIT_MS / 2);
    slow.arrive();
    expect(said()).toEqual(['Ada removed “dusk.mp4”.']);
    slow.stop();
    vi.mocked(toast).mockClear();

    const silent = together({ silent: true });
    silent.ada.commit([{ op: 'removeClip', id: 'a' }]);
    vi.advanceTimersByTime(NAME_WAIT_MS);
    expect(said()).toEqual(['Somebody removed “dusk.mp4”.']);
    silent.ada.undo();
    silent.ada.commit([{ op: 'removeClip', id: 'a' }]);
    // The project is left before the name is there: nothing is said in the next one.
    silent.stop();
    vi.advanceTimersByTime(5000);
    expect(said()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('has the name of whoever told it at the time, and not only for as long as it is told', () => {
    const { ada, forget } = together();
    ui().set({ selection: ['a'] });
    ada.commit([{ op: 'removeClip', id: 'a' }]);
    forget();
    settle();
    expect(said()).toEqual(['Ada removed “dusk.mp4”.']);
  });

  it('is told of nobody to nobody', () => {
    const { ada, took, leave } = together();
    ui().set({ selection: ['a'] });
    leave();
    ada.commit([
      { op: 'removeClip', id: 'a' },
      { op: 'removeAsset', id: 'spare' },
    ]);
    expect(took).not.toHaveBeenCalled();
  });

  it('is no riddle when it was oneself, in another tab', () => {
    const { ada } = together({ self: 'ada' });
    ui().set({ selection: ['a'] });
    ada.commit([{ op: 'removeClip', id: 'a' }]);
    settle();
    expect(said()).toEqual(['You removed “dusk.mp4” in another tab.']);
  });

  it('is no riddle either in a project that only this device has, where no presence says who', () => {
    const { ada } = together({ way: 'device' });
    ui().set({ selection: ['a'] });
    ada.commit([{ op: 'removeClip', id: 'a' }]);
    // There is no name to be waited for.
    settle();
    expect(said()).toEqual(['You removed “dusk.mp4” in another tab.']);
  });

  it('ends a drag that holds it, and no other', () => {
    const { ada } = together();
    const mine = { ids: () => ['a', 'cap'], letGo: vi.fn() };
    const other = { ids: () => ['b'], letGo: vi.fn() };
    const stops = [lettingGo(mine), lettingGo(other)];
    ui().set({ selection: ['a'] });
    ada.commit([{ op: 'updateClip', id: 'a', patch: { start: 700 } }]);
    expect(mine.letGo).not.toHaveBeenCalled();
    ada.commit([{ op: 'removeClip', id: 'cap' }]);
    expect(mine.letGo).toHaveBeenCalledOnce();
    expect(other.letGo).not.toHaveBeenCalled();
    stops.forEach((fn) => fn());
    ada.commit([{ op: 'removeClip', id: 'a' }]);
    expect(mine.letGo).toHaveBeenCalledOnce();
  });

  it('is nothing one takes away oneself', () => {
    const { bo, host } = together();
    ui().set({ selection: ['a'] });
    bo.commit([{ op: 'removeClip', id: 'a' }]);
    bo.undo();
    vi.advanceTimersByTime(5000);
    expect(said()).toEqual([]);
    expect(host.took).not.toHaveBeenCalled();
  });
});
