/**
 * The crossfade between two sounds that touch: what is heard of it, and the clips a track plays
 * because of it.
 *
 * It is the `transIn` of the later clip, as the transition of a picture is, and it takes the same
 * frames: half before the cut and half after it, never more than the shorter of the two clips. So a
 * picture and its sound change over together. Which type the transition says it is means nothing
 * for a sound.
 *
 * In these frames both clips play. The later one begins early and the earlier one ends late, on what
 * their files have beyond the cut, and each is given a fade over all of it. The two fades are a sine
 * and a cosine of one angle, so their power adds up to the same at every frame: two different sounds
 * go over into each other without a dip and without a swell.
 *
 * Nothing after this has to know of crossfades. The plan of what a project sounds like (`mixdown.ts`)
 * is made of the clips that `withCrossfades` hands out, and whoever mixes it plays clips with fades.
 */
import { cutTransitionWindow } from './frame';
import { animated, evalKeyframes } from './keyframes';
import { retime } from './ops';
import { type MediaExtent, clipEnd, clipsOnTrack, handles, sourceTimeAt } from './query';
import { rampKey } from './ramp';
import { mediaExtent, onIdentityClock } from './sequences';
import { fpsOf, secondsToFrame } from './time';
import type { Clip, Keyframe, Project } from './types';
import { clamp, memoByRef } from './util';

/** What a file of unknown length can have: it begins at nought all the same, and nobody knows where it ends. */
const ENDLESS: MediaExtent = { start: 0, end: 1e9 };

/** What is heard of the crossfade on the cut between two clips that touch. */
export interface Crossfade {
  /** Frames before and after the cut in which both are heard. */
  before: number;
  after: number;
  /** Both sides are one take that was cut in two: it goes on as if it had not been. */
  through: boolean;
  /** The frames it was asked to have, which are more where a file has nothing left beyond the cut. */
  wanted: { before: number; after: number };
}

/**
 * Seconds in which the sound goes out before a cut and comes in after it when neither side has
 * anything beyond the cut. Long enough for the cut not to click, too short to be heard as a gap.
 */
export const BARE_CUT = 0.01;

/** The clips a crossfade was given to, by the copies that are played for them (see `asWritten`). */
const written = new WeakMap<Clip, Clip>();

/** The clip as the document has it, for one that `withCrossfades` hands out. */
export const asWritten = (c: Clip): Clip => written.get(c) ?? c;

/** Whether a clip plays its file at another speed and holds the pitch while it does. */
const holdsPitch = (c: Clip): boolean => c.keepPitch === true && (c.speed !== 1 || !!c.ramp);

/** How far the frames of its sequence lie from the frames at which a compound clip shows them. */
export const distanceOf = (c: Clip, p: Project): number => c.start - secondsToFrame(c.sourceIn, p.settings);

/**
 * Whether `b`, which begins where `a` ends, goes on in the same file or compound clip at the place
 * where `a` stops: the two halves of one take. Laid over itself such a sound would be twice as
 * strong in the middle of the crossfade, and there is nothing to go over into.
 *
 * Two pieces of the sound of a compound clip go by the frames they show, as the plan does when it
 * plays them in one go (`chain` in `mixdown.ts`).
 */
export function playsOn(a: Clip, b: Clip, p: Project): boolean {
  if (a.assetId !== b.assetId || a.seqId !== b.seqId || a.audioMuted !== b.audioMuted) return false;
  if (a.seqId != null && onIdentityClock(a) && onIdentityClock(b))
    return distanceOf(a, p) === distanceOf(b, p);
  if (a.reverse !== b.reverse || a.freeze !== b.freeze || a.speed !== b.speed) return false;
  if (holdsPitch(a) !== holdsPitch(b) || rampKey(a.ramp) !== rampKey(b.ramp)) return false;
  // With the noise under it on one side only, there is something to go over into.
  if (a.assetId != null && a.clearVoice > 0 !== b.clearVoice > 0) return false;
  return Math.abs(sourceTimeAt(a, a.duration, p) - sourceTimeAt(b, 0, p)) < 1e-4;
}

/** The frames of sound a clip has beyond its two edges. A file that was cut off has none from there on. */
function beyond(c: Clip, p: Project): { head: number; tail: number } {
  const extent = mediaExtent(p, c) ?? ENDLESS;
  const ends = c.assetId ? p.assets[c.assetId]?.audioEnds : undefined;
  return handles(c, ends === undefined ? extent : { ...extent, end: Math.min(extent.end, ends) }, p);
}

/**
 * The crossfade on the cut between `a` and `b`, two clips of one track that follow one another, or
 * null when there is none: `b` has none, or the two do not touch. Of a crossfade that is there and
 * has nothing beyond the cut on either side, `before` and `after` are 0.
 */
export function crossfadeAt(a: Clip, b: Clip, p: Project): Crossfade | null {
  const window = cutTransitionWindow(a, b);
  if (!window) return null;
  const { before } = window;
  const wanted = { before, after: window.duration - before };
  if (playsOn(a, b, p)) return { ...wanted, through: true, wanted };
  return {
    before: Math.min(before, beyond(b, p).head),
    after: Math.min(wanted.after, beyond(a, p).tail),
    through: false,
    wanted,
  };
}

