import { useCallback, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import type { Player } from '@tandem/engine';
import { useUI } from '../../state/ui';

/**
 * Whether two pictures stand side by side in the viewer (see `state/pair.ts`). It is true from the
 * moment both are there: until then the canvas still shows the one there was, in its own shape.
 *
 * Two pictures always fit into `stage`. A picture that was enlarged and moved about in it comes back
 * where it was, and that place has to be read while it is still there: when the player says that there
 * are two, before React draws them.
 */
export function usePaired(player: Player | null, stage: RefObject<HTMLElement | null>): boolean {
  const place = useRef<{ left: number; top: number } | null>(null);
  const subscribe = useCallback(
    (fn: () => void) =>
      player?.subscribe(() => {
        const el = stage.current;
        if (el && player.getState().paired) place.current ??= { left: el.scrollLeft, top: el.scrollTop };
        fn();
      }) ?? (() => {}),
    [player, stage],
  );
  const paired = useSyncExternalStore(subscribe, () => player?.getState().paired ?? false);
  useLayoutEffect(() => {
    if (paired || !place.current) return;
    stage.current?.scrollTo(place.current);
    place.current = null;
  }, [paired, stage]);
  return paired;
}

/**
 * What the two pictures are, each said in the corner of its own. In a narrow viewer the first word of
 * it is enough. Whoever cannot see the pictures hears by how much is trimmed instead.
 */
export function PairTitles() {
  const titles = useUI((s) => s.pair);
  if (!titles) return null;
  return (
    <div className="pair" aria-hidden="true">
      {titles.map((title) => {
        const [first, ...rest] = title.split(' ');
        return (
          <div key={title} className="pair__side">
            <span className="pair__title">
              {first}
              <span className="pair__more"> {rest.join(' ')}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}
