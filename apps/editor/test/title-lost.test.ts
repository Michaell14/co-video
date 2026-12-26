/** What is said of a title that went away from under someone who was typing into it. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAIN, deleteSequence, type PresenceNews, type ProjectStore, type Role } from '@tandem/core';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { LOCKED_TRACK } from '../src/state/commands';
import { whyTitleWent } from '../src/state/titleLost';
import { useUI } from '../src/state/ui';
import { compound, staged } from './compound-stage';

/** As much of a session as is asked: the project, what this person may do, and who else is there. */
function open(store: ProjectStore, role: Role = 'owner', newer = false, news?: PresenceNews[]) {
  const session = {
    store,
    canEdit: (role === 'owner' || role === 'editor') && !newer,
    getMeta: () => ({ role, newer }),
    peers: { get: () => [{ clientId: 7, user: { name: 'Ann' }, role: 'editor', playhead: 0, news }] },
  };
  setCurrentSession(session as unknown as Session);
}

const follow = (clientId: number | null) => useUI.getState().set({ following: clientId });

beforeEach(() => follow(null));
afterEach(() => {
  setCurrentSession(null);
  follow(null);
});

describe('why a title went', () => {
  it('is nothing for one that is where it was, and where no project is open', () => {
    const { store } = staged();
    expect(whyTitleWent('cap', MAIN)).toBeNull();
    open(store);
    expect(whyTitleWent('cap', MAIN)).toBeNull();
  });

  it('is that it was deleted, or its track', () => {
    const { store } = staged();
    open(store);
    store.commit([{ op: 'removeTrack', id: 'v1' }]);
    expect(store.hiddenClips().map((c) => c.id)).toContain('cap');
    expect(whyTitleWent('cap', MAIN)).toBe('The track of this title was removed.');
    store.undo();
    store.commit([{ op: 'removeClip', id: 'cap' }]);
    expect(whyTitleWent('cap', MAIN)).toBe('This title was removed.');
  });

  it('is the timeline it is on by now', () => {
    const { store, seq } = staged();
    open(store);
    compound(store, ['cap'], 'Words');
    expect(whyTitleWent('cap', MAIN)).toBe('This title is now inside “Words”.');
    // One that was typed into inside “Scene”, and is on the main timeline now.
    expect(whyTitleWent('a', seq)).toBe('This title is now on the main timeline.');
  });

  it('names whoever says that it was them', () => {
    const { store, seq } = staged();
    open(store, 'owner', false, [{ id: 'n', kind: 'took', ids: ['a', 'cap'] }]);
    compound(store, ['cap'], 'Words');
    expect(whyTitleWent('cap', MAIN)).toBe('Ann put this title inside “Words”.');
    expect(whyTitleWent('a', seq)).toBe('Ann put this title on the main timeline.');
    store.undo();
    store.commit([{ op: 'removeTrack', id: 'v1' }]);
    expect(whyTitleWent('cap', MAIN)).toBe('Ann removed the track of this title.');
    store.undo();
    store.commit([{ op: 'removeClip', id: 'cap' }]);
    expect(whyTitleWent('cap', MAIN)).toBe('Ann removed this title.');
    // Another title, and nobody has said a word about it.
    store.commit([{ op: 'removeClip', id: 'b' }]);
    expect(whyTitleWent('b', MAIN)).toBe('This title was removed.');
  });

  it('is left to what says that its compound clip was removed', () => {
    const { store, seq } = staged();
    open(store);
    store.look(seq);
    expect(whyTitleWent('t', seq)).toBeNull();
    store.commit(deleteSequence(store.get(), seq));
    expect(store.looking()).toBe(MAIN);
    expect(whyTitleWent('t', seq)).toBeNull();
  });

  it('is that whoever is followed went to another timeline, and nothing for going there oneself', () => {
    const { store, seq } = staged();
    open(store);
    store.look(seq);
    expect(whyTitleWent('cap', MAIN)).toBeNull();
    follow(7);
    expect(whyTitleWent('cap', MAIN)).toBe('You followed Ann to another timeline.');
    // Somebody who has left cannot be named.
    follow(8);
    expect(whyTitleWent('cap', MAIN)).toBeNull();
  });

  it('is that its track was locked, while it is still there to be seen', () => {
    const { store } = staged();
    open(store);
    store.commit([{ op: 'updateTrack', id: 'v1', patch: { locked: true } }]);
    expect(whyTitleWent('cap', MAIN)).toBe(LOCKED_TRACK);
  });

  it('is first of all that the person can no longer change anything', () => {
    const { store } = staged();
    open(store, 'viewer');
    expect(whyTitleWent('cap', MAIN)).toBe('You have view-only access to this project.');
    open(store, 'owner', true);
    expect(whyTitleWent('cap', MAIN)).toMatch(/newer version of Tandem/);
  });
});
