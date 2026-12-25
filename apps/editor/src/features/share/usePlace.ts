import { useEffect, useState } from 'react';
import { ownServer } from '../../session/ownServer';
import { publishPlace, type PlaceState } from '../../session/place';

/**
 * Where a project would be shared from here, for a screen without an open project (an open one has
 * it in `useSessionMeta`). `null` until that is known. Looked up once, and again as this browser is
 * connected to a server or lets go of one, in this tab or another.
 */
export function usePlace(): PlaceState | null {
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
  return state;
}
