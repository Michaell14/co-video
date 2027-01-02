/**
 * Where nobody has seen whether something that follows a thing is still on it.
 *
 * A face goes behind a post, and its way there is guessed; it turns away, and from there on the area that
 * hides it stays where it was. The preview shows that only to somebody who happens to look, and a face
 * that comes out for four frames has come out. So following writes down which frames those are, and the
 * screens mark them until somebody says that it is right there.
 *
 * They stand with the keyframes of what follows, as a path of its own beside them whose values are held: 0
 * where the thing was seen, 1 where its way is guessed, 2 where nothing followed it. So whatever is done to
 * the clip takes them along as it does those: a cut, a trim, another speed, a copy, a step back. Nothing is
 * moved by that path, and a build that does not know it keeps it and lets it be.
 */
import { isHiding } from './effects';
import { evalKeyframes, fxPath } from './keyframes';
import type { Clip, ID, Keyframe } from './types';

const DOUBT = 'guessed';
const OF_MASK = `mask:${DOUBT}`;

/** What follows: the clip itself, its mask, or the area that is hidden in it by this effect. */
export type Following = { kind: 'clip' } | { kind: 'mask' } | { kind: 'area'; effectId: ID };

/** Under which path it is written where what follows is to be looked at. */
export const doubtPath = (of: Following): string =>
  of.kind === 'area' ? fxPath(of.effectId, DOUBT) : of.kind === 'mask' ? OF_MASK : DOUBT;

/** Whether a keyframe path is one of these. It has no diamonds, no curve and no value to set. */
export const isDoubtPath = (path: string): boolean =>
  path === DOUBT || path === OF_MASK || (path.startsWith('fx:') && path.endsWith(`:${DOUBT}`));

const SEEN = 0;
const GUESSED = 1;
const LOST = 2;
export type Sight = 0 | 1 | 2;

/** A stretch of a clip that is to be looked at, in frames from its start: [from, to). */
export interface Doubt {
  path: string;
  from: number;
  to: number;
  /** The thing was not to be seen there and its way is guessed, or nothing followed it there. */
  kind: 'guessed' | 'lost';
}

const NONE: readonly Doubt[] = [];
const known = new WeakMap<Clip, readonly Doubt[]>();

/** Whether what the path is about is still there and still moves. What stands still was not followed. */
function counts(clip: Clip, path: string): boolean {
  const way = clip.keyframes[path.slice(0, -DOUBT.length) + 'x'];
  if (!way || way.length < 2) return false;
  if (path === OF_MASK) return !!clip.mask;
  return (
    path === DOUBT || clip.effects.some((fx) => isHiding(fx) && fx.enabled && fxPath(fx.id, DOUBT) === path)
  );
}

/** The stretches of a clip that are to be looked at, in the order of the film. The same list for the same clip. */
export function doubtsOf(clip: Clip): readonly Doubt[] {
  let found = known.get(clip);
  if (found) return found;
  const out: Doubt[] = [];
  for (const path in clip.keyframes) {
    if (!isDoubtPath(path) || !counts(clip, path)) continue;
    const kfs = clip.keyframes[path];
    kfs.forEach(({ t, v }, i) => {
      // The first holds for what is before it as well, and the last to the end.
      const from = i ? Math.max(0, t) : 0;
      const to = Math.min(clip.duration, kfs[i + 1]?.t ?? Infinity);
      if (v === SEEN || to <= from) return;
      const kind = v === LOST ? 'lost' : 'guessed';
      const last = out.at(-1);
      if (last?.path === path && last.to === from && last.kind === kind) last.to = to;
      else out.push({ path, from, to, kind });
    });
  }
  found = out.length ? out.sort((a, b) => a.from - b.from || a.to - b.to) : NONE;
  known.set(clip, found);
  return found;
}

/** Keyframes for what holds from each of these frames on, without those that say the same as the one before. */
function held(marks: readonly (readonly [t: number, v: number])[]): Keyframe[] {
  const out: Keyframe[] = [];
  for (const [t, v] of marks) if (!out.length || out[out.length - 1].v !== v) out.push({ t, v, e: 'hold' });
  return out;
}

/**
 * The path with what was found out from the frame `from` to before the frame `to`, one entry for each of
 * them in `sights`. What it says of the frames before and after that stays. Where it says nothing yet,
 * nothing followed in those of `around`, which can go on for ever.
 */
export function withSights(
  kfs: readonly Keyframe[] = [],
  from: number,
  sights: readonly Sight[],
  around: { from: number; to: number },
): Keyframe[] {
  const to = from + sights.length;
  const earlier = kfs.filter((k) => k.t < from);
  const later = kfs.filter((k) => k.t >= to);
  const marks: [number, number][] = earlier.map((k) => [k.t, k.v]);
  if (!earlier.length) {
    const open = around.from < from;
    if (open && Number.isFinite(around.from)) marks.push([around.from - 1, SEEN], [around.from, LOST]);
    else marks.push([from - 1, open ? LOST : SEEN]);
  }
  sights.forEach((v, i) => marks.push([from + i, v]));
  if (later.length)
    marks.push([to, evalKeyframes(kfs, to)], ...later.map((k) => [k.t, k.v] as [number, number]));
  else {
    marks.push([to, around.to > to ? LOST : SEEN]);
    if (around.to > to && Number.isFinite(around.to)) marks.push([around.to, SEEN]);
  }
  return held(marks);
}

/** Stretches with fewer seen frames than this between them are one to whoever looks through them. */
const APART = 6;

/**
 * What is worth a look of what was found out frame by frame. In a single frame between two in which the
 * thing was seen it cannot have gone anywhere. And where it is seen again for a moment only, as through the
 * gaps of a fence, the whole of that is looked at in one go.
 */
export function worthALook(sights: readonly Sight[]): Sight[] {
  const out = sights.map((v, i) =>
    v === GUESSED && sights[i - 1] === SEEN && sights[i + 1] === SEEN ? SEEN : v,
  );
  let last = -Infinity;
  out.forEach((v, i) => {
    if (v === LOST) last = -Infinity;
    if (v !== GUESSED) return;
    if (i - last <= APART) out.fill(GUESSED, last, i);
    last = i;
  });
  return out;
}

/** The patch that says of a stretch: somebody has looked, and it is right there. */
export function withoutDoubt(clip: Clip, { path, from, to }: Doubt): Partial<Clip> {
  const kfs = clip.keyframes[path];
  if (!kfs?.length) return {};
  const marks: [number, number][] = kfs.filter((k) => k.t < from).map((k) => [k.t, k.v]);
  // The first one holds for what is before it too.
  if (!marks.length) marks.push([from - 1, evalKeyframes(kfs, from - 1)]);
  marks.push([from, SEEN], [to, evalKeyframes(kfs, to)]);
  for (const k of kfs) if (k.t > to) marks.push([k.t, k.v]);
  return { keyframes: { ...clip.keyframes, [path]: held(marks) } };
}
