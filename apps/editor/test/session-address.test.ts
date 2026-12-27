/** What a session knows of the address at which others reach the server of its project. */
import { ProjectStore } from '@tandem/core';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { Session } from '../src/session/session';
import type { SyncStatus } from '../src/session/sync';

const YESTERDAY = 'https://quiet-lake.example';

/** As much of a session as hears of its rooms, connected or not. */
function open(status: SyncStatus) {
  const session = Object.assign(Object.create(Session.prototype) as object, {
    meta: { status, synced: status === 'connected', publicUrl: YESTERDAY },
    store: new ProjectStore(new Y.Doc()),
    listeners: new Set(),
    turnedDown: new Set(),
    waiting: new Set(),
    unwritten: new Set(),
  }) as unknown as {
    onRoomStatus(kind: 'project' | 'review', status: SyncStatus): void;
    meta: { status: SyncStatus; publicUrl: string | null };
  };
  return session;
}

describe('the address a server gives to others', () => {
  it('is not known any more once the connection is lost: it can be another when the server is back', () => {
    const session = open('connected');
    session.onRoomStatus('review', 'offline');
    expect(session.meta.publicUrl).toBe(YESTERDAY);
    session.onRoomStatus('project', 'offline');
    session.onRoomStatus('project', 'connecting');
    session.onRoomStatus('project', 'connected');
    // Taken for the one it has now, it would make the new links look like the ones that are of no use.
    expect(session.meta).toMatchObject({ status: 'connected', publicUrl: null });
  });

  it('is kept when the server said it before the first connection was open', () => {
    const session = open('offline');
    session.onRoomStatus('project', 'connecting');
    session.onRoomStatus('project', 'connected');
    expect(session.meta.publicUrl).toBe(YESTERDAY);
  });
});
