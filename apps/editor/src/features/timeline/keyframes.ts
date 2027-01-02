/** Moving and removing keyframes on the timeline, where a clip shows its paths as one row of marks. */
import {
  isDoubtPath,
  isHiding,
  maskKeyOf,
  removeKeyframeAt,
  writeProp,
  type Clip,
  type Keyframe,
} from '@tandem/core';

/** Whether a path is the way of an area that is hidden in the clip. */
export const isOfHidden = (clip: Clip, path: string): boolean =>
  path.startsWith('fx:') && clip.effects.some((fx) => isHiding(fx) && path.startsWith(`fx:${fx.id}:`));

/**
 * What the row of marks leaves alone. A mark stands for all that has a keyframe at that frame, and so does a
 * curve: whoever moves, removes or shapes the one of a zoom would take the area off the face it covers,
 * without a word. The keyframes of an area are set by its own rows and by its handles in the picture.
 */
const standsApart = (clip: Clip, path: string): boolean => isDoubtPath(path) || isOfHidden(clip, path);

/**
 * Whether the clip has what the keyframes at `path` move. An effect that one person removes while
 * another animates it leaves keyframes behind. They do nothing, and a mark for them would say
 * otherwise. What is known of a way that was followed (`doubts.ts` of packages/core) moves nothing, and
 * what is hidden has none here (`standsApart`).
 */
export const isAnimatable = (clip: Clip, path: string): boolean =>
  !standsApart(clip, path) &&
  (maskKeyOf(path)
    ? !!clip.mask
    : !path.startsWith('fx:') || clip.effects.some((fx) => path.startsWith(`fx:${fx.id}:`)));

/** The times, in frames from the clip's start, at which the clip has a keyframe on any path. */
export function keyframeTimes(clip: Clip): number[] {
  const times = new Set<number>();
  for (const [path, list] of Object.entries(clip.keyframes)) {
    if (!isAnimatable(clip, path)) continue;
    for (const k of list) if (k.t >= 0 && k.t <= clip.duration) times.add(k.t);
  }
  return [...times].sort((a, b) => a - b);
}

/**
 * How far the keyframes at `t` can be moved in time: up to the frame after the mark before and the
 * frame before the mark after, whichever paths those are on, and not out of the clip. Two marks
 * never change places and never become one, which would join keys that were made apart.
 */
export function keyframeRange(clip: Clip, t: number): { min: number; max: number } {
  let min = 0;
  let max = Math.max(0, clip.duration - 1);
  for (const other of keyframeTimes(clip)) {
    if (other < t) min = Math.max(min, other + 1);
    if (other > t) max = Math.min(max, other - 1);
  }
  return { min: Math.min(min, t), max: Math.max(max, t) };
}

/**
 * The patch that moves every keyframe the clip has at `from` to `to`, on all paths it shows. `to` is
 * a time `keyframeRange` allows. Empty when nothing moves.
 */
export function moveKeyframes(clip: Clip, from: number, to: number): Partial<Clip> {
  if (to === from) return {};
  const keyframes: Record<string, Keyframe[]> = {};
  let moved = false;
  for (const [path, list] of Object.entries(clip.keyframes)) {
    keyframes[path] = list;
    if (standsApart(clip, path)) continue;
    keyframes[path] = list.map((k) => (k.t === from ? { ...k, t: to } : k));
    moved ||= list.some((k) => k.t === from);
  }
  return moved ? { keyframes } : {};
}

/**
 * The patch that removes every keyframe the clip has at `t`. A path that is left without any
 * keeps the value its last keyframe had, so that what was seen and heard there stays.
 */
export function removeKeyframes(clip: Clip, t: number): Partial<Clip> {
  let working = clip;
  const patch: Partial<Clip> = {};
  for (const [path, list] of Object.entries(clip.keyframes)) {
    const key = list.find((k) => k.t === t);
    if (!key || standsApart(clip, path)) continue;
    const keyframes = { ...working.keyframes };
    const left = removeKeyframeAt(list, t);
    if (left.length) keyframes[path] = left;
    else delete keyframes[path];
    const step: Partial<Clip> = { keyframes };
    if (!left.length) Object.assign(step, writeProp({ ...working, keyframes }, path, key.v, t));
    Object.assign(patch, step);
    working = { ...working, ...step };
  }
  return patch;
}
