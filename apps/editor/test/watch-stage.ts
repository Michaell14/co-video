/** A project whose clips have ids that say what they are, for the tests of what the screens call. */
import * as Y from 'yjs';
import {
  ASSET_DEFAULTS,
  makeClip,
  makeTrack,
  ProjectStore,
  type Clip,
  type ID,
  type Role,
  type Track,
} from '@tandem/core';
import type { Session } from '../src/session/session';
import { LOCKED, type WorkHost } from '../src/state/works';

/** What a session has is what is asked for. */
const ofSession: (s: Session) => WorkHost = (s) => s;
void ofSession;

export const track = (id: ID, order: number, init: Partial<Track> = {}): Track => ({
  ...makeTrack(id[0] === 'a' ? 'audio' : 'video', order),
  id,
  ...init,
});

export const clip = (id: ID, trackId: ID, start: number, end: number, init: Partial<Clip> = {}): Clip =>
  makeClip(init.type ?? (trackId[0] === 'a' ? 'audio' : 'video'), trackId, {
    id,
    ...(!init.type && { assetId: 'talk' }),
    start,
    duration: end - start,
    ...init,
  });

/** An open project of 1920 × 1080 at 30 frames a second, with a recording as large as that in it. */
export function stage(tracks: Track[], clips: Clip[], role: Role = 'owner') {
  const store = new ProjectStore(new Y.Doc());
  store.initIfEmpty({ width: 1920, height: 1080, fpsNum: 30, fpsDen: 1 });
  store.commit([
    ...Object.keys(store.get().tracks).map((id) => ({ op: 'removeTrack' as const, id })),
    ...tracks.map((t) => ({ op: 'addTrack' as const, track: t })),
    {
      op: 'addAsset',
      asset: {
        ...ASSET_DEFAULTS,
        id: 'talk',
        name: 'talk.mp4',
        kind: 'video',
        duration: 600,
        width: 1920,
        height: 1080,
        hasVideo: true,
        hasAudio: true,
      },
    },
    ...clips.map((c) => ({ op: 'addClip' as const, clip: c })),
  ]);
  store.undoManager.clear();
  const host = {
    store,
    getMeta: () => ({ role, newer: false }),
    /** The project now, and how many steps there are to undo. */
    get p() {
      return store.get();
    },
    get steps() {
      return store.undoManager.undoStack.length;
    },
  };
  return host;
}

export { LOCKED };
