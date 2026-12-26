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
  evalKeyframes,
  fpsOf,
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

/** Where a frame is once `spans` have gone through, or the span that took its time out. */
function through(frame: number, spans: readonly RippleSpan[]): number | RippleSpan {
  let f = frame;
  for (const s of spans) {
    if (f < s.from) continue;
    if (s.by < 0 && f < s.from - s.by) return s;
    f += s.by;
  }
  return f;
}

/** The frame before the ripple that is at `frame` once the first `count` of the spans have gone through. */
function before(frame: number, spans: readonly RippleSpan[], count: number): number {
  let f = frame;
  for (let i = count - 1; i >= 0; i--) {
    const s = spans[i];
    if (f >= s.from + Math.max(0, s.by)) f -= s.by;
  }
  return f;
}

/** The points of one track, and what may be added to them. */
class Points {
  readonly list: TrackKey[] = [];

  constructor(private readonly old: readonly TrackKey[]) {}

  private readonly put = (key: TrackKey): void => {
    const at = this.list.findIndex((k) => k.t >= key.t);
    if (at < 0) this.list.push(key);
    else this.list.splice(at, this.list[at].t === key.t ? 1 : 0, key);
  };

  /** A point that goes along. */
  take(key: TrackKey, sec: number): void {
    this.put(sec === key.t ? key : { ...key, t: Math.max(0, sec) });
  }

  /**
   * See that the line has the level at `sec` that it had at `was`, with one more point where it has
   * not, and say whether it had not. `glides` is for the last moment before a jump: from there it
   * goes straight to the next point, however it went on before.
   */
  hold(sec: number, was: number, glides = false): boolean {
    const v = evalKeyframes(this.old, was);
    if (this.list.length && Math.abs(evalKeyframes(this.list, sec) - v) < SAME) return false;
    const e = glides ? 'linear' : (this.old.findLast((k) => k.t <= was)?.e ?? 'linear');
    this.put({ t: sec, v, e });
    return true;
  }
}

/**
 * Edits that take the volume points of every unlocked audio track along with a ripple, for the
 * same commit as the ripple's own `edits`. `p` is the project before it, `spans` what it did to time.
 *
 *  - A point goes with the clip of its own track that it lies over. Where that clip was cut or
 *    removed, and in a pause, it goes with time.
 *  - A point in time that was taken out is dropped. At the join the line goes on with the level it
 *    had at the end of what was taken out, and up to the last frame before it is as it was.
 *  - A point in a pause that would come to lie over the clip before it, or in front of that one, is
 *    dropped as well: that clip stayed where it was while the time after it closed up, and the point
 *    was never over it.
 *  - Where one was dropped, or came closer to a clip than it was, the clips that kept their length
 *    keep the levels they had at both ends.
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
  const points = new Points(old);
  const taken = new Set<RippleSpan>();
  /** The clips that are there before and after, by both of their places. */
  const still = was.flatMap((c) => {
    const now = after.clips[c.id];
    return now?.trackId === trackId ? [{ from: c, to: now }] : [];
  });
  /** Whether the line over a clip that kept its length may be another now. */
  let loose = false;
  for (const key of old) {
    const frame = Math.round(key.t * fps);
    const on = clipAt(p, trackId, frame);
    const go = (by: number): void => points.take(key, by === 0 ? key.t : key.t + by / fps);
    if (on && !cut.has(on.id)) {
      go(moved.get(on.id) ?? 0);
      continue;
    }
    // A pause before a clip that stayed where it was is a stretch in which this track has not moved.
    const next = on ? undefined : was.find((c) => c.start > frame);
    if (next && !cut.has(next.id) && !moved.has(next.id)) {
      go(0);
      continue;
    }
    const to = through(frame, spans);
    if (typeof to !== 'number') {
      taken.add(to);
      loose = true;
      continue;
    }
    const left = still.findLast((c) => clipEnd(c.from) <= frame);
    const right = still.find((c) => c.from.start > frame);
    if (to !== frame && left && clipEnd(left.to) > to) {
      loose = true;
      continue;
    }
    if (!on && [left, right].some((c) => c && c.to.start - c.from.start !== to - frame)) loose = true;
    go(to - frame);
  }
  if (!loose) return points.list;

  const kept = (c: Clip | null): boolean => !!c && !!p.clips[c.id] && !cut.has(c.id);
  /** What the line has to be at a frame of the timeline as it is now: what it was at one before. */
  const wanted = new Map<number, { was: number; glides: boolean }>();
  const want = (frame: number, was: number, glides = false): void => {
    if (frame >= 0 && !wanted.has(frame)) wanted.set(frame, { was, glides });
  };
  for (const c of clipsOnTrack(after, trackId)) {
    if (!kept(c)) continue;
    const b = p.clips[c.id];
    want(c.start, b.start);
    // Where the next clip begins at once, the level at the end is that of the last frame.
    const last = clipAt(after, trackId, clipEnd(c)) ? 1 : 0;
    want(clipEnd(c) - last, clipEnd(b) - last, true);
  }
  spans.forEach((s, i) => {
    if (!taken.has(s)) return;
    const rest = spans.slice(i + 1);
    const join = through(s.from, rest);
    if (typeof join !== 'number') return;
    // Over a clip that kept its length there is no join: its own ends have been seen to.
    if (!kept(clipAt(after, trackId, join))) want(join, before(s.from - s.by, spans, i));
    if (through(s.from - 1, rest) === join - 1 && !kept(clipAt(after, trackId, join - 1)))
      want(join - 1, before(s.from - 1, spans, i), true);
  });
  // The joins first: with those in place, few ends of clips are in need of a point of their own.
  // One that is put between two others changes the line beside it, where another place may have been
  // in no need so far. Each round puts at least one, so there is an end to it.
  const places = [...wanted].reverse();
  for (let more = true; more;) {
    more = false;
    for (const [frame, { was, glides }] of places) more = points.hold(frame / fps, was / fps, glides) || more;
  }
  return points.list;
}
