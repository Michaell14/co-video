/**
 * What a drag on the timeline goes by while other people work on the same project: whether the
 * clips it holds are still there to be changed, and what they looked like when they were taken hold
 * of. Pure functions of the project, so they can be tested without a browser.
 */
import {
  applyEdits,
  clipEnd,
  deepEqual,
  isHiding,
  maskKeyOf,
  trackLabel,
  type Clip,
  type Edit,
  type ID,
  type Project,
} from '@tandem/core';
import type { Cut } from '../../state/edits';

/**
 * What ends a drag, and the word the drag has for it. There is none where a clip has gone: who took
 * it away and what became of it is known elsewhere, and told there (`watchTaken`).
 */
export interface Loss {
  say: string | null;
}

/**
 * Why a drag cannot go on with the clips it holds, `held` as they were when it last could, or null
 * when it can. `cuts` are those that a roll moves: with none of them left there is nothing to roll.
 */
export function whyLost(p: Project, held: readonly Clip[], cuts?: readonly Cut[] | null): Loss | null {
  if (held.some((c) => !p.clips[c.id])) return { say: null };
  const locked = held.map((c) => p.tracks[p.clips[c.id].trackId]).find((t) => t.locked);
  if (locked) return { say: `${locked.name || trackLabel(p, locked)} is locked now.` };
  if (cuts && !cuts.some((cut) => stands(p, cut))) return { say: 'That cut is no longer there.' };
  return null;
}

/** Whether a cut is still one: both clips are there, and the one ends where the other begins. */
export function stands(p: Project, [left, right]: Cut): boolean {
  const a = p.clips[left];
  const b = p.clips[right];
  return !!a && !!b && a.trackId === b.trackId && clipEnd(a) === b.start;
}

/** What makes a clip show what it shows, apart from where in its media it begins. */
const timing = (c: Clip) => [c.duration, c.speed, c.reverse, c.freeze, c.ramp];

/**
 * The project with the clips of a slip beginning where in their media they began when they were
 * taken hold of. The slip is counted from there, so that what the pointer has asked for is what it
 * gets, whoever else has slipped one of them meanwhile. A clip that was trimmed or given another
 * speed since is taken as it is: what it shows under the pointer has moved for another reason.
 */
export function slipFrom(p: Project, from: readonly Clip[]): Project {
  const edits = from.flatMap((was): Edit[] => {
    const now = p.clips[was.id];
    if (!now || now.sourceIn === was.sourceIn || !deepEqual(timing(now), timing(was))) return [];
    // What is kept on the picture was taken along by the slip: a moving mask, a hidden area.
    const along = Object.entries(was.keyframes).filter(
      ([path]) =>
        maskKeyOf(path) || was.effects.some((fx) => isHiding(fx) && path.startsWith(`fx:${fx.id}:`)),
    );
    const keyframes = { ...now.keyframes, ...Object.fromEntries(along) };
    return [{ op: 'updateClip', id: was.id, patch: { sourceIn: was.sourceIn, keyframes } }];
  });
  return edits.length ? applyEdits(p, edits) : p;
}
