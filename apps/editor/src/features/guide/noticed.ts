/**
 * What a project shows of the first steps: they are ticked off by what is there and by what became
 * of it, never by which button was pressed. The person may have found a way of their own.
 */
import { clipEnd, type Clip, type Project } from '@tandem/core';
import type { Step } from './onboarding';

/** The steps that can be seen in a project as it stands. */
export function shownBy(p: Project): Step[] {
  const steps: Step[] = [];
  if (Object.values(p.assets).some((a) => a.kind === 'video' || a.kind === 'image')) steps.push('add');
  if (Object.values(p.clips).some((c) => c.assetId)) steps.push('place');
  return steps;
}

const sameSpeed = (a: Clip, b: Clip): boolean =>
  a.speed === b.speed && JSON.stringify(a.ramp) === JSON.stringify(b.ramp);

/**
 * Whether a clip of footage was split, or trimmed at one of its ends, between two states of a
 * timeline. Clips change length for other reasons as well, and those do not count: another speed or
 * frame rate, an undo that takes something away again, and another clip put on top of them.
 */
export function cutBetween(before: Project, after: Project): boolean {
  if (before.clips === after.clips || before.seq !== after.seq) return false;
  const { settings: was } = before;
  const { settings: now } = after;
  if (was.fpsNum * now.fpsDen !== now.fpsNum * was.fpsDen) return false;
  if (Object.keys(before.clips).some((id) => !after.clips[id])) return false;

  const added = Object.values(after.clips).filter((c) => !before.clips[c.id]);
  return Object.values(before.clips).some((old) => {
    const clip = after.clips[old.id];
    if (!old.assetId || clip.assetId !== old.assetId || !sameSpeed(old, clip)) return false;
    const longer = clip.duration - old.duration;
    if (longer === 0) return false;
    // A split leaves the rest of the clip right behind it, as a clip of its own.
    if (added.length)
      return added.some(
        (c) => c.assetId === old.assetId && c.trackId === clip.trackId && c.start === clipEnd(clip),
      );
    // What moved along by as much as the clip got shorter was closing up behind it. Anything else
    // that moved to where the clip was has been put on top of it.
    return !Object.values(after.clips).some((c) => {
      const from = before.clips[c.id];
      const moved = c.trackId !== from.trackId || c.start !== from.start;
      return (
        moved &&
        c.duration === from.duration &&
        c.trackId === clip.trackId &&
        c.start < clipEnd(old) &&
        clipEnd(c) > old.start &&
        (c.trackId !== from.trackId || c.start - from.start !== longer)
      );
    });
  });
}
