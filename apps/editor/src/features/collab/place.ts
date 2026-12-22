/** Where the others are: which timeline of the project someone has open, and how that is said. */
import { MAIN, sequenceOf, type ID, type Project } from '@tandem/core';

/** What presence says of where someone is: the compound clip they have open, if they do. */
interface Somewhere {
  seq?: ID;
}

/**
 * The timeline someone has open. A compound clip that this project does not hold, or no longer
 * does, counts as the main timeline: that is where they are the moment they hear of it.
 */
export const timelineOf = (p: Project, { seq }: Somewhere): ID =>
  seq !== undefined && sequenceOf(p, seq) ? seq : MAIN;

/** The name of the compound clip someone has open. Null on the main timeline. */
export function openedBy(p: Project, who: Somewhere): string | null {
  const seq = timelineOf(p, who);
  return seq === MAIN ? null : (sequenceOf(p, seq)?.name ?? null);
}

/** The words that say so, after a person's name or a file's: ` in “Intro”`, or nothing on the main timeline. */
export const inside = (name: string | null | undefined): string => (name ? ` in “${name}”` : '');
