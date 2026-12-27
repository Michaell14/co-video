/**
 * The empty stretches of a track: the one a press selects, and those that an edit leaves behind. Pure functions of the project.
 */
import { clipEnd, clipsOnTrack, tracksOf, type ID, type Project, type Track } from '@tandem/core';

/** Nothing between two clips of a track, or before the first of them. What comes after the last is no gap. */
export interface Gap {
  trackId: ID;
  start: number;
  end: number;
  /** The clip before it; null at the beginning of the track. */
  before: ID | null;
  /** The clip after it, which is also what the gap is known by (see `UIState.selectedGap`). */
  after: ID;
}

/** The gap that ends where a clip begins, or null when there is none, or no such clip. */
export function gapBefore(p: Project, id: ID | null): Gap | null {
  const clip = id === null ? undefined : p.clips[id];
  if (!clip) return null;
  let start = 0;
  let before: ID | null = null;
  for (const c of clipsOnTrack(p, clip.trackId)) {
    if (c.start >= clip.start) break;
    if (clipEnd(c) < start) continue;
    start = clipEnd(c);
    before = c.id;
  }
  if (start >= clip.start) return null;
  return { trackId: clip.trackId, start, end: clip.start, before, after: clip.id };
}

/** The gap a frame of a track lies in, if it lies in one. */
export function gapAt(p: Project, trackId: ID, frame: number): Gap | null {
  const next = clipsOnTrack(p, trackId).find((c) => c.start > frame);
  const gap = next ? gapBefore(p, next.id) : null;
  return gap && gap.start <= frame ? gap : null;
}

/** The main picture track, the one the film is on: the lowest that has clips. */
export const mainPicture = (p: Project): Track | undefined =>
  tracksOf(p).video.find((t) => clipsOnTrack(p, t.id).length > 0);

/**
 * The gaps on the main picture track (see `mainPicture`) that the edit from `before` to `after` has
 * opened: where clips lay against each other, or where another clip was the
 * one before the gap. One that was there and only got longer was left open before, on purpose.
 */
export function gapsLeft(before: Project, after: Project): Gap[] {
  const main = mainPicture(before);
  if (!main) return [];
  return clipsOnTrack(after, main.id).flatMap((c) => {
    const gap = gapBefore(after, c.id);
    if (!gap) return [];
    const was = gapBefore(before, c.id);
    return was && was.before === gap.before ? [] : [gap];
  });
}

/**
 * Whether an edit has put clips of a row right behind another clip of the same row, which none of
 * the `moved` ones is, or past one: a shot that is taken to the end of the film, however close to it,
 * and not one that is pulled away from the others to leave room.
 */
export function joinsRow(before: Project, after: Project, moved: ReadonlySet<ID>): boolean {
  return Array.from(moved).some((id) => {
    const [was, is] = [before.clips[id], after.clips[id]];
    if (!was || !is || was.trackId !== is.trackId || was.start === is.start) return false;
    return clipsOnTrack(after, is.trackId).some((c) => {
      const stood = before.clips[c.id];
      if (moved.has(c.id) || !stood) return false;
      return clipEnd(c) === is.start || was.start < stood.start !== is.start < c.start;
    });
  });
}
