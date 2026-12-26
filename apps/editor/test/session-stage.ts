/** A session that is a store and a playhead, for tests of the commands of the timeline. */
import {
  keptPlayhead,
  playheadLimit,
  ReviewStore,
  type MarkedRange,
  type ProjectStore,
  type Role,
} from '@tandem/core';
import { setCurrentSession } from '../src/session/hooks';
import type { Session } from '../src/session/session';
import { mayEdit } from '../src/state/access';

/** A session with a store, a playhead that keeps to the rules of the player's own, and a marked range. */
export function open(store: ProjectStore, frame = 0, role: Role = 'owner') {
  const player = {
    frame,
    range: null,
    getFrame: () => player.frame,
    getState: () => ({ range: player.range, playing: false }),
    getProject: () => store.get(),
    seek: (f: number): void => {
      player.frame = Math.max(0, Math.min(Math.round(f), playheadLimit(store.get())));
    },
    setRange: (range: MarkedRange | null) => void (player.range = range),
    pause: () => {},
  } as { frame: number; range: MarkedRange | null; getFrame(): number; pause(): void } & Record<
    string,
    unknown
  >;
  let was = store.get();
  store.subscribe(() => {
    player.frame = keptPlayhead(was, store.get(), player.frame);
    was = store.get();
  });
  const meta = { role, newer: false, shared: false };
  setCurrentSession({
    id: 'stage',
    doc: store.doc,
    store,
    review: new ReviewStore(),
    player,
    players: () => [player],
    hush: () => player.pause(),
    getMeta: () => meta,
    get canEdit() {
      return mayEdit(meta);
    },
    peers: { get: () => [] },
  } as unknown as Session);
  return player;
}
