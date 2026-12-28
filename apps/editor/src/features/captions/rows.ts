/**
 * A long list whose rows are not all of one height. Only the rows that are seen are in the page, each at
 * its place in the whole; the height of the others is guessed until they have been seen once. What is on
 * the screen stays where it is when a row above it turns out to be higher, or a new one comes in there.
 */
import { useCallback, useLayoutEffect, useMemo, useReducer, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { ID } from '@tandem/core';

/** How many rows are drawn above and below those that are seen. */
const SPARE = 6;

/** Where each row begins, and last where the list ends. */
export function topsOf(heights: readonly number[]): number[] {
  const tops = [0];
  for (const height of heights) tops.push(tops[tops.length - 1] + height);
  return tops;
}

/** The row that is at `y`, or the nearest one. */
export function rowAt(tops: readonly number[], y: number): number {
  let low = 0;
  let high = Math.max(0, tops.length - 2);
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (tops[middle] <= y) low = middle;
    else high = middle - 1;
  }
  return low;
}

interface Range {
  first: number;
  last: number;
}

/** `ids` are the rows, `guess` how high one is likely to be, and `kept` one that is drawn wherever it is. */
export function useRows(
  list: RefObject<HTMLElement | null>,
  ids: readonly ID[],
  guess: (index: number) => number,
  kept: ID | null,
) {
  const measured = useRef(new Map<ID, number>());
  const [version, again] = useReducer((n: number) => n + 1, 0);
  const [range, setRange] = useState<Range>({ first: 0, last: 2 * SPARE });
  const tops = useMemo(
    () => topsOf(ids.map((id, i) => measured.current.get(id) ?? guess(i))),
    [ids, version], // eslint-disable-line react-hooks/exhaustive-deps
  );
  /**
   * The row that stays where it is on the screen, and how far below the upper edge that is. Where the
   * list was scrolled to its end, that is where it stays.
   */
  const anchor = useRef<{ id: ID; y: number } | 'end' | null>(null);
  /** The row that was gone to last, until somebody scrolls: it is seen whole, however high it is. */
  const aimed = useRef<ID | null>(null);
  /** Where the list was put by this code. A scroll event that finds it there says nothing. */
  const own = useRef(-1);

  const now = useRef({ ids, tops, guess, kept });
  now.current = { ids, tops, guess, kept };

  /** Draw what is seen from here, and remember what is to stay there. */
  const look = useCallback((): void => {
    const el = list.current;
    const { ids, tops, kept } = now.current;
    if (!el || !ids.length) return;
    const [top, bottom] = [el.scrollTop, el.scrollTop + el.clientHeight];
    const first = rowAt(tops, top);
    const at = kept ? ids.indexOf(kept) : -1;
    const held = at >= 0 && tops[at] >= top && tops[at] < bottom;
    const stays = held ? at : first;
    const ended = !held && top > 0 && bottom >= el.scrollHeight - 1;
    anchor.current = ended ? 'end' : { id: ids[stays], y: tops[stays] - top };
    const next = { first: Math.max(0, first - SPARE), last: rowAt(tops, bottom) + SPARE };
    setRange((was) => (was.first === next.first && was.last === next.last ? was : next));
  }, [list]);

  const put = useCallback(
    (top: number): void => {
      const el = list.current;
      if (!el) return;
      el.scrollTop = top;
      own.current = el.scrollTop;
      look();
    },
    [list, look],
  );

  const reveal = useCallback(
    (id: ID, where: 'nearest' | 'middle' = 'nearest'): void => {
      const el = list.current;
      const { ids, tops } = now.current;
      const i = ids.indexOf(id);
      if (!el || i < 0) return;
      const [top, bottom, height] = [tops[i], tops[i + 1], el.clientHeight];
      const from = el.scrollTop;
      aimed.current = id;
      if (where === 'middle') put((top + bottom - height) / 2);
      else if (top < from) put(top);
      else if (bottom > from + height) put(bottom - height);
    },
    [list, put],
  );

  // The heights or the rows are others now.
  useLayoutEffect(() => {
    const kept = anchor.current;
    if (kept === 'end') put(tops[tops.length - 1]);
    else {
      const i = kept ? ids.indexOf(kept.id) : -1;
      if (kept && i >= 0) put(tops[i] - kept.y);
      else look();
    }
    if (aimed.current) reveal(aimed.current);
  }, [tops]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Measures the rows as they come and as they grow under the typing, before they are painted. */
  const observer = useMemo(() => {
    let width = 0;
    return new ResizeObserver((entries) => {
      let changed = false;
      for (const { target, contentRect, borderBoxSize } of entries) {
        const id = (target as HTMLElement).dataset.line;
        if (!id) {
          // In a list of another width the words break elsewhere.
          if (width && Math.abs(width - contentRect.width) > 1) measured.current.clear();
          changed = width !== contentRect.width;
          width = contentRect.width;
          continue;
        }
        const height = borderBoxSize[0].blockSize;
        const was = measured.current.get(id) ?? now.current.guess(now.current.ids.indexOf(id));
        measured.current.set(id, height);
        changed ||= Math.abs(was - height) > 0.5;
      }
      if (changed) flushSync(again);
    });
  }, []);
  useLayoutEffect(() => {
    if (list.current) observer.observe(list.current);
    return () => observer.disconnect();
  }, [list, observer]);

  const shown: number[] = [];
  const at = kept ? ids.indexOf(kept) : -1;
  const last = Math.min(range.last, ids.length - 1);
  if (at >= 0 && at < range.first) shown.push(at);
  for (let i = range.first; i <= last; i++) shown.push(i);
  if (at > last) shown.push(at);

  return {
    /** The rows to draw, in their order, and where each begins. */
    shown,
    tops,
    height: tops[tops.length - 1],
    observer,
    reveal,
    onScroll: (): void => {
      if (Math.abs((list.current?.scrollTop ?? 0) - own.current) >= 1) aimed.current = null;
      own.current = -1;
      look();
    },
  };
}
