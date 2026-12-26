/**
 * The volume line of a track on its lane: where it runs, what of it a pointer is on, and what a drag
 * does to the track's volume. The grammar is that of the level line of a clip (`levelLine.ts`), with
 * the points of the track in place of the clip's keyframes, and it runs through the gaps as well.
 */
import { clamp, fpsOf, trackLabel, type Project, type Track, type TrackKey } from '@tandem/core';
import { pointAt, volumeAt, withPoint } from '../../state/trackPoints';
import {
  LEVEL_CEILING,
  LEVEL_FLOOR,
  LEVEL_MIN_H,
  levelDragged,
  levelY,
  LINE_REACH,
  POINT_REACH,
  type ClipBody,
} from './levelLine';

/**
 * How far a point is taken up or down, and how far sideways, in CSS pixels, before it goes that way
 * at all. A point that is moved in time keeps its level, and the other way about, although no hand
 * goes straight.
 */
const MEANT = 4;
/** How far apart the line is measured, in CSS pixels, where it is not straight. */
const STEP = 3;
/** What a finger reaches: it hides what it is on. */
const TOUCH = { point: 14, line: 8 };
const POINTER = { point: POINT_REACH, line: LINE_REACH };

export interface LineHit {
  /** The point the pointer is on, when it is on one. */
  key: TrackKey | null;
  /** The frame of the timeline the pointer is at. */
  frame: number;
}

/**
 * What of the line of a track is under a pointer at `frame` of the timeline (fractions count) and
 * `y` pixels below the lane's top, at `ppf` pixels a frame: a point, the line itself, or nothing. A
 * point is the larger target and wins where both are in reach.
 */
export function lineHit(
  track: Track,
  frame: number,
  y: number,
  body: ClipBody,
  view: { ppf: number; fps: number },
  touch = false,
): LineHit | null {
  if (track.kind !== 'audio' || body.height < LEVEL_MIN_H) return null;
  const { ppf, fps } = view;
  const reach = touch ? TOUCH : POINTER;
  let key: TrackKey | null = null;
  let nearest = reach.point;
  for (const k of track.volumeKeys ?? []) {
    const distance = Math.hypot((k.t * fps - frame) * ppf, levelY(k.v, body) - y);
    if (distance <= nearest) {
      key = k;
      nearest = distance;
    }
  }
  if (key) return { key, frame: Math.round(key.t * fps) };
  if (frame < 0) return null;
  // Where the line is steep it passes the pointer at some height between those it has either side.
  const around = [-1, 0, 1].map((side) =>
    levelY(volumeAt(track, frame + (side * reach.line) / ppf, fps), body),
  );
  if (y < Math.min(...around) - reach.line || y > Math.max(...around) + reach.line) return null;
  return { key: null, frame: Math.max(0, Math.round(frame)) };
}

/** What a press on the line of a track holds, and where it has been taken. */
export interface LineHold {
  trackId: Track['id'];
  /**
   * The points that go along, as they were: the one that was pressed, or those either side of the
   * place on the line that was. None for the line of a track without points, which is its volume.
   */
  keys: TrackKey[];
  /** It is a point that is held, which goes in time as well as up and down. */
  point: boolean;
  /** The press made that point. */
  added: boolean;
  /** The level where the pointer took hold. */
  from: number;
  /** Decibels up and frames later it has been taken. */
  by: number;
  later: number;
  /** It has gone up or down, and sideways, far enough for that to be meant. */
  upright: boolean;
  sideways: boolean;
}

/** Take hold of the line of a track where the pointer is on it, or with `adding` make a point there. */
export function lineHeld(track: Track, hit: LineHit, fps: number, adding: boolean): LineHold {
  const rest = { trackId: track.id, by: 0, later: 0, upright: false, sideways: false };
  if (hit.key) return { ...rest, keys: [hit.key], point: true, added: false, from: hit.key.v };
  const from = volumeAt(track, hit.frame, fps);
  if (adding) {
    // One that is there already, just out of the pointer's reach, is taken hold of as it is.
    const there = pointAt(track, hit.frame, fps);
    if (there) return { ...rest, keys: [there], point: true, added: false, from: there.v };
    return { ...rest, keys: [{ t: hit.frame / fps, v: from, e: 'linear' }], point: true, added: true, from };
  }
  const all = track.volumeKeys ?? [];
  const sec = hit.frame / fps;
  const before = all.filter((k) => k.t <= sec).slice(-1);
  const after = all.filter((k) => k.t > sec).slice(0, 1);
  return { ...rest, keys: [...before, ...after], point: false, added: false, from };
}

