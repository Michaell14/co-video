/**
 * What is asked before something follows a thing in a video: which video is looked at, the box round the
 * thing where a title or a picture is to go along with it (`features/viewer/FollowFrame.tsx`), and whether
 * it grows and turns with it. Nothing of it is in the project. How it was done last is kept for the visit.
 */
import { create } from 'zustand';
import {
  boxInPicture,
  clamp,
  clipEnd,
  doubtPath,
  doubtsOf,
  fxPath,
  maskPath,
  type Clip,
  type Doubt,
  type FilmBox,
  type FollowGoal,
  type ID,
  type Project,
} from '@tandem/core';
import { clipsAtFrame } from './edits';
import { canFollow, FOLLOW_INSIDE } from './following';
import { some } from './works';
import { isAt, NOT_ON_THIS } from './zoomFrame';

/** Whether what follows also becomes as large as the thing, and turns with it. */
export interface How {
  size: boolean;
  turn: boolean;
}

interface FollowFrame {
  /** What is to go along, and the box round what it is to go along with. Null while there is no box. */
  open: { id: ID; box: FilmBox; fresh?: boolean } | null;
  /** Where the box lay when it was last asked for, and for which clip. */
  last: { id: ID; box: FilmBox } | null;
  /** How a title or a picture goes along, and how a mask or a hidden area does. */
  over: How;
  cover: How;
  /** What is being followed for at this moment (`keyOf`). */
  running: string | null;
}

export const useFollowFrame = create<FollowFrame>(() => ({
  open: null,
  last: null,
  over: { size: false, turn: false },
  // What covers a face has to cover it when it comes closer.
  cover: { size: true, turn: false },
  running: null,
}));

export const keyOf = (goal: FollowGoal): string => `${goal.id} ${doubtPath(goal)}`;

const STANDS_STILL = 'A picture stands still, so there is nothing to follow in it.';
export const NO_VIDEO_HERE = 'There is no video under the playhead that something could go along with.';

/** What a clip is called for whoever wants it to go along. */
export const calledAs = (c: Clip): string =>
  c.type === 'text'
    ? 'title'
    : c.type === 'solid' || c.type === 'shape'
      ? 'shape'
      : c.type === 'video'
        ? 'video'
        : 'picture';

/** Whether a clip is one to go along with something in a video: it lies over one, and is not the film itself. */
export const goesAlong = (c: Clip): boolean =>
  c.type === 'text' || c.type === 'image' || c.type === 'shape' || c.type === 'solid';

/** The videos that are there together with `c`. Of another video only those under it count: that one is the film. */
const videosWith = (p: Project, c: Clip, there: Clip[] = Object.values(p.clips)): Clip[] =>
  there.filter(
    (o) =>
      o.id !== c.id &&
      o.type === 'video' &&
      o.start < clipEnd(c) &&
      clipEnd(o) > c.start &&
      (c.type !== 'video' || p.tracks[o.trackId]?.order < p.tracks[c.trackId]?.order),
  );

/** Whether following is offered for the whole clip. A title says why it cannot be, and a photo is often the film. */
export const isOffered = (p: Project, c: Clip): boolean =>
  c.type === 'text' || c.type === 'shape' || c.type === 'solid' || videosWith(p, c).length > 0;

type Seen = { id: ID; why: null } | { id: null; why: string };

/**
 * The video in which `goal` is to follow something at `frame`, or why there is none. What covers something
 * in a clip follows it in that clip. What lies over the film follows in the video on top there that has the
 * middle of `box` in its picture.
 */
export function videoFor(p: Project, goal: FollowGoal, frame: number, box?: FilmBox): Seen {
  const c = p.clips[goal.id];
  if (!isAt(c, frame)) return { id: null, why: NOT_ON_THIS };
  if (goal.kind !== 'clip' && c.type !== 'adjustment')
    return canFollow(p, c)
      ? { id: c.id, why: null }
      : { id: null, why: c.seqId ? FOLLOW_INSIDE : STANDS_STILL };
  const there = videosWith(p, c, clipsAtFrame(p, frame)).filter(
    (o) => o.enabled && !p.tracks[o.trackId]?.hidden,
  );
  const films = there.filter((o) => canFollow(p, o));
  const on = (o: Clip): boolean => {
    const at = box && boxInPicture(p, o.id, frame, box);
    return !at || (at.x >= 0 && at.x <= 1 && at.y >= 0 && at.y <= 1);
  };
  const film = films.find(on) ?? films[0];
  if (film) return { id: film.id, why: null };
  return { id: null, why: there.some((o) => o.seqId) ? FOLLOW_INSIDE : NO_VIDEO_HERE };
}

