/**
 * What the section "Arrange & Move" of the inspector, the menu of a clip and the palette offer for the
 * pictures that are selected, and why not. What is chosen there is kept for the visit; what is done to the project is in `zooms.ts`.
 */
import { create } from 'zustand';
import {
  arrangementOf,
  canMove,
  MOST_TOGETHER,
  type Arrangement,
  type Corner,
  type ID,
  type Project,
  type SlowMove,
} from '@tandem/core';
import type { Editing } from './access';
import { whyNoEdit } from './why';
import { isLocked, LOCKED } from './works';
import { NO_PICTURE, tooManyFor, TWO_FIRST, zoomTarget } from './zooms';

export const useArranging = create<{
  /** The corner a picture goes into that is in none yet. */
  corner: Corner;
  /** Every second one of several pictures goes the other way. */
  turns: boolean;
  /** Something was arranged or moved: the section is open from then on, also for one picture. */
  used: boolean;
}>(() => ({ corner: 'bottom-right', turns: true, used: false }));

export const ARRANGED_NAMES: Record<Arrangement, string> = {
  corner: 'In the corner',
  beside: 'Side by side',
  above: 'Top to bottom',
  four: 'Four',
  whole: 'Whole again',
};

/** The ways there are for one picture, and for several, in the order they are offered. */
export const waysFor = (count: number): Arrangement[] =>
  count > 1 ? ['corner', 'beside', 'above', 'four', 'whole'] : ['corner', 'whole'];

export const SLOW_NAMES: Record<SlowMove, string> = {
  in: 'Zoom in',
  out: 'Zoom out',
  left: 'Left',
  right: 'Right',
  up: 'Up',
  down: 'Down',
};

export interface PicturesNow {
  ids: ID[];
  /** Why nothing can be done with them. */
  why: string | null;
}

/**
 * The pictures that are meant: the selected ones, or with nothing selected the one under the playhead.
 * Without `who` nobody is asked whether they may.
 */
export function picturesNow(p: Project, selection: readonly ID[], frame: number, who?: Editing): PicturesNow {
  const no = who ? whyNoEdit(who) : null;
  const chosen = selection.filter((id) => p.clips[id] && canMove(p.clips[id]));
  if (chosen.length)
    return { ids: chosen, why: no ?? (chosen.every((id) => isLocked(p, p.clips[id])) ? LOCKED : null) };
  if (selection.some((id) => p.clips[id])) return { ids: [], why: no ?? NO_PICTURE };
  const { id, locked } = zoomTarget(p, selection, frame);
  return { ids: id ? [id] : [], why: no ?? (id ? null : locked ? LOCKED : NO_PICTURE) };
}

/** Why `now` cannot be arranged like this, or null. */
export function whyNotSo({ ids, why }: PicturesNow, how: Arrangement): string | null {
  if (why) return why;
  if (how === 'whole') return null;
  if (how !== 'corner' && ids.length < 2) return TWO_FIRST;
  return ids.length > MOST_TOGETHER + (how === 'corner' ? 1 : 0) ? tooManyFor(how) : null;
}

export const IS_WHOLE = 'It fills the screen already.';
export const LIES_SO = 'It is arranged like this already.';

/** The same in a menu, where what is so already is off as well: there is nothing in it that shows it as chosen. */
export function whyNotNow(p: Project, now: PicturesNow, how: Arrangement): string | null {
  const why = whyNotSo(now, how);
  if (why) return why;
  const is = arrangementOf(p, now.ids);
  return is?.how === how && !is.moving ? (how === 'whole' ? IS_WHOLE : LIES_SO) : null;
}
