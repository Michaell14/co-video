/** The way into the open compound clip: which parts of it the row above the ruler has room to name, and the words for the way back. */

/** One step out, to the timeline the open compound clip was opened from: what the key U does. */
export const TO_OUTSIDE = 'Back to the timeline outside';
/** All the way out. */
export const TO_MAIN = 'Back to the main timeline';

/** A part that is named, by its place on the way, or the ones left out between two that are. */
export type CrumbPart = { kind: 'part'; at: number } | { kind: 'more'; hidden: number[] };

/** The most parts that are all named. A longer way shows where it begins and its last steps. */
const MOST = 5;
const LAST_STEPS = 3;

/** What to show of a way with `count` parts, the main timeline first and the open one last. */
export function crumbsShown(count: number): CrumbPart[] {
  const at = Array.from({ length: count }, (_, i) => i);
  const part = (i: number): CrumbPart => ({ kind: 'part', at: i });
  if (count <= MOST) return at.map(part);
  return [
    part(0),
    { kind: 'more', hidden: at.slice(1, count - LAST_STEPS) },
    ...at.slice(count - LAST_STEPS).map(part),
  ];
}