/** The paths that following writes, the two of its place first. */
export const wayOf = (goal: FollowGoal): string[] =>
  goal.kind === 'clip'
    ? ['x', 'y', 'scaleX', 'scaleY', 'rotation']
    : goal.kind === 'mask'
      ? (['x', 'y', 'w', 'h', 'rotation'] as const).map(maskPath)
      : ['x', 'y', 'w', 'h', 'turn'].map((key) => fxPath(goal.effectId, key));

/** Whether what `goal` is about goes somewhere already. */
export const moves = (c: Clip, goal: FollowGoal): boolean => (c.keyframes[wayOf(goal)[0]]?.length ?? 0) > 1;

/** Where it is to be looked at whether `goal` still is on what it follows. */
export const doubtsFor = (c: Clip, goal: FollowGoal): Doubt[] =>
  doubtsOf(c).filter((d) => d.path === doubtPath(goal));

/** What of a clip a path of `doubts.ts` is about. */
export function goalAt(c: Clip, path: string): FollowGoal {
  if (path === doubtPath({ kind: 'mask' })) return { kind: 'mask', id: c.id };
  const fx = c.effects.find((e) => doubtPath({ kind: 'area', effectId: e.id }) === path);
  return fx ? { kind: 'area', id: c.id, effectId: fx.id } : { kind: 'clip', id: c.id };
}

/** What is said of a clip on which there are such places. */
export const doubtsTip = (n: number): string =>
  `${some(n, 'place', 'places')} to check: what follows was guessed or lost there. The inspector leads there.`;

/** A place of the open timeline that is to be looked at: [from, to). */
export interface Place {
  id: ID;
  from: number;
  to: number;
  doubt: Doubt;
}

/** All of them, in the order of the film. */
export const placesToCheck = (p: Project): Place[] =>
  Object.values(p.clips)
    .flatMap((c) =>
      doubtsOf(c).map((doubt) => ({ id: c.id, from: c.start + doubt.from, to: c.start + doubt.to, doubt })),
    )
    .sort((a, b) => a.from - b.from || a.to - b.to);

// ─────────────────────────────────────────────────────────── the box ──

/** What the box is when nobody has drawn one: about as large as a face, in the middle. */
export const FIRST_BOX: FilmBox = { x: 0.5, y: 0.5, w: 0.16, h: 0.28 };
/** The least a side of it can be, as a share of the film: smaller things have no edges to go by. */
export const LEAST = 0.02;

/** A box with its middle somewhere else, without leaving the film. */
export const boxAt = (box: FilmBox, x: number, y: number): FilmBox => ({
  ...box,
  x: clamp(x, box.w / 2, 1 - box.w / 2),
  y: clamp(y, box.h / 2, 1 - box.h / 2),
});

/** A box as much larger or smaller round its middle, where the film has the room. */
export function boxTimes(box: FilmBox, k: number): FilmBox {
  const by = clamp(k, LEAST / Math.min(box.w, box.h), 1 / Math.max(box.w, box.h));
  return boxAt({ ...box, w: box.w * by, h: box.h * by }, box.x, box.y);
}

/** The box between two places of the film. */
export function boxBetween([ax, ay]: [number, number], [bx, by]: [number, number]): FilmBox {
  const side = (a: number, b: number): [number, number] => {
    const [from, to] = [clamp(Math.min(a, b), 0, 1 - LEAST), clamp(Math.max(a, b), 0, 1)];
    const long = Math.max(LEAST, to - from);
    return [from + long / 2, long];
  };
  const [[x, w], [y, h]] = [side(ax, bx), side(ay, by)];
  return { x, y, w, h };
}

const percent = (v: number): string => `${Math.round(v * 100)} %`;

/** Where the box is, for whoever does not see it. */
export const inWords = ({ x, y, w, h }: FilmBox): string =>
  `Middle ${percent(x)} from the left and ${percent(y)} from the top, ${percent(w)} wide and ${percent(h)} high`;
