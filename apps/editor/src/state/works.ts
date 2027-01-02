/**
 * What the works in `zooms.ts`, `hiding.ts` and `spokenWords.ts` have in common: each plans on the
 * project as it is at that moment, makes one step of it, and answers with what is to be said. Nothing
 * here shows anything. Whoever calls it says the sentence, with `sayDone` where something was done.
 */
import type { Clip, Edit, ID, Project, ProjectStore } from '@tandem/core';
import { listed } from '../ui/listed';
import { mayEdit, refusalNotice, type Editing } from './access';

/** What is needed of the open project. A `Session` is one. */
export interface WorkHost {
  store: ProjectStore;
  getMeta(): Editing;
}

/** What came of it. */
export interface Worked {
  /** It is done, and the last step to be undone takes it back. */
  done: boolean;
  /** What to say, in full sentences: what was done and what was not, or why nothing was. */
  said: string;
  /** The clips that were changed. */
  ids: ID[];
}

/** Said where every clip that was meant is on a locked track: the sentence every other command has for it. */
export const LOCKED = 'That track is locked. Unlock it to change its clips.';

export const not = (said: string): Worked => ({ done: false, said, ids: [] });

/** Why the person may not change anything here, or null. */
export function mayNot(s: WorkHost): string | null {
  const meta = s.getMeta();
  return mayEdit(meta) ? null : refusalNotice(meta);
}

/** Make `edits` one step. False when the project is as it was, because it takes nothing from here any more. */
export function made(s: WorkHost, edits: Edit[]): boolean {
  const before = s.store.get();
  s.store.commit(edits);
  return s.store.get() !== before;
}

export const TOOK_NOTHING = 'The project could not be changed.';

export const some = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Titles, and captions among them, as they are counted in a sentence: "2 captions and 1 title". */
export const textsSaid = ({ titles, captions }: { titles: number; captions: number }): string =>
  listed([
    ...(captions ? [some(captions, 'caption', 'captions')] : []),
    ...(titles ? [some(titles, 'title', 'titles')] : []),
  ]);

/** Sentences one after the other, without those that have nothing to say. */
export const sentences = (...all: (string | false | null | undefined)[]): string =>
  all.filter(Boolean).join(' ');

/** What is said of clips that stay as they are because of a lock. */
export const lockedStay = (n: number): string =>
  n === 0
    ? ''
    : n === 1
      ? '1 more is on a locked track and stays as it is.'
      : `${n} more are on locked tracks and stay as they are.`;

export const isLocked = (p: Project, c: Clip): boolean => !!p.tracks[c.trackId]?.locked;
