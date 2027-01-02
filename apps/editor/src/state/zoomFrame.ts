/**
 * The frame that is laid over the picture to zoom in on a place (`features/viewer/ZoomFrame.tsx`), and
 * what the button over the picture stands for at the playhead. Nothing of it is in the project: how long
 * a zoom takes and whether it goes on over the cuts is kept for the visit.
 */
import { create } from 'zustand';
import {
  canMove,
  clipEnd,
  MOVE_PATHS,
  SMALLEST_PLACE,
  ZOOM_SECONDS,
  type Clip,
  type ID,
  type Place,
  type Project,
} from '@tandem/core';
import { whyTapping } from './captionBar';
import { whyNoEdit } from './why';
import { LOCKED } from './works';
import { nextZoom, zoomTarget } from './zooms';
import type { Editing } from './access';

interface ZoomFrame {
  /**
   * The clip the zoom is made on, and the place that was asked for. Null while there is no frame. A
   * `fresh` one has not been drawn yet, and gets the keyboard when it is.
   */
  open: { id: ID; place: Place; fresh?: boolean } | null;
  /** How long the way takes. */
  seconds: number;
  /** Whether it goes on over the pieces that belong to the clip. */
  pieces: boolean;
}

export const useZoomFrame = create<ZoomFrame>(() => ({ open: null, seconds: ZOOM_SECONDS, pieces: true }));

/** Half of the film, in its middle: what the frame is when it is laid over the picture. */
export const FIRST_PLACE: Place = { x: 0.5, y: 0.5, size: 0.5 };
/** The shortest and the longest way there can be, in seconds. */
export const ZOOM_LENGTHS = { min: 0.2, max: 3 };

export const NO_PICTURE_HERE = 'There is no video or picture under the playhead.';
export const NOT_ON_IT = 'Put the playhead on the selected clip first.';
/** The same in the menu of a clip, and what is said there of one that nothing has zoomed in on. */
export const NOT_ON_THIS = 'Put the playhead on this clip first.';
export const NOT_ZOOMED = 'The picture is not zoomed in here.';

export interface ZoomNow {
  /** The clip it is about, or null where there is none. */
  id: ID | null;
  /** Into the picture, or out of it again. */
  next: 'in' | 'back';
  /** Why it cannot be done here. */
  why: string | null;
}

/** What zooming is for whoever has `selection` selected, with the playhead at `frame`. */
export function zoomNow(p: Project, selection: readonly ID[], frame: number, who: Editing): ZoomNow {
  const { id, locked } = zoomTarget(p, selection, frame);
  const next = id ? nextZoom(p, id, frame) : 'in';
  const elsewhere = selection.some((one) => p.clips[one] && canMove(p.clips[one]));
  const why = id ? null : locked ? LOCKED : elsewhere ? NOT_ON_IT : NO_PICTURE_HERE;
  return { id, next, why: whyNoEdit(who) ?? whyTapping() ?? why };
}

/** Whether `frame` is one of those the clip is seen at. */
export const isAt = (c: Clip | undefined, frame: number): c is Clip =>
  !!c && c.start <= frame && frame < clipEnd(c);

/** The frame at which a zoom that begins at `frame` of the timeline has arrived. */
export function arrives(c: Clip, frame: number): number {
  const later = MOVE_PATHS.flatMap((path) => c.keyframes[path] ?? [])
    .map((k) => c.start + k.t)
    .filter((t) => t > frame);
  return Math.min(clipEnd(c) - 1, ...later);
}

const within = (v: number, low: number, high: number): number =>
  Math.min(Math.max(v, low), Math.max(low, high));

/** `place` with its middle somewhere else, without leaving the film. */
export const movedTo = ({ size }: Place, x: number, y: number): Place => ({
  x: within(x, size / 2, 1 - size / 2),
  y: within(y, size / 2, 1 - size / 2),
  size,
});

/** `place` as large as `size`, around its middle where the film has the room. */
export function sized(place: Place, size: number): Place {
  const next = within(size, SMALLEST_PLACE, 1);
  return movedTo({ ...place, size: next }, place.x, place.y);
}

/** A corner of the frame: which way it lies from the middle. */
export interface CornerOf {
  x: -1 | 1;
  y: -1 | 1;
}

/** `place` with `corner` pulled to `x`, `y`. The corner across from it stays, and the shape does. */
export function pulled(place: Place, corner: CornerOf, x: number, y: number): Place {
  const half = place.size / 2;
  const at = { x: place.x - corner.x * half, y: place.y - corner.y * half };
  const room = Math.min(corner.x > 0 ? 1 - at.x : at.x, corner.y > 0 ? 1 - at.y : at.y);
  const size = within(Math.max((x - at.x) * corner.x, (y - at.y) * corner.y), SMALLEST_PLACE, room);
  return { x: at.x + (corner.x * size) / 2, y: at.y + (corner.y * size) / 2, size };
}

/** How many times as large it is seen then as it is now: "2×". */
export const timesOf = (size: number): string => `${(1 / size).toFixed(1).replace('.0', '')}×`;

/** Where the frame is, for whoever does not see it. */
export function placeInWords({ x, y, size }: Place): string {
  const percent = (v: number) => `${Math.round(v * 100)} %`;
  return `${timesOf(size).replace('×', ' times')} as large, middle ${percent(x)} from the left and ${percent(y)} from the top`;
}
