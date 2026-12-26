/** What a compound clip dragged in from the media pool may do on the open timeline. */
import { addCompoundToTimeline, isRefused, type Clip, type ID, type Project, type Track } from '@tandem/core';

/** Whether a compound clip can be on the open timeline at all, and how many frames it is there. */
export interface CompoundFit {
  /** The operation's own sentence for why it cannot be, or null. */
  refused: string | null;
  frames: number;
  /** Whether it is something to see there, something to hear, or both. */
  picture: boolean;
  sound: boolean;
}

const measured = (clips: readonly Clip[]) => ({
  frames: Math.max(1, ...clips.map((c) => c.duration)),
  picture: clips.some((c) => c.type !== 'audio'),
  sound: clips.some((c) => c.type === 'audio'),
});

const tried = new WeakMap<Project, Map<ID, CompoundFit>>();

/**
 * Whether `seq` can be placed on the timeline `p` shows, and how long it is there. Neither depends
 * on where, so both are asked of the operation once for as long as the project stays as it is, and
 * not at every step of the pointer.
 */
export function compoundFit(p: Project, seq: ID): CompoundFit {
  let known = tried.get(p);
  if (!known) tried.set(p, (known = new Map()));
  let fit = known.get(seq);
  if (!fit) {
    const r = addCompoundToTimeline(p, seq, { frame: 0 });
    fit = isRefused(r)
      ? { refused: r.refused, frames: 0, picture: false, sound: false }
      : { refused: null, ...measured(r.edits.flatMap((e) => (e.op === 'addClip' ? [e.clip] : []))) };
    known.set(seq, fit);
  }
  return fit;
}

/**
 * Why the compound clip cannot be dropped on `lane`, or null when it can. A locked track refuses:
 * a file dropped there goes to another track instead, but a compound clip is dropped as the pair
 * it is, on the lane it was taken to.
 */
export const compoundRefusal = (
  p: Project,
  seq: ID,
  lane: { track: Pick<Track, 'name' | 'locked'>; label: string } | null | undefined,
): string | null =>
  compoundFit(p, seq).refused ??
  (lane?.track.locked ? `Unlock ${lane.track.name || lane.label} first.` : null);
