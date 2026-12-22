/** How far down its tracks each timeline is scrolled, while compound clips are gone into and left. */
import type { SeqLevel } from '../../state/ui';

/**
 * What to remember when the way into the open compound clip changes from `before` to `after`.
 * `tops` has how far down each timeline on the way is scrolled, the main one first; `top` is how
 * far the one that was open is, or null where that cannot be told. The timelines that are on both
 * ways keep theirs, and one that is gone into begins at the top, as does one that was open before
 * but on another way.
 */
export function keptTops(
  tops: readonly number[],
  before: readonly SeqLevel[],
  after: readonly SeqLevel[],
  top: number | null,
): number[] {
  const all = [...tops];
  if (top !== null) all[before.length] = top;
  let same = 0;
  while (same < before.length && same < after.length && before[same].seq === after[same].seq) same++;
  return Array.from({ length: after.length + 1 }, (_, i) => (i <= same ? (all[i] ?? 0) : 0));
}

/**
 * How far down to scroll a list that is `top` down and seen in `box`, for the thing at `at` to be
 * seen: no further than it takes, and not at all when a part of it is in view already.
 */
export function topAfter(
  top: number,
  box: { top: number; bottom: number },
  at: { top: number; bottom: number },
): number {
  if (at.bottom <= box.top) return top - (box.top - at.top);
  if (at.top >= box.bottom) return top + (at.bottom - box.bottom);
  return top;
}