/** Take what is held to where the pointer is, `dx` and `dy` pixels from where it took hold. */
export function lineTaken(
  hold: LineHold,
  dx: number,
  dy: number,
  body: ClipBody,
  ppf: number,
  keepsTime: boolean,
): LineHold {
  const upright = hold.upright || !hold.point || Math.abs(dy) >= MEANT;
  const sideways = hold.sideways || Math.abs(dx) >= MEANT;
  // Two points keep the way they are apart: the line goes as far as the first of them can.
  const levels = hold.keys.length ? hold.keys.map((k) => k.v) : [hold.from];
  const down = Math.min(0, LEVEL_FLOOR - Math.min(...levels));
  const up = Math.max(0, LEVEL_CEILING - Math.max(...levels));
  return {
    ...hold,
    by: upright ? clamp(levelDragged(hold.from, dy, body) - hold.from, down, up) : 0,
    later: hold.point && sideways && !keepsTime ? Math.round(dx / ppf) : 0,
    upright,
    sideways,
  };
}

/** The level that is shown beside the pointer. */
export const lineLevel = (hold: LineHold): number => tenths(hold.from + hold.by);

const tenths = (db: number): number => Math.round(db * 10) / 10;

/**
 * What the hold makes of the track as it is now, and the point that is held at the second it then has.
 * Null when what is held is not on the track any more: somebody else took it away or moved it.
 */
export function linePatch(
  track: Track,
  hold: LineHold,
  fps: number,
): { patch: Partial<Track>; t: number | null } | null {
  const { keys, by, later } = hold;
  const all = track.volumeKeys ?? [];
  if (!keys.length) return all.length ? null : { patch: { volume: lineLevel(hold) }, t: null };
  const standing = hold.added || keys.every((held) => all.some((k) => k.t === held.t));
  if (!standing) return null;
  const goes = hold.point ? room(all, keys[0].t, later, fps) : 0;
  const taken = (k: TrackKey): TrackKey => ({
    ...k,
    t: goes ? (Math.round(k.t * fps) + goes) / fps : k.t,
    v: by ? tenths(k.v + by) : k.v,
  });
  const t = hold.point ? taken(keys[0]).t : null;
  if (hold.added) {
    const { v } = taken(keys[0]);
    return { patch: { volumeKeys: withPoint(track, Math.round(t! * fps), v, fps) }, t };
  }
  const held = new Set(keys.map((k) => k.t));
  return { patch: { volumeKeys: all.map((k) => (held.has(k.t) ? taken(k) : k)) }, t };
}

/** How many of the `later` frames the point at second `t` can go: a frame short of the points beside it. */
function room(all: readonly TrackKey[], t: number, later: number, fps: number): number {
  const before = all.filter((k) => k.t < t).map((k) => Math.ceil((k.t - t) * fps - 1e-6) + 1);
  const after = all.filter((k) => k.t > t).map((k) => Math.floor((k.t - t) * fps + 1e-6) - 1);
  const least = Math.min(0, Math.max(-Math.round(t * fps), ...before));
  const most = Math.max(0, Math.min(Infinity, ...after));
  return clamp(later, least, most);
}

/** Why the line of a track cannot be dragged any further, for whoever drags it. Null while it can. */
export function lineLost(p: Project, hold: LineHold): string | null {
  const track = p.tracks[hold.trackId];
  if (!track) return 'That track is no longer there.';
  if (track.locked) return `${track.name || trackLabel(p, track)} is locked now.`;
  return linePatch(track, hold, fpsOf(p.settings)) ? null : 'Somebody else has just changed this line.';
}

/**
 * The line as the path of a drawing `width` pixels wide that begins `scrollX` pixels into the
 * timeline. Between two points it is straight, unless it was made to go another way there or leaves
 * the lane at the top or the bottom.
 */
export function linePath(
  track: Pick<Track, 'volumeKeys' | 'volume'>,
  body: ClipBody,
  view: { ppf: number; fps: number; scrollX: number; width: number },
): string {
  const { ppf, fps, scrollX, width } = view;
  const t = track as Track;
  const y = (x: number) => levelY(volumeAt(t, (x + scrollX) / ppf, fps), body);
  const xs = new Set([0, width]);
  const keys = track.volumeKeys ?? [];
  const inside = (db: number) => db >= LEVEL_FLOOR && db <= LEVEL_CEILING;
  keys.forEach((k, i) => {
    const x = k.t * fps * ppf - scrollX;
    if (x > 0 && x < width) xs.add(x);
    const next = keys[i + 1];
    if (!next || (k.e === 'linear' && inside(k.v) === inside(next.v))) return;
    const to = Math.min(width, next.t * fps * ppf - scrollX);
    for (let at = Math.max(0, x); at < to; at += STEP) xs.add(at);
  });
  const places = Array.from(xs).sort((a, b) => a - b);
  return places.map((x, i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y(x).toFixed(1)}`).join('');
}