/** The most pieces the rest of a curved way between two keyframes is written in. */
const PIECES = 12;

/** The points the line `keys` has after the frame `from`, for one that goes on from `from` in straight pieces. */
function restOf(keys: readonly Keyframe[], from: number): Keyframe[] {
  const next = keys.findIndex((k) => k.t > from);
  if (next < 0) return [];
  const rest = keys.slice(next);
  const on = keys[next - 1];
  if (!on || on.e === 'linear' || on.e === 'hold') return rest;
  const to = rest[0].t;
  const n = clamp(Math.ceil(to - from), 1, PIECES);
  const way = Array.from({ length: n - 1 }, (_, i): Keyframe => {
    const t = from + ((to - from) * (i + 1)) / n;
    return { t, v: evalKeyframes(keys, t), e: 'linear' };
  });
  return [...way, ...rest];
}

/** The points the line `keys` has before the frame `until`, for one that comes to `until` in straight pieces. */
function wayTo(keys: readonly Keyframe[], until: number): Keyframe[] {
  const before = keys.filter((k) => k.t < until);
  const on = before.at(-1);
  if (!on || on.e === 'linear' || on.e === 'hold' || before.length === keys.length) return before;
  const n = clamp(Math.ceil(until - on.t), 1, PIECES);
  const way = Array.from({ length: n }, (_, i): Keyframe => {
    const t = on.t + ((until - on.t) * i) / n;
    return { t, v: evalKeyframes(keys, t), e: 'linear' };
  });
  return [...before.slice(0, -1), ...way];
}

/** The two properties of a clip that are heard, and how far apart they have to be for a step to be. */
const HEARD = { volume: 0.05, pan: 0.005 } as const;
type Heard = keyof typeof HEARD;

const valueAt = (c: Clip, path: Heard, frame: number): number => animated(c, path, frame, c[path]);

/** Where one take has two levels or two places on either side of a cut: how the clip comes to where the two meet. */
interface Glide {
  path: Heard;
  /** At the clip's start, or else at its end. */
  head: boolean;
  /** Frames of the clip it goes over. */
  length: number;
  /** What both have at the cut. */
  meet: number;
}

/**
 * What has to be evened out at the cut between `c` and `other`, the clip it goes on in or from. The
 * two meet half way, or where `other` is when that has no frames to go anywhere in (`alone`).
 */
function glidesAt(c: Clip, other: Clip, head: boolean, frames: number, alone = false): Glide[] {
  const length = Math.min(frames, c.duration);
  if (length < 1) return [];
  const out: Glide[] = [];
  for (const path of Object.keys(HEARD) as Heard[]) {
    const here = valueAt(c, path, head ? 0 : c.duration);
    const there = valueAt(other, path, head ? other.duration : 0);
    if (Math.abs(here - there) > HEARD[path])
      out.push({ path, head, length, meet: alone ? there : (here + there) / 2 });
  }
  return out;
}

/** Whether two pieces of one take are equally loud and in the same place at the cut between them. */
export const evenAcross = (a: Clip, b: Clip): boolean => !glidesAt(b, a, true, 1).length;

/**
 * The keyframes of a clip that goes to `meet` at one end of it, in a straight line over `length`
 * frames, and is what it was outside of them. The clip on the other side of the cut does the same.
 */
function gliding(c: Clip, { path, head, length, meet }: Glide): Clip {
  const keys = c.keyframes[path] ?? [];
  const at = head ? length : c.duration - length;
  const own: Keyframe = { t: at, v: valueAt(c, path, at), e: 'linear' };
  // On the way there the line can stand still until its next point.
  const on = keys.findLast((k) => k.t <= at);
  if (head && on?.e === 'hold') own.e = 'hold';
  const line: Keyframe[] = head
    ? [{ t: 0, v: meet, e: 'linear' }, own, ...restOf(keys, at)]
    : [...wayTo(keys, at), own, { t: c.duration, v: meet, e: 'linear' }];
  return { ...c, keyframes: { ...c.keyframes, [path]: line } };
}

/** What is played for a clip because of the crossfades at its two edges. */
interface Played {
  start: number;
  end: number;
  fadeIn: number;
  fadeOut: number;
  glides: Glide[];
}

/**
 * How `c` is played between `prev` and `next`, the clips before and after it on its track: null when
 * it is played as it is.
 *
 * A fade the clip has at an edge with a crossfade is not heard: the crossfade is what somebody has
 * asked for there. At an edge that no clip touches it is the other way round. The crossfade has
 * nothing to come out of or to go into, and is not heard, and the clip's own fade is.
 */
