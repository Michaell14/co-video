/**
 * Trying a look on: while the pointer rests on its tile, or the keyboard is on it, the viewer shows
 * the clips with it. It is seen on this screen only and nothing is written, so whoever may only look
 * can do it as well.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { ID } from '@tandem/core';
import type { Player } from '@tandem/engine';
import { usePlayer, useSession } from '../../session/hooks';
import { useUI } from '../../state/ui';
import { useDrag } from '../../ui/dnd';
import { usingKeyboard } from '../../ui/layers';

/** How long the pointer has to be on a tile, in milliseconds: one that only passes changes nothing. */
const POINTER_REST = 120;
/** The same for the keyboard, which goes over the tiles one after the other. */
const KEYBOARD_REST = 250;
/** From one tile to the next there is a gap. The picture must not go back and forth over it. */
const GAP = 90;

/** Where the pointer was moved to last, or null once its wheel has moved the tiles instead. */
let pointer: { x: number; y: number } | null = null;
if (typeof window !== 'undefined') {
  const watch = { capture: true, passive: true };
  window.addEventListener('pointermove', (e) => (pointer = { x: e.screenX, y: e.screenY }), watch);
  window.addEventListener('wheel', () => (pointer = null), watch);
}
/**
 * Whether a tile has come under a pointer that rests, and not the pointer onto a tile: somebody types
 * into the search, and other tiles take the places of those that were there.
 */
const resting = (e: React.PointerEvent): boolean => e.screenX === pointer?.x && e.screenY === pointer.y;

export interface Trial {
  /** The look that is tried on, or null for the clips without one. */
  look: string | null;
  /** One of the clips is in the frame. Where none is, there is nothing to be seen of the look. */
  seen: boolean;
}

let trial: Trial | null = null;
const listeners = new Set<() => void>();
function setTrial(next: Trial | null): void {
  if (trial === next) return;
  trial = next;
  for (const listener of listeners) listener();
}

/** What is being tried on, for the viewer to name it. */
export const useTrial = (): Trial | null =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => trial,
  );

/**
 * What makes a tile try its look on `clips`, and `end` to have it over at once. A trial goes on over
 * another set of clips when the playhead comes to them, and is over when somebody selects something
 * else, opens another timeline or the source monitor, begins to drag, presses Escape, or trims a cut
 * and is shown the two pictures beside it.
 */
export function useTryingOn(
  clips: readonly ID[],
  seen: boolean,
  /** The look all of them show already: there is nothing to try about it. */
  has: string | null | undefined,
) {
  const session = useSession();
  const player = usePlayer();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const on = useRef<{ player: Player; look: string | null } | null>(null);
  const target = useRef({ clips, seen, has });
  target.current = { clips, seen, has };

  const end = useCallback((): void => {
    clearTimeout(timer.current);
    if (!on.current) return;
    on.current.player.endTry();
    on.current = null;
    setTrial(null);
  }, []);

  const show = useCallback(
    (look: string | null): void => {
      const { clips: ids, seen: there, has: own } = target.current;
      const { sourceAsset, pair } = useUI.getState();
      if (!player || !ids.length || look === own || sourceAsset || pair) return end();
      player.tryLook(ids, look);
      on.current = { player, look };
      setTrial({ look, seen: there });
    },
    [player, end],
  );

  const begin = useCallback(
    (look: string | null, rest: number): void => {
      clearTimeout(timer.current);
      if (on.current) show(look);
      else timer.current = setTimeout(() => show(look), rest);
    },
    [show],
  );
  const leave = useCallback((): void => {
    clearTimeout(timer.current);
    if (on.current) timer.current = setTimeout(end, GAP);
  }, [end]);

  // The playhead has come to another clip, or somebody has cut the one there was.
  const key = clips.join(' ');
  useEffect(() => {
    if (on.current) show(on.current.look);
  }, [key, seen, show]);

  useEffect(() => {
    const offs = [
      useUI.subscribe((ui, was) => {
        if (
          ui.selection !== was.selection ||
          ui.seqPath !== was.seqPath ||
          ui.sourceAsset !== was.sourceAsset ||
          ui.pair !== was.pair
        )
          end();
      }),
      useDrag.subscribe(({ payload }) => payload && end()),
    ];
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !on.current) return;
      // That is all this press does. Passed on, it would let go of the selection as well.
      e.preventDefault();
      e.stopPropagation();
      end();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      for (const off of offs) off();
      window.removeEventListener('keydown', onKey, true);
    };
  }, [end]);
  // Another project, another player, or the tab is closed.
  useEffect(() => end, [end, session, player]);

  const tried = (look: string | null) => ({
    onPointerEnter: (e: React.PointerEvent): void => {
      if (e.pointerType === 'mouse' && !e.buttons && !resting(e)) begin(look, POINTER_REST);
    },
    onPointerLeave: leave,
    onFocus: (): void => {
      if (usingKeyboard()) begin(look, KEYBOARD_REST);
    },
    onBlur: leave,
  });
  return { tried, end };
}
