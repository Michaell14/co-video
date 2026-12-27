/**
 * Where a panel was scrolled to when it went from the screen. A tab that is not open is not drawn,
 * and one that is opened again is to be found as it was left. Kept in memory, one place for each
 * panel, with what it showed then: another clip in the inspector begins at the top.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';

const places = new Map<string, { of: string; top: number }>();

/** The scrolling part of `panel`, which shows `of`. Put both of what is returned on it. */
export function usePlace<T extends HTMLElement>(
  panel: string,
  of: string,
): { ref: RefObject<T | null>; onScroll: () => void } {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const was = places.get(panel);
    if (ref.current && was?.of === of) ref.current.scrollTop = was.top;
    // Only as the panel comes: what it goes on to show then is scrolled as the person scrolls it.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { ref, onScroll: () => void places.set(panel, { of, top: ref.current?.scrollTop ?? 0 }) };
}
