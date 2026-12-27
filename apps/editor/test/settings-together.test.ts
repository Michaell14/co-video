/** A control sets the one setting it is for, on what the project holds and not on what is drawn. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { DEFAULT_EQ, DEFAULT_GRADE, DEFAULT_TEXT, type ProjectStore, type Track } from '@tandem/core';
import { setCurrentSession } from '../src/session/hooks';
import { Session } from '../src/session/session';
import { patchClips, patchTrack, withParts } from '../src/state/props';
import { staged } from './compound-stage';

function open(store: ProjectStore, canEdit = true): void {
  const session = { store, canEdit, getMeta: () => ({ role: canEdit ? 'owner' : 'viewer' }) };
  setCurrentSession(session as unknown as Session);
}

afterEach(() => setCurrentSession(null));

describe('laying parts over a value', () => {
  it('changes what is named, however deep it is, and leaves the rest the very same', () => {
    const next = withParts(DEFAULT_TEXT, { size: 0.2, stroke: { width: 0.1 } });
    expect(next).toEqual({ ...DEFAULT_TEXT, size: 0.2, stroke: { ...DEFAULT_TEXT.stroke, width: 0.1 } });
    expect(next.shadow).toBe(DEFAULT_TEXT.shadow);
    expect(DEFAULT_TEXT.stroke.width).not.toBe(0.1);
  });

  it('takes a list for one value, and null for one as well', () => {
    const curve: [number, number][] = [
      [0, 0.2],
      [1, 1],
    ];
    const next = withParts(DEFAULT_GRADE, { curves: { r: curve }, lift: [0, 0, 0, 1], lutId: null });
    expect(next.curves).toEqual({ ...DEFAULT_GRADE.curves, r: curve });
    expect(next.curves.r).toBe(curve);
    expect(next.lift).toEqual([0, 0, 0, 1]);
    expect(withParts({ boxWidth: 0.5 as number | null }, { boxWidth: null })).toEqual({ boxWidth: null });
  });
});

describe('a control of a panel that is not drawn yet with what somebody else has changed', () => {
  it('leaves their setting of the same track alone', () => {
    const { store } = staged();
    open(store);
    const trackOf = (): Track => store.get().tracks.a1;
    const set = (parts: Partial<Track['eq'] & object>, merge = false): void =>
      patchTrack('a1', (now) => ({ eq: withParts(now.eq ?? DEFAULT_EQ, parts) }), merge);
    set({ low: 3 });
    set({ high: -2 });
    expect(trackOf().eq).toEqual({ ...DEFAULT_EQ, low: 3, high: -2 });
    // A step of its own for each, unless it goes on with a gesture.
    set({ high: -3 }, true);
    store.undo();
    expect(trackOf().eq).toEqual({ ...DEFAULT_EQ, low: 3 });
  });

  it('writes nothing for a track that is gone, and nothing for someone who may only look', () => {
    const { store } = staged();
    open(store);
    const before = Y.encodeStateVector(store.doc);
    patchTrack('gone', () => ({ volume: 1 }));
    open(store, false);
    patchTrack('a1', () => ({ volume: 1 }));
    patchClips(['a'], { opacity: 0.1 });
    expect(Y.encodeStateVector(store.doc)).toEqual(before);
  });
});

describe('the project of a session', () => {
  it('is told each time it is connected, for the server may be another one than before', () => {
    const connectedAnew = vi.fn<() => void>();
    const session = Object.assign(Object.create(Session.prototype) as object, {
      store: { connectedAnew },
      turnedDown: new Map(),
      waiting: new Set(),
      unwritten: new Set(),
      meta: {},
      setMeta: () => {},
    }) as unknown as { onRoomStatus(kind: string, status: string): void };
    session.onRoomStatus('project', 'connecting');
    session.onRoomStatus('review', 'connected');
    expect(connectedAnew).not.toHaveBeenCalled();
    session.onRoomStatus('project', 'connected');
    session.onRoomStatus('project', 'connecting');
    session.onRoomStatus('project', 'connected');
    expect(connectedAnew).toHaveBeenCalledTimes(2);
  });
});
