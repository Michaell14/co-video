/**
 * A sequence is named by an id that comes from the shared document, from another person's
 * presence, or from whatever calls a command. A name that every object answers to (`constructor`,
 * `__proto__`, `toString`) is not the name of a compound clip: nothing opens, nothing is made,
 * renamed or deleted, and nothing throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN, ReviewStore, everySequence, type ProjectStore } from '@tandem/core';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { cmd } from '../src/state/commands';
import { enterSequence, goToPeer, usesOf, type SequenceHost } from '../src/state/sequences';
import { useUI } from '../src/state/ui';
import { setTimelineWidth } from '../src/state/view';
import { confirm } from '../src/ui/confirm';
import { toast } from '../src/ui/core';
import { deck, staged } from './compound-stage';

vi.mock('../src/ui/core', async (original) => ({
  ...(await original<typeof import('../src/ui/core')>()),
  toast: vi.fn(),
}));
vi.mock('../src/ui/confirm', () => ({ confirm: vi.fn() }));

const ui = () => useUI.getState();
const reset = () =>
  ui().set({ seqPath: [], selection: [], selectedTransition: null, preview: null, following: null });

const NAMES = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'prototype', ''];

function open(store: ProjectStore): SequenceHost {
  const meta = { role: 'owner', newer: false, shared: false };
  const player = { ...deck(230), pause: () => {}, getState: () => ({ range: null, playing: false }) };
  const session = {
    store,
    review: new ReviewStore(),
    player,
    getMeta: () => meta,
    canEdit: true,
    peers: { get: () => [] },
  } as unknown as Session;
  setCurrentSession(session);
  return session as unknown as SequenceHost;
}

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

describe('a name that is not a compound clip’s', () => {
  for (const name of NAMES) {
    it(`opens nothing and changes nothing: ${JSON.stringify(name)}`, async () => {
      const { store, pic } = staged();
      const host = open(store);
      const before = everySequence(store.root());
      const steps = store.canUndo;

      expect(enterSequence(host, name)).toBe(false);
      expect(enterSequence(host, name, pic)).toBe(false);
      cmd.openSequence(name);
      expect(goToPeer(host, { seq: name, playhead: 12 })).toBe(false);
      expect(usesOf(store.root(), name)).toBe(0);
      cmd.addCompound(name);
      expect(cmd.duplicateSequence(name)).toBeNull();
      cmd.renameSequence(name, 'Renamed');
      await cmd.deleteSequence(name);

      expect(vi.mocked(confirm)).not.toHaveBeenCalled();
      expect(ui().seqPath).toEqual([]);
      expect(store.looking()).toBe(MAIN);
      expect(everySequence(store.root())).toEqual(before);
      expect(Object.keys(store.root().sequences)).toHaveLength(2);
      expect(store.canUndo).toBe(steps);
    });
  }
});
