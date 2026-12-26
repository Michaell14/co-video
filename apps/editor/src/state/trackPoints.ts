/**
 * The volume points of a track as a hand meets them: at frames, one at a time. How a line runs
 * through them is said in the core (`trackLine.ts`), in seconds.
 */
import {
  trackKeyAt,
  trackVolumeAt,
  withTrackKey,
  type ID,
  type Project,
  type Track,
  type TrackKey,
} from '@tandem/core';

/** A volume point that is selected on the timeline, by the track it is on and by its second there. */
export interface HeldPoint {
  trackId: ID;
  t: number;
}

/** The volume of a track at a frame of its timeline, in decibels. */
export const volumeAt = (track: Track, frame: number, fps: number): number =>
  trackVolumeAt(track, frame / fps);

/** The point of a track at a frame, or null. Points that time was closed around can lie between two frames. */
export const pointAt = (track: Track, frame: number, fps: number): TrackKey | null =>
  trackKeyAt(track, frame / fps, 0.5 / fps);

/** The points of a track with one of `db` decibels at a frame, which takes the place of one that is there. */
export const withPoint = (track: Track, frame: number, db: number, fps: number): TrackKey[] =>
  withTrackKey(track, { t: frame / fps, v: db, e: 'linear' }, 0.5 / fps);

/**
 * What to write to a track so that it is `db` decibels loud at a frame: the point there, and for a
 * track without points its volume, which is the same everywhere.
 */
export const volumeSetAt = (track: Track, frame: number, db: number, fps: number): Partial<Track> =>
  track.volumeKeys?.length ? { volumeKeys: withPoint(track, frame, db, fps) } : { volume: db };

/** The frame of the nearest point before (-1) or after (1) a frame, or null where there is none. */
export function pointBeside(track: Track, frame: number, dir: -1 | 1, fps: number): number | null {
  const frames = (track.volumeKeys ?? []).map((k) => Math.round(k.t * fps));
  const beside = frames.filter((f) => (dir < 0 ? f < frame : f > frame));
  return beside.length ? (dir < 0 ? Math.max(...beside) : Math.min(...beside)) : null;
}

/** The point that is selected, as long as it is there and may be taken away. */
export function heldPoint(p: Project, held: HeldPoint | null): TrackKey | null {
  const track = held && p.tracks[held.trackId];
  if (!track || track.locked) return null;
  return track.volumeKeys?.find((k) => k.t === held.t) ?? null;
}
