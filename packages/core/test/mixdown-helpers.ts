/**
 * Runs of compound clips told the slow way, for the tests of the plan of what a project sounds
 * like: one clip at a time against every run begun so far, with nothing kept from one look to the
 * next. The plan finds them in one pass, and has to find the same.
 */
import { clipEnd, secondsToFrame } from '../src';
import type { Clip, Project } from '../src';

/** The order a document settles for the clips of a timeline: by start, then by id. */
export const inOrder = (a: Clip, b: Clip): number =>
  a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** How far the frames of its sequence lie from the frames a compound clip shows them at. */
export const distance = (p: Project, c: Clip): number => c.start - secondsToFrame(c.sourceIn, p.settings);

/** Whether `next` carries on where `last` stops: on its track, in its sequence, on the frame it ends on, at its distance. */
export const carriesOn = (p: Project, last: Clip, next: Clip): boolean =>
  last.trackId === next.trackId &&
  last.seqId === next.seqId &&
  clipEnd(last) === next.start &&
  distance(p, last) === distance(p, next);

/**
 * The runs among `halves`, the compound clips of one timeline that are each heard, in the order
 * their first pieces lie in. Each clip, taken in order, carries on a run or begins one. Where
 * clips lie over one another it can have more than one run to carry on: it takes the one whose
 * last piece comes first in the order.
 */
export function runsAmong(p: Project, halves: readonly Clip[]): Clip[][] {
  const runs: Clip[][] = [];
  for (const c of [...halves].sort(inOrder)) {
    let best: Clip[] | null = null;
    for (const run of runs) {
      const last = run[run.length - 1];
      if (!carriesOn(p, last, c)) continue;
      if (!best || inOrder(last, best[best.length - 1]) < 0) best = run;
    }
    if (best) best.push(c);
    else runs.push([c]);
  }
  return runs;
}
