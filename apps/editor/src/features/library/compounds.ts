/** The compound clips of the project, as the media pool lists them. */
import { everySequence, MAIN, memoByRef, sequenceSpan, viewOf, type ID, type Project } from '@tandem/core';
import { shownOn, usesIn } from '../timeline/compoundChips';
import { insideOf, pictureIn, type Inside } from '../timeline/compoundLook';

/** What the list goes by: enough to say which compound clips there are, and in what order. */
export interface PoolCompound {
  seq: ID;
  name: string;
}

/** Every compound clip of the project, the newest first, as the files of the pool are. */
export function compoundsOf(p: Project): PoolCompound[] {
  return Object.values(everySequence(p))
    .filter((s) => s.id !== MAIN)
    .sort((a, b) => b.createdAt - a.createdAt || a.name.localeCompare(b.name))
    .map((s) => ({ seq: s.id, name: s.name }));
}

type Sequences = ReturnType<typeof everySequence>;

/** The sequences that `from` leads to, through its own clips and those inside them, with itself. */
function reachedFrom(all: Sequences, from: readonly ID[]): ReadonlySet<ID> {
  const seen = new Set<ID>(from);
  for (const seq of seen)
    if (Object.hasOwn(all, seq)) for (const shown of shownOn(all[seq].clips).keys()) seen.add(shown);
  return seen;
}

/** The ones that are in use: the main timeline leads to them. */
const inUse = memoByRef((all: Sequences) => reachedFrom(all, [MAIN]));

/**
 * How many clips show a compound clip, counted as `usesOf` does. 0 as well for one that is only
 * shown inside others that nothing shows: it is as unused as they are, and goes with them.
 */
export const timesUsed = (p: Project, seq: ID): number =>
  inUse(everySequence(p)).has(seq) ? usesIn(p, seq) : 0;

/**
 * Whether there is a compound clip to delete as unused: one that nothing shows, and that is
 * neither open (`open` has those that are, by their sequences) nor inside one that is.
 */
export function hasUnused(p: Project, open: readonly ID[]): boolean {
  const all = everySequence(p);
  const used = inUse(all);
  const unused = Object.keys(all).filter((seq) => !used.has(seq));
  if (!unused.length || !open.length) return unused.length > 0;
  const kept = reachedFrom(all, open);
  return unused.some((seq) => !kept.has(seq));
}

/** The words for it. */
export const usesText = (uses: number): string =>
  uses === 0 ? 'Unused' : uses === 1 ? 'Used once' : `Used ${uses} times`;

/** Where in its length a compound clip is looked at for its picture, one place after the other. */
const LOOK_AT = [0, 0.25, 0.5, 0.75];

const posters = new WeakMap<Inside, { assets: Project['assets']; picture: string | null }>();

/**
 * The picture a compound clip goes by: the poster of the film or the still that is seen first in
 * it. Null for one that has none, of titles or of sound alone. It is looked for again when
 * something inside has changed, or a file of the pool, and not with every edit elsewhere.
 */
export function posterOf(p: Project, seq: ID): string | null {
  const inside = insideOf(p, seq);
  const known = posters.get(inside);
  if (known && known.assets === p.assets) return known.picture;
  const span = sequenceSpan(p, seq);
  let picture: string | null = null;
  if (span) {
    const view = viewOf(p, seq);
    for (const part of LOOK_AT) {
      const found = pictureIn(view, Math.floor(span.start + (span.end - span.start) * part), 1);
      picture = found?.asset.thumb || null;
      if (picture) break;
    }
  }
  posters.set(inside, { assets: p.assets, picture });
  return picture;
}
