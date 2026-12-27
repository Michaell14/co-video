/**
 * The volume points of the audio tracks, under an edit that ripples. They belong to the sound they
 * lie over, so they follow whether or not the comments and markers do, and inside a compound clip
 * as well as on the main timeline.
 */
import {
  applyEdits,
  clipAt,
  clipEnd,
  clipsOnTrack,
  deepEqual,
  evalKeyframes,
  fpsOf,
  frameOfMedia,
  sourceTimeAt,
  tracksWithKeys,
  type Clip,
  type Edit,
  type ID,
  type Project,
  type TrackKey,
} from '@tandem/core';
import type { RippleSpan } from './edits';

/** Two levels this close, in dB, are the same one. */
const SAME = 0.01;

/** Where a frame is once `spans` have gone through, or null for one in time that they took out. */
function through(frame: number, spans: readonly RippleSpan[]): number | null {
  let f = frame;
  for (const s of spans) {
    if (f < s.from) continue;
    if (s.by < 0 && f < s.from - s.by) return null;
    f += s.by;
  }
  return f;
}

/** The frame before the ripple of what is at `frame` once the first `count` of the spans have gone through. */
function before(frame: number, spans: readonly RippleSpan[], count: number): number {
  let f = frame;
  for (let i = count - 1; i >= 0; i--) {
    const s = spans[i];
    if (f >= s.from + Math.max(0, s.by)) f -= s.by;
  }
  return f;
}

/** What the line has to be at a second of the timeline as it is now: what it was at another before. */
interface Place {
  sec: number;
  /** The level it had, in dB. */
  v: number;
  /** The way it went on from there, or null for the last moment before a jump: from there it goes straight. */
  e: TrackKey['e'] | null;
}

/** Whether the line goes through `k` without it as well, straight from the point before it to the one after. */
const isOnTheWay = (a: TrackKey | undefined, k: TrackKey, b: TrackKey | undefined): boolean =>
  a?.e === 'linear' && k.e === 'linear' && !!b && Math.abs(evalKeyframes([a, b], k.t) - k.v) < 1e-6;

/**
 * `list` with as many more points as it takes for the line to be right at every one of `places`. The
 * place where it is furthest off gets one first. That is a place where time was taken out or put in,
 * for a line that ran across it, and with that one the line is right along the clips beside it.
 */
function heldAt(list: readonly TrackKey[], places: readonly Place[]): TrackKey[] {
  const out = list.slice();
  for (;;) {
    let worst: Place | null = null;
    let most = SAME;
    for (const place of places) {
      const on = out.findLast((k) => k.t <= place.sec);
      // As loud by chance, it waits where it went on, or goes on where it waited.
      const strays = !!on && !!place.e && (on.e === 'hold') !== (place.e === 'hold');
      const off = out.length && !strays ? Math.abs(evalKeyframes(out, place.sec) - place.v) : Infinity;
      // Where one is put the line is right from then on, so there is an end to this.
      if (off > most) [worst, most] = [place, off];
    }
    // One put first may lie on the straight way that a later one has made. Nobody needs it then.
    if (!worst) return out.filter((k, i) => list.includes(k) || !isOnTheWay(out[i - 1], k, out[i + 1]));
    const { sec: t, v } = worst;
    const key: TrackKey = { t, v, e: worst.e ?? 'linear' };
    const at = out.findIndex((k) => k.t >= t);
    if (at < 0) out.push(key);
    else out.splice(at, out[at].t === t ? 1 : 0, key);
  }
}

/** Whether a clip that was trimmed or cut plays its media the way it did: not when its speed was changed. */
const sameClock = (a: Clip, b: Clip): boolean =>
  a.speed === b.speed && a.reverse === b.reverse && deepEqual(a.ramp, b.ramp);

/** The frame at which `b` plays what `a` plays at `frame`, or null when that is not in it. */
function sameSound(p: Project, a: Clip, b: Clip, frame: number): number | null {
  const u = frameOfMedia(b, sourceTimeAt(a, frame - a.start, p), p);
  const local = Math.round(b.reverse ? b.duration - 1 - u : u);
  return local >= 0 && local < b.duration ? b.start + local : null;
}

/**
 * Edits that take the volume points of every unlocked audio track along with a ripple, for the
 * same commit as the ripple's own `edits`. `p` is the project before it, `spans` what it did to time.
 *
 *  - A point goes with the clip of its own track that it lies over, and with what is left of a clip
 *    that was trimmed: the sound of an L cut is not trimmed where time was taken out. Where the clip
 *    was removed, or cut away there, and in a pause, it goes with time.
 *  - A point in time that was taken out is dropped.
 *  - A point in a pause that would come to lie over the clip before or after it, or beyond it, is
 *    dropped as well: that clip did not go with time, and the point was never over it. So is one
 *    under a clip that is put into the pause from between others, which takes its own points along.
 *  - Where time was taken out or put in, the line is what it was up to the last frame before that
 *    place, and goes on behind it with the level it had there. A clip that kept its length has the
 *    levels it had. So the sound to both sides is as loud as it was, also where a line ran across
 *    from a point on the one side to a point on the other.
 *
 * A point keeps its fraction of a frame. Nothing is added that the line does not need.
 */
