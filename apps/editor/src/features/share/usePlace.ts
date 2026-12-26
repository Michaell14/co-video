import { useEffect, useState } from 'react';
import { ownServer } from '../../session/ownServer';
import { publishPlace, type PlaceState } from '../../session/place';

/** How often a server that somebody is waiting for is looked for, as in an open project. */
const LOOK_AGAIN_MS = 3000;
/** The same for one that was there: a page that says so and stays open is to notice when it goes. */
const STILL_THERE_MS = 10_000;

/**
 * Where a project would be shared from here, for a screen without an open project (an open one has
 * it in `useSessionMeta`). `null` until that is known. Looked up once, and again as this browser is
 * connected to a server or lets go of one, in this tab or another. With `follow` a page that is on
 * show goes on looking, for as long as it is; that never raises the browser's question.
 */
export function usePlace(follow = false): PlaceState | null {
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
  const every = !follow || state === null ? null : state === 'ready' ? STILL_THERE_MS : LOOK_AGAIN_MS;
  useEffect(() => {
    if (every === null) return;
    let left = false;
    const look = (): void => {
      if (document.hidden) return;
      void publishPlace(true).then((place) => !left && setState(place.state));
    };
    const timer = setInterval(look, every);
    // Somebody who comes back to the page reads it at once.
    document.addEventListener('visibilitychange', look);
    return () => {
      left = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [every]);
  return state;
}
