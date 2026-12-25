import { useEffect, useState } from 'react';
import { ownServer } from '../../session/ownServer';
import { publishPlace, type PlaceState } from '../../session/place';

/** How often a server that somebody is waiting for is looked for, as in an open project. */
const LOOK_AGAIN_MS = 3000;

/**
 * Where a project would be shared from here, for a screen without an open project (an open one has
 * it in `useSessionMeta`). `null` until that is known. Looked up once, and again as this browser is
 * connected to a server or lets go of one, in this tab or another. With `wait` it is looked for
 * until it is there, by a page that is on show; that never raises the browser's question.
 */
export function usePlace(wait = false): PlaceState | null {
  const [state, setState] = useState<PlaceState | null>(null);
  useEffect(() => {
    let left = false;
    let latest = 0;
    const look = (): void => {
      const turn = ++latest;
      void publishPlace(true).then((place) => {
        if (!left && turn === latest) setState(place.state);
      });
    };
    look();
    const forget = ownServer.subscribe(look);
    return () => {
      left = true;
      forget();
    };
  }, []);
  const waiting = wait && state !== null && state !== 'ready';
  useEffect(() => {
    if (!waiting) return;
    let left = false;
    const timer = setInterval(() => {
      if (document.hidden) return;
      void publishPlace(true).then((place) => !left && setState(place.state));
    }, LOOK_AGAIN_MS);
    return () => {
      left = true;
      clearInterval(timer);
    };
  }, [waiting]);
  return state;
}