export function trackKeyEdits(p: Project, edits: readonly Edit[], spans: readonly RippleSpan[]): Edit[] {
  const tracks = spans.length ? tracksWithKeys(p) : [];
  if (!tracks.length) return [];
  const moved = new Map<ID, number>();
  const cut = new Set<ID>();
  for (const e of edits) {
    if (e.op === 'removeClip') cut.add(e.id);
    const c = e.op === 'updateClip' ? p.clips[e.id] : undefined;
    if (e.op !== 'updateClip' || !c) continue;
    const { start = c.start, duration = c.duration, trackId = c.trackId } = e.patch;
    if (duration !== c.duration || trackId !== c.trackId) cut.add(e.id);
    if (start !== c.start) moved.set(e.id, start - c.start);
  }
  const after = applyEdits(p, [...edits]);
  return tracks.flatMap((id): Edit[] => {
    const old = p.tracks[id].volumeKeys!;
    const volumeKeys = followed(p, after, id, old, { moved, cut, spans });
    const same = volumeKeys.length === old.length && volumeKeys.every((k, i) => k === old[i]);
    return same ? [] : [{ op: 'updateTrack', id, patch: { volumeKeys } }];
  });
}

interface Ripple {
  /** The clips that moved, and by how many frames. */
  moved: ReadonlyMap<ID, number>;
  /** The clips that are gone, on another track, or of another length. */
  cut: ReadonlySet<ID>;
  spans: readonly RippleSpan[];
}

function followed(
  p: Project,
  after: Project,
  trackId: ID,
  old: readonly TrackKey[],
  { moved, cut, spans }: Ripple,
): TrackKey[] {
  const fps = fpsOf(p.settings);
  const was = clipsOnTrack(p, trackId);
  /** The clips that are there before and after, by both of their places. */
  const still = was.flatMap((c) => {
    const now = after.clips[c.id];
    return now?.trackId === trackId ? [{ from: c, to: now }] : [];
  });
  /** Where what stands in a pause, or over a clip that is gone, comes to stand. */
  const inPause = (frame: number): number | null => {
    // A pause before a clip that stayed where it was is a stretch in which this track has not moved.
    const next = clipAt(p, trackId, frame) ? undefined : was.find((c) => c.start > frame);
    if (next && !cut.has(next.id) && !moved.has(next.id)) return frame;
    const to = through(frame, spans);
    if (to === null || to === frame) return to;
    const left = still.findLast((c) => clipEnd(c.from) <= frame);
    const right = still.find((c) => c.from.start > frame);
    return (left && clipEnd(left.to) > to) || (right && right.to.start <= to) ? null : to;
  };
  /** Where what stands at a frame of this track comes to stand, or null for nowhere. */
  const goes = (frame: number): number | null => {
    const on = clipAt(p, trackId, frame);
    if (on && !cut.has(on.id)) return frame + (moved.get(on.id) ?? 0);
    const now = on && still.find((c) => c.from === on)?.to;
    if (now && sameClock(on, now)) {
      const rest = sameSound(p, on, now, frame);
      if (rest !== null) return rest;
    }
    const to = now ? through(frame, spans) : inPause(frame);
    // What was trimmed off does not come to lie over what is left.
    if (now && to !== null && sameClock(on, now) && to >= now.start && to < clipEnd(now)) return null;
    // A clip that has been put in there, from between others, has a line of its own.
    const over = to === null ? undefined : clipAt(after, trackId, to);
    return over && p.clips[over.id] && !cut.has(over.id) ? null : to;
  };

  const all: TrackKey[] = [];
  for (const key of old) {
    const frame = Math.round(key.t * fps);
    const to = goes(frame);
    if (to === null) continue;
    // On a frame it stays on one: a rounding behind it, that frame would have the level before it.
    const rest = key.t - frame / fps;
    const t = to / fps + (Math.abs(rest) < 1e-6 ? 0 : rest);
    all.push(to === frame ? key : { ...key, t: Math.max(0, t) });
  }
  // A clip that was put in between others has taken its points past theirs.
  const list = all.sort((a, b) => a.t - b.t).filter((k, i) => !i || all[i - 1].t < k.t);

  const pointAt = (frame: number): TrackKey | undefined =>
    list.find((k) => Math.abs(k.t - frame / fps) < 1e-6);
  const places = new Map<number, Place>();
  /** See to it that the line is at `frame` what it was at the frame `before`. */
  const want = (frame: number | null, before: number, last = false): void => {
    if (frame === null || frame < 0 || before < 0 || places.has(frame)) return;
    const sec = before / fps;
    const e = last ? null : (old.findLast((k) => k.t <= sec)?.e ?? 'linear');
    // A point that has come to stand there is a rounding beside it at the most.
    places.set(frame, { sec: pointAt(frame)?.t ?? frame / fps, v: evalKeyframes(old, sec), e });
  };
  for (const { from, to } of still) {
    if (cut.has(from.id)) {
      // What there still is of its two ends. Another clip can have gone in between them.
      want(goes(from.start), from.start);
      want(goes(clipEnd(from) - 1), clipEnd(from) - 1, true);
      if (sameClock(from, to)) {
        want(to.start, sameSound(p, to, from, to.start) ?? -1);
        want(clipEnd(to) - 1, sameSound(p, to, from, clipEnd(to) - 1) ?? -1, true);
      }
      continue;
    }
    want(to.start, from.start);
    // Where the next clip begins at once, or a point stands, it is the last frame that has the level.
    const last = clipAt(after, trackId, clipEnd(to)) || pointAt(clipEnd(to)) ? 1 : 0;
    want(clipEnd(to) - last, clipEnd(from) - last, true);
  }
  spans.forEach((s, i) => {
    const left = before(s.from - 1, spans, i);
    const right = before(s.from - Math.min(0, s.by), spans, i);
    const [l, r] = [goes(left), goes(right)];
    // On a track where both have moved alike nothing was taken out or put in between them.
    if (l !== null && r !== null && r - l === right - left) return;
    want(l, left, true);
    want(r, right);
  });
  return heldAt(list, [...places.values()]);
}
