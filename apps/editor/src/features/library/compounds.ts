/** The compound clips of the project, as the media pool lists them. */
import {
  everySequence,
  MAIN,
  sequencesInUse,
  sequenceSpan,
  viewOf,
  type Clip,
  type ID,
  type Project,
} from '@tandem/core';
import { shownBy, usesOf } from '../../state/sequences';
import type { PoolSort } from '../../state/ui';
import { insideOf, pictureIn, type Inside } from '../timeline/compoundLook';
import { byName } from './pool';

/** What the list goes by: enough to say which compound clips there are, and in what order. */
export interface PoolCompound {
  seq: ID;
  name: string;
}

/**
 * Every compound clip of the project, sorted as the files of the pool are (see `sorted`): the newest
 * first, by name, or the longest first. None has a date it was taken on.
 */
export function compoundsOf(p: Project, by: PoolSort = 'added'): PoolCompound[] {
  const length = (seq: ID): number => {
    const span = sequenceSpan(p, seq);
    return span ? span.end - span.start : 0;
  };
  return Object.values(everySequence(p))
    .filter((s) => s.id !== MAIN)
    .map((s) => ({ ...s, length: by === 'length' ? length(s.id) : 0 }))
    .sort(
      (a, b) =>
        (by === 'name' ? byName.compare(a.name, b.name) : b.length - a.length) ||
        b.createdAt - a.createdAt ||
        a.name.localeCompare(b.name),
    )
    .map((s) => ({ seq: s.id, name: s.name }));
}

/**
 * How many clips show a compound clip, counted as `usesOf` does, with the clips that wait for a
 * track (`lost`: `ProjectStore.hiddenClips`). 0 as well for one that is only shown inside others
 * that nothing shows: it is as unused as they are, and goes with them.
 */
export function timesUsed(p: Project, seq: ID, lost: readonly Clip[] = []): number {
  return sequencesInUse(p, shownBy(lost)).has(seq) ? usesOf(p, seq, lost) : 0;
}

/**
 * Whether there is a compound clip to delete as unused: one that the main timeline does not lead
 * to, and none of `held` either: those that are open, and those that clips without a track show.
 */
export function hasUnused(p: Project, held: readonly ID[]): boolean {
  const used = sequencesInUse(p, held);
  return Object.keys(everySequence(p)).some((seq) => !used.has(seq));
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
