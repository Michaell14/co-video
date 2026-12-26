/**
 * The volume of a track over time, and what any gain that changes over time is handed to the mixer
 * as: a line of decibels over the seconds of a timeline.
 *
 * The points of a track are in seconds (see `TrackKey`) and belong to the timeline the track is on,
 * not to the clips on it. Moving a clip by hand leaves them where they are.
 */
import { evalKeyframes } from './keyframes';
import type { ID, Project, Track, TrackKey } from './types';

/** A level over time, in dB over the seconds of the timeline that is played. */
export interface Line {
  /** The level at a second: any second, before the first mark and after the last one too. */
  at(sec: number): number;
  /**
   * The seconds at which the line bends, in order. Between two of them it is one straight or one
   * curved way, before the first and after the last it is level.
   */
  marks: readonly number[];
}

/**
 * Seconds a line takes to go to the next point when the way there is "hold". It stands still up to
 * there and jumps, and a gain that jumps clicks.
 */
export const HOLD_GLIDE = 0.005;

/** The volume of a track at a second of its own timeline, in dB: its points where it has any, else its fader. */
export function trackVolumeAt(track: Track, sec: number): number {
  return track.volumeKeys?.length ? evalKeyframes(track.volumeKeys, sec) : track.volume;
}

/** The lines made of a list of points, by how far they are moved. */
const lines = new WeakMap<readonly TrackKey[], Map<string, Line>>();
/** The most of them that are kept for one list: a sequence can be shown at that many places at once. */
const KEPT_LINES = 32;

/**
 * The line of the points `keys` as it lies on the timeline that is played, `by` frames later than on
 * its own (`AudioBus.by`). The same object every time for the same points at the same place.
 */
export function trackLine(keys: readonly TrackKey[], by: number, fps: number): Line {
  let known = lines.get(keys);
  if (!known) lines.set(keys, (known = new Map()));
  const name = `${by}|${fps}`;
  let line = known.get(name);
  if (!line) {
    const later = by / fps;
    const marks: number[] = [];
    keys.forEach((k, i) => {
      const before = keys[i - 1];
      if (before?.e === 'hold') marks.push(Math.max(before.t, k.t - HOLD_GLIDE) + later);
      marks.push(k.t + later);
    });
    line = { marks, at: (sec) => heldAt(keys, sec - later) };
    if (known.size >= KEPT_LINES) known.clear();
    known.set(name, line);
  }
  return line;
}

/** The level of the points at a second, with the last moment before a jump given to going there. */
function heldAt(keys: readonly TrackKey[], sec: number): number {
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].t <= sec) lo = mid + 1;
    else hi = mid;
  }
  const from = keys[lo - 1];
  const to = keys[lo];
  if (from?.e !== 'hold' || !to || sec <= to.t - HOLD_GLIDE) return evalKeyframes(keys, sec);
  const glide = Math.min(HOLD_GLIDE, to.t - from.t);
  return to.v + ((from.v - to.v) * (to.t - sec)) / glide;
}

/**
 * The points `by` seconds later. What then lies before the start of the timeline is dropped, and the
 * line begins there with the level it had.
 */
export function movedTrackKeys(keys: TrackKey[], by: number): TrackKey[] {
  if (!by || !keys.length) return keys;
  const moved = keys.map((k) => ({ ...k, t: k.t + by }));
  const first = moved.findIndex((k) => k.t >= 0);
  if (first === 0) return moved;
  if (first < 0) return [{ t: 0, v: moved[moved.length - 1].v, e: 'linear' }];
  if (moved[first].t === 0) return moved.slice(first);
  const { e } = moved[first - 1];
  return [{ t: 0, v: evalKeyframes(moved, 0), e }, ...moved.slice(first)];
}

/** The point of a track within `reach` seconds of `sec`, the nearest one, or null. */
export function trackKeyAt(track: Track, sec: number, reach: number): TrackKey | null {
  let best: TrackKey | null = null;
  for (const k of track.volumeKeys ?? []) {
    const away = Math.abs(k.t - sec);
    if (away <= reach && (!best || away < Math.abs(best.t - sec))) best = k;
  }
  return best;
}

/**
 * The points of a track with one more at `sec`, or with the level of the one that is there changed:
 * what to write as `volumeKeys`. The first point of a track sets the level of all of it, as the
 * fader did, until there is a second one.
 */
export function withTrackKey(track: Track, key: TrackKey, reach = 1e-6): TrackKey[] {
  const there = trackKeyAt(track, key.t, reach);
  const rest = (track.volumeKeys ?? []).filter((k) => k !== there);
  return [...rest, there ? { ...there, v: key.v } : key].sort((a, b) => a.t - b.t);
}

/**
 * What to write to a track to take one of its points away. With the last one it has its fader again,
 * which is put where the line was, so that nothing changes by it.
 */
export function withoutTrackKey(track: Track, key: TrackKey): Partial<Track> {
  const rest = (track.volumeKeys ?? []).filter((k) => k.t !== key.t);
  return rest.length ? { volumeKeys: rest } : { volumeKeys: null, volume: key.v };
}

/** The audio tracks of the timeline `p` shows that have points and can be edited. */
export const tracksWithKeys = (p: Project): ID[] =>
  Object.values(p.tracks)
    .filter((t) => t.kind === 'audio' && !t.locked && !!t.volumeKeys?.length)
    .map((t) => t.id);
