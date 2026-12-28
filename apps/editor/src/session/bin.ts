/**
 * The bin: projects that were deleted and were only on this device. All of a project stays where it
 * is for a while, its documents and its media, and only its entry on the list says that it is deleted
 * (`ProjectEntry.binnedAt`). So bringing it back moves nothing and can lose nothing. What takes a
 * project out of the bin for good is in `projects.ts`, and this is what that goes by.
 *
 * A project that is on a server, or came from one, never gets here: it is deleted as the person was told.
 */
import type { ProjectEntry } from './registry';

const DAY = 24 * 60 * 60_000;
/** How long a deleted project can be brought back. */
export const BIN_DAYS = 30;

type Binned = Pick<ProjectEntry, 'binnedAt' | 'updatedAt' | 'dueAt'>;

/** When a project came into the bin. A clock that was wrong then must not shorten its time. */
const cameAt = ({ binnedAt = 0, updatedAt }: Binned): number => Math.max(binnedAt, updatedAt);

/** For how many days a project can still be brought back. */
export function daysLeft(p: Binned, now: number): number {
  const left = Math.ceil((cameAt(p) + BIN_DAYS * DAY - now) / DAY);
  return Math.min(BIN_DAYS, Math.max(1, left));
}

/**
 * What becomes of a project in the bin at a start of the editor. When its time is over it is `due`,
 * and it goes a day after that was first seen, at the earliest. So whoever comes back after a long
 * while still finds everything, and a computer whose clock is wrong for once deletes nothing.
 */
export function binFate(p: Binned, now: number): 'stays' | 'due' | 'goes' {
  if (now - cameAt(p) < BIN_DAYS * DAY) return 'stays';
  return p.dueAt !== undefined && now - p.dueAt >= DAY ? 'goes' : 'due';
}

/**
 * Which of the projects in the bin to give up for `missing` bytes, those that were deleted first
 * coming first. At least one, for a write that failed without saying how much was missing. None,
 * where all of them together would not be enough: nothing is given up in vain.
 */
export function givenUpFor(
  binned: readonly { id: string; at: number; size: number }[],
  missing: number,
): string[] {
  const ids: string[] = [];
  let left = missing;
  for (const { id, size } of binned.slice().sort((a, b) => a.at - b.at)) {
    ids.push(id);
    left -= size;
    if (left <= 0) return ids;
  }
  return [];
}