function playedWith(c: Clip, prev: Clip | null, next: Clip | null, p: Project): Played | null {
  const into = prev && crossfadeAt(prev, c, p);
  const out = next && crossfadeAt(c, next, p);
  if (!into && !out) return null;
  const bare = BARE_CUT * fpsOf(p.settings);
  const played: Played = {
    start: c.start,
    end: clipEnd(c),
    fadeIn: c.fadeIn,
    fadeOut: c.fadeOut,
    glides: [],
  };
  if (into?.through) {
    played.fadeIn = 0;
    // A window of one frame lies behind the cut, and the clip before it has nothing of it.
    played.glides.push(...glidesAt(c, prev!, true, into.after, !into.before));
  } else if (into) {
    played.start -= into.before;
    played.fadeIn = into.before + into.after || bare;
  }
  if (out?.through) {
    played.fadeOut = 0;
    played.glides.push(...glidesAt(c, next!, false, out.before));
  } else if (out) {
    played.end += out.after;
    played.fadeOut = out.before + out.after || bare;
  }
  const same =
    played.start === c.start &&
    played.end === clipEnd(c) &&
    played.fadeIn === c.fadeIn &&
    played.fadeOut === c.fadeOut &&
    !played.glides.length;
  return same ? null : played;
}

/** The copies that were last played for a clip, by what they were played as. */
const copies = new WeakMap<Clip, Map<string, Clip>>();
/** How many of them are kept. A plan is made for playing and for drawing, and the two can be a step apart. */
const KEPT = 4;

/**
 * The copy of `c` that is played as `played`: the same object for as long as it is asked for, because
 * whoever mixes a plan tells by the object whether a clip has changed.
 */
function copyOf(c: Clip, played: Played, p: Project): Clip {
  let known = copies.get(c);
  if (!known) copies.set(c, (known = new Map()));
  const { start, end, fadeIn, fadeOut, glides } = played;
  const { fpsNum, fpsDen } = p.settings;
  const lines = glides.map((g) => `${g.path}${g.head}${g.length}:${g.meet}`).join();
  const key = [start, end, fadeIn, fadeOut, lines, fpsNum, fpsDen].join('|');
  let copy = known.get(key);
  // Asked for last is kept longest.
  if (copy) known.delete(key);
  else {
    const whole = glides.reduce(gliding, c);
    copy = { ...whole, ...retime(whole, start, end, p), fadeIn, fadeOut };
    written.set(copy, c);
    if (known.size >= KEPT) known.delete(known.keys().next().value!);
  }
  known.set(key, copy);
  return copy;
}

/** What a list was worked out from besides itself. */
interface Made {
  assets: Project['assets'];
  sequences: Project['sequences'];
  fps: number;
  list: Clip[];
}
const made = new WeakMap<Clip[], Made>();

/**
 * Whether any clip of a list has a crossfade. Kept for each list: a sequence is gone through once for
 * every compound clip that shows it.
 */
const crossfades = memoByRef((list: Clip[]) => list.some((c) => c.transIn && c.enabled));

/**
 * The clips of one track as they are played, for `list`, the clips of the track in order of start
 * (`clipsOnTrack`): at a crossfade the clips on both sides of it reach over the cut and fade there.
 * They stand in the order of `list`, and also begin in that order. A clip that no crossfade touches
 * is the clip itself, and a track without any is `list`.
 *
 * What a clip follows and what follows it are the clips of the track that are switched on. One
 * whose sound is muted is among them: the other one fades all the same, into silence.
 */
export function withCrossfades(list: Clip[], p: Project): Clip[] {
  if (!crossfades(list)) return list;
  const fps = fpsOf(p.settings);
  const known = made.get(list);
  if (known && known.assets === p.assets && known.sequences === p.sequences && known.fps === fps)
    return known.list;
  const on = list.filter((c) => c.enabled);
  const played = new Map<Clip, Clip>();
  on.forEach((c, i) => {
    const as = playedWith(c, on[i - 1] ?? null, on[i + 1] ?? null, p);
    if (as) played.set(c, copyOf(c, as, p));
  });
  const heard = played.size ? list.map((c) => played.get(c) ?? c) : list;
  made.set(list, { assets: p.assets, sequences: p.sequences, fps, list: heard });
  return heard;
}

/**
 * `c` without the fades that a crossfade at the same edge covers, for whoever draws it: `prev` and
 * `next` are the clips that are switched on before and after it on its track.
 */
export function heardFades(c: Clip, prev: Clip | null, next: Clip | null): Clip {
  const fadeIn = prev && cutTransitionWindow(prev, c) ? 0 : c.fadeIn;
  const fadeOut = next && cutTransitionWindow(c, next) ? 0 : c.fadeOut;
  return fadeIn === c.fadeIn && fadeOut === c.fadeOut ? c : { ...c, fadeIn, fadeOut };
}

/**
 * The clip that `c` crossfades from, with what is heard of it, or null while there is none to hear:
 * the clip has no crossfade, or nothing touches it where it begins.
 */
export function crossfadeInto(p: Project, c: Clip): { from: Clip; fade: Crossfade } | null {
  if (!c.transIn || !c.enabled) return null;
  const on = clipsOnTrack(p, c.trackId).filter((x) => x.enabled);
  const from = on[on.findIndex((x) => x.id === c.id) - 1];
  const fade = from ? crossfadeAt(from, c, p) : null;
  return fade && { from, fade };
}
