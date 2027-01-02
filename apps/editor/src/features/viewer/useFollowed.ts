import { useEffect, useRef } from 'react';
import { closedOff } from '@tandem/core';
import { usePeers, useSessionMeta } from '../../session/hooks';
import type { RemotePeer } from '../../session/presence';
import { useUI } from '../../state/ui';
import { toast } from '../../ui/core';

/** How long somebody who is followed and has gone is waited for. A page is loaded again in less. */
export const FOLLOW_WAIT_MS = 30_000;

export interface Followed {
  /** Who is followed, as they are or as they were last seen. */
  peer: RemotePeer;
  here: boolean;
  /** This person's own connection is what is missing. */
  offline: boolean;
}

/**
 * Who is followed. A connection has a number, and a person who loses theirs comes back with another
 * when they have loaded the page again. So it is the person that is stayed with: they are waited for
 * a while, and followed on wherever they turn up. Null when nobody is followed.
 */
export function useFollowed(): Followed | null {
  const peers = usePeers();
  const offline = useSessionMeta().status !== 'connected';
  const following = useUI((s) => s.following);
  const last = useRef<RemotePeer | null>(null);
  const now = following === null ? undefined : peers.find((p) => p.clientId === following);
  if (now) last.current = now;
  else if (last.current?.clientId !== following) last.current = null;
  const known = last.current;
  const elsewhere = known && !now ? peers.find((p) => p.user.id === known.user.id)?.clientId : undefined;
  const missing = following !== null && !now;

  useEffect(() => {
    if (!missing) return;
    const go = (to: number | null): void => useUI.getState().set({ following: to });
    // A number that was never anybody's.
    if (!known) go(null);
    else if (elsewhere !== undefined) go(elsewhere);
    // While nobody can be seen from here, nobody is known to have gone.
    if (!known || elsewhere !== undefined || offline) return;
    const timer = setTimeout(() => {
      go(null);
      toast(`Stopped following ${closedOff(known.user.name)}, who has left.`);
    }, FOLLOW_WAIT_MS);
    return () => clearTimeout(timer);
  }, [missing, known, elsewhere, offline]);

  return known && { peer: now ?? known, here: !!now, offline };
}
