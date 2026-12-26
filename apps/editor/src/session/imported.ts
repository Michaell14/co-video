/** The dates a file gets as it comes into the project. */
import type { Asset } from '@tandem/core';

/**
 * When an import of `count` files counts as having come in, at `now`. The files count down from
 * there one by one (see `Asset.createdAt`), and none of them may reach what is in the pool already:
 * the clock of somebody else can be ahead of this one, and an import can follow at once on another.
 */
export function importedAt(there: readonly Asset[], count: number, now: number): number {
  const newest = there.reduce((last, a) => Math.max(last, a.createdAt), 0);
  return Math.max(now, newest + count + 1);
}

/** When a file says it was made, which is the date the system has for it. */
export const madeAt = (file: File): Pick<Asset, 'recordedAt'> =>
  file.lastModified > 0 ? { recordedAt: file.lastModified } : {};
