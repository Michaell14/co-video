/**
 * Undo that takes away the compound clip a person has open. The editor's watch on the open
 * timeline puts them back on the main timeline and says which compound clip went; undo itself has
 * nothing to add to that, whether or not the step changed anything on the main timeline.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN, ReviewStore, type ProjectStore } from '@tandem/core';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { cmd } from '../src/state/commands';
import { followSequences, removedNotice, type SequenceHost } from '../src/state/sequences';
import { useUI } from '../src/state/ui';
import { setTimelineWidth } from '../src/state/view';
import { toast } from '../src/ui/core';
import { deck, plain, staged, storeOf } from './compound-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));

const ui = () => useUI.getState();
const said = (): string[] => vi.mocked(toast).mock.calls.map(([text]) => String(text));
const reset = () => ui().set({ seqPath: [], selection: [], selectedTransition: null, preview: null });

/** A session that watches the open timeline as the editor does: after every change to the project. */
function open(store: ProjectStore): Session {
  const meta = { role: 'owner', newer: false, shared: false };
  const player = { ...deck(0), playing: false, pause: () => {} };
  const session = {
    store,
    review: new ReviewStore(),
    player: { ...player, getState: () => ({ range: null, playing: false }) },
    getMeta: () => meta,
    canEdit: true,
    peers: { get: () => [] },
  } as unknown as Session;
  setCurrentSession(session);
  store.subscribe(() => followSequences(session as unknown as SequenceHost));
  return session;
}

beforeEach(() => {
  setTimelineWidth(800);
  reset();
});
afterEach(() => {
  vi.mocked(toast).mockClear();
  setCurrentSession(null);
  reset();
});

describe('undo that removes the compound clip that is open', () => {
  it('says once which one went when the step had made it in the library alone', () => {
    const { store, seq } = staged();
    open(store);
    const copy = cmd.duplicateSequence(seq)!;
    const name = store.root().sequences[copy].name;
    cmd.openSequence(copy);
    expect(store.looking()).toBe(copy);
    vi.mocked(toast).mockClear();
    cmd.undo();
    expect(store.looking()).toBe(MAIN);
    expect(ui().seqPath).toEqual([]);
    expect(said()).toEqual([removedNotice(name)]);
  });

  it('says once which one went when the step had made it of clips on the main timeline', () => {
    const store = storeOf(plain());
    open(store);
    ui().select(['b', 'c']);
    cmd.makeCompound();
    const [seq] = Object.keys(store.root().sequences).filter((id) => id !== MAIN);
    const name = store.root().sequences[seq].name;
    cmd.openSequence(seq);
    vi.mocked(toast).mockClear();
    cmd.undo();
    expect(store.looking()).toBe(MAIN);
    expect(said()).toEqual([removedNotice(name)]);
    // And made again, nobody is inside it: redo says nothing of a change that is there to see.
    vi.mocked(toast).mockClear();
    cmd.redo();
    expect(said()).toEqual([]);
  });
});
